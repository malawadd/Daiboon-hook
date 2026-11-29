"""Persist V14 product records in Convex and run the pinned queries in memory."""
from base64 import b64decode, b64encode
from collections import OrderedDict
from contextlib import closing
from hashlib import sha256
import json
import os
from pathlib import Path
from shutil import copyfile
import sqlite3
from tempfile import TemporaryDirectory
from threading import Lock
from uuid import uuid4

from product_journal_schema import JOURNAL_COLLECTIONS, PRODUCT_DDL

try:
    from journal_transport import JournalClient, JournalError, journal_configured, journal_namespace
except ModuleNotFoundError as error:
    if error.name != 'journal_transport' or os.environ.get('DAIBOON_MANAGED_RUNTIME'):
        raise

    def journal_configured():
        return False


INLINE_LIMIT = 12_000
CHUNK_LIMIT = 48_000
CACHE_LIMIT = 64 * 1024 * 1024
_cache = OrderedDict()
_cache_size = 0
_cache_lock = Lock()
_table_actions = {sqlite3.SQLITE_READ, sqlite3.SQLITE_INSERT, sqlite3.SQLITE_DELETE, sqlite3.SQLITE_UPDATE}
_definitions = {'BEGIN', 'CREATE', 'PRAGMA'}


def _allow_sql(*_args):
    return sqlite3.SQLITE_OK


def _serialize(value):
    return json.dumps(value, ensure_ascii=True, separators=(',', ':'), allow_nan=False)


def _checksum(text):
    return sha256(text.encode('ascii')).hexdigest()


def _wire(value):
    return {'blob': b64encode(value).decode('ascii')} if isinstance(value, bytes) else value


def _unwire(value):
    return b64decode(value['blob'], validate=True) if isinstance(value, dict) else value


def _definitions_for(db, name):
    return [tuple(row) for row in db.execute(f'PRAGMA table_info({name})')]


def _entry(columns, record):
    rowid, *values = record
    converted = [_wire(value) for value in values]
    primary = sorted((column[5], converted[i]) for i, column in enumerate(columns) if column[5])
    if not primary:
        raise RuntimeError('A V14 product journal collection has no primary key.')
    key = [value for _, value in primary]
    # SQLite permits NULLs in non-integer PRIMARY KEY columns. Keep those rows distinct on import.
    identity = _serialize(key if None not in key else [*key, {'rowid': str(rowid)}])
    return identity, (str(rowid), _serialize(converted))


def _table_rows(db, name, columns, select='*'):
    return dict(_entry(columns, row) for row in db.execute(f'SELECT rowid,{select} FROM {name} ORDER BY rowid'))


def _sequence(db, name):
    if name != 'records' or not db.execute("SELECT 1 FROM sqlite_master WHERE name='sqlite_sequence'").fetchone():
        return None
    number = db.execute('SELECT seq FROM sqlite_sequence WHERE name=?', (name,)).fetchone()
    return str(number[0]) if number else None


def _cache_get(key):
    with _cache_lock:
        if key not in _cache:
            return None
        _cache.move_to_end(key)
        return _cache[key][0]


def _cache_put(key, rows):
    global _cache_size
    size = sum(len(identity) + len(rowid) + len(text) for identity, (rowid, text) in rows.items())
    if size > CACHE_LIMIT:
        return
    with _cache_lock:
        if key in _cache:
            _cache.move_to_end(key)
            return
        _cache[key] = (rows, size)
        _cache_size += size
        while _cache_size > CACHE_LIMIT or len(_cache) > 128:
            _, (_, removed) = _cache.popitem(last=False)
            _cache_size -= removed


