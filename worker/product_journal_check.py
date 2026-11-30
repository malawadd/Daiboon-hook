"""Exercise the Python product journal against a disposable live Convex deployment."""
from contextlib import closing
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import sys

PROJECT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(PROJECT / 'operator-desk'), str(PROJECT / 'runtime-v14')]
from journal_transport import JournalError
from commission_journal import ConvexCommissionJournal
from mandates import Conflict, canonical
from product_journal import ProductJournal, connect, import_workspace
from product_journal_schema import PRODUCT_DDL


def initialize(database, names):
    database.parent.mkdir(parents=True, exist_ok=True)
    sqlite = sqlite3.connect(database)
    for name in names:
        sqlite.executescript('\n'.join(PRODUCT_DDL[name]))
    return sqlite


def account(db, role):
    db.execute('INSERT INTO issuer_accounts VALUES (?,?,?,?,?)', (role, role, role, role, role))


def checksum(path):
    return sha256(path.read_bytes()).hexdigest()


def test_legacy_import(root):
    desk = root / 'desk-commissions.sqlite3'
    safe = root / 'companions' / 'safe' / 'session-1' / 'desk.sqlite3'
    base = root / 'companions' / 'base' / 'evidence.sqlite3'
    raw_blob = bytes(range(256)) * 1200
    raw_envelope = '{  "integer": 900719925474099311111, "text": ' + json.dumps('Funds 💰' * 10000, ensure_ascii=False) + ' }'
    with closing(initialize(desk, ('issuer_accounts', 'evaluation_reports'))) as sqlite:
        assert sqlite.execute('PRAGMA journal_mode=WAL').fetchone()[0] == 'wal'
        account(sqlite, 'issuer-original')
        sqlite.execute('INSERT INTO evaluation_reports VALUES (?,?,?,?,?)', ('r', 'request', 'digest', '{}', raw_blob))
        sqlite.commit()
        with closing(initialize(safe, ('operating_statements',))) as sqlite_safe, sqlite_safe:
            sqlite_safe.execute('INSERT INTO operating_statements VALUES (?,?,?,?,?)', ('original', 'm', 1, 'now', raw_envelope))
        with closing(initialize(base, ('records',))) as sqlite_base, sqlite_base:
            sqlite_base.execute('INSERT INTO records VALUES (?,?,?,?,?,?)', (2, 'retained', None, None, 'now', '{}'))
            sqlite_base.execute('INSERT INTO records VALUES (?,?,?,?,?,?)', (9, 'expired', None, None, 'now', '{}'))
            sqlite_base.execute('DELETE FROM records WHERE id=9')
        originals = {path: checksum(path) for path in (desk, desk.with_suffix('.sqlite3-wal'), safe, base)}
        counts = import_workspace(root)
        assert counts['desk-commissions.sqlite3'] == {'issuer_accounts': 1, 'evaluation_reports': 1}
        assert counts['companions/safe/session-1/desk.sqlite3'] == {'operating_statements': 1}
        assert counts['companions/base/evidence.sqlite3'] == {'records': 1}
        assert originals == {path: checksum(path) for path in originals}
    with closing(connect(desk, tables=('issuer_accounts', 'evaluation_reports'))) as db, db:
        assert db.execute('SELECT content FROM evaluation_reports WHERE id=?', ('r',)).fetchone()[0] == raw_blob
        account(db, 'issuer-convex')
    with closing(connect(safe, tables=('operating_statements',))) as db:
        assert db.execute('SELECT envelope FROM operating_statements').fetchone()[0] == raw_envelope
    other_safe = root / 'companions' / 'safe' / 'session-2' / 'desk.sqlite3'
    with closing(connect(other_safe, tables=('operating_statements',))) as db:
        assert db.execute('SELECT envelope FROM operating_statements').fetchall() == []
    with closing(connect(base, tables=('records',))) as db, db:
        db.execute('INSERT INTO records(kind,created_at,payload) VALUES (?,?,?)', ('new', 'now', '{}'))
    with closing(connect(base, tables=('records',))) as db:
        assert db.execute('SELECT id FROM records ORDER BY rowid').fetchall() == [(2,), (10,)]
    desk.write_bytes(b'Invalid old copy')
    assert import_workspace(root) == counts
    with closing(connect(desk, tables=('issuer_accounts',))) as db:
        assert db.execute('SELECT role FROM issuer_accounts ORDER BY rowid').fetchall() == [('issuer-original',), ('issuer-convex',)]
    journal = ProductJournal(desk)
    row = journal.call('headers', collections=['issuer_accounts'])[0]
    assert row['count'] == 2 and row['importedCount'] == 1
    assert journal.call('importStatus', source='ledger') == {}


