"""Draft mandate records, optimistic edits and a reproducible operating-cost scenario."""
from product_journal import connect as connect_product_journal

from contextlib import closing
from datetime import datetime, timezone
from decimal import Decimal, localcontext
import hashlib
import json
import re
import sqlite3
from uuid import uuid4

TEXT_FIELDS = ("title","owner","task","inventory","reference","authority","trade_size","cash_by",
               "risk_limits","replenishment","route","incumbent","compensation","preference_basis","evidence")
CHOICES = ("Undecided", "Managed hook", "Protected facility", "Existing provider", "Primary conversion", "Declined")

COST_FIELDS = ("fee_collected_cash","operator_contract_share_bps","fixed_service_fee_cash",
               "operating_cost_cash","capital_deployed_cash","annual_capital_cost_bps","period_days",
               "replenishment_cost_cash","operator_paid_gas","gas_price_gwei","native_price_cash")

def canonical(obj):
    return json.dumps(obj, sort_keys=True, separators=(",",":"), ensure_ascii=False, allow_nan=False)

def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")

class Conflict(Exception):
    pass

def validate_draft(draft, allowed):
    if not isinstance(draft, dict) or set(draft) - set(TEXT_FIELDS) - {"profile","preference","comparison","assumptions","observations"}:
        raise ValueError("Unexpected mandate fields")
    data = {}
    for key in TEXT_FIELDS:
        value = draft.get(key, "")
        if not isinstance(value, str) or len(value) > (100 if key == "title" else 2400):
            raise ValueError(f"Invalid {key}")
        data[key] = value.strip()
    if not data["title"]:
        raise ValueError("Give the mandate a title")
    data["profile"] = draft.get("profile")
    data["preference"] = draft.get("preference","Undecided")
    if data["profile"] not in allowed or data["preference"] not in CHOICES:
        raise ValueError("Unknown offer or preferred route")
    if data["preference"] != "Undecided" and not all(data[k] for k in ("owner","preference_basis","evidence")):
        raise ValueError("A recorded preference needs an owner, decision basis and evidence reference")
    data["comparison"] = draft.get("comparison")
    comp = data["comparison"]
    if comp is not None and (not isinstance(comp,dict) or set(comp)!={"case","index"} or
            not isinstance(comp["case"],str) or type(comp["index"])!=int):
        raise ValueError("Invalid archived comparison")
    assumptions = draft.get("assumptions",{})
    economics(assumptions)
    data["assumptions"] = assumptions
    ids = draft.get("observations",[])
    if not isinstance(ids,list) or len(ids)>50 or not all(isinstance(v,str) and re.fullmatch(r"[0-9a-f]{32}",v) for v in ids):
        raise ValueError("Invalid observation references")
    data["observations"] = list(dict.fromkeys(ids))
    return data

def assess(draft):
    missing = [k for k in TEXT_FIELDS if k != "title" and not draft.get(k)]
    return {"missing": missing, "status": "Incomplete" if missing else "Ready for human review",
            "provenance": "Operator-entered terms", "counterparty_verified": False,
            "preference": draft["preference"]}