class ProductJournal:
    def __init__(self, database):
        self.client = JournalClient(journal_namespace(database))
        self.staged = set()

    def call(self, action, *, mutation=False, **args):
        return self.client.call('productJournal', action, mutation=mutation, **args)

    def body(self, value):
        if 'text' in value:
            return value['text']
        digest = value['digest']
        parts, cursor = [], 0
        while cursor is not None:
            page = self.call('chunks', digest=digest, start=cursor)
            parts.extend(page['parts'])
            cursor = page['next']
        text = ''.join(parts)
        if _checksum(text) != digest:
            raise RuntimeError('The product journal payload differs from its digest.')
        return text

    def stage(self, text):
        if len(text) <= INLINE_LIMIT:
            return {'text': text}
        digest = _checksum(text)
        if digest in self.staged:
            return {'digest': digest}
        parts = (len(text) + CHUNK_LIMIT - 1) // CHUNK_LIMIT
        for position in range(parts):
            start = position * CHUNK_LIMIT
            self.call('stage', mutation=True, digest=digest, parts=parts, position=position,
                      text=text[start:start + CHUNK_LIMIT])
        self.staged.add(digest)
        return {'digest': digest}

    def cache_key(self, name, revision):
        return self.client.url, self.client.namespace, name, revision

    def rows(self, name, revision):
        key = self.cache_key(name, revision)
        cached = _cache_get(key)
        if cached is not None:
            return cached
        values, after = {}, None
        while True:
            page = self.call('rows', collection=name, revision=revision, after=after)
            for row in page['rows']:
                values[row['identity']] = (row['rowOrder'], self.body(row['value']))
            after = page['after']
            if after is None:
                _cache_put(key, values)
                return values

    def commit(self, token, reads, updates, **options):
        args = dict(reads=reads, updates=updates, **options)
        fingerprint = _checksum(_serialize(args))
        # Safe to retry transport loss here: the mutation stores the same token alongside the writes.
        try:
            return self.call('commit', mutation=True, token=token, fingerprint=fingerprint, **args)
        except JournalError as error:
            if error.code != 'UNAVAILABLE':
                raise
            return self.call('commit', mutation=True, token=token, fingerprint=fingerprint, **args)


class ProductCursor(sqlite3.Cursor):
    rowid_observed = False

    @property
    def lastrowid(self):
        self.rowid_observed = True
        return super().lastrowid


