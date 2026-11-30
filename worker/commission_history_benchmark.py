"""Measure compact completed revisions through the production Python journal codec."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import sys
from threading import Barrier, Lock
from time import perf_counter

PROJECT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(PROJECT / 'operator-desk'), str(PROJECT / 'runtime-v14')]
from commission_journal import ConvexCommissionJournal
from mandates import Conflict, canonical


def json_bytes(value):
    return len(json.dumps(value, separators=(',', ':')).encode())


class MeasuredJournal(ConvexCommissionJournal):
    def __init__(self, path, writers=None):
        super().__init__(path)
        self.writers = writers
        self.writes, self.pages = [], []

    def _call(self, name, mutation=False, **args):
        measure = mutation and name in ('create', 'start') and self.writers is not None
        if measure:
            compact = args if name == 'create' else args['completed']
            wire = {'path': f'commissionJournal:{name}', 'format': 'json',
                    'args': dict(args, key=self.client.key, namespace=self.client.namespace)}
            self.writes.append({'wireBytes': json_bytes(wire), 'stateBytes': sum(map(len, compact['state'])),
                                'entryBytes': sum(map(len, compact['entry']))})
            with self.writers['lock']:
                self.writers['active'] += 1
                self.writers['max'] = max(self.writers['max'], self.writers['active'])
        try:
            result = super()._call(name, mutation, **args)
            if name == 'readHistory' and result:
                self.pages.append({'entries': len(result['entries']), 'jsonBytes': json_bytes(result)})
            return result
        finally:
            if measure:
                with self.writers['lock']:
                    self.writers['active'] -= 1


def records(market):
    identifier = market['marketId']
    source = market['receipts']
    result = []
    for start in range(0, len(source), 20):
        batch = source[start:start + 20]
        revision = batch[0]['revision']
        assert all(record['revision'] == revision for record in batch)
        receipt = batch[-1]['receipt']
        token = f'{identifier}:load:{revision}'
        entry = {
            'revision': revision, 'action': 'create' if revision == 1 else 'refresh', 'role': 'issuer',
            'recorded_at': datetime.fromtimestamp(batch[-1]['at'] / 1000, timezone.utc).isoformat(),
            'requestId': f'{identifier}:{token}', 'body': {},
            'receipts': [dict(record['receipt'], mined=True, ephemeral=False) for record in batch],
            'result': {'syntheticReceiptCount': len(batch)},
            'block': receipt['blockNumber'], 'block_hash': receipt['blockHash'],
        }
        compact = {'id': identifier, 'revision': revision, 'status': 'active', 'request': {'title': market['title']},
                   'market': {'blockNumber': receipt['blockNumber'], 'blockHash': receipt['blockHash']},
                   'rawReserve': 9_007_199_254_740_993 + revision, 'mark': 'Retained receipt evidence'}
        result.append((entry, compact, {'identifier': identifier, 'revision': revision - 1, 'token': token,
                                        'digest': sha256(canonical(entry).encode()).hexdigest()}))
    return result


def write_market(database, market, writers, gate):
    journal = MeasuredJournal(database, writers)
    rows = records(market)
    if gate:
        gate.wait(timeout=20)
    for entry, compact, identity in rows:
        payload = dict(state=canonical(compact), response=canonical(compact), entry=canonical(entry), status='active')
        if entry['revision'] == 1:
            created = {key: value for key, value in identity.items() if key != 'revision'}
            response = journal.create(history=False, **created, **payload, issuer=market['issuer'], title=market['title'])
        else:
            response = journal.start(history=False, **identity, completed=payload)['response']
        assert response == payload['response']
    print(json.dumps({'written': market['title'], 'revisions': len(rows), 'receipts': len(market['receipts'])}), flush=True)
    wire = [sample['wireBytes'] for sample in journal.writes]
    state = [sample['stateBytes'] for sample in journal.writes]
    entry = [sample['entryBytes'] for sample in journal.writes]
    return {'market': market['title'], 'revisions': len(rows), 'receipts': len(market['receipts']),
            'firstWireBytes': wire[0], 'firstAppendWireBytes': wire[1] if len(wire) > 1 else None,
            'lastWireBytes': wire[-1], 'maxWireBytes': max(wire), 'maxPackedEntryBytes': max(entry),
            'initialPackedStateBytes': state[0], 'finalPackedStateBytes': state[-1],
            'maxPackedStateBytes': max(state), 'totalWireBytes': sum(wire)}


def read_market(database, market):
    journal = MeasuredJournal(database)
    rows = records(market)
    identifier = market['marketId']
    expected_entries = [entry for entry, _, _ in rows]
    history = list(journal.history(identifier))
    assert history == expected_entries
    assert [receipt['transactionHash'] for row in history for receipt in row['receipts']] == [
        record['receipt']['transactionHash'] for record in market['receipts']]
    assert all(0 < page['entries'] <= 64 for page in journal.pages)
    pages = journal.pages[:]

    native = journal._call('readRequest', identifier=identifier)
    assert native['historyStart'] == 1 and native['revision'] == len(rows)
    raw, pending = journal.read_state(identifier, history=False)
    assert pending is None and json.loads(raw) == rows[-1][1]
    initial = dict(rows[0][1], history=expected_entries[:1])
    assert json.loads(journal.initial_response(identifier)) == initial
    latest = dict(rows[-1][1], history=expected_entries)
    assert json.loads(journal.read_state(identifier)[0]) == latest
    if len(rows) > 1:
        entry, compact, old = rows[1]
        expected = dict(compact, history=expected_entries[:2])
        replacement = canonical(dict(compact, mark='Unexpected replay payload'))
        replay = dict(state=replacement, response=replacement, entry=canonical(entry), status='active')
        assert json.loads(journal.start(**old, completed=replay)['response']) == expected
        assert json.loads(journal.command(old['token'])['response']) == expected
        assert json.loads(journal.read_revision(identifier, 2)) == expected
        try:
            journal.start(**dict(old, digest='different-input'), completed=replay)
        except Conflict:
            pass
        else:
            raise AssertionError('An old token accepted different inputs')
    assert list(journal.history(identifier, after=len(rows) - 1)) == expected_entries[-1:]
    assert json.loads(journal.read_state(identifier, history=False)[0]) == rows[-1][1]
    return {'readPages': len(pages), 'maxPageEntries': max(page['entries'] for page in pages),
            'maxPackedPageJsonBytes': max(page['jsonBytes'] for page in pages),
            'compactStateJsonBytes': len(raw.encode()), 'assembledHistoryJsonBytes': len(canonical(latest).encode())}


def main(source, destination):
    markets = json.loads(source.read_text(encoding='utf-8'))
    database = destination.parent / 'journal-load.sqlite3'
    hashes = [record['receipt']['transactionHash'] for market in markets for record in market['receipts']]
    assert len(set(hashes)) == len(hashes)
    assert ConvexCommissionJournal(database).import_legacy()['ready']
    writers = {'active': 0, 'max': 0, 'lock': Lock()}
    gate = Barrier(2)
    started = perf_counter()
    with ThreadPoolExecutor(max_workers=2) as pool:
        writes = list(pool.map(lambda task: write_market(database, task[1], writers, gate if task[0] < 2 else None), enumerate(markets)))
    write_seconds = perf_counter() - started
    print(json.dumps({'writeSeconds': round(write_seconds, 3), 'receipts': len(hashes),
                      'revisions': sum(market['revisions'] for market in writes)}), flush=True)
    assert writers['max'] == 2
    started = perf_counter()
    with ThreadPoolExecutor(max_workers=2) as pool:
        reads = list(pool.map(lambda market: read_market(database, market), markets))
    markets = [dict(write, **read) for write, read in zip(writes, reads, strict=True)]
    result = {'markets': markets, 'receiptCount': len(hashes), 'revisionCount': sum(market['revisions'] for market in markets),
              'writeSeconds': round(write_seconds, 3), 'verifySeconds': round(perf_counter() - started, 3),
              'simultaneousWrites': writers['max'], 'oldTokenReplay': 'original response kept, different digest rejected'}
    assert all(market['maxWireBytes'] < 32_768 for market in markets)
    assert max(market['maxPackedStateBytes'] for market in markets) < 4096
    destination.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main(*map(Path, sys.argv[1:]))
