"""Join a frozen Atlas inventory to Sourcify's published Parquet export."""
import argparse
import json
import xml.etree.ElementTree as xml
from pathlib import Path
from urllib.request import urlopen

import duckdb


EXPORT = "https://export.sourcify.dev/"
DOCS = "https://docs.sourcify.dev/docs/repository/download-dataset/"
NS = {"s3": "http://doc.s3.amazonaws.com/2006-03-01"}


def remote_files(table):
    with urlopen(f"{EXPORT}?prefix=v2/{table}/", timeout=20) as response:
        root = xml.fromstring(response.read())
    if root.findtext("s3:IsTruncated", namespaces=NS) == "true":
        raise RuntimeError("Sourcify manifest exceeded one page")
    return [EXPORT + entry.text for entry in root.findall("s3:Contents/s3:Key", NS)
            if entry.text.endswith(".parquet")]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory", type=Path)
    parser.add_argument("database", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    inventory = json.loads(args.inventory.read_text(encoding="utf-8"))
    connection = duckdb.connect(str(args.database))
    connection.execute("INSTALL httpfs")
    connection.execute("LOAD httpfs")
    connection.execute("SET threads=16")
    connection.execute("SET enable_progress_bar=false")
    wanted = [f'{row["chainId"]}:{row["address"].lower()}' for row in inventory["hooks"]]
    cached = connection.execute("SELECT count(*) FROM duckdb_tables() WHERE table_name = 'inventory'").fetchone()[0]
    if cached:
        stored = connection.execute("SELECT chain_id || ':0x' || lower(hex(address)) FROM inventory").fetchall()
        if sorted(key for (key,) in stored) != sorted(wanted):
            raise RuntimeError("Use a new DuckDB cache for a different frozen inventory")
    else:
        connection.execute("CREATE TABLE inventory (chain_id BIGINT, address BLOB)")
        connection.execute("BEGIN")
        connection.executemany("INSERT INTO inventory VALUES (?, ?)", [
            (row["chainId"], bytes.fromhex(row["address"][2:])) for row in inventory["hooks"]
        ])
        connection.execute("COMMIT")
    deployments = remote_files("contract_deployments")
    verified = remote_files("verified_contracts")
    compiled = remote_files("compiled_contracts")
    if not (deployments and verified and compiled):
        raise RuntimeError("Sourcify export manifest omitted required tables")
    print(f"Joining {len(deployments)} Sourcify deployment partitions", flush=True)
    if not connection.execute("SELECT count(*) FROM duckdb_tables() WHERE table_name = 'matching_deployments'").fetchone()[0]:
        connection.execute("""
            CREATE TABLE matching_deployments AS
            SELECT d.id, d.chain_id, d.address, d.block_number, d.transaction_hash, d.deployer
            FROM read_parquet(?) d JOIN inventory USING (chain_id, address)
        """, [deployments])
    print(connection.execute("SELECT count(*) FROM matching_deployments").fetchone(), flush=True)
    if not connection.execute("SELECT count(*) FROM duckdb_tables() WHERE table_name = 'matching_verifications'").fetchone()[0]:
        connection.execute("""
            CREATE TABLE matching_verifications AS
            SELECT v.deployment_id, v.compilation_id, v.id, v.created_at, v.runtime_metadata_match
            FROM read_parquet(?) v JOIN matching_deployments d ON d.id=v.deployment_id
            WHERE v.runtime_match
            QUALIFY row_number() OVER (PARTITION BY v.deployment_id ORDER BY v.runtime_metadata_match DESC NULLS LAST, v.created_at DESC) = 1
        """, [verified])
    print(connection.execute("SELECT count(*) FROM matching_verifications").fetchone(), flush=True)
    shortlist = connection.execute("""
        SELECT d.chain_id, lower(hex(d.address)), v.compilation_id, v.id, v.runtime_metadata_match
        FROM matching_deployments d JOIN matching_verifications v ON d.id=v.deployment_id
        QUALIFY row_number() OVER (PARTITION BY d.chain_id, d.address ORDER BY d.block_number DESC NULLS LAST) = 1
    """).fetchall()
    compilations = {f"{chain}:0x{address}": {"compilationId": compilation, "verificationId": check, "exact": exact}
                    for chain, address, compilation, check, exact in shortlist}
    args.output.with_name("research-compilations.json").write_text(json.dumps(compilations) + "\n", encoding="utf-8")
    print(f"Identified {len(compilations)} verified source compilations", flush=True)
    records = connection.execute("""
        SELECT d.chain_id, lower(hex(d.address)), d.block_number,
          lower(hex(d.transaction_hash)), lower(hex(d.deployer)), v.created_at, v.runtime_metadata_match,
          c.name, c.fully_qualified_name, c.version, v.compilation_id, v.id,
          json_extract(c.compiler_settings, '$.remappings')
        FROM matching_deployments d JOIN matching_verifications v ON d.id=v.deployment_id
        JOIN read_parquet(?) c ON c.id=v.compilation_id
        QUALIFY row_number() OVER (PARTITION BY d.chain_id, d.address ORDER BY d.block_number DESC NULLS LAST) = 1
    """, [compiled]).fetchall()
    matches = {}
    for chain, addr, block, tx, deployer, verified_at, exact, name, qualified, compiler, compilation_id, check_id, remappings in records:
        matches[f"{chain}:0x{addr}"] = {
            "status": "exact-runtime-match" if exact else "runtime-match",
            "url": f"https://sourcify.dev/#/lookup/0x{addr}/{chain}",
            "datasetUrl": DOCS, "contractName": name, "qualifiedName": qualified, "compiler": compiler,
            "compilationId": compilation_id, "verificationId": check_id,
            "reportedAt": verified_at.isoformat() + "Z", "remappings": json.loads(remappings) if remappings else [],
            "deployment": {"blockNumber": block, "transactionHash": "0x" + tx if tx else None,
                           "deployer": "0x" + deployer if deployer else None}
        }
    result = {"inventoryCapturedAt": inventory["capturedAt"], "source": DOCS,
              "manifests": {"deployments": deployments, "verified": verified, "compiled": compiled},
              "positiveMatches": matches}
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(f"Retained {len(matches)} runtime-source matches.", flush=True)


if __name__ == "__main__":
    main()