class Mandates:
    def __init__(self,path,allowed):
        self.path, self.allowed = path, set(allowed)
        with closing(self.connect()) as db:
            db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS revisions (
                id TEXT NOT NULL, revision INTEGER NOT NULL, saved TEXT NOT NULL,
                draft TEXT NOT NULL, PRIMARY KEY(id,revision));
            CREATE TABLE IF NOT EXISTS operations (
                token TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS observations (
                id TEXT PRIMARY KEY, saved TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, sha256 TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS journey_records (
                observation_id TEXT PRIMARY KEY, kind TEXT NOT NULL, mandate_id TEXT NOT NULL,
                revision INTEGER NOT NULL, digest TEXT NOT NULL, UNIQUE(kind,mandate_id,revision,digest));
            CREATE INDEX IF NOT EXISTS journey_mandate ON journey_records(mandate_id, kind, revision);
            CREATE TABLE IF NOT EXISTS operating_statements (
                sha256 TEXT PRIMARY KEY, mandate_id TEXT NOT NULL, revision INTEGER NOT NULL,
                saved TEXT NOT NULL, envelope TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS statement_mandate ON operating_statements(mandate_id, revision);
            CREATE TABLE IF NOT EXISTS sponsor_reviews (
                request_id TEXT PRIMARY KEY, mandate_id TEXT NOT NULL, revision INTEGER NOT NULL,
                expiry INTEGER NOT NULL, session TEXT, request TEXT NOT NULL, dossier TEXT NOT NULL,
                verified TEXT, signature TEXT, UNIQUE(mandate_id,revision,request_id));
            CREATE INDEX IF NOT EXISTS review_mandate ON sponsor_reviews(mandate_id,revision);
            """)
    def connect(self):
        db = connect_product_journal(self.path, tables=('revisions', 'operations', 'observations', 'journey_records', 'operating_statements', 'sponsor_reviews'),timeout=10)
        db.row_factory = sqlite3.Row
        return db
    @staticmethod
    def record(row):
        draft = json.loads(row["draft"])
        return {"id":row["id"],"revision":row["revision"],"saved":row["saved"],"draft":draft,"assessment":assess(draft)}
    def list(self):
        with closing(self.connect()) as db:
            rows=db.execute("SELECT r.* FROM revisions r JOIN (SELECT id,MAX(revision) rev FROM revisions GROUP BY id) t ON t.id=r.id AND t.rev=r.revision ORDER BY saved DESC,r.id")
            return [self.record(r) for r in rows]
    def history(self, record_id):
        with closing(self.connect()) as db:
            rows=db.execute("SELECT * FROM revisions WHERE id=? ORDER BY revision",(record_id,)).fetchall()
        if not rows: raise KeyError("Unknown mandate")
        return [self.record(r) for r in rows]
    def observe(self,kind,payload):
        body=canonical(payload)
        record={"id":uuid4().hex,"saved":now(),"kind":kind,"sha256":hashlib.sha256(body.encode()).hexdigest()}
        with closing(self.connect()) as db, db:
            db.execute("INSERT INTO observations VALUES(?,?,?,?,?)",(record["id"],record["saved"],kind,body,record["sha256"]))
        return {**record,"payload":payload}
    def linked_observation(self, kind, payload, mandate, *, require_current=False):
        content = canonical(payload)
        digest = hashlib.sha256(content.encode()).hexdigest()
        mid, rev = mandate["id"], mandate["revision"]
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            latest = db.execute("SELECT MAX(revision) FROM revisions WHERE id=?", (mid,)).fetchone()[0]
            if require_current and latest != rev:
                raise Conflict("The sponsor revised this mandate. Open a new market card.")
            prior = db.execute("SELECT observation_id FROM journey_records WHERE kind=? AND mandate_id=? "
                               "AND revision=? AND digest=?", (kind,mid,rev,digest)).fetchone()
            if prior:
                identifier = prior[0]
            else:
                identifier = uuid4().hex
                db.execute("INSERT INTO observations VALUES(?,?,?,?,?)", (identifier,now(),kind,content,digest))
                db.execute("INSERT INTO journey_records VALUES(?,?,?,?,?)", (identifier,kind,mid,rev,digest))
        return self.observation(identifier)

    def journey_records(self, mid):
        self.history(mid)
        with closing(self.connect()) as db:
            rows = db.execute("SELECT o.id,j.kind,j.revision,o.saved,o.sha256 FROM journey_records j "
                              "JOIN observations o ON o.id=j.observation_id WHERE j.mandate_id=? "
                              "AND j.kind IN ('market_card','journey_outcome') ORDER BY j.rowid DESC", (mid,)).fetchall()
        return {label: [dict(row) for row in rows if row["kind"] == kind]
                for label, kind in (("market_cards", "market_card"), ("outcomes", "journey_outcome"))}

    def observations(self):
        with closing(self.connect()) as db:
            return [dict(r) for r in db.execute("SELECT id,saved,kind,sha256 FROM observations ORDER BY rowid DESC LIMIT 300")]
    def observation(self,identifier):
        with closing(self.connect()) as db:
            row=db.execute("SELECT * FROM observations WHERE id=?",(identifier,)).fetchone()
        if row is None: raise KeyError("Unknown observation")
        obj=dict(row)
        if hashlib.sha256(obj["payload"].encode()).hexdigest() != obj["sha256"]:
            raise RuntimeError("Observation checksum mismatch")
        obj["payload"]=json.loads(obj["payload"])
        return obj
    def save_statement(self, mandate, envelope):
        with closing(self.connect()) as db, db:
            db.execute("INSERT OR IGNORE INTO operating_statements VALUES (?,?,?,?,?)",
                       (envelope["sha256"], mandate["id"], mandate["revision"], now(), canonical(envelope)))

    def statements(self, mandate_id):
        with closing(self.connect()) as db:
            rows = db.execute("SELECT sha256,revision,saved FROM operating_statements "
                              "WHERE mandate_id=? ORDER BY rowid DESC", (mandate_id,))
            return [dict(row) for row in rows]

    def statement(self, digest):
        with closing(self.connect()) as db:
            row = db.execute("SELECT envelope FROM operating_statements WHERE sha256=?", (digest,)).fetchone()
        if row is None:
            raise KeyError("Unknown saved statement")
        envelope = json.loads(row["envelope"])
        if envelope.get("sha256") != digest:
            raise ValueError("Saved statement digest differs from its record")
        return envelope

    def issue_review(self,rid,mandate_id,revision,expiry,session,challenge,dossier):
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            current=db.execute("SELECT MAX(revision) FROM revisions WHERE id=?",(mandate_id,)).fetchone()[0]
            if current!=revision:raise Conflict("The mandate changed before the review request was issued")
            db.execute("INSERT INTO sponsor_reviews VALUES(?,?,?,?,?,?,?,NULL,NULL)",
                       (rid,mandate_id,revision,expiry,session,canonical(challenge),canonical(dossier)))
        return {"request_id":rid,"revision":revision,"expiry":expiry,"challenge":challenge,"dossier":dossier}
    def review(self,rid):
        with closing(self.connect()) as db:
            row=db.execute("SELECT * FROM sponsor_reviews WHERE request_id=?",(rid,)).fetchone()
        if not row:raise KeyError("Unknown sponsor review request")
        obj=dict(row)
        for key in ("request","dossier","verified"):
            obj[key]=json.loads(obj[key]) if obj[key] else None
        return obj
    def reviews(self,mid):
        with closing(self.connect()) as db:
            rows=db.execute("SELECT request_id,revision,expiry,verified FROM sponsor_reviews WHERE mandate_id=? ORDER BY rowid DESC",(mid,)).fetchall()
        return [{**dict(r),"verified":json.loads(r["verified"]) if r["verified"] else None} for r in rows]
    def finalize_review(self,rid,signature,verified):
        import time
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row=db.execute("SELECT * FROM sponsor_reviews WHERE request_id=?",(rid,)).fetchone()
            if row is None:raise KeyError("Unknown sponsor review request")
            if row["verified"]:
                if row["signature"]!=signature:raise Conflict("Another signature already completed this request")
                return json.loads(row["verified"])
            rev=db.execute("SELECT MAX(revision) FROM revisions WHERE id=?",(row["mandate_id"],)).fetchone()[0]
            if rev!=row["revision"] or time.time()>=row["expiry"]:raise Conflict("Request expired or revision was superseded")
            db.execute("UPDATE sponsor_reviews SET signature=?,verified=? WHERE request_id=?",(signature,canonical(verified),rid))
        return verified
    def save(self,req):
        if set(req) - {"id","revision","token","draft"}:
            raise ValueError("Unexpected save fields")
        record_id,rev,token=req.get("id"),req.get("revision",0),req.get("token")
        if type(rev) != int or rev<0 or not isinstance(token,str) or not re.fullmatch(r"[a-zA-Z0-9_-]{12,90}",token):
            raise ValueError("A revision and an idempotency token are required")
        if (record_id is None) != (rev==0) or (record_id is not None and
            (not isinstance(record_id,str) or not re.fullmatch(r"[a-f0-9]{32}",record_id))):
            raise ValueError("Invalid mandate identity or revision")
        draft=validate_draft(req.get("draft"),self.allowed)
        for oid in draft["observations"]:
            self.observation(oid)
        digest=hashlib.sha256(canonical([record_id,rev,draft]).encode()).hexdigest()
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            existing=db.execute("SELECT * FROM operations WHERE token=?",(token,)).fetchone()
            if existing:
                if existing["digest"]!=digest: raise Conflict("The retry token belongs to a different edit")
                return json.loads(existing["result"])
            record_id=record_id or uuid4().hex
            latest=db.execute("SELECT MAX(revision) FROM revisions WHERE id=?",(record_id,)).fetchone()[0]
            if (latest or 0)!=rev: raise Conflict("A newer revision exists. Reopen the saved mandate before editing.")
            saved=now()
            db.execute("INSERT INTO revisions VALUES(?,?,?,?)",(record_id,rev+1,saved,canonical(draft)))
            result={"id":record_id,"revision":rev+1,"saved":saved,"draft":draft,"assessment":assess(draft)}
            db.execute("INSERT INTO operations VALUES(?,?,?)",(token,digest,canonical(result)))
            return result

def economics(raw):
    if not isinstance(raw,dict) or set(raw)-set(COST_FIELDS): raise ValueError("Unknown cost field")
    vals={}
    for key in COST_FIELDS:
        value=raw.get(key)
        if value in (None,""): vals[key]=None; continue
        if not isinstance(value,str) or not re.fullmatch(r"(?:0|[1-9][0-9]{0,20})(?:\.[0-9]{1,12})?",value):
            raise ValueError(f"{key} must be a nonnegative decimal string")
        vals[key]=Decimal(value)
        if key=="operator_contract_share_bps" and vals[key]>10000: raise ValueError("Fee entitlement exceeds 100%")
        if key=="operator_paid_gas" and vals[key]!=vals[key].to_integral_value(): raise ValueError("Gas must be an integer")
        if key=="period_days" and not vals[key]>0: raise ValueError("Period must be positive")
    with localcontext() as ctx:
        ctx.prec=100
        def calc(keys,fn):
            args=[vals[k] for k in keys.split()]
            return None if None in args else fn(*args)
        payout=calc("fee_collected_cash operator_contract_share_bps",lambda fee,bps: fee*bps/10000)
        capital=calc("capital_deployed_cash annual_capital_cost_bps period_days",lambda amt,bps,days: amt*bps*days/(10000*365))
        gas=calc("operator_paid_gas gas_price_gwei native_price_cash",lambda units,price,fx: units*price*fx/(10**9))
        revenue=None if payout is None or vals["fixed_service_fee_cash"] is None else payout+vals["fixed_service_fee_cash"]
        op=[revenue,gas,vals["operating_cost_cash"],vals["replenishment_cost_cash"]]
        margin=None if None in op else op[0]-sum(op[1:])
        def render(v):
            if v is None:return None
            value=format(v.quantize(Decimal(".000001")), "f")
            return "0.000000" if value=="-0.000000" else value
        return {"basis":"User-entered scenario in one cash numeraire for one period",
                "unknown":[k for k in COST_FIELDS if vals[k] is None],
                "operator_fee_entitlement":render(payout),"operator_revenue":render(revenue),
                "operator_gas_cost":render(gas),"operator_margin":render(margin),
                "sponsor_capital_carry":render(capital)}