class Projection:
    def __init__(self, database, tables, check_same_thread):
        self.journal = ProductJournal(database)
        self.tables = tuple(dict.fromkeys(tables))
        self.check_same_thread = check_same_thread
        self.row_factory = None
        self.depth = 0
        self.db = None
        self._reset()

    def _new_database(self):
        db = sqlite3.connect(':memory:', isolation_level=None, check_same_thread=self.check_same_thread,
                             cached_statements=0)
        for name in self.tables:
            db.executescript('\n'.join(PRODUCT_DDL[name]))
        return db

    def _reset(self):
        if self.db is not None:
            self.db.close()
        self.db = self._new_database()
        self.headers = None
        self.loaded = {}
        self.writes = set()
        self.commission_reads = {}
        self.statements = []

    @staticmethod
    def _hydrate(db, table, columns, records, sequence):
        names = ','.join(column[1] for column in columns)
        placeholders = ','.join('?' for _ in range(len(columns) + 1))
        db.executemany(f'INSERT INTO {table}(rowid,{names}) VALUES ({placeholders})', (
            (int(rowid), *(_unwire(value) for value in json.loads(text))) for rowid, text in records.values()))
        if sequence is not None:
            db.execute('DELETE FROM sqlite_sequence WHERE name=?', (table,))
            db.execute('INSERT INTO sqlite_sequence(name,seq) VALUES (?,?)', (table, int(sequence)))

    def _headers(self):
        return {row['collection']: row for row in self.journal.call('headers', collections=self.tables)}

    def _load(self, db, table, header):
        columns = _definitions_for(db, table)
        records = self.journal.rows(table, header['revision'])
        self._hydrate(db, table, columns, records, header['sequence'])
        return columns, records

    def _access(self, sql, parameters):
        reads, writes = set(), set()

        def authorize(action, subject, _arg, _db, _trigger):
            if action in _table_actions and subject in self.tables:
                reads.add(subject)
                if action != sqlite3.SQLITE_READ:
                    writes.add(subject)
            return sqlite3.SQLITE_OK

        self.db.set_authorizer(authorize)
        try:
            self.db.execute('EXPLAIN ' + sql, parameters).close()
        finally:
            # Python 3.10 does not accept None to disable an authorizer.
            self.db.set_authorizer(_allow_sql)
        return reads, writes

    def execute(self, sql, parameters=()):
        self.db.row_factory = self.row_factory
        if sql.lstrip().split(None, 1)[0].upper() in _definitions:
            return self.db.execute(sql, parameters)
        reads, writes = self._access(sql, parameters)
        try:
            if reads and self.headers is None:
                self.headers = self._headers()
            for table in reads - self.loaded.keys():
                self.loaded[table] = self._load(self.db, table, self.headers[table])
        except JournalError as error:
            _raise_for_product(error)
        cursor = self.db.cursor(factory=ProductCursor).execute(sql, parameters)
        if reads:
            self.statements.append((sql, parameters, cursor))
        self.writes.update(writes)
        return cursor

    def executescript(self, sql):
        return self.db.executescript(sql)

    def watch_commission(self, identifier, revision):
        self.commission_reads[identifier] = revision

    def _commit_snapshot(self):
        updates, cached = [], []
        for name in sorted(self.writes):
            columns, previous = self.loaded[name]
            current = _table_rows(self.db, name, columns)
            sequence = _sequence(self.db, name)
            changes = [dict(identity=identity, rowOrder=rowid, value=self.journal.stage(text))
                       for identity, (rowid, text) in current.items() if previous.get(identity) != (rowid, text)]
            changes.extend(dict(identity=identity, rowOrder=rowid, value=None)
                           for identity, (rowid, _) in previous.items() if identity not in current)
            header = self.headers[name]
            if changes or sequence != header['sequence']:
                updates.append(dict(collection=name, sequence=sequence, changes=changes))
                cached.append((self.journal.cache_key(name, header['revision'] + 1), current))
        if updates:
            reads = [dict(collection=name, revision=self.headers[name]['revision']) for name in sorted(self.loaded)]
            commission_reads = [dict(identifier=identifier, revision=revision)
                                for identifier, revision in self.commission_reads.items()]
            self.journal.commit(uuid4().hex, reads, updates, commissionReads=commission_reads)
            for key, rows in cached:
                _cache_put(key, rows)

    def _retry_unchanged_results(self, conflict):
        # Retry only the pinned in-memory SQL. Any changed query result still requires a fresh request.
        headers = self._headers()
        if all(headers[name]['revision'] == self.headers[name]['revision'] for name in self.loaded):
            raise conflict
        with closing(self._new_database()) as original:
            refreshed = self._new_database()
            try:
                for name, (columns, records) in self.loaded.items():
                    self._hydrate(original, name, columns, records, self.headers[name]['sequence'])
                loaded = {name: self._load(refreshed, name, headers[name]) for name in self.loaded}
                for sql, parameters, cursor in self.statements:
                    before = original.execute(sql, parameters)
                    try:
                        after = refreshed.execute(sql, parameters)
                    except sqlite3.IntegrityError:
                        raise conflict from None
                    if (before.rowcount != after.rowcount or before.fetchall() != after.fetchall() or
                            cursor.rowid_observed and before.lastrowid != after.lastrowid):
                        raise conflict
            except BaseException:
                refreshed.close()
                raise
        self.db.close()
        self.db, self.loaded, self.headers = refreshed, loaded, headers
        self._commit_snapshot()

    def commit(self):
        try:
            try:
                self._commit_snapshot()
            except JournalError as error:
                if error.code != 'CONFLICT':
                    raise
                self._retry_unchanged_results(error)
        except JournalError as error:
            _raise_for_product(error)
        finally:
            self._reset()

    def rollback(self):
        self._reset()

    def close(self):
        self.db.close()

    def __enter__(self):
        self.depth += 1
        return self

    def __exit__(self, error_type, _value, _trace):
        self.depth -= 1
        if self.depth == 0:
            self.rollback() if error_type else self.commit()


