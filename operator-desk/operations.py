"""Curator decisions, cross-market coverage and durable operator incident cases."""
from product_journal import connect as connect_product_journal, journal_configured

from contextlib import closing
from hashlib import sha256
import json
from uuid import uuid4

from commissioning import _now, _text, _token
from mandates import Conflict, canonical


def fields(body, names):
    if not isinstance(body, dict) or set(body) != set(names.split()):
        raise ValueError("Unexpected or missing operations fields")


def result_digest(body):
    return sha256(canonical(body).encode()).hexdigest()


def latest_history(row):
    result = row.get("result") or {}
    return {"revision": row["revision"], "action": row["action"], "role": row["role"],
            "at": row["recorded_at"], "block": row.get("block"), "block_hash": row.get("block_hash"),
            "offer_id": row.get("body", {}).get("offer_id"),
            "rationale": row.get("body", {}).get("rationale"),
            "decision": row.get("body", {}).get("decision"),
            **({"previous_operator": result.get("previousOperator"), "current_operator": result.get("currentOperator")}
               if row["action"] == "replace" else {}),
            "receipts": [r["transactionHash"] for r in row.get("receipts", [])
                         if r.get("transactionHash") and not r.get("ephemeral")]}


def case_summary(case):
    return {k:v for k,v in case.items() if k != "events"}