def test_transactions(root):
    database = root / 'distinct' / 'desk-commissions.sqlite3'
    tables = ('issuer_accounts', 'operator_cases', 'operator_case_commands')
    with closing(connect(database, tables=tables)) as accounts, closing(connect(database, tables=tables)) as cases:
        account(accounts, 'issuer-independent')
        cases.execute('INSERT INTO operator_cases VALUES (?,?,?)', ('case-independent', 'market-a', 'original'))
        accounts.commit()
        cases.commit()
    with closing(connect(database, tables=tables)) as first, closing(connect(database, tables=tables)) as second:
        assert first.execute('SELECT state FROM operator_cases WHERE id=?', ('case-first',)).fetchone() is None
        assert second.execute('SELECT state FROM operator_cases WHERE id=?', ('case-second',)).fetchone() is None
        first.execute('INSERT INTO operator_cases VALUES (?,?,?)', ('case-first', 'market-first', 'first'))
        second.execute('INSERT INTO operator_cases VALUES (?,?,?)', ('case-second', 'market-second', 'second'))
        first.commit()
        second.commit()
    with closing(connect(database, tables=tables)) as first, closing(connect(database, tables=tables)) as second:
        first.execute('BEGIN IMMEDIATE')
        assert first.execute('SELECT state FROM operator_cases WHERE commission_id=?', ('market-b',)).fetchall() == []
        first.execute('INSERT INTO operator_case_commands VALUES (?,?,?)', ('stale-token', 'digest', 'stale-response'))
        first.execute('UPDATE issuer_accounts SET address=? WHERE role=?', ('rejected', 'issuer-independent'))
        second.execute('INSERT INTO operator_cases VALUES (?,?,?)', ('case-phantom', 'market-b', 'fresh'))
        second.commit()
        try:
            first.commit()
        except Conflict:
            pass
        else:
            raise AssertionError('A changed collection allowed phantom reads to commit')
    with closing(connect(database, tables=tables)) as read:
        assert read.execute('SELECT id FROM operator_cases ORDER BY rowid').fetchall() == [
            ('case-independent',), ('case-first',), ('case-second',), ('case-phantom',)]
        assert read.execute('SELECT token FROM operator_case_commands').fetchall() == []
        assert read.execute('SELECT address FROM issuer_accounts').fetchall() == [('issuer-independent',)]
    assert not database.exists()


def test_lost_commit_response(root):
    database = root / 'lost-response' / 'desk-commissions.sqlite3'
    with closing(connect(database, tables=('issuer_accounts',))) as db:
        calls = []
        original = db.journal.call

        def lose_first_commit(action, **args):
            result = original(action, **args)
            if action == 'commit':
                calls.append(args['token'])
                if len(calls) == 1:
                    raise JournalError('UNAVAILABLE', 'The response to the committed mutation was lost.')
            return result

        db.journal.call = lose_first_commit
        account(db, 'issuer-once')
        db.commit()
        assert len(calls) == 2 and calls[0] == calls[1]
    journal = ProductJournal(database)
    row = journal.call('headers', collections=['issuer_accounts'])[0]
    assert row['count'] == row['revision'] == 1


def test_incremental_commission_history(root):
    journal = ConvexCommissionJournal(root / 'history' / 'desk-commissions.sqlite3')
    journal.import_legacy()
    identifier = 'legacy-market'
    rows = [dict(revision=1, action='create', result='رصيد 💰')]
    snapshot = dict(id=identifier, revision=1, raw=2**100 + 5)
    summary = dict(identifier=identifier, issuer='issuer', title='Legacy snapshot', status='requested')
    original = '{ "revision": 1, "id": "legacy-market", "raw": ' + str(snapshot['raw']) + ', "history": ' + canonical(rows) + ' }'
    assert journal.create(**summary, token='create', digest='create', state=original, response=original) == original

    def append(revision):
        token = f'action-{revision}'
        identity = dict(identifier=identifier, revision=revision - 1, token=token, digest=token)
        compact = dict(snapshot, revision=revision)
        row = dict(revision=revision, requestId=identifier + ':' + token, action='record',
                   result=dict(amount=2**100 + revision, detail='دليل 💰'))
        rows.append(row)
        prepared = dict(native='{"rawBytes":"0x00aBcD"}', working=canonical(compact), attempt='prepared')
        if revision == 2:
            assert journal.start(**identity, prepared=prepared)['native'] == prepared['native']
            journal.rollback(token=token, digest=token, attempt=prepared['attempt'])
            prepared['attempt'] = 'retry'
            assert journal.start(**identity, prepared=prepared)['attempt'] == 'retry'
        completed = dict(state=canonical(compact), response=canonical(compact), status='requested', entry=canonical(row))
        expected = canonical(dict(compact, history=rows))
        if revision == 2:
            assert journal.finish(**identity, attempt='retry', **completed) == expected
        else:
            assert journal.start(**identity, completed=completed)['response'] == expected
        return expected

    original_second = append(2)
    for revision in range(3, 71):
        latest = append(revision)
    assert list(journal.history(identifier, after=2, through=69)) == rows[2:69]
    assert list(journal.history(identifier, after=73)) == []
    assert journal.read_state(identifier) == (latest, None)
    assert 'history' not in json.loads(journal.read_state(identifier, history=False)[0])
    assert journal.initial_response(identifier) == original
    assert journal.read_revision(identifier, 1) == original
    assert journal.read_revision(identifier, 2) == original_second
    assert journal.command('action-2')['response'] == original_second
    assert journal.read_revision(identifier, 100) is None


if __name__ == '__main__':
    root = Path(sys.argv[1])
    test_legacy_import(root)
    test_transactions(root)
    test_lost_commit_response(root)
    test_incremental_commission_history(root)
    print('Product journal checks passed')
