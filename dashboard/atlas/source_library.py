"""Recover matched compilations' source files from Sourcify's public bulk export.

Input files are data. Source names are labels and never become local paths.
Each completed partition, original source and callback excerpt is resumable.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from hashlib import sha256
import json
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from urllib.parse import urlencode
from urllib.request import urlopen
import xml.etree.ElementTree as ET

import duckdb


ORIGIN = "https://export.sourcify.dev/"
BUCKET = {"s": "http://doc.s3.amazonaws.com/2006-03-01"}
TOKEN = re.compile(r"""//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'""", re.S)
CALLBACK = re.compile(r'\bfunction\s+(_?(?:before|after)(?:Swap|Initialize|AddLiquidity|RemoveLiquidity|Donate))\s*\(')


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(data if isinstance(data, bytes) else json.dumps(data, separators=(",", ":")).encode())
        name = temp.name
    Path(name).replace(path)


def partitions(table):
    query = {"list-type": "2", "prefix": f"v2/{table}/"}
    urls = []
    while True:
        with urlopen(ORIGIN + "?" + urlencode(query), timeout=30) as response:
            root = ET.parse(response)
        urls.extend(ORIGIN + node.text for node in root.findall("s:Contents/s:Key", BUCKET)
                    if node.text.endswith(".parquet"))
        if root.findtext("s:IsTruncated", namespaces=BUCKET) != "true":
            return urls
        query["continuation-token"] = root.findtext("s:NextContinuationToken", namespaces=BUCKET)


def callback_spans(content):
    # Preserve original offsets while ignoring syntax inside comments and strings.
    masked = TOKEN.sub(lambda m: re.sub(r"[^\n]", " ", m.group()), content)
    spans = []
    for match in CALLBACK.finditer(masked):
        term = re.search(r"[;{]", masked[match.end():])
        if not term or term.group() == ";":
            continue
        opening = match.end() + term.start()
        depth = 1
        for close in re.finditer("[{}]", masked[opening + 1:]):
            depth += 1 if close.group() == "{" else -1
            if depth == 0:
                start = content.count("\n", 0, match.start()) + 1
                end = content.count("\n", 0, opening + close.end() + 1) + 1
                spans.append({"function": match.group(1), "start": start, "end": end})
                break
    return spans


def acquire(atlas, parallel, library_root=None):
    cohort_file = atlas / "research-compilations.json"
    raw = json.loads(cohort_file.read_text(encoding="utf-8-sig"))
    members = raw.get("positiveMatches", raw.get("deployments", raw))
    members = {key: row for key, row in members.items() if isinstance(row, dict) and row.get("compilationId")}
    if not members:
        raise ValueError("No matched compilation IDs in input")
    comp_ids = sorted({row["compilationId"] for row in members.values()})
    library = library_root or atlas / "source-library"
    revision = sha256(json.dumps(comp_ids).encode()).hexdigest()
    work = library / revision
    manifest_file = work / "partitions.json"
    if not manifest_file.exists():
        save(manifest_file, {table: partitions(table) for table in ["compiled_contracts_sources", "sources"]})
    manifest = json.loads(manifest_file.read_text())

    def con(keys, blob=False):
        db = duckdb.connect()
        db.execute("LOAD httpfs")
        db.execute("SET threads=2")
        db.execute("SET memory_limit='450MB'")
        db.execute("SET enable_progress_bar=false")
        db.execute("CREATE TEMP TABLE wanted AS SELECT unnest(?) AS id", [keys])
        if blob:
            db.execute("CREATE TEMP TABLE hashes AS SELECT unhex(id) AS hash FROM wanted")
        return db

    def batch(phase, urls, query):
        errors = {}
        def run(url):
            name = url.rsplit("/", 1)[-1].replace(".parquet", ".json")
            cached = work / phase / name
            if not cached.exists():
                save(cached, query(url))
            return json.loads(cached.read_text(encoding="utf-8"))
        with ThreadPoolExecutor(max_workers=parallel) as pool:
            tasks = {pool.submit(run, url): url for url in urls}
            for task in as_completed(tasks):
                try:
                    yield task.result()
                except Exception as exc:
                    errors[tasks[task]] = str(exc)[:300]
        save(work / (phase + "-gaps.json"), errors)

    def paths_at(url):
        with con(comp_ids) as db:
            return db.execute("""SELECT compilation_id, path, lower(hex(source_hash)) FROM read_parquet(?)
                                SEMI JOIN wanted ON compilation_id=wanted.id""", [url]).fetchall()

    mapped = {}
    for rows in batch("paths", manifest["compiled_contracts_sources"], paths_at):
        for comp, path, digest in rows:
            mapped.setdefault(comp, {})[path] = digest
    hashes = sorted({digest for files in mapped.values() for digest in files.values()})
    if not hashes:
        raise RuntimeError("Source path lookup returned no matched files; see paths-gaps.json")
    print(f"Mapped {len(mapped)} compilations to {len(hashes)} distinct source files.", flush=True)

    def contents_at(url):
        with con(hashes, blob=True) as db:
            has_matches = db.execute("SELECT count(*) FROM read_parquet(?) SEMI JOIN hashes ON source_hash=hash", [url]).fetchone()[0]
            if not has_matches:
                return []
            rows = db.execute("""SELECT lower(hex(source_hash)), content FROM read_parquet(?)
                                SEMI JOIN hashes ON source_hash=hash""", [url]).fetchall()
        found = []
        for digest, content in rows:
            data = content.encode("utf-8")
            if sha256(data).hexdigest() != digest:
                raise ValueError("Source bytes disagree with published SHA-256")
            path = library / "blobs" / digest[:2] / (digest + ".txt")
            if not path.exists():
                save(path, data)
            spans = callback_spans(content)
            entry = {"sha256": digest, "bytes": len(data), "callbacks": spans}
            save(library / "metadata" / (digest + ".json"), entry)
            found.append(digest)
        return found

    def materialize():
        by_comp = {}
        loaded = {}
        for comp, files in mapped.items():
            refs, excerpts = [], []
            for label, digest in sorted(files.items()):
                meta = library / "metadata" / (digest + ".json")
                if digest not in loaded:
                    loaded[digest] = json.loads(meta.read_text()) if meta.is_file() else None
                item = loaded[digest]
                if not item:
                    continue
                refs.append({"file": label, "sha256": digest, "bytes": item["bytes"]})
                for cb in item["callbacks"]:
                    excerpts.append({**cb, "file": label, "sha256": digest})
            if not refs:
                continue
            excerpts.sort(key=lambda item: (any(p in item["file"].lower() for p in ("basehook", "node_modules", "lib/v4-", "@uniswap")), item["file"], item["start"]))
            by_comp[comp] = {"sources": refs, "callbacks": excerpts, "expectedFiles": len(files)}
        by_deployment = {key: row["compilationId"] for key, row in members.items() if row["compilationId"] in by_comp}
        value = {"revision": revision, "byDeployment": by_deployment, "byCompilation": by_comp,
                 "matchedDeployments": len(members), "indexedDeployments": len(by_deployment)}
        save(atlas / "research-code-index.json", value)
        print(f"{len(by_deployment)}/{len(members)} deployment source packets readable.", flush=True)

    for n, _ in enumerate(batch("content", manifest["sources"], contents_at)):
        if n % 40 == 0:
            materialize()
    materialize()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--parallel", type=int, default=4)
    parser.add_argument("--library-root", type=Path)
    args = parser.parse_args()
    acquire(args.directory, max(1, min(args.parallel, 12)), args.library_root)
