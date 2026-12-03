"""Recover exact compiler import settings for an existing, frozen source export."""
import argparse
import json
from pathlib import Path

import duckdb
from source_library import save


def recover(root, output):
    export = json.loads((root / "research-source-export.json").read_bytes())
    bundles = json.loads((root / "research-root-index.json").read_bytes())["byCompilation"]
    matches = {row["compilationId"]: row for row in export["positiveMatches"].values()}
    db = duckdb.connect()
    db.execute("INSTALL httpfs")
    db.execute("LOAD httpfs")
    db.execute("SET threads=8")
    db.execute("CREATE TABLE wanted (id UUID)")
    db.executemany("INSERT INTO wanted VALUES (?)", [(compilation,) for compilation in matches])
    results = db.execute("""
        SELECT c.id::VARCHAR, c.fully_qualified_name, c.version, c.compiler_settings
        FROM wanted JOIN read_parquet(?) c ON c.id=wanted.id
    """, [export["manifests"]["compiled"]]).fetchall()
    links = {}
    for identity, qualified, compiler, settings in results:
        match = matches[identity]
        if qualified != match["qualifiedName"] or compiler != match["compiler"]:
            raise ValueError("Compilation identity or compiler changed for " + identity)
        config = json.loads(settings) if isinstance(settings, str) else settings
        files = {src["file"]: src["sha256"] for src in bundles.get(identity, {}).get("sources", [])}
        digest = files.get(qualified.rsplit(":", 1)[0])
        if digest:
            links[identity] = {"qualifiedName": qualified, "compiler": compiler, "verificationId": match["verificationId"],
                               "rootSourceSha256": digest, "remappings": (config or {}).get("remappings", [])}
    gaps = sorted(matches.keys() - links.keys())
    save(output, {"inventoryCapturedAt": export["inventoryCapturedAt"], "byCompilation": links, "gaps": gaps,
                  "source": export["source"]})
    print(f"Recovered exact compiler settings for {len(links)} compilations; {len(gaps)} gaps.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("output", type=Path)
    arguments = parser.parse_args()
    recover(arguments.root, arguments.output)
