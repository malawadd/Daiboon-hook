"""Verify an exported Open Market Operators dossier with Python's standard library.

Run python verify.py after extraction, or python verify.py market-handoff.zip.
"""
import hashlib
import json
from pathlib import Path
import sys
from zipfile import ZipFile

NAMES={"START.html","market.json","terms.json","receipts.json","fills.json","finance.json","verify.py"}
TRANSFER="0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
CLAIM="0x4ec90e965519d92681267467f775ada5bd214aa92c0dc93d90a5e880ce9ed026"
SWAP="0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f"


def require(check, message):
    if not check:
        raise ValueError(message)


def address(topic):
    return "0x"+topic[-40:].lower()


def digest(obj):
    canonical=json.dumps(obj,sort_keys=True,separators=(",",":"),ensure_ascii=False,allow_nan=False)
    return hashlib.sha256(canonical.encode()).hexdigest()


def check_files(content):
    require(set(content)==NAMES|{"manifest.json"},"Missing or unexpected dossier files")
    manifest=json.loads(content["manifest.json"])
    require(manifest["schema"]=="omo.market-handoff.v1" and set(manifest["files"])==NAMES,"Invalid file manifest")
    for name,expected in manifest["files"].items():
        require(hashlib.sha256(content[name]).hexdigest()==expected,"File checksum differs for "+name)
    data={name:json.loads(content[name+".json"]) for name in ("market","terms","receipts","fills","finance")}
    market, terms, receipts, fills, finance=(data[k] for k in ("market","terms","receipts","fills","finance"))
    require(all(x["request_id"]==manifest["request_id"] and x["revision"]==manifest["revision"]
                for x in (market,terms,receipts,fills)), "Dossier joins different commissions or revisions")
    require(finance["request_id"]==market["request_id"] and finance["period"]["last_revision"]==market["revision"]
            and finance["period"]["first_revision"]==1 and finance["period"]["final_at_export"],
            "Finance period or market differs")
    require(finance["sha256"]==digest({k:v for k,v in finance.items() if k!="sha256"}),"Finance digest differs")
    require(finance["network"]==market["network"] and finance["pool_id"]==market["pool_id"]
            and finance["closing"]["block_hash"]==market["block_hash"],"Finance and market observations differ")
    contracts=market["contracts"]
    require(all(contracts[k].lower()==v.lower() for k,v in finance["contracts"].items()),"Financial contract addresses differ")
    require(terms["selected_offer"]["id"]==terms["selection"]["offer_id"],"Selected offer identity differs")
    rows=receipts["transactions"]
    by_hash={r["transactionHash"]:r for r in rows}
    require(len(rows)==len(by_hash) and bool(rows),"Missing or duplicate settled receipts")
    for r in rows:
        require(r["status"] in (0,1) and 1<=r["revision"]<=market["revision"] and 0<=r["blockNumber"]<=market["block"],
                "Receipt lies outside the captured market")
        indexes=[l["index"] for l in r["logs"]]
        require(len(indexes)==len(set(indexes)),"Duplicate event index in one transaction")

    require(fills["settlements"]==finance["customer_settlements"],"Customer and finance records differ")
    declared=[f["tx_hash"] for f in fills["settlements"]]
    captured={r["transactionHash"] for r in rows if r["status"]==1 and r["action"]=="trade"
              and any(l["address"].lower()==contracts["manager"].lower() and len(l["topics"])==3
                      and l["topics"][0].lower()==SWAP and l["topics"][1].lower()==market["pool_id"].lower()
                      for l in r["logs"])}
    require(len(declared)==len(set(declared)) and set(declared)==captured,"Missing or duplicated customer fill")
    for f in fills["settlements"]:
        r=by_hash[f["tx_hash"]]
        require(r["status"]==1 and r["blockHash"]==f["block_hash"] and r["blockNumber"]==f["block"]
                and r["revision"]==f["revision"] and r["signer"].lower()==f["wallet"].lower()
                and f["recipient"].lower()==f["wallet"].lower(),"Customer receipt identity differs")
        require(f["pool_id"].lower()==market["pool_id"].lower() and f["router"].lower()==contracts["router"].lower()
                and f["manager"].lower()==contracts["manager"].lower()
                and {f["input_unit"],f["output_unit"]}=={"asset","quote"}
                and f["input_token"].lower()==contracts[f["input_unit"]].lower()
                and f["output_token"].lower()==contracts[f["output_unit"]].lower(),"Wrong pool, router or token for customer")
        events={l["index"]:l for l in r["logs"]}
        swap=events[f["swap_log_index"]]
        require(swap["address"].lower()==f["manager"].lower() and len(swap["topics"])==3
                and swap["topics"][0].lower()==SWAP and swap["topics"][1].lower()==f["pool_id"].lower()
                and address(swap["topics"][2])==f["router"].lower(),"Customer pool swap log missing")
        def transferred(token,owner,party):
            amount=0
            for log in r["logs"]:
                topics=log["topics"]
                if log["address"].lower()==token.lower() and len(topics)==3 and topics[0].lower()==TRANSFER:
                    amount+=int(log["data"],16)*(int(address(topics[party])==owner.lower())-int(address(topics[3-party])==owner.lower()))
            return amount
        debit=transferred(f["input_token"],f["wallet"],1)
        credit=transferred(f["output_token"],f["recipient"],2)
        require(debit==int(f["input_debited_raw"]) and credit==int(f["output_credited_raw"])
                and debit>0 and credit>0 and credit>=int(f["minimum_out_raw"]),"Customer token movements differ")

    payments={}
    seen=set()
    for e in finance["entries"]:
        r=by_hash[e["tx_hash"]]
        require(r["status"]==1 and e["block_hash"]==r["blockHash"] and e["revision"]==r["revision"],
                "Financial entry receipt differs")
        if e["kind"]!="provider_payment":
            continue
        logs={l["index"]:l for l in r["logs"]}
        transfer,claim=logs[e["log_index"]],logs[e["claim_log_index"]]
        pair=(e["tx_hash"],transfer["index"])
        claim_key=(e["tx_hash"],claim["index"])
        require(pair not in seen and claim_key not in seen,"Duplicate provider payment")
        seen.update([pair,claim_key])
        require(transfer["address"].lower()==contracts["quote"].lower() and len(transfer["topics"])==3
                and transfer["topics"][0].lower()==TRANSFER and address(transfer["topics"][1])==contracts["escrow"].lower()
                and address(transfer["topics"][2])==e["to"].lower() and int(transfer["data"],16)==int(e["amount_raw"]),
                "Missing escrow-to-provider token transfer")
        require(claim["address"].lower()==contracts["escrow"].lower() and len(claim["topics"])==3
                and claim["topics"][0].lower()==CLAIM and int(claim["topics"][1],16)==int(e["agreement_id"])
                and address(claim["topics"][2])==e["to"].lower() and int(claim["data"],16)==int(e["amount_raw"]),
                "Earned payment and escrow claim differ")
        key=(str(e["agreement_id"]),e["to"].lower())
        payments[key]=payments.get(key,0)+int(e["amount_raw"])
    agreements=finance["agreements"]
    for a in agreements:
        key=(str(a["id"]),a["provider"].lower())
        require(payments.pop(key,0)==int(a["paid"])==int(a["matched_payments_raw"]),
                "Agreement payout differs from matched receipts")
    require(not payments and sum(int(a["paid"]) for a in agreements)==int(finance["payee_totals"]["paid_raw"]),
            "Unattributed provider payment")
    return {"commission":market["request_id"],"revision":market["revision"],"receipts":len(rows),
            "customer_fills":len(fills["settlements"]),"provider_payments":len(seen)//2,
            "paid_quote_raw":finance["payee_totals"]["paid_raw"]}


def verify(path):
    if path.is_dir():
        return check_files({name:(path/name).read_bytes() for name in NAMES|{"manifest.json"}})
    with ZipFile(path) as z:
        require(set(z.namelist())==NAMES|{"manifest.json"} and len(z.namelist())==len(NAMES)+1,"Unexpected ZIP entries")
        return check_files({name:z.read(name) for name in z.namelist()})


if __name__=="__main__":
    try:
        print(json.dumps(verify(Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).resolve().parent),indent=2))
    except (ValueError,KeyError,TypeError,OSError) as exc:
        sys.exit("Dossier verification failed: "+str(exc))
