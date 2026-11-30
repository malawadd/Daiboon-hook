"""Read the authoritative commissioning journal and import saved native operations."""
from contextlib import closing
import base64
import hashlib
import json
from pathlib import Path
import sqlite3
import zlib

from mandates import Conflict, canonical


def _transport():
    try:
        from journal_transport import JournalClient, JournalError, journal_configured, journal_namespace
    except ModuleNotFoundError as exc:
        if exc.name != 'journal_transport':
            raise
        return None
    return JournalClient, JournalError, journal_configured, journal_namespace


def use_convex():
    transport = _transport()
    return bool(transport and transport[2]())


def open_journal(database):
    return ConvexCommissionJournal(database) if use_convex() else SqliteCommissionReader(database)


def _command_row(row):
    if not row:
        return None
    return dict(zip(('identifier', 'digest', 'response', 'status', 'native', 'working'), row))


def _history_rows(raw, after, through):
    if raw and (rows := json.loads(raw).get('history', [])):
        yield from rows[after:through]


def _compact(raw):
    if raw is None:
        return None
    saved = json.loads(raw)
    saved.pop('history', None)
    return canonical(saved)


def _legacy_revision(journal, identifier, revision, entry=None):
    if revision == 1:
        return journal.initial_response(identifier)
    if entry is None:
        entry = next(journal.history(identifier, after=revision - 1, through=revision), None)
    prefix = identifier + ':'
    key = entry.get('requestId', '') if entry and entry.get('revision') == revision else ''
    if not key.startswith(prefix):
        return None
    outcome = journal.command(key.removeprefix(prefix))
    if outcome and outcome['identifier'] == identifier and outcome['status'] == 'done':
        return outcome['response']
    return None


class SqliteCommissionReader:
    """Read access for the original standalone desk and its fixture tests."""

    def __init__(self, database):
        self.database = database

    def _db(self):
        return sqlite3.connect(self.database, timeout=20)

    def read_state(self, identifier, *, history=True):
        with closing(self._db()) as db:
            raw, pending = db.execute(
                """SELECT state,(SELECT token FROM commission_commands WHERE commission_id=c.id AND status='pending')
                   FROM commissions c WHERE id=?""", (identifier,)).fetchone() or (None, None)
        return (raw if history else _compact(raw)), pending

    def history(self, identifier, *, after=0, through=None):
        raw, _ = self.read_state(identifier)
        yield from _history_rows(raw, after, through)

    def read_revision(self, identifier, revision, *, history=True, entry=None):
        raw = _legacy_revision(self, identifier, revision, entry) if revision >= 1 else None
        return raw if history else _compact(raw)

    def states(self, newest=True):
        with closing(self._db()) as db:
            has_commands=db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='commission_commands'").fetchone()
            pending="(SELECT token FROM commission_commands WHERE commission_id=c.id AND status='pending')" if has_commands else 'NULL'
            yield from db.execute(f'SELECT state,{pending} FROM commissions c ORDER BY c.rowid ' + ('DESC' if newest else 'ASC'))

    def command(self, token):
        with closing(self._db()) as db:
            return _command_row(db.execute(
                """SELECT c.commission_id,c.digest,c.response,c.status,p.native,p.working_state
                   FROM commission_commands c LEFT JOIN commission_preparations p ON c.token=p.token WHERE c.token=?""",
                (token,)).fetchone())

    def initial_response(self, identifier):
        with closing(self._db()) as db:
            row = db.execute(
                """SELECT response FROM commission_commands
                   WHERE commission_id=? ORDER BY rowid LIMIT 1""", (identifier,)).fetchone()
            return row[0] if row else None

    def attempts(self, identifier):
        with closing(self._db()) as db:
            for row in db.execute(
                """SELECT c.commission_id,c.digest,c.response,c.status,p.native,p.working_state
                   FROM commission_commands c LEFT JOIN commission_preparations p ON c.token=p.token
                   WHERE c.commission_id=? ORDER BY c.rowid""", (identifier,)):
                yield _command_row(row)


def _pack(raw):
    if isinstance(raw, str):
        raw = zlib.compress(raw.encode('utf-8'))
    text = base64.b64encode(raw).decode('ascii')
    return [text[offset:offset + 65_536] for offset in range(0, len(text), 65_536)]


def _unpack(chunks, *, binary=False):
    if chunks is None:
        return None
    raw = base64.b64decode(''.join(chunks), validate=True)
    return raw if binary else zlib.decompress(raw).decode('utf-8')


def _payloads(fields, *names):
    for name in names:
        if name in fields and fields[name] is not None:
            fields[name] = _pack(fields[name])
        elif name in fields:
            del fields[name]
    return fields


