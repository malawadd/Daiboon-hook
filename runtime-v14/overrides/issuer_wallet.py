"""Issuer approval for a single versioned commercial decision on the private platform."""
from product_journal import connect as connect_product_journal

import hashlib
import json
import re
import secrets
import time
from contextlib import closing

from attestation import RECOVER, _ecdsa_bytes
from evm_hash import keccak256
from mandates import canonical, Conflict

ACTIONS = {"provision", "renew", "replace"}


def intent(body):
    if body.get("action") not in ACTIONS or type(body.get("revision")) is not int:
        raise ValueError("Select provision, renew or replace at a saved revision.")
    return {k: v for k, v in body.items() if k not in {"token", "consent_id"}}


def signer(workspace):
    address = workspace["request"].get("issuer_wallet")
    if not isinstance(address, str) or not re.fullmatch(r"0x[0-9a-fA-F]{40}", address) or int(address, 16) == 0:
        raise ValueError("This request needs an issuer wallet set at creation.")
    return address.lower()


class WalletConsent:
    def __init__(self, database, rpc):
        self.database = database
        self.rpc = rpc
        with closing(connect_product_journal(database, tables=('issuer_approvals',))) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS issuer_approvals(
                id TEXT PRIMARY KEY, data TEXT NOT NULL, signature TEXT)""")

    def issue(self, workspace, body):
        wanted = intent(body)
        address = signer(workspace)
        if wanted["id"] != workspace["id"] or wanted["revision"] != workspace["revision"]:
            raise Conflict("Commercial terms have changed. Reopen the request.")
        consent_id = secrets.token_hex(24)
        terms = workspace["request"]
        selected = workspace.get("selection")
        offers = workspace.get("offers", [])
        requested_offer = wanted.get("offer_id") or (selected or {}).get("offer_id")
        offered = next((x for x in offers if x["id"] == requested_offer), None)
        context = {"terms": terms, "selected": selected, "offers": offers}
        terms_hash = hashlib.sha256(canonical(context).encode()).hexdigest()
        expires = int(time.time()) + 900
        message = "\n".join([
            "Open Market Operators | Private demonstration, chain 31337",
            "Approve this commercial decision for this local desk.",
            "This signature permits the named local action; the runtime uses disposable chain accounts.",
            "Issuer wallet: " + address,
            "Request: " + str(wanted["id"]) + " / revision " + str(wanted["revision"]),
            "Current selection: " + canonical(selected),
            "Provider offer for this action: " + canonical(offered),
            "Terms: " + canonical(terms),
            "Offer set and terms SHA-256: " + terms_hash,
            "Authorized action: " + canonical(wanted),
            "Valid until Unix time: " + str(expires),
            "Local approval ID: " + consent_id,
        ])
        record = {"id": consent_id, "issuer_wallet": address, "intent": wanted, "message": message,
                  "terms_sha256": terms_hash, "expires": expires}
        with closing(connect_product_journal(self.database, tables=('issuer_approvals',))) as db, db:
            db.execute("INSERT INTO issuer_approvals(id,data) VALUES(?,?)", (consent_id, canonical(record)))
        return record

    def verify(self, body):
        if set(body) != {"consent_id", "signature"}:
            raise ValueError("Provide the approval ID and wallet signature.")
        if self.rpc is None:
            raise ValueError("Open the commissioning runtime to verify an issuer signature.")
        if not isinstance(body["signature"], str) or not re.fullmatch(r'0x(?:[0-9a-fA-F]{128}|[0-9a-fA-F]{130})', body["signature"]):
            raise ValueError("Expected an EOA personal_sign signature.")
        with closing(connect_product_journal(self.database, tables=('issuer_approvals',))) as db, db:
            record, previous = self._lookup(db, body["consent_id"])
            text = record["message"].encode("utf-8")
            digest = keccak256(b'\x19Ethereum Signed Message:\n' + str(len(text)).encode() + text).hex()
            data = "0x" + digest + _ecdsa_bytes(bytes.fromhex(body["signature"][2:]))
            result = self.rpc("eth_call", {"to": RECOVER, "data": data}, "latest")
            if result.lower() != "0x"+"0"*24+record["issuer_wallet"][2:]:
                raise ValueError("The signature does not match the issuer wallet on this request.")
            if previous is None:
                db.execute("UPDATE issuer_approvals SET signature=? WHERE id=?", (body["signature"], record["id"]))
        return {"consent_id": record["id"], "verified": True, "issuer_wallet": record["issuer_wallet"]}

    def check(self, workspace, body):
        with closing(connect_product_journal(self.database, tables=('issuer_approvals',))) as db:
            record, signature = self._lookup(db, body.get("consent_id"))
        if not signature or record["issuer_wallet"] != signer(workspace) or record["intent"] != intent(body):
            raise ValueError("Verified issuer approval must match this exact action and revision.")
        if workspace["revision"] != record["intent"]["revision"] or workspace["id"] != record["intent"]["id"]:
            raise Conflict("The issuer approval is for an earlier commercial decision.")
        return {"consent_id": record["id"], "issuer_wallet": record["issuer_wallet"], "terms_sha256": record["terms_sha256"],
                "expires": record["expires"], "message": record["message"], "signature": signature, "scheme": "EIP-191 personal_sign"}

    @staticmethod
    def _lookup(db, consent_id):
        if not isinstance(consent_id, str):
            raise ValueError("Sign this decision with the issuer wallet first.")
        row = db.execute("SELECT data,signature FROM issuer_approvals WHERE id=?", (consent_id,)).fetchone()
        if not row:
            raise ValueError("Unknown issuer approval")
        record = json.loads(row[0])
        if record["expires"] <= int(time.time()):
            raise ValueError("Issuer approval expired. Request a fresh signature.")
        return record, row[1]
