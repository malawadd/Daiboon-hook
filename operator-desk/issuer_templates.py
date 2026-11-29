"""Immutable versions of repeatable issuer request terms and their resulting draft requests."""
from product_journal import connect as connect_product_journal, journal_configured

from contextlib import closing
import hashlib
import json
import sqlite3
from uuid import uuid4

from commissioning import _now, _request, _text, _token
from mandates import Conflict, canonical


def digest(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def fields(body, required, optional=()):
    if not isinstance(body,dict) or not set(required)<=set(body)<=set(required)|set(optional):
        raise ValueError('Unexpected or missing template command fields')
    _token(body)


def terms(value):
    if not isinstance(value,dict) or 'token' in value or 'issuer_wallet' in value:
        raise ValueError('Template terms must be an unsigned request without a wallet or request token')
    normalized = _request({**value,'token':'validate-template'})
    normalized.pop('issuer_wallet')
    return normalized


def number(value):
    if type(value) is int and value > 0:
        return value
    if isinstance(value,str) and value.isascii() and value.isdecimal() and 0<len(value)<10 and str(int(value))==value and int(value)>0:
        return int(value)
    raise ValueError('Choose a positive template version')


class IssuerTemplates:
    def __init__(self, database, commissions):
        self.database, self.commissions = database, commissions
        with closing(self.db()) as conn, conn:
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS issuer_template_versions(
                    template_id TEXT NOT NULL, version INTEGER NOT NULL, label TEXT NOT NULL,
                    terms TEXT NOT NULL, digest TEXT NOT NULL, origin TEXT NOT NULL, created_at TEXT NOT NULL,
                    PRIMARY KEY(template_id, version));
                CREATE TABLE IF NOT EXISTS issuer_template_commands(
                    token TEXT PRIMARY KEY, digest TEXT NOT NULL, response TEXT);
                CREATE TABLE IF NOT EXISTS issuer_template_requests(
                    request_id TEXT PRIMARY KEY, template_id TEXT NOT NULL, version INTEGER NOT NULL,
                    actual_digest TEXT NOT NULL, created_at TEXT NOT NULL);
            """)

    def db(self):
        conn=connect_product_journal(self.database, tables=('issuer_template_versions', 'issuer_template_commands', 'issuer_template_requests'),timeout=20)
        conn.row_factory=sqlite3.Row
        return conn

    @staticmethod
    def _row(conn, identifier, version=None):
        if not isinstance(identifier,str):
            raise ValueError('Supply a template ID')
        if version is None:
            row=conn.execute('SELECT * FROM issuer_template_versions WHERE template_id=? ORDER BY version DESC LIMIT 1',(identifier,)).fetchone()
        else:
            row=conn.execute('SELECT * FROM issuer_template_versions WHERE template_id=? AND version=?',(identifier,number(version))).fetchone()
        if row is None:
            raise KeyError('Unknown issuer template or version')
        return row

    @staticmethod
    def _public(row):
        return {'id':row['template_id'],'version':row['version'],'label':row['label'],'terms':json.loads(row['terms']),
                'terms_sha256':row['digest'],'origin':json.loads(row['origin']),'created_at':row['created_at']}

    def list(self):
        with closing(self.db()) as conn:
            rows=conn.execute("""SELECT v.template_id,v.version,v.label,v.created_at,v.terms,
                        (SELECT count(*) FROM issuer_template_requests u WHERE u.template_id=v.template_id) AS uses
                    FROM issuer_template_versions v
                    JOIN (SELECT template_id,MAX(version) AS latest FROM issuer_template_versions GROUP BY template_id) m
                      ON v.template_id=m.template_id AND v.version=m.latest
                    ORDER BY v.created_at DESC""")
            return {'templates':[{'id':r['template_id'],'version':r['version'],'label':r['label'],'updated':r['created_at'],
                                  'issuer':json.loads(r['terms'])['issuer'],'requests_created':r['uses']} for r in rows]}

    def get(self, identifier, version=None):
        with closing(self.db()) as conn:
            conn.execute('BEGIN')
            record=self._public(self._row(conn,identifier,version))
            record['versions']=[dict(r) for r in conn.execute(
                'SELECT version,label,digest AS terms_sha256,created_at FROM issuer_template_versions WHERE template_id=? ORDER BY version DESC',(identifier,))]
            record['requests']=[dict(r) for r in conn.execute(
                'SELECT request_id,version,actual_digest AS request_terms_sha256,created_at FROM issuer_template_requests WHERE template_id=? AND version=? ORDER BY created_at DESC',(identifier,record['version']))]
            return record

    def origin(self, identifier):
        with closing(self.db()) as conn:
            row=conn.execute("""SELECT u.template_id,u.version,u.actual_digest AS request_terms_sha256,
                                v.digest AS template_terms_sha256,v.label
                                FROM issuer_template_requests u JOIN issuer_template_versions v
                                ON v.template_id=u.template_id AND v.version=u.version WHERE u.request_id=?""",(identifier,)).fetchone()
        return {'origin':dict(row) if row else None}

    def _append(self,conn,identifier,version,label,content,origin):
        content=terms(content);label=_text(label,'template label',100)
        conn.execute('INSERT INTO issuer_template_versions VALUES(?,?,?,?,?,?,?)',
                     (identifier,version,label,canonical(content),digest(content),canonical(origin),_now()))
        return self._public(self._row(conn,identifier,version))

    @staticmethod
    def _command(conn,token,request_digest):
        row=conn.execute('SELECT digest,response FROM issuer_template_commands WHERE token=?',(token,)).fetchone()
        if row and row['digest']!=request_digest:
            raise Conflict('Template command token was used for different inputs')
        return row

    def _write(self,kind,body,create):
        key=digest([kind,body])
        with closing(self.db()) as conn,conn:
            conn.execute('BEGIN IMMEDIATE')
            prior=self._command(conn,body['token'],key)
            if prior:
                return json.loads(prior['response'])
            result=create(conn)
            conn.execute('INSERT INTO issuer_template_commands VALUES(?,?,?)',(body['token'],key,canonical(result)))
            return result

    def save(self,body):
        fields(body,('source_id','source_revision','label','token'))
        def save(conn):
            if journal_configured():
                from commission_journal import open_journal
                raw, _ = open_journal(self.database).read_state(body['source_id'])
            else:
                row = conn.execute('SELECT state FROM commissions WHERE id=?',(body['source_id'],)).fetchone()
                raw = row['state'] if row else None
            if not raw:
                raise KeyError('Unknown source request')
            w=json.loads(raw)
            if number(body['source_revision'])!=w['revision']:
                raise Conflict('The source request changed. Reload it before saving its terms.')
            if journal_configured():
                conn.watch_commission(w['id'], w['revision'])
            source=dict(w['request'])
            source.pop('issuer_wallet',None)
            origin={'kind':'request','request_id':w['id'],'request_revision':w['revision']}
            return self._append(conn,uuid4().hex,1,body['label'],source,origin)
        return self._write('save',body,save)

    def revise(self,body):
        fields(body,('id','version','label','terms','token'))
        def revise(conn):
            current=self._row(conn,body['id'])
            if number(body['version'])!=current['version']:
                raise Conflict('This template has a newer version. Reload before editing.')
            return self._append(conn,body['id'],current['version']+1,body['label'],body['terms'],
                                {'kind':'revision','template_id':body['id'],'version':current['version']})
        return self._write('revise',body,revise)

    def duplicate(self,body):
        fields(body,('id','version','label','token'))
        def duplicate(conn):
            original=self._public(self._row(conn,body['id'],body['version']))
            return self._append(conn,uuid4().hex,1,body['label'],original['terms'],
                                {'kind':'copy','template_id':body['id'],'version':original['version']})
        return self._write('duplicate',body,duplicate)

    def instantiate(self,body):
        fields(body,('id','version','token'),('terms','issuer_wallet'))
        key=digest(['instantiate',body])
        with closing(self.db()) as conn,conn:
            conn.execute('BEGIN IMMEDIATE')
            prior=self._command(conn,body['token'],key)
            if prior and prior['response']:
                return json.loads(prior['response'])
            template=self._public(self._row(conn,body['id'],body['version']))
            proposed=terms(body.get('terms',template['terms']))
            # A stable native creation token allows recovery between the two SQLite commits.
            command={**proposed,'token':'issuer-template-'+digest(body['token'])}
            if body.get('issuer_wallet') is not None:
                command['issuer_wallet']=body['issuer_wallet']
            _request(command)
            if not prior:
                conn.execute('INSERT INTO issuer_template_commands VALUES(?,?,NULL)',(body['token'],key))
        result=self.commissions.create(command)
        with closing(self.db()) as conn,conn:
            conn.execute('BEGIN IMMEDIATE')
            prior=self._command(conn,body['token'],key)
            if prior['response']:
                return json.loads(prior['response'])
            response={'template_id':template['id'],'template_version':template['version'],'template_terms_sha256':template['terms_sha256'],
                      'request_id':result['id'],'request_terms_sha256':digest(proposed),'request_revision':result['revision']}
            conn.execute('INSERT INTO issuer_template_requests VALUES(?,?,?,?,?)',
                         (result['id'],template['id'],template['version'],digest(proposed),_now()))
            conn.execute('UPDATE issuer_template_commands SET response=? WHERE token=?',(canonical(response),body['token']))
            return response