def _legacy_rows(db):
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    pending = {}
    preparations = {}
    revisions = {}
    if 'commission_commands' in tables:
        pending_rows = db.execute("SELECT commission_id,token FROM commission_commands WHERE status='pending'").fetchall()
        pending = dict(pending_rows)
        if len(pending) != len(pending_rows):
            raise ValueError('A legacy request has multiple outstanding native commands.')
    if 'commission_preparations' in tables:
        preparations = {token: (native, working) for token, native, working in
                        db.execute('SELECT token,native,working_state FROM commission_preparations')}
        if set(preparations) != set(pending.values()):
            raise ValueError('Legacy command preparations do not match the outstanding native commands.')
    if pending and not preparations:
        raise ValueError('Legacy journal is missing the preparation of an outstanding native command.')
    if 'commissions' in tables:
        for identifier, raw in db.execute('SELECT id,state FROM commissions ORDER BY rowid'):
            state = json.loads(raw)
            if identifier != state['id'] or type(state['revision']) is not int or state['revision'] < 1:
                raise ValueError('Legacy commission identity or revision is invalid.')
            revisions[identifier] = state['revision']
            row = dict(kind='request', identifier=identifier, revision=state['revision'], state=raw,
                       issuer=state['request']['issuer'], title=state['request']['title'], status=state['status'])
            if identifier in pending:
                row['pending'] = pending[identifier]
            yield row
    if 'commission_commands' in tables:
        for token, identifier, digest, response, status in db.execute(
                'SELECT token,commission_id,digest,response,status FROM commission_commands ORDER BY rowid'):
            row = dict(kind='command', token=token, identifier=identifier, digest=digest, status=status)
            if response is not None:
                row['response'] = response
            if token in preparations:
                row['native'], row['working'] = preparations[token]
                working = json.loads(row['working'])
                if working['id'] != identifier or working['revision'] != revisions.get(identifier):
                    raise ValueError('A legacy command preparation belongs to a different request or revision.')
                row['attempt'] = 'legacy'
            yield row
    if 'commission_comparisons' in tables:
        for identifier, digest, report in db.execute(
                'SELECT commission_id,digest,report FROM commission_comparisons ORDER BY rowid'):
            if hashlib.sha256(zlib.decompress(report)).hexdigest() != digest:
                raise ValueError('Legacy saved comparison checksum mismatch.')
            yield dict(kind='comparison', identifier=identifier, digest=digest, report=report)
    if 'provider_challenges' in tables:
        for challenge, token, digest, payload, signature, response in db.execute(
                'SELECT id,token,digest,payload,signature,response FROM provider_challenges ORDER BY rowid'):
            terms = json.loads(payload)
            if terms['challenge_id'] != challenge or terms['revision'] > revisions.get(terms['id'], 0):
                raise ValueError('Legacy provider challenge identity or revision is invalid.')
            row = dict(kind='challenge', challenge=challenge, token=token, digest=digest, payload=payload,
                       identifier=terms['id'], revision=terms['revision'], expires=terms['expires_at'])
            if signature is not None:
                row['signature'] = signature
            if response is not None:
                row['response'] = response
            yield row


