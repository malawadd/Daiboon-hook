"""Prioritize a frozen deployment's primary Solidity contract in the public source backfill."""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from hashlib import sha256
import json
from pathlib import Path
from threading import Lock
from time import monotonic, sleep
from urllib.request import urlopen
from urllib.error import HTTPError

from source_library import save


def recover(atlas, library, workers):
    source_export = atlas / "research-source-export.json"
    if not source_export.exists():
        source_export = atlas / "source-export.json"
    matches = json.loads(source_export.read_text())["positiveMatches"]
    revision = sha256(json.dumps(sorted({m["compilationId"] for m in matches.values()})).encode()).hexdigest()
    paths = defaultdict(dict)
    for part in (library / revision / "paths").glob("*.json"):
        for compilation, file, digest in json.loads(part.read_text()):
            paths[compilation][file] = digest
    if not paths:
        raise RuntimeError("Run source_library.py to collect verified compilation path digests first.")
    groups = defaultdict(list)
    for key, row in matches.items():
        groups[row["compilationId"]].append((key, row))
    results, gaps = {}, {}
    index_file = atlas / "research-root-index.json"
    if index_file.is_file():
        previous = json.loads(index_file.read_bytes())
        if previous.get("revision") == revision:
            results.update(previous.get("byCompilation", {}))
            gaps.update(previous.get("gaps", {}))
    request_lock = Lock()
    next_request = 0.0
    def reserve_request(delay=0):
        nonlocal next_request
        with request_lock:
            now = monotonic()
            start = max(now + delay, next_request)
            next_request = start + 0.75
        sleep(max(0, start - monotonic()))

    def retrieve(comp):
        identity, match = groups[comp][0]
        filename = match["qualifiedName"].rsplit(":", 1)[0]
        expected = paths[comp].get(filename)
        if not expected:
            raise ValueError("Primary file absent from verified compilation path map")
        # Cache membership is revalidated against the compilation's path map.
        saved = library / "roots" / revision / (comp + ".json")
        if saved.exists():
            prior = json.loads(saved.read_text())
            if all(paths[comp].get(f["file"]) == f["sha256"] and (library / "blobs" / f["sha256"][:2] / (f["sha256"] + ".txt")).is_file() for f in prior["sources"]):
                return prior
        chain, addr = identity.split(":")
        url = f"https://sourcify.dev/server/v2/contract/{chain}/{addr}?fields=sources,compilation.fullyQualifiedName"
        for attempt in range(3):
            try:
                reserve_request()
                with urlopen(url, timeout=17) as response:
                    body = json.load(response)
                break
            except HTTPError as exc:
                if exc.code not in (429, 502, 503) or attempt == 2:
                    raise
                reserve_request(max(2 ** (attempt + 1), int(exc.headers.get("Retry-After", "5"))))
        if str(body.get("chainId")) != chain or body.get("address", "").lower() != addr or body.get("compilation", {}).get("fullyQualifiedName") != match["qualifiedName"]:
            raise ValueError("Verifier returned another deployment or compilation")
        sources = []
        for name, entry in body.get("sources", {}).items():
            digest = paths[comp].get(name)
            if not digest:
                continue
            data = entry["content"].encode("utf-8")
            if sha256(data).hexdigest() != digest:
                raise ValueError("Source bytes differ from verified compilation path digest")
            dest = library / "blobs" / digest[:2] / (digest + ".txt")
            if not dest.is_file():
                save(dest, data)
            sources.append({"file": name, "sha256": digest, "bytes": len(data)})
        if not any(f["file"] == filename for f in sources):
            raise ValueError("Verifier omitted primary source")
        value = {"sources": sources, "expectedFiles": len(paths[comp])}
        save(saved, value)
        return value

    ordered = sorted(groups, key=lambda c: -len(groups[c]))
    def checkpoint():
        save(atlas / "research-root-index.json", {"byCompilation": results, "gaps": gaps, "revision": revision})
        print(f"{len(results)}/{len(groups)} root source bundles, {sum(len(groups[c]) for c in results)} deployments, {len(gaps)} lookup gaps", flush=True)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        tasks = {pool.submit(retrieve, c): c for c in ordered}
        for n, task in enumerate(as_completed(tasks), 1):
            comp = tasks[task]
            try:
                results[comp] = task.result()
                gaps.pop(comp, None)
            except Exception as exc:
                results.pop(comp, None)
                gaps[comp] = str(exc)[:240]
            if n % 75 == 0:
                checkpoint()
    checkpoint()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--library-root", type=Path)
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    recover(args.directory, args.library_root or args.directory / "source-library", max(1, min(8, args.workers)))
