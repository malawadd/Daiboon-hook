"""Manage registered local capital owners and their separately held test wallets."""
from product_journal import connect as connect_product_journal, journal_configured

from contextlib import closing
import hashlib
import re
import sqlite3
import json

from mandates import Conflict


def prepare_tables(db):
    db.execute('''CREATE TABLE IF NOT EXISTS issuer_accounts(
        role TEXT PRIMARY KEY,name TEXT NOT NULL,name_key TEXT UNIQUE NOT NULL,
        token TEXT UNIQUE NOT NULL,address TEXT NOT NULL UNIQUE)''')


def named_role(value):
    return isinstance(value,str) and re.fullmatch(r'issuer_[0-9a-f]{24}',value) is not None


def check_registered(db,role):
    if role in ('issuer','issuer2'):return
    if not named_role(role) or not db.execute('SELECT 1 FROM issuer_accounts WHERE role=?',(role,)).fetchone():
        raise ValueError('Select a registered issuer capital owner')


def registered_issuer(database, role):
    if not named_role(role):
        raise ValueError('Select a registered issuer capital owner')
    with closing(connect_product_journal(database, tables=('issuer_accounts',))) as db:
        owner = db.execute('SELECT name,address FROM issuer_accounts WHERE role=?', (role,)).fetchone()
    if not owner:
        raise ValueError('Select a registered issuer capital owner')
    return {'role': role, 'name': owner[0], 'address': owner[1]}


class IssuerAccounts:
    def __init__(self,database,node):
        self.database,self.node=database,node
        with closing(connect_product_journal(database, tables=('issuer_accounts',))) as db,db:prepare_tables(db)

    def _connect(self):
        db=connect_product_journal(self.database, tables=('issuer_accounts',),timeout=30);db.row_factory=sqlite3.Row
        return db

    def list(self):
        builtin={}
        if self.node:
            with self.node.lock:
                path=self.node.directory/'network.json'
                if path.exists():builtin=json.loads(path.read_bytes()).get('roles',{})
        with closing(self._connect()) as db:
            if not builtin:
                if journal_configured():
                    from commission_journal import open_journal
                    states = (state for state, _ in open_journal(self.database).states())
                elif db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='commissions'").fetchone():
                    states = (record for record, in db.execute('SELECT state FROM commissions ORDER BY rowid DESC'))
                else:
                    states = ()
                for record in states:
                    market=json.loads(record).get('market')
                    if market:
                        builtin=market['roles']
                        break
            rows=[dict(r) for r in db.execute('SELECT role,name,address FROM issuer_accounts ORDER BY name_key')]
        defaults=[dict(role=role,name=name,address=builtin.get(role)) for role,name in [('issuer','Issuer 1'),('issuer2','Issuer 2')]]
        return {'accounts':defaults+rows,'connected':bool(self.node)}

    def create(self,body):
        if set(body)!={'name','token'} or not isinstance(body['name'],str) or not 2<=len(body['name'].strip())<=70:
            raise ValueError('Enter a capital owner name between 2 and 70 characters')
        name=body['name'].strip()
        if any(ord(c)<32 for c in name) or name.casefold() in ('issuer 1','issuer 2'):raise ValueError('Choose a distinct capital owner name')
        token=body['token']
        if not isinstance(token,str) or not re.fullmatch(r'[A-Za-z0-9_.:-]{8,120}',token):raise ValueError('Invalid creation token')
        role='issuer_'+hashlib.sha256(('omo-capital-owner|'+token).encode()).hexdigest()[:24]
        if not self.node:raise ValueError('Launch private commissioning to register a capital owner wallet')
        with self.node.lock,closing(self._connect()) as db,db:
            prior=db.execute('SELECT role,name,address FROM issuer_accounts WHERE token=?',(token,)).fetchone()
            if prior:
                if prior['name']!=name:raise Conflict('Creation token names a different owner')
                return dict(prior)
            if db.execute('SELECT 1 FROM issuer_accounts WHERE name_key=?',(name.casefold(),)).fetchone():
                raise Conflict('A capital owner already uses that name')
            result=self.node.run({'action':'registerIssuer','issuerRole':role,'requestId':'owner-registration:'+token})
            if not result.get('ok'):raise ValueError((result.get('error') or {}).get('message','Could not register issuer'))
            address=result['result']['address']
            if result['result']['role']!=role or not re.fullmatch(r'0x[0-9a-fA-F]{40}',address) or int(address,16)==0:
                raise ValueError('Signer did not provide the expected owner address')
            db.execute('INSERT INTO issuer_accounts VALUES(?,?,?,?,?)',(role,name,name.casefold(),token,address))
            return dict(role=role,name=name,address=address)
