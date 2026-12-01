"""Verify and start the bundled V14 server with an owned process lifetime."""

import _thread
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import runpy
import sys
import tempfile
import threading
import time
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def publish_cache(staged_root, root):
    for attempt in range(7):
        try:
            staged_root.rename(root)
            return
        except OSError as error:
            if root.is_dir():
                return
            if os.name != "nt" or getattr(error, "winerror", None) not in (5, 32) or attempt == 6:
                raise
            # Windows antivirus can hold a recently written file briefly.
            time.sleep(0.05 * 2**attempt)


def bundle_path(filename):
    relative = PurePosixPath(filename)
    if relative.is_absolute() or not relative.parts or ".." in relative.parts or "\\" in filename or ":" in filename:
        raise RuntimeError(f"Invalid V14 bundle path {filename}")
    return relative


def materialize(cache, *, apply_overlays=False):
    manifest = json.loads((HERE / "source-manifest.json").read_bytes())
    archive = HERE / "source.bundle"
    key = manifest["bundle_sha256"]
    sources = manifest["files"]
    if sha256(archive.read_bytes()) != key:
        raise RuntimeError("The tracked V14 bundle does not match its source manifest")

    overlays = {}
    if apply_overlays:
        overlay_map = json.loads((HERE / "overlay.json").read_bytes())
        for filename, source in overlay_map.items():
            bundle_path(filename)
            overlays[filename] = (HERE.parent / bundle_path(source)).read_bytes()
        overlay_hashes = {name: sha256(content) for name, content in overlays.items()}
        key = sha256(json.dumps([key, overlay_hashes], sort_keys=True).encode())
    else:
        overlay_hashes = {}

    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    root = cache / key
    if not root.is_dir():
        with ZipFile(archive) as bundle, tempfile.TemporaryDirectory(dir=cache) as staging:
            if sorted(bundle.namelist()) != sorted(sources):
                raise RuntimeError("The V14 bundle contains unexpected entries")
            staged_root = Path(staging) / "source"
            for filename, expected in sources.items():
                relative = bundle_path(filename)
                contents = bundle.read(filename)
                if sha256(contents) != expected:
                    raise RuntimeError(f"The V14 source digest differs for {filename}")
                output = staged_root / relative
                output.parent.mkdir(parents=True, exist_ok=True)
                output.write_bytes(overlays.get(filename, contents))
            for filename, contents in overlays.items():
                if filename not in sources:
                    output = staged_root / bundle_path(filename)
                    output.parent.mkdir(parents=True, exist_ok=True)
                    output.write_bytes(contents)
            publish_cache(staged_root, root)
    else:
        for filename, expected in {**sources, **overlay_hashes}.items():
            source = root / PurePosixPath(filename)
            if not source.is_file() or sha256(source.read_bytes()) != expected:
                raise RuntimeError(f"Cached V14 source differs for {filename}. Use a fresh runtime cache.")
    return root


def watch_owner():
    sys.stdin.buffer.readline()
    _thread.interrupt_main()


def base_history_jobs():
    from integration_hub import CAPTURE, capture

    _, steps = capture()
    jobs = []
    with ZipFile(CAPTURE) as archive:
        for step in steps:
            job = json.loads(archive.read(step['file']))
            receipts = []
            for entry in (job.get('result') or {}).get('receipts', []):
                receipt = entry['receipt']
                receipts.append(dict(hash=receipt['hash'], block=receipt['blockNumber'],
                                     status=receipt.get('status'), signer=entry['signer'], role=entry['role'],
                                     description=entry['label'], ephemeral=entry['ephemeral']))
            jobs.append(dict(id=step['id'], profile=step['profile'], action=step['action'], status=job['status'],
                             started=job.get('createdAt'), finished=job.get('updatedAt'), receipts=receipts))
    return jobs


def announce_rpc(legacy=False):
    import commission_node

    original = commission_node.commissioning_node

    @contextmanager
    def commissioning_node(*args, **kwargs):
        with original(*args, **kwargs) as node:
            if (node.directory / "chain.json").is_file():
                head = node.rpc("eth_getBlockByNumber", "latest", False)
                pending = node.rpc("eth_getBlockByNumber", "pending", False)
                head_timestamp = int(head["timestamp"], 16)
                if int(pending["timestamp"], 16) <= head_timestamp:
                    # Anvil restores the checkpointed block but resets its mining clock.
                    node.rpc("evm_setNextBlockTimestamp", head_timestamp + 1)
            if legacy:
                print(f"V14 commissioning RPC ready at {node.url}", flush=True)
                yield node
                return
            from commission_rpc import committed_rpc
            with committed_rpc(node) as origin:
                print(f"V14 commissioning RPC ready at {origin}", flush=True)
                yield node

    commission_node.commissioning_node = commissioning_node


