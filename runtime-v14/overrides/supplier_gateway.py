"""A separate loopback listener for one invited supplier and one commission."""
from product_journal import connect as connect_product_journal

from contextlib import closing, contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import secrets
import sqlite3
import threading
import time
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from mandates import Conflict
from commissioning import provider_steps
from activity_feed import receipt_logs
from supplier_directory import signed_receipts

STATIC = {
    "supplier.html":"text/html", "supplier.js":"text/javascript", "pilot.css":"text/css",
    "pilot-ui.js":"text/javascript", "style.css":"text/css",
}
OFFER_CHALLENGE="/api/provider-offer-challenge"
OFFER_SUBMIT="/api/provider-offer-submit"
PREPARE="/api/commission/provider-prepare"
SUBMIT="/api/commission/provider-submit"

def address(value):
    if not isinstance(value,str) or not re.fullmatch(r"0x[0-9a-fA-F]{40}",value) or int(value,16)==0:
        raise ValueError("Enter the supplier's public Ethereum address")
    return value.lower()

class Gateway:
    def __init__(self,desk,port):
        self.desk=desk
        self.port=port
        self.database=desk._commission_db
        with closing(self.db()) as conn, conn:
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS supplier_invitations(
                   id TEXT PRIMARY KEY, commission_id TEXT NOT NULL, wallet TEXT NOT NULL, label TEXT NOT NULL,
                   token_digest TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER);
                CREATE INDEX IF NOT EXISTS supplier_workspace ON supplier_invitations(commission_id);
                CREATE TABLE IF NOT EXISTS supplier_challenge_handles(
                   invitation_id TEXT NOT NULL, challenge_id TEXT NOT NULL, PRIMARY KEY(invitation_id,challenge_id));
                CREATE TABLE IF NOT EXISTS supplier_latest_transaction(
                   commission_id TEXT NOT NULL,wallet TEXT NOT NULL,revision INTEGER NOT NULL, data TEXT NOT NULL,
                   PRIMARY KEY(commission_id,wallet));
            """)

    def db(self):
        conn=connect_product_journal(self.database, tables=('supplier_invitations', 'supplier_challenge_handles', 'supplier_latest_transaction'),timeout=20)
        conn.row_factory=sqlite3.Row
        return conn

    def issue(self,body):
        if not {"id","provider_wallet","label"}<=body.keys()<= {"id","provider_wallet","label","valid_hours"}:
            raise ValueError("Supply a commission, provider wallet and label")
        w=self.desk.commission_service().get(body["id"])
        wallet=address(body["provider_wallet"])
        label=body["label"]
        if not isinstance(label,str) or not 1<=len(label.strip())<=120:raise ValueError("Name the invitation")
        hours=body.get("valid_hours",168)
        if type(hours) is not int or not 1<=hours<=720:raise ValueError("Choose an invitation duration of 1 to 720 hours")
        token=secrets.token_urlsafe(32)
        digest=hashlib.sha256(token.encode()).hexdigest()
        ident=uuid4().hex;stamp=int(time.time());expires=stamp+3600*hours
        with closing(self.db()) as conn,conn:
            conn.execute("INSERT INTO supplier_invitations VALUES(?,?,?,?,?,?,?,NULL)",(ident,w["id"],wallet,label.strip(),digest,stamp,expires))
        return {"id":w["id"],"invitation_id":ident,"provider_wallet":wallet,"label":label.strip(),"expires":expires,
                "token":token,"url":f"http://127.0.0.1:{self.port}/supplier.html#{token}"}

    def list(self,commission_id):
        with closing(self.db()) as conn:
            rows=conn.execute("SELECT id AS invitation_id,commission_id AS id,wallet AS provider_wallet,label,created,expires,revoked FROM supplier_invitations WHERE commission_id=? ORDER BY created DESC",(commission_id,))
            return {"invitations":[dict(row) for row in rows]}

    def revoke(self,body):
        if set(body)!={"id","invitation_id"}:raise ValueError("Specify the commission and invitation")
        with closing(self.db()) as conn,conn:
            changed=conn.execute("UPDATE supplier_invitations SET revoked=COALESCE(revoked,?) WHERE id=? AND commission_id=?",
                                 (int(time.time()),body["invitation_id"],body["id"])).rowcount
            if not changed:raise KeyError("Unknown invitation")
        return self.list(body["id"])

    def authenticate(self,header):
        if not isinstance(header,str) or not re.fullmatch(r"Bearer [A-Za-z0-9_-]{43}",header):
            raise PermissionError("A supplier invitation is required")
        digest=hashlib.sha256(header[7:].encode()).hexdigest()
        with closing(self.db()) as conn:
            row=conn.execute("SELECT * FROM supplier_invitations WHERE token_digest=? AND revoked IS NULL AND expires>?",(digest,int(time.time()))).fetchone()
        if row is None:raise PermissionError("The invitation is invalid, expired or revoked")
        return dict(row)

    def request(self,invite,w=None):
        if w is None: w=self.desk.commission_service().get(invite["commission_id"])
        wallet=invite["wallet"]
        own=[o for o in w["offers"] if self.offer_wallet(o)==wallet]
        selected=w.get("selection")
        selected=selected if selected and selected["offer_id"] in {o["id"] for o in own} else None
        m=w.get("market")
        market=None if not m else {k:m[k] for k in ("id","networkIdentity","poolId","contracts","policy","vault","blockNumber","blockTimestamp","blockHash","inventory","poolKey","config","pool") if k in m}
        service={"agreements":[a for a in w["service"].get("agreements",[]) if a["provider"].lower()==wallet]}
        with closing(self.db()) as conn:
            row=conn.execute("SELECT data FROM supplier_latest_transaction WHERE commission_id=? AND wallet=?",
                             (invite["commission_id"],wallet)).fetchone()
        return {"id":w["id"],"revision":w["revision"],"status":w["status"],"request":w["request"],"term":w["term"],
                "provider_transaction":json.loads(row["data"]) if row else None,
                "signed_receipts":signed_receipts(w,wallet),
                "allowed_provider_steps":provider_steps(w,wallet),
                "own_offers":own,"selection":selected,"market":market,"service":service,"provider_wallet":wallet}
    
    @staticmethod
    def offer_wallet(offer):
        provenance=offer.get("provider_identity") or {}
        return str(offer.get("provider_wallet") or provenance.get("provider_wallet") or "").lower()

    def dispatch(self,invite,path,body):
        if path == "/api/supplier-service-check":
            if body.get("id") != invite["commission_id"]:
                raise PermissionError("Invitation does not cover this market")
            return self.desk.product("trading").service_check(body)
        service=self.desk.commission_service()
        if path==OFFER_CHALLENGE:
            if body.get("id")!=invite["commission_id"] or address(body.get("provider_wallet"))!=invite["wallet"]:
                raise PermissionError("Invitation does not cover this request or wallet")
            challenge=service.provider_challenge(body)
            key=challenge.get("challenge_id") or challenge["id"]
            with closing(self.db()) as conn,conn:
                conn.execute("INSERT OR IGNORE INTO supplier_challenge_handles VALUES(?,?)",(invite["id"],key))
            return challenge
        if path==OFFER_SUBMIT:
            with closing(self.db()) as conn:
                row=conn.execute("SELECT 1 FROM supplier_challenge_handles WHERE invitation_id=? AND challenge_id=?",(invite["id"],body.get("challenge_id"))).fetchone()
            if not row:raise PermissionError("Challenge belongs to a different invitation")
            result=service.submit_provider_offer(body)
            return self.request(invite,result)
        if path in (PREPARE,SUBMIT):
            if body.get("id")!=invite["commission_id"] or address(body.get("provider_wallet"))!=invite["wallet"]:
                raise PermissionError("Invitation does not cover this commission or signer")
            result=service.provider_tx_prepare(body) if path==PREPARE else service.provider_tx_submit(body)
            native=result["provider_transaction"]
            with closing(self.db()) as conn,conn:
                conn.execute("""INSERT INTO supplier_latest_transaction VALUES(?,?,?,?)
                    ON CONFLICT(commission_id,wallet) DO UPDATE SET revision=excluded.revision,data=excluded.data
                    WHERE excluded.revision>=supplier_latest_transaction.revision""",
                    (invite["commission_id"],invite["wallet"],result["revision"],json.dumps(native)))
            scoped=self.request(invite,result)
            scoped["provider_transaction"]=native
            return scoped
        raise KeyError("Unknown supplier endpoint")

    def receipt(self,invite,tx_hash):
        if not isinstance(tx_hash,str) or not re.fullmatch(r"0x[\da-fA-F]{64}",tx_hash):raise ValueError("Expected transaction hash")
        workspace=self.desk.commission_service().get(invite["commission_id"])
        node=self.desk.commission_node
        market=workspace.get("market")
        if node is None or not market:raise KeyError("No private receipt is available here")
        targets={market["contracts"][key]["address"].lower() for key in ("escrow","vault")}
        with node.lock:
            tx=node.rpc("eth_getTransactionByHash",tx_hash)
            if (not tx or tx["from"].lower()!=invite["wallet"] or (tx.get("to") or "").lower() not in targets):
                raise KeyError("No matching supplier receipt")
            receipt=node.rpc("eth_getTransactionReceipt",tx_hash)
            if not receipt:raise KeyError("Receipt is pending")
            block=node.rpc("eth_getBlockByNumber",receipt["blockNumber"],False)
            if not block or block["hash"]!=receipt["blockHash"] or block["hash"]!=tx["blockHash"]:
                raise Conflict("Receipt has left the canonical private chain")
        return {"chain_id":31337,"transaction":tx,"receipt":receipt,"events":receipt_logs(receipt,market),"block":{k:block[k] for k in ("number","hash","timestamp")}}

class SupplierHandler(BaseHTTPRequestHandler):
    def reply(self,status,body,kind="application/json"):
        data=body if isinstance(body,bytes) else json.dumps(body,allow_nan=False,ensure_ascii=False).encode()
        self.send_response(status)
        for k,v in {"Content-Type":kind if kind=="application/zip" else kind+"; charset=utf-8","Content-Length":str(len(data)),"Cache-Control":"no-store","Referrer-Policy":"no-referrer",
                    "X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"} .items():self.send_header(k,v)
        self.end_headers();self.wfile.write(data)

    def handle_request(self,post):
        try:
            host=self.headers.get("Host","")
            if host not in (f"127.0.0.1:{self.server.server_port}",f"localhost:{self.server.server_port}"):
                raise PermissionError("Use the supplier listener's loopback address")
            if post and (self.headers.get("Origin") not in (None,"http://"+host) or self.headers.get("Sec-Fetch-Site")=="cross-site"):
                raise PermissionError("Cross-origin request rejected")
            path=urlsplit(self.path);gate=self.server.gateway
            if not post and not path.path.startswith("/api/"):
                name=path.path[1:] or "supplier.html"
                if name == "supplier-kit.zip":
                    bundle = Path(__file__).resolve().parents[1] / "commissioning-acceptance/OMO-Supplier-Kit-v13.zip"
                    return self.reply(200,bundle.read_bytes(),"application/zip")
                if name not in STATIC:raise KeyError("Unknown supplier page")
                return self.reply(200,(Path(__file__).parent/"public"/name).read_bytes(),STATIC[name])
            invite=gate.authenticate(self.headers.get("Authorization"))
            if not post and path.path=="/api/supplier-scope" and not path.query:
                return self.reply(200,{"id":invite["commission_id"],"wallet":invite["wallet"]})
            if not post and path.path=="/api/supplier-request" and not path.query:
                return self.reply(200,gate.request(invite))
            if not post and path.path=="/api/supplier-receipt":
                q=parse_qs(path.query,max_num_fields=1)
                return self.reply(200,gate.receipt(invite,q.get("hash",[None])[0]))
            if not post or path.query or path.path not in (OFFER_CHALLENGE,OFFER_SUBMIT,PREPARE,SUBMIT,"/api/supplier-service-check"):
                raise KeyError("Unknown supplier endpoint")
            size=int(self.headers.get("Content-Length", "-1"))
            if self.headers.get_content_type()!="application/json" or not 1<=size<=96000:raise ValueError("Send a bounded JSON object")
            body=json.loads(self.rfile.read(size))
            if not isinstance(body,dict):raise ValueError("Send a JSON object")
            self.reply(200,gate.dispatch(invite,path.path,body))
        except PermissionError as exc:self.reply(403,{"error":str(exc)})
        except Conflict as exc:self.reply(409,{"error":str(exc)})
        except KeyError as exc:self.reply(404,{"error":str(exc.args[0])})
        except (ValueError,TypeError,OverflowError) as exc:self.reply(400,{"error":str(exc)})
        except (BrokenPipeError,ConnectionResetError):pass
        except Exception:
            import traceback
            traceback.print_exc()
            self.reply(500,{"error":"Supplier request failed. Check the local desk log."})
    def do_GET(self): self.handle_request(False)
    def do_POST(self): self.handle_request(True)
    def log_message(self,fmt,*args):pass


@contextmanager
def supplier_listener(desk,port=0):
    with ThreadingHTTPServer(("127.0.0.1",port),SupplierHandler) as http:
        gateway=Gateway(desk,http.server_port);http.gateway=gateway;desk.gateway=gateway
        thread=threading.Thread(target=http.serve_forever,daemon=True);thread.start()
        try:yield gateway
        finally:
            http.shutdown();thread.join();desk.gateway=None
