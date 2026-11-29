"""Download two complete private-market dossiers and verify their receipts offline."""
import argparse
from contextlib import closing
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from unittest.mock import patch
from urllib.request import urlopen
from uuid import uuid4
from zipfile import ZipFile

from check_platform_entry import run
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from handoff_verify import NAMES, check_files, digest
from mandates import Conflict
from market_handoff import build_handoff
from server import Desk


def reject(fn,kind=ValueError):
    try:fn()
    except kind:return
    raise AssertionError("An unsupported dossier was accepted")


def check(folder,copy_seed):
    if copy_seed:
        shutil.copytree(copy_seed,folder,dirs_exist_ok=True)
        for name in ("supplier-port.txt","trader-port.txt"):
            (folder/name).unlink(missing_ok=True)
    captures={}
    with run(folder) as url:
        base=url.rsplit("/",1)[0]
        with urlopen(base+"/api/commission-portfolio") as r:
            markets=json.load(r)["commissions"]
        for market in markets:
            with urlopen(base+"/api/market-handoff?id="+market["id"]) as response:
                assert response.getheader("Content-Type")=="application/zip" and market["id"] in response.getheader("Content-Disposition")
                raw=response.read()
            with ZipFile(BytesIO(raw)) as z:
                assert set(z.namelist())==NAMES|{"manifest.json"}
                files={n:z.read(n) for n in z.namelist()}
                dest=folder/("extract-"+market["id"]);z.extractall(dest)
            p=subprocess.run([sys.executable,"-I","verify.py"],cwd=dest,capture_output=True,text=True,check=True)
            result=json.loads(p.stdout);assert result["commission"]==market["id"] and result["customer_fills"]>=1
            assert not any(b'"raw_transaction"' in v or b'"pending_token"' in v or b'"requestId"' in v
                           or b'"challenge_id"' in v or b'"order_id"' in v for v in files.values())
            if market["status"]=="closed":
                assert result["provider_payments"]>=1
                broken=dict(files);broken["market.json"]+=b" "
                reject(lambda:check_files(broken))
                # Recompute digests after altering the reported credit. The raw token logs must still contradict it.
                altered=dict(files);finance=json.loads(files["finance.json"]);fills=json.loads(files["fills.json"])
                wrong=str(int(fills["settlements"][0]["output_credited_raw"])+1)
                fills["settlements"][0]["output_credited_raw"]=wrong
                finance["customer_settlements"][0]["output_credited_raw"]=wrong
                finance["sha256"]=digest({k:v for k,v in finance.items() if k!="sha256"})
                altered.update({"finance.json":json.dumps(finance).encode(),"fills.json":json.dumps(fills).encode()})
                manifest=json.loads(files["manifest.json"])
                manifest["files"]={n:sha256(altered[n]).hexdigest() for n in NAMES}
                altered["manifest.json"]=json.dumps(manifest).encode()
                reject(lambda:check_files(altered))
                false_pay=dict(files);f=json.loads(files["finance.json"])
                payment=next(e for e in f["entries"] if e["kind"]=="provider_payment")
                payment["to"]="0x"+"12"*20
                f["sha256"]=digest({k:v for k,v in f.items() if k!="sha256"})
                false_pay["finance.json"]=json.dumps(f).encode()
                manifest=json.loads(files["manifest.json"])
                manifest["files"]={n:sha256(false_pay[n]).hexdigest() for n in NAMES}
                false_pay["manifest.json"]=json.dumps(manifest).encode()
                reject(lambda:check_files(false_pay))
            captures[market["status"]]=result
    desk=Desk(folder/"desk.sqlite3");ident=captures["closed"]["commission"];service=desk.commission_service()
    marker="private-incident-only-"+uuid4().hex
    desk.product("operations").change(dict(token=uuid4().hex,action="create",actor="Internal desk operator",note=marker,
                                          title="Unreleased case "+marker,commission_id=ident,severity="routine"))
    with closing(sqlite3.connect(desk._commission_db)) as db,db:
        w=json.loads(db.execute("SELECT state FROM commissions WHERE id=?",(ident,)).fetchone()[0])
        next(o for o in w["offers"] if o["id"]!=w["selection"]["offer_id"])["policy"]=marker
        db.execute("UPDATE commissions SET state=? WHERE id=?",(json.dumps(w),ident))
        command_tokens=[v[0] for v in db.execute("SELECT token FROM commission_commands WHERE commission_id=?",(ident,))]
    secret_free=build_handoff(desk,ident)
    with ZipFile(BytesIO(secret_free)) as z:
        contents=b"\n".join(z.read(n) for n in z.namelist())
        assert marker.encode() not in contents
        for token in command_tokens:
            assert token.encode() not in contents
    current=service.get(ident)
    with patch.object(service,"get",side_effect=[current,dict(current,revision=current["revision"]+1)]):
        reject(lambda:build_handoff(desk,ident),Conflict)
    with patch.object(service,"get",return_value=dict(current,pending_token="pending")):
        reject(lambda:build_handoff(desk,ident),Conflict)
    with patch.object(service,"get",return_value=dict(current,market=None)):
        reject(lambda:build_handoff(desk,ident))
    return {"scope":"Owner export from saved private-chain commissioning journals; independent offline verification of package contents.",
            "markets":captures,"corrupted_file_rejected":True,"rehashed_wrong_customer_credit_rejected":True,"rehashed_wrong_provider_payee_rejected":True,
            "unselected_bid_and_private_case_redacted":True,"command_tokens_excluded":True,
            "revision_change_and_pending_command_refused":True,"pre_funding_export_refused":True}


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--copy-seed",type=Path)
    parser.add_argument("--out",type=Path)
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="omo-handoff-") as f:
        report=check(Path(f),args.copy_seed)
    text=json.dumps(report,indent=2)
    if args.out:args.out.write_text(text+"\n")
    print(text)