def run_server(filename):
    server = runpy.run_path(filename, run_name="daiboon_v14")
    desk = server["Desk"]
    original_get = desk.get
    original_post = desk.post

    def post(self, path, body):
        if path == '/api/service-check':
            return self.product('trading').service_check(body)
        if path != '/api/commission-index-command':
            return original_post(self, path, body)
        if body.keys() != {'operation', 'parameters'} or not isinstance(body['parameters'], dict):
            raise ValueError('Supply the queued commission operation and its parameters')
        return self.commission_service().queue_result(body['operation'], body['parameters'])

    def get(self, path, params):
        if path == '/api/history-index':
            from visual_history import history_batch
            self.commission_service()
            return history_batch(self._commission_db, params)
        if path == '/api/history-archive':
            if params.get('source') == ['base']:
                return base_history_jobs()
            from visual_history import safe_archive
            return safe_archive(params.get('event',[None])[0])
        if path == '/api/history-observations':
            from history_observations import history_products
            self.commission_service()
            return history_products(self._commission_db, params)
        if path == '/api/commission-index' or path == '/api/activity-receipt' and 'revision' in params:
            import re
            from commission_journal import open_journal

            def field(name, pattern):
                values = params.get(name, [])
                if len(values) != 1 or not re.fullmatch(pattern, values[0]):
                    raise ValueError('Invalid ' + name)
                return values[0]

            self.commission_service()
            journal = open_journal(self._commission_db)
            identifier = field('id', r'[0-9a-f]{32}')
            if path == '/api/commission-index':
                if params.keys() - {'id', 'after', 'through'}:
                    raise ValueError('Unknown commission index parameter')
                after = int(field('after', r'0|[1-9][0-9]{0,11}'))
                raw, pending = journal.read_state(identifier, history=False)
                if raw is None:
                    raise KeyError('Unknown commission')
                from commissioning import _public
                snapshot = dict(_public(json.loads(raw)), pending_token=pending)
                through = int(field('through', r'[1-9][0-9]{0,11}')) if 'through' in params else snapshot['revision']
                stop = min(snapshot['revision'], through, after + 8)
                return dict(snapshot=snapshot, history=list(journal.history(identifier, after=after, through=stop)))
            from activity_feed import TX
            if params.keys() != {'id', 'revision', 'hash'}:
                raise ValueError('Unknown receipt parameter')
            revision = int(field('revision', r'[1-9][0-9]{0,11}'))
            tx_hash = field('hash', TX.pattern).lower()
            entry = next(journal.history(identifier, after=revision - 1, through=revision), None)
            for receipt in (entry or {}).get('receipts', []):
                if receipt.get('mined') and not receipt.get('ephemeral') and receipt['transactionHash'].lower() == tx_hash:
                    return dict(receipt=receipt, verification=self.product('activity')._verify(receipt))
            raise KeyError('The selected revision has no retained receipt for this hash')
        if path in ("/api/activity", "/api/activity-event"):
            from activity_feed import activity_query
            return activity_query(self.product("activity"), path, params)
        if path == "/api/market-graph":
            from market_graph import market_graph
            self.commission_service()
            return market_graph(self._commission_db, self.commission_node, params)
        if path != "/api/trader-quote-market":
            return original_get(self, path, params)
        if set(params) != {"quote_id"} or len(params["quote_id"]) != 1:
            raise ValueError("Provide one quote ID")
        return {"marketId": self.product("trading").quote_market(params["quote_id"][0])}

    desk.get = get
    desk.post = post
    server["main"]()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache-dir", type=Path, required=True)
    parser.add_argument("--managed", action="store_true", help="Exit when the parent closes stdin")
    parser.add_argument("--extract-only", action="store_true")
    args, server_args = parser.parse_known_args()
    legacy = os.environ.get('DAIBOON_LEGACY_JOURNAL') == '1'
    root = materialize(args.cache_dir.resolve(), apply_overlays=not args.extract_only and not legacy)
    if args.extract_only:
        print(root)
        return

    desk = root / "operator-desk"
    sys.path.insert(0, str(desk))
    sys.argv = [str(desk / "server.py"), "--platform", *server_args]
    if os.environ.get("HOOK_CHAIN_PROFILE"):
        os.environ["HOOK_CHAIN_PROFILE"] = str(Path(os.environ["HOOK_CHAIN_PROFILE"]).resolve())
    os.chdir(root)
    if args.managed:
        os.environ['DAIBOON_MANAGED_RUNTIME'] = '1'
        if not legacy:
            from journal_transport import journal_configured
            from commission_journal import ConvexCommissionJournal
            from product_journal import import_workspace
            journal_configured()
            workspace = Path(os.environ['DAIBOON_JOURNAL_DATA_DIR'])
            ConvexCommissionJournal(workspace / 'desk-commissions.sqlite3').import_legacy()
            import_workspace(workspace)
        announce_rpc(legacy)
        threading.Thread(target=watch_owner, daemon=True).start()
    if legacy:
        runpy.run_path(sys.argv[0], run_name='__main__')
    else:
        run_server(sys.argv[0])


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (RuntimeError, OSError, ValueError) as exc:
        sys.exit(str(exc))
