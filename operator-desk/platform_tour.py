"""Create a resumable two-issuer walkthrough using the normal commissioning service."""
from pathlib import Path
import json


def build(service, progress_file):
    path = Path(progress_file)
    state = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"commands":{}, "completed":False}
    if state["completed"]:
        for identifier in state["markets"].values():
            service.get(identifier)
        return state["markets"]

    def save():
        tmp = path.with_suffix(".new")
        tmp.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
        tmp.replace(path)

    def submit(label, body):
        token = "private-tour-v12-" + label
        body["token"] = token
        original = state["commands"].get(token)
        if original is None:
            state["commands"][token] = body
            save()
        else:
            body = original
        if "action" in body:
            return service.act(body["id"], body)
        return service.create(body)

    def create(key, title, issuer):
        return submit(key + "-request",dict(title=title,issuer=issuer,objective="Serve a 1,000-unit customer order under the issuer’s outflow allowance.",
            asset_inventory="100000000000",quote_inventory="100000000000",flow_budget="20000000000",service_budget="1000000000",
            term_seconds=86400,trade_size="1000000000",direction="asset_to_quote",max_deploy_bps=9500,fee_rights="issuer",
            exit_right="issuer_recall",reference="Declared opening price of one synthetic quote unit per asset."))

    def act(key,w,action,role,**args):
        return submit(key,dict(id=w["id"],revision=w["revision"],action=action,role=role,**args))

    def open_market(key,w,offer,operator):
        issuer=w["request"]["issuer"]
        w=act(key+"-curate",w,"review","curator",offer_id=offer,decision="approve",rationale="The vault owns its fees. The provider requests only an affordable retainer and bounded management.")
        w=act(key+"-select",w,"select",issuer,offer_id=offer)
        w=act(key+"-fund",w,"provision",issuer)
        w=act(key+"-primary",w,"accept",operator)
        w=act(key+"-standby",w,"accept","fallback")
        w=act(key+"-launch",w,"launch",issuer)
        w=act(key+"-operate",w,"operate",operator)
        w=act(key+"-quote",w,"quote","trader")
        return act(key+"-fill",w,"trade","trader",minimum_out=w["last_quote"]["amountOut"])

    print("Commissioning the first issuer and settling its customer order…",flush=True)
    a=create("a","Issuer A · Provider continuity","issuer")
    a=act("a-invalid-proposal",a,"propose","operator3",offer_id="inventory",fee_claim="lp_fees")
    a=act("a-reject",a,"review","curator",offer_id="inventory",decision="reject",rationale="The provider cannot take the issuer’s LP fees.")
    a=open_market("a",a,"range","operator")
    print("Replacing the unavailable provider, renewing service, and paying earned claims…",flush=True)
    a=act("a-outage",a,"outage","issuer",rationale="Walkthrough incident: the primary provider has stopped responding.")
    a=act("a-replace",a,"replace","issuer")
    a=act("a-renew",a,"renew","issuer",term_seconds=172800,service_budget="1000000000")
    a=act("a-primary-renewal",a,"accept","operator")
    a=act("a-fallback-renewal",a,"accept","fallback")
    a=act("a-begin-renewal",a,"launch","issuer")
    a=act("a-end",a,"end","issuer")
    a=act("a-recover",a,"close","issuer")
    for agreement in a["service"]["agreements"]:
        if int(agreement["claimable"])>0:
            a=act("a-pay-"+str(agreement["id"]),a,"claim",agreement["role"],agreement_id=str(agreement["id"]))
    print("Commissioning the second issuer with an imported offer and replaying competing policies…",flush=True)
    b=create("b","Issuer B · Imported operating policy","issuer2")
    custom={"id":"custom_tour","name":"Fixed-band provider","author":"Demonstration provider client",
            "policy":"Use 72% of deployable capital within the submitted bounds.","daily_price":"25000000",
            "max_deploy_bps":9000,"fee_claim":"retainer","parameters":{"lower":-2400,"upper":2400,"fee":3000,"deployBps":7200}}
    b=act("b-import",b,"import_offer","operator3",offer=custom)
    b=open_market("b",b,"custom_tour","operator3")
    b=act("b-compare",b,"compare","issuer2",offer_id="custom_tour")
    state.update(completed=True,markets={"closed_issuer":a["id"],"active_issuer":b["id"]})
    save()
    return state["markets"]
