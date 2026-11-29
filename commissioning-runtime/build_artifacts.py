"""Package ABI and creation bytecode from the project's original pinned Foundry build."""
import argparse
import hashlib
import json
from pathlib import Path

HERE=Path(__file__).resolve().parent
NAMES=("PoolManager","OperatorRegistry","DemoERC20","HookFactory","MandateHook","DemoSwapRouter","MarketLens","MarketDirectory","LaunchAsset","IssuerVault","ServiceEscrow")
def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()
def main(compiled):
    source=HERE.parent/"contracts"
    # A rebuilt checkout must have the same source and lockfile as the release.
    paths=sorted((source/"src").rglob("*.sol"))+[source/"package-lock.json",source/"foundry.toml"]
    source_hashes={p.relative_to(source).as_posix():sha(p) for p in paths}
    if any(sha(compiled/k)!=value for k,value in source_hashes.items()):
        raise ValueError("Compiled sources differ from the source release")
    folder=HERE/"artifacts";folder.mkdir(exist_ok=True)
    manifest={}
    for name in NAMES:
        original=json.loads((compiled/"out"/(name+".sol")/(name+".json")).read_bytes())
        path=folder/(name+".json")
        path.write_text(json.dumps({"abi":original["abi"],"bytecode":{"object":original["bytecode"]["object"]}},separators=(",",":"))+"\n")
        manifest[name]=sha(path)
    (folder/"manifest.json").write_text(json.dumps({"compiler":"Solidity 0.8.26 via IR, Cancun, optimizer 200","foundry":"1.7.1","v4_core":"1.0.2","artifacts":manifest,"sources":source_hashes},indent=2)+"\n")
if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("compiled",type=Path)
    main(parser.parse_args().compiled)
