"""Build an owner-selected market dossier from a single committed commission revision."""
from hashlib import sha256
from html import escape
from io import BytesIO
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from handoff_verify import check_files
from mandates import Conflict, canonical

HERE=Path(__file__).resolve().parent


def selected(values, keys):
    return {k:values[k] for k in keys.split() if k in values}


def encoded(obj):
    return (json.dumps(obj,indent=2,ensure_ascii=False,allow_nan=False)+"\n").encode()


def units(raw):
    value=int(raw)
    return f"{value//1_000_000:,}.{value%1_000_000:06d}"


def reader(m,t,fin,receipts):
    def h(x):return escape(str(x))
    def fields(items):
        return "<dl>"+"".join("<div><dt>"+h(k)+"</dt><dd>"+h(v)+"</dd></div>" for k,v in items)+"</dl>"
    r,o=t["request"],t["selected_offer"]
    sums=fin["payee_totals"]
    payments="".join("<tr>"+"".join("<td>"+h(v)+"</td>" for v in (a["id"],a["provider"],units(a["earned"]),units(a["paid"]),units(a["claimable"])))+"</tr>" for a in fin["agreements"])
    fills="".join("<tr>"+"".join("<td>"+h(v)+"</td>" for v in (f["revision"],units(f["input_debited_raw"])+" "+f["input_unit"],units(f["output_credited_raw"])+" "+f["output_unit"],f["tx_hash"]))+"</tr>" for f in fin["customer_settlements"])
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{h(r["title"])} · Market handoff</title><style>
*{{box-sizing:border-box}}body{{max-width:1000px;margin:auto;padding:42px 20px 70px;background:#f5f5ec;color:#173c30;font:16px/1.55 system-ui,sans-serif}}h1,h2{{font:normal 2rem/1.1 Georgia,serif}}h1{{font-size:clamp(2.6rem,6vw,4.5rem);margin:.3em 0}}section{{border-top:1px solid #afbfac;margin-top:32px}}table{{width:100%;border-collapse:collapse}}.scroll{{overflow:auto}}th,td{{padding:8px;text-align:left;border-bottom:1px solid #c1cab8;font-size:.88rem}}td{{overflow-wrap:anywhere}}dl div{{display:grid;grid-template-columns:minmax(120px,.5fr) 1fr;border-bottom:1px solid #c1cab8;padding:5px}}dd{{margin:0;overflow-wrap:anywhere}}a{{color:#24573f}}code{{overflow-wrap:anywhere}}.source{{color:#536a57}}</style></head><body><p>Open Market Operators · Private-chain market handoff</p><h1>{h(r["title"])}</h1><p>{h(r["objective"])}</p><p class="source">Funded market at revision {m["revision"]}, recorded block {m["block"]}. All balances use synthetic tokens. This snapshot contains {len(receipts)} mined receipts and {len(fin['customer_settlements'])} customer fills.</p>
<section><h2>Mandate and authority</h2>{fields([("Commission",m['request_id']),("Capital owner",m.get('capital_owner_name') or m['issuer']),("Pool",m['pool_id']),("Market status",m['status']),("Selected offer",o['name']),("Policy",o['policy']),("Current operator address",m['operator']),("Issuer vault",m['contracts']['vault']),("Service escrow",m['contracts']['escrow']),("Original asset inventory",units(r['asset_inventory'])),("Original quote inventory",units(r['quote_inventory'])),("Net quote-outflow limit",units(r['flow_budget'])),("Service term",str(t['term']['term_seconds'])+' seconds'),("Exit right",r['exit_right'])])}
<p><a href="terms.json">Issuer terms and selected provider</a> · <a href="market.json">Pool and contract identities</a></p></section>
<section><h2>Supplier payments</h2><p>{units(sums['earned_raw'])} dUSD earned, {units(sums['paid_raw'])} paid and {units(sums['due_raw'])} due at the recorded block.</p><div class="scroll"><table><thead><tr><th>Agreement</th><th>Payee</th><th>Earned</th><th>Paid</th><th>Due</th></tr></thead><tbody>{payments}</tbody></table></div><p><a href="finance.json">Full financial statement and decoded movements</a></p></section>
<section><h2>Customer settlements</h2>{('<div class="scroll"><table><thead><tr><th>Revision</th><th>Customer debit</th><th>Customer credit</th><th>Transaction</th></tr></thead><tbody>'+fills+'</tbody></table></div>') if fills else '<p>No customer fill was recorded through this revision.</p>'}<p><a href="fills.json">Settled fills</a> · <a href="receipts.json">Transaction receipts and event logs</a></p></section>
<section><h2>Verify this handoff</h2><p>Extract the ZIP, open a terminal in its directory and run <code>python verify.py</code>. The verifier uses Python 3 and works offline. It checks file digests, market and revision consistency, customer transfer amounts and supplier claim payments against the included receipt logs.</p><p>These files capture the issuer desk’s retained private-chain observations. File integrity and internal reconciliation do not authenticate the private chain, the exporting organization or a commercial purchase. Compare the archive with an independently retained copy when provenance matters.</p><p><a href="manifest.json">SHA-256 manifest</a> · <a href="verify.py">Verifier source</a></p></section></body></html>""".encode()


def build_handoff(desk, identifier):
    service=desk.commission_service()
    w=service.get(identifier)
    if not w.get("market"):
        raise ValueError("Fund the market before exporting its handoff.")
    if w.get("pending_token"):
        raise Conflict("A commission command is pending. Retry the handoff after it settles.")
    revision=w["revision"]
    audit=desk.product("activity").export(identifier)
    finance=desk.product("finance").statement(identifier)
    checked=service.get(identifier)
    if (checked["revision"]!=revision or checked.get("pending_token") or audit["market"]["revision"]!=revision
            or finance["period"]["last_revision"]!=revision or not finance["period"]["final_at_export"]):
        raise Conflict("The market changed while preparing the handoff. Download a fresh snapshot.")
    m=w["market"]
    base={"request_id":identifier,"revision":revision}
    owner=w.get("capital_owner") or {}
    market={**base,"capital_owner_name":owner.get("name") or finance.get("capital_owner_name"),"status":w["status"],"network":m["networkIdentity"],"chain_id":31337,
            "pool_id":m["poolId"],"pool_key":m["poolKey"],"block":m["blockNumber"],"block_hash":m["blockHash"],
            "issuer":m["roles"][m["issuerRole"]],"operator":m["vault"]["operator"],"standby":m["vault"]["fallback"],
            "contracts":{k:v["address"] for k,v in m["contracts"].items()}}
    selection=selected(w["selection"],"offer_id provider standby terms_sha256 commercial_wallet execution_mode execution_wallet")
    offer=next(o for o in w["offers"] if o["id"]==selection["offer_id"])
    public_offer=selected(offer,"id name author role policy authority strategy fee_claim max_deploy_bps daily_price total_price primary_price standby_price term_seconds sha256")
    if offer.get("parameters"):
        public_offer["parameters"]=selected(offer["parameters"],"lower upper fee deployBps")
    if offer.get("provider_identity"):
        public_offer["provider_identity"]=selected(offer["provider_identity"],"provider_wallet execution_mode execution_wallet signed_offer_sha256 signed_revision")
    terms={**base,"request":selected(w["request"],"title issuer issuer_wallet objective asset_inventory quote_inventory trade_size direction service_budget flow_budget term_seconds max_deploy_bps fee_rights exit_right reference"),
           "term":selected(w["term"],"term_seconds service_budget"),"selection":selection,"selected_offer":public_offer}
    events={e["tx_hash"]:e for e in audit["events"] if e["kind"]=="transaction"}
    transactions=[]
    for key,r in audit["receipts"].items():
        entry=selected(r,"transactionHash blockNumber blockHash gasUsed status role signer")
        entry.update(revision=events[key]["revision"],action=events[key]["action"],
                     logs=[selected(l,"address topics data index") for l in r["logs"]])
        transactions.append(entry)
    transactions.sort(key=lambda r:(r["blockNumber"],r["revision"],r["transactionHash"]))
    for f in finance["customer_settlements"]:
        f.pop("order_id",None)
    finance["sha256"]=sha256(canonical({k:v for k,v in finance.items() if k!="sha256"}).encode()).hexdigest()
    files={"market.json":encoded(market),"terms.json":encoded(terms),"receipts.json":encoded({**base,"transactions":transactions}),
           "fills.json":encoded({**base,"settlements":finance["customer_settlements"]}),"finance.json":encoded(finance),
           "verify.py":(HERE/"handoff_verify.py").read_bytes(),"START.html":reader(market,terms,finance,transactions)}
    files["manifest.json"]=encoded({**base,"schema":"omo.market-handoff.v1","files":{n:sha256(v).hexdigest() for n,v in files.items()}})
    check_files(files)
    data=BytesIO()
    with ZipFile(data,"w") as result:
        for name,value in files.items():
            item=ZipInfo(name,(2026,1,1,0,0,0))
            result.writestr(item,value,compress_type=ZIP_DEFLATED)
    return data.getvalue()