class ConvexCommissionJournal:
    def __init__(self, database):
        Client, self.JournalError, _, namespace = _transport()
        self.database = Path(database)
        self.client = Client(namespace(self.database))

    def _call(self, name, mutation=False, **args):
        try:
            return self.client.call('commissionJournal', name, mutation=mutation, **args)
        except self.JournalError as error:
            if error.code == 'CONFLICT':
                raise Conflict(error.message) from None
            if error.code == 'NOT_FOUND':
                raise KeyError(error.message) from None
            if error.code == 'INVALID':
                raise ValueError(error.message) from None
            raise

    def import_legacy(self):
        status = self._call('status')
        if status and status['ready']:
            return status
        if self.database.is_file():
            uri = self.database.resolve().as_uri() + '?mode=ro'
            with closing(sqlite3.connect(uri, uri=True, timeout=30)) as db:
                db.execute('BEGIN')
                if db.execute('PRAGMA quick_check').fetchone() != ('ok',):
                    raise ValueError('The legacy commissioning journal failed its integrity check.')
                # The exact same SQLite snapshot supplies the source fingerprint and rows.
                digest = hashlib.sha256()
                count = 0
                for row in _legacy_rows(db):
                    digest.update(json.dumps(row, sort_keys=True, separators=(',', ':'), default=(
                        lambda value: base64.b64encode(value).decode('ascii'))).encode())
                    digest.update(b'\n')
                    count += 1
                self._import(digest.hexdigest(), count, _legacy_rows(db))
        else:
            self._import('empty', 0, ())
        return self._call('status')

    def _import(self, source, count, rows):
        progress = self._call('beginImport', True, source=source)
        if progress['ready']:
            return
        for position, row in enumerate(rows):
            if position >= progress['imported']:
                self._call('importRow', True, source=source, position=position, row=_payloads(
                    row, 'state', 'response', 'native', 'working', 'report', 'payload'))
        self._call('finishImport', True, source=source, count=count)

    def _pages(self, name, size=32, **args):
        cursor = None
        while True:
            result = self._call(name, page={'numItems': size, 'cursor': cursor}, **args)
            yield from result['page']
            if result['isDone']:
                return
            cursor = result['continueCursor']

    def read_state(self, identifier, *, history=True):
        row = self._call('readRequest', identifier=identifier)
        if row is None:
            return None, None
        raw = _unpack(row['state'])
        if 'historyStart' in row:
            if history:
                raw = self._add_history(raw, identifier, int(row['revision']))
        elif not history:
            raw = _compact(raw)
        return raw, row['pending']

    def history(self, identifier, *, after=0, through=None):
        while through is None or after < through:
            args = {} if through is None else {'through': through}
            page = self._call('readHistory', identifier=identifier, after=after, **args)
            if page is None:
                return
            previous = after
            through = int(page['revision'])
            for entry in _history_rows(_unpack(page['legacy']), after, int(page['legacyThrough'])):
                if entry.get('revision') != after + 1:
                    raise Conflict('The legacy commissioning revision journal is incomplete.')
                yield entry
                after += 1
            for record in page['entries']:
                entry = json.loads(_unpack(record['entry']))
                if entry.get('revision') != after + 1 or record['revision'] != entry['revision']:
                    raise Conflict('The commissioning revision journal is incomplete.')
                yield entry
                after += 1
            if after < through and after == previous:
                raise Conflict('The commissioning revision journal is incomplete.')

    def _add_history(self, raw, identifier, revision):
        saved = json.loads(raw)
        saved['history'] = list(self.history(identifier, through=revision))
        if len(saved['history']) != revision or saved.get('revision') != revision or saved.get('id') != identifier:
            raise Conflict('The exact saved commissioning response is incomplete.')
        return canonical(saved)

    def _response(self, payload, *, history=True):
        if isinstance(payload, dict):
            raw = _unpack(payload['response'])
            return self._add_history(raw, payload['identifier'], int(payload['responseRevision'])) if history else raw
        raw = _unpack(payload)
        return raw if history else _compact(raw)

    def read_revision(self, identifier, revision, *, history=True, entry=None):
        if revision < 1:
            return None
        payload = self._call('readRevision', identifier=identifier, revision=revision)
        if payload:
            return self._response(payload, history=history)
        raw = _legacy_revision(self, identifier, revision, entry)
        return raw if history else _compact(raw)

    def states(self, newest=True):
        for request in self.summaries(newest):
            yield self.read_state(request['id'])

    def summaries(self, newest=True):
        for request in self._pages('requestSummaries', newest=newest):
            yield dict(request, revision=int(request['revision']))

    def _outcome(self, row, *, history=True):
        if row:
            for key in ('native', 'working'):
                if key in row:
                    row[key] = _unpack(row[key])
            if 'responseRevision' in row:
                row['response'] = self._response(row, history=history)
                del row['responseRevision']
            elif 'response' in row:
                row['response'] = self._response(row['response'], history=history)
        return row

    def command(self, token, *, history=True):
        return self._outcome(self._call('readCommand', token=token), history=history)

    def initial_response(self, identifier):
        return self._response(self._call('readInitialResponse', identifier=identifier))

    def operation(self, identifier, token, digest, *, history=True):
        entry = self._call('readOperation', identifier=identifier, token=token, digest=digest)
        return self._outcome(entry['prior'], history=history), _compact(_unpack(entry['state'])), entry['pending']

    def attempts(self, identifier):
        for row in self._pages('requestAttempts', size=8, identifier=identifier):
            yield self._outcome(row)

    def report(self, identifier, digest):
        return _unpack(self._call('readComparison', identifier=identifier, digest=digest), binary=True)

    def challenge(self, **identity):
        row = self._call('readChallenge', **identity)
        if row:
            row['payload'] = _unpack(row['payload'])
            row['response'] = self._response(row['response'])
        return row

    def create(self, *, history=True, **fields):
        return self._response(self._call('create', True, **_payloads(fields, 'state', 'response', 'entry')), history=history)

    def create_challenge(self, **fields):
        return _unpack(self._call('createChallenge', True, **_payloads(fields, 'payload')))

    def submit_challenge(self, **fields):
        return self._response(self._call('submitChallenge', True, **_payloads(fields, 'state', 'response', 'entry')))

    @staticmethod
    def _completed(fields):
        _payloads(fields, 'state', 'response', 'entry')
        proof = fields.pop('proof', None)
        if proof:
            fields['proof'] = _payloads(dict(proof), 'report')
        return fields

    def start(self, *, history=True, **fields):
        if 'completed' in fields:
            fields['completed'] = self._completed(dict(fields['completed']))
        if 'prepared' in fields:
            fields['prepared'] = _payloads(dict(fields['prepared']), 'native', 'working')
        return self._outcome(self._call('start', True, **fields), history=history)

    def finish(self, *, history=True, **fields):
        return self._response(self._call('finish', True, **self._completed(fields)), history=history)

    def rollback(self, **fields):
        self._call('rollback', True, **fields)