def _raise_for_product(error):
    if error.code == 'CONFLICT':
        from mandates import Conflict
        raise Conflict(error.message) from None
    raise error


def connect(database, *, tables, **options):
    if not journal_configured():
        return sqlite3.connect(database, **options)
    return Projection(database, tables, options.get('check_same_thread', True))


def _import_table(journal, name, records, sequence):
    digest = sha256()
    digest.update(_serialize([name, sequence]).encode('ascii'))
    for identity, entry in records.items():
        digest.update(_serialize([identity, entry]).encode('ascii'))
    fingerprint = digest.hexdigest()
    imported = journal.call('beginImport', mutation=True, collection=name, digest=fingerprint)
    if imported['complete']:
        return
    start, revision = int(imported['count']), int(imported['revision'])
    original = list(records.items())
    for offset in range(start, len(original), 12):
        changes = [dict(identity=identity, rowOrder=rowid, value=journal.stage(text))
                   for identity, (rowid, text) in original[offset:offset + 12]]
        journal.commit(f'import:{fingerprint}:{offset}', [dict(collection=name, revision=revision)],
                       [dict(collection=name, sequence=sequence, changes=changes)], importDigest=fingerprint)
        revision += 1
    journal.call('finishImport', mutation=True, collection=name, digest=fingerprint, count=len(records), sequence=sequence)


def _read_legacy_database(journal, database, group):
    counts = {}
    # Open a scratch copy to let SQLite read any retained WAL without touching the original files.
    with TemporaryDirectory(prefix='daiboon-product-import-') as folder:
        scratch = Path(folder) / database.name
        copyfile(database, scratch)
        wal = database.with_name(database.name + '-wal')
        if wal.is_file():
            copyfile(wal, scratch.with_name(scratch.name + '-wal'))
        with closing(sqlite3.connect(scratch.as_uri() + '?mode=ro', uri=True)) as source, closing(sqlite3.connect(':memory:')) as model:
            if source.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                raise RuntimeError(f'The original product journal {database.name} failed its integrity check.')
            names = {row[0] for row in source.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            for name in JOURNAL_COLLECTIONS[group]:
                if name not in names:
                    continue
                model.executescript('\n'.join(PRODUCT_DDL[name]))
                columns = _definitions_for(model, name)
                old_columns = {column[1] for column in _definitions_for(source, name)}
                if old_columns - {column[1] for column in columns}:
                    raise RuntimeError(f'The original product journal has unknown columns in {name}.')
                select = ','.join(column[1] if column[1] in old_columns else 'NULL' for column in columns)
                original = _table_rows(source, name, columns, select)
                _import_table(journal, name, original, _sequence(source, name))
                counts[name] = len(original)
    return counts


def _import_database(database, group):
    journal = ProductJournal(database)
    saved = journal.call('importStatus', source=group)
    if saved is not None:
        return saved
    if database.is_symlink():
        raise RuntimeError(f'The original product journal {database.name} is a symbolic link.')
    counts = _read_legacy_database(journal, database, group) if database.is_file() else {}
    return journal.call('finishDatabaseImport', mutation=True, source=group, counts=counts)


def import_workspace(root):
    """Import the original managed workspace and retained companion journals before serving requests."""
    if not journal_configured():
        return {}
    root = Path(root).resolve()
    legacy = {
        root / 'desk-commissions.sqlite3': 'commission',
        root / 'desk.sqlite3': 'desk',
        root / 'desk.ledger.sqlite3': 'ledger',
        root / 'companions' / 'base' / 'evidence.sqlite3': 'base',
    }
    for session in (root / 'companions' / 'safe').glob('*'):
        if session.is_dir() and not session.is_symlink():
            legacy[session / 'desk.sqlite3'] = 'desk'
            legacy[session / 'desk.ledger.sqlite3'] = 'ledger'
    counts = {}
    for database, group in legacy.items():
        saved = _import_database(database, group)
        if saved:
            counts[database.relative_to(root).as_posix()] = saved
    return counts