def market_summary(w, newest):
    market, request = w["market"], w["request"]
    item = {"id":w["id"], "title":request["title"], "revision":w["revision"], "status":w["status"],
            "issuer":request["issuer"], "issuer_wallet":request.get("issuer_wallet"), "block":None,
            "chain_time":None, "seconds_left":None, "block_lag":0, "signals":[], "pending":w["pending"],
            "selection":w.get("selection"), "latest_action":latest_history(w["history"][-1]),
            "outage":w.get("outage"), "operator":None, "standby":None}

    def signal(kind, label, detail, owner, section, **labels):
        item["signals"].append(dict(kind=kind, label=label, detail=detail, owner=owner, section=section, **labels))

    issuer = request["issuer"]
    if w["pending"]:
        signal("pending", "Reconcile a pending command", "Open the original commission command before issuing another.",issuer,"recoveryPanel")
    if w["status"] == "requested":
        if any(o["review"] and o["review"]["decision"] == "approve" for o in w["offers"]):
            signal("selection", "Select a reviewed offer", "The issuer can select a curator-approved version.",issuer,"offersPanel")
    if w["status"] == "selected":
        signal("fund", "Fund the selected service", "Check issuer terms and fund separate inventory and escrow.",issuer,"servicePanel")
    if not market:
        return item

    block = int(market["blockNumber"])
    item["asset_symbol"] = market.get("symbol") or request.get("symbol")
    chain_time = int(market["blockTimestamp"])
    block_lag = newest[market["networkIdentity"]] - block
    service, vault = w["service"], market["vault"]
    item.update(block=block, chain_time=chain_time, block_lag=block_lag, operator=vault["operator"], standby=vault["fallback"])
    if w["status"] == "awaiting_acceptance":
        for role in w["pending_roles"]:
            detail = ("Use the wallet's supplier invitation to sign its agreement and vault mandate."
                      if role.startswith("external_") else "The named provider must accept its funded service.")
            signal("accept", "Obtain provider acceptance", detail, role, "servicePanel")
    if w["status"] == "ready":
        signal("launch","Activate coverage","Both required suppliers have accepted the proposed operating term.",issuer,"servicePanel")
    if w["status"] == "active":
        if w.get("outage"):
            signal("outage","Investigate the reported outage",w["outage"]["rationale"],issuer,"servicePanel")
            if int(vault["fallback"],16):
                signal("handover","Hand over to the accepted standby","Check the active operator and preserve the outgoing supplier’s vested claim.",issuer,"servicePanel")
        if market["policy"]["paused"] or not vault["managementReady"]:
            signal("coverage","Review service availability","The last snapshot reported a paused policy or unavailable management authority.",issuer,"servicePanel")
        ends = [int(a["end"]) for a in service["agreements"] if not a["cancelled"]]
        if ends:
            remaining = min(ends) - chain_time
            item.update(seconds_left=remaining, coverage_end=min(ends))
            if remaining <= min(86400, max(1, w["term"]["term_seconds"]//4)):
                label = "Coverage expired" if remaining <= 0 else "Coverage approaching expiry"
                signal("renewal",label,"Inspect the term and funding before renewing or ending service.",issuer,"servicePanel")
    if w["status"] in ("ended","recovered"):
        signal("close","Finish reconciliation","Review the vault inventory and remaining escrow before closure.",issuer,"accountsPanel")
    for a in service["agreements"]:
        if a["cancelled"] and int(a["claimable"])>0:
            signal("claim","Settle an outgoing supplier","An ended agreement has earned pay available to its provider.",
                   a["role"],"accountsPanel",agreement_id=str(a["id"]),claimable=a["claimable"])
    if block_lag and w["status"] not in ("closed","self_managed"):
        signal("refresh","Refresh the market observation",f"Another commission recorded this private network {block_lag} block(s) later.",issuer,"servicePanel")
    return item


def offer_summary(w, offer):
    request=w["request"]
    identity=offer.get("provider_identity") or {}
    return {**{k:offer[k] for k in ("id","name","role","policy","fee_claim","eligible","reasons","sha256","review",
                                     "total_price","primary_price","standby_price","max_deploy_bps","term_seconds","authority")},
            "commission_id":w["id"], "market_title":request["title"], "revision":w["revision"],
            "objective":request["objective"],"budget":w["term"]["service_budget"],"deployment_limit":request["max_deploy_bps"],
            "fee_rights":request["fee_rights"],"exit_right":request["exit_right"],"pending":w["pending"],
            "execution_mode":identity.get("execution_mode"),"provider_wallet":identity.get("provider_wallet")}


class Operations:
    def __init__(self,database,commission_service):
        self.path=database
        self.commissions=commission_service
        with closing(self.db()) as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS operator_cases(id TEXT PRIMARY KEY, commission_id TEXT NOT NULL,
                                                           state TEXT NOT NULL);
                CREATE INDEX IF NOT EXISTS cases_by_commission ON operator_cases(commission_id);
                CREATE TABLE IF NOT EXISTS operator_case_commands(token TEXT PRIMARY KEY,digest TEXT NOT NULL,
                                                                   response TEXT NOT NULL);
            """)

    def db(self):
        return connect_product_journal(self.path, tables=('operator_cases', 'operator_case_commands'),timeout=20)

    def overview(self):
        with closing(self.db()) as db:
            db.execute("BEGIN")
            if journal_configured():
                from commission_journal import open_journal
                rows = open_journal(self.path).states()
            else:
                rows=db.execute("""SELECT state,EXISTS(SELECT 1 FROM commission_commands q WHERE
                                   q.commission_id=c.id AND q.status='pending') FROM commissions c ORDER BY c.rowid DESC""")
            workspaces=[dict(json.loads(state),pending=bool(pending)) for state,pending in rows]
            cases=[case_summary(json.loads(state)) for (state,) in db.execute("SELECT state FROM operator_cases ORDER BY rowid DESC")]
        newest={}
        for w in workspaces:
            m=w["market"]
            if m:
                network=m["networkIdentity"]
                newest[network]=max(newest.get(network,0),int(m["blockNumber"]))
        markets=[market_summary(w,newest) for w in workspaces]
        offers=[offer_summary(w,o) for w in workspaces if w["status"]=="requested" for o in w["offers"]]
        return {"markets":markets,"offers":offers,"cases":cases,
                "scope":"Private commissioning workspace. Coverage uses the block timestamp of each market observation."}

    def history(self,commission_id,before=None):
        rows=self.commissions.get(commission_id)["history"]
        if before is not None:
            if not str(before).isdigit() or len(str(before))>12:
                raise ValueError("Invalid history revision")
            rows=[r for r in rows if r["revision"]<int(before)]
        page=[latest_history(row) for row in rows[-40:][::-1]]
        return {"history":page,"next_before":page[-1]["revision"] if len(rows)>40 else None}

    def case(self,case_id):
        with closing(self.db()) as db:
            row=db.execute("SELECT state FROM operator_cases WHERE id=?",(case_id,)).fetchone()
        if not row:
            raise KeyError("Unknown operations case")
        return json.loads(row[0])

    def review(self,body):
        fields(body,"id revision token offer_id offer_sha256 decision rationale")
        _token(body)
        cmd={k:v for k,v in body.items() if k!="offer_sha256"}
        cmd.update(action="review",role="curator")
        prior = self._command(cmd['token'])
        state=json.loads(prior['response']) if prior and prior['status']=="done" else self.commissions.get(body["id"])
        offer=next((o for o in state["offers"] if o["id"]==body["offer_id"]),None)
        if not offer or offer["sha256"]!=body["offer_sha256"]:
            raise Conflict("The offer changed. Read its current price and rights before deciding.")
        updated=self.commissions.act(body["id"],cmd)
        saved=next(o for o in updated["offers"] if o["id"]==body["offer_id"])
        return {"id":updated["id"],"revision":updated["revision"],"offer_id":saved["id"],"review":saved["review"]}

    def report_outage(self,body):
        fields(body,"case_id id token revision rationale")
        if not isinstance(body["case_id"],str):
            raise ValueError("Select an incident case")
        case=self.case(body["case_id"])
        if case["commission_id"]!=body["id"]:
            raise ValueError("Case and market differ")
        rationale=_text(body["rationale"],"the issuer's outage rationale",480)
        state=self.commissions.get(body["id"])
        command={"id":body["id"],"token":_token(body),"revision":body["revision"],"role":state["request"]["issuer"],
                 "action":"outage","rationale":"Case "+case["id"]+" · "+rationale}
        prior = self._command(body['token'])
        done = prior and prior['status'] == 'done'
        if not done and case["status"]=="resolved":
            raise Conflict("Reopen the incident before reporting an outage")
        updated=self.commissions.act(body["id"],command)
        return {"id":updated["id"],"revision":updated["revision"],"outage":updated["outage"],"case_id":case["id"]}

    def refresh(self,body):
        fields(body,"id token revision")
        state=self.commissions.get(body["id"])
        updated=self.commissions.act(body["id"],dict(body,action="refresh",role=state["request"]["issuer"]))
        return {"id":updated["id"],"revision":updated["revision"],"block":updated["market"]["blockNumber"]}

    def _command(self, token):
        if journal_configured():
            from commission_journal import open_journal
            return open_journal(self.path).command(token)
        with closing(self.db()) as db:
            row = db.execute('SELECT status,response FROM commission_commands WHERE token=?', (token,)).fetchone()
        return dict(zip(('status', 'response'), row)) if row else None

    def change(self,body):
        token=_token(body)
        action=body.get("action")
        extra={"create":"commission_id title severity", "assign":"case_id revision assignee",
               "acknowledge":"case_id revision","note":"case_id revision",
               "resolve":"case_id revision","reopen":"case_id revision"}
        if action not in extra:
            raise ValueError("Unknown case action")
        fields(body,"token action actor note "+extra[action])
        actor=_text(body["actor"],"desk operator name",80)
        note=_text(body["note"],"case note",1600)
        digest=result_digest(body)
        with closing(self.db()) as db,db:
            db.execute("BEGIN IMMEDIATE")
            prior=db.execute("SELECT digest,response FROM operator_case_commands WHERE token=?",(token,)).fetchone()
            if prior:
                if prior[0]!=digest:
                    raise Conflict("Case command token already identifies different inputs")
                return json.loads(prior[1])
            if action=="create":
                identifier=body["commission_id"]
                if journal_configured():
                    from commission_journal import open_journal
                    raw, _ = open_journal(self.path).read_state(identifier)
                else:
                    observed = db.execute('SELECT state FROM commissions WHERE id=?', (identifier,)).fetchone()
                    raw = observed[0] if observed else None
                if not raw:
                    raise KeyError("Unknown commission")
                w=json.loads(raw)
                if journal_configured():
                    db.watch_commission(w['id'], w['revision'])
                severity=body["severity"]
                if severity not in ("routine","urgent","critical"):
                    raise ValueError("Choose a case priority")
                case={"id":uuid4().hex,"commission_id":identifier,"title":_text(body["title"],"case title",140),
                      "severity":severity,"status":"open","assignee":None,"revision":0,"events":[],
                      "opened_at_revision":w["revision"],"opened_at_block":(w["market"] or {}).get("blockNumber")}
            else:
                row=db.execute("SELECT state FROM operator_cases WHERE id=?",(body["case_id"],)).fetchone()
                if not row:
                    raise KeyError("Unknown operations case")
                case=json.loads(row[0])
                if type(body["revision"]) is not int or body["revision"]!=case["revision"]:
                    raise Conflict("Case revision changed. Reload before editing.")
                if (case["status"]=="resolved" and action!="reopen") or (action=="reopen" and case["status"]!="resolved"):
                    raise Conflict("This case action is unavailable at its current stage")
                if action=="acknowledge" and case["status"]!="open":
                    raise Conflict("Case has already been acknowledged")
                if action=="assign":
                    case["assignee"]=_text(body["assignee"],"assignee",80)
                if action in ("acknowledge","resolve","reopen"):
                    case["status"]={"acknowledge":"acknowledged","resolve":"resolved","reopen":"open"}[action]
            case["revision"]+=1
            case["updated_at"]=_now()
            event={"at":case["updated_at"],"actor":actor,"action":action,"note":note,
                   "revision":case["revision"],"status":case["status"],"assignee":case["assignee"]}
            case["events"].append(event)
            response=canonical(case)
            db.execute("""INSERT INTO operator_cases VALUES(?,?,?)
                          ON CONFLICT(id) DO UPDATE SET state=excluded.state""",(case["id"],case["commission_id"],response))
            db.execute("INSERT INTO operator_case_commands VALUES(?,?,?)",(token,digest,response))
            return case
