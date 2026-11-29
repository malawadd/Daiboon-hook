"""Run and retain frozen policy comparisons on the selected private v4 market."""
from product_journal import connect as connect_product_journal

from contextlib import closing
from datetime import datetime, timezone
import gzip
import hashlib
import json
from pathlib import Path
import re
import zlib

from commissioning import _active_role
from mandates import Conflict, canonical

FOLDER = Path(__file__).resolve().parents[1] / 'commissioning-evaluation/workloads'
MANIFEST = (FOLDER / 'commissioning-v1.json').read_bytes()
MANIFEST_SHA = hashlib.sha256(MANIFEST).hexdigest()
WORKLOADS = json.loads(MANIFEST)['workloads']


def digest(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def candidates(w):
    return [o for o in w['offers'] if o['strategy'] in ('inventory','external') and o['eligible']]


def available(w):
    return not w.get('pending_token') and any(a['action']=='compare' for a in w['allowed_actions'])


class EvaluationStudio:
    def __init__(self, database, commission_service, node):
        self.database=database
        self.service=commission_service
        self.node=node
        with closing(self._connect()) as db, db:
            db.execute('''CREATE TABLE IF NOT EXISTS evaluation_reports (
                id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, command_hash TEXT NOT NULL,
                summary TEXT NOT NULL, content BLOB NOT NULL)''')
            db.execute('''CREATE TABLE IF NOT EXISTS evaluation_tokens(
                token TEXT PRIMARY KEY,command_hash TEXT NOT NULL,report_id TEXT NOT NULL)''')

    def _connect(self):
        return connect_product_journal(self.database, tables=('evaluation_reports', 'evaluation_tokens'),timeout=30)

    def catalog(self):
        markets=[]
        for card in self.service.list()['requests']:
            w=self.service.get(card['id'])
            if available(w):
                markets.append(dict(id=w['id'],title=card['title'],revision=w['revision'],pool=w['market']['poolId'],
                    candidates=[dict(id=o['id'],name=o['name']) for o in candidates(w)],selected=(w.get('selection') or {}).get('offer_id')))
        with closing(self._connect()) as db:
            reports=[json.loads(r[0]) for r in db.execute('SELECT summary FROM evaluation_reports ORDER BY rowid DESC')]
        return dict(markets=markets,workloads=[dict(id=key,title=s['title'],description=s['description'],orders=len(s['steps']) if 'steps' in s else s['generator']['orders'])
                   for key,s in WORKLOADS.items()],manifest_sha256=MANIFEST_SHA,reports=reports,connected=self.node is not None)

    def get(self, identifier):
        if identifier=='sample':
            sample=json.loads(gzip.decompress((FOLDER.parent/'studio-whipsaw.json.gz').read_bytes()))
            if digest(sample['report'])!=sample['id']:raise ValueError('Recorded example digest mismatch')
            return sample
        if not isinstance(identifier,str) or not re.fullmatch(r'[a-f0-9]{64}',identifier):
            raise ValueError('Enter a saved evaluation ID')
        with closing(self._connect()) as db:
            row=db.execute('SELECT content FROM evaluation_reports WHERE id=?',(identifier,)).fetchone()
        if not row:raise KeyError('Unknown evaluation')
        report=json.loads(zlib.decompress(row[0]))
        if digest(report)!=identifier:raise ValueError('Saved evaluation digest mismatch')
        return {'id':identifier,'report':report}

    def _existing(self,token,fingerprint):
        with closing(self._connect()) as db:
            row=db.execute('SELECT r.id,t.command_hash,r.summary FROM evaluation_tokens t JOIN evaluation_reports r ON r.id=t.report_id WHERE t.token=?',(token,)).fetchone()
        if row and row[1]!=fingerprint:raise Conflict('Evaluation token already used for different terms')
        if row:return json.loads(row[2])

    def run(self, body):
        if set(body)!={'id','revision','offer_id','workload','token','manifest_sha256'}:
            raise ValueError('Choose a market, policy and published workload')
        if type(body['revision']) is not int or not isinstance(body['token'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,120}',body['token']):
            raise ValueError('Invalid market revision or replay token')
        if not all(isinstance(body[k],str) for k in ('id','offer_id','workload','manifest_sha256')):
            raise ValueError('Invalid evaluation terms')
        definition=WORKLOADS.get(body['workload'])
        if not definition or body['manifest_sha256']!=MANIFEST_SHA:raise Conflict('Reload the published workload manifest')
        fingerprint=digest(body)
        existing=self._existing(body['token'],fingerprint)
        if existing:return existing
        if not self.node:raise ValueError('Launch the private platform to run a new comparison')
        with self.node.lock:
            existing=self._existing(body['token'],fingerprint)
            if existing:return existing
            w=self.service.get(body['id'])
            if w['revision']!=body['revision'] or not available(w):raise Conflict('Market changed or cannot currently be evaluated')
            offer=next((o for o in candidates(w) if o['id']==body['offer_id']),None)
            if not offer:raise ValueError('Select an eligible supplier policy')
            market=w['market']
            passive=next(o for o in w['offers'] if o['id']=='range')
            cmd=dict(action='compareOffers',marketId=market['id'],role=_active_role(market),strategy=offer['id'],
                candidateCapBps=min(offer['max_deploy_bps'],w['request']['max_deploy_bps']),
                passiveCapBps=min(passive['max_deploy_bps'],w['request']['max_deploy_bps']),workloadId=body['workload'],
                manifestSha256=MANIFEST_SHA,requestId='studio:'+body['token'])
            if offer['strategy']=='external':cmd['parameters']=offer['parameters']
            result=self.node.run(cmd)
            if not result.get('ok'):raise Conflict((result.get('error') or {}).get('message','Private evaluation failed'))
            output=result['result']
            if result['receipts'] or not output['restoredState']['verified'] or len(output['branches'])!=3 or not all(b['restoredState']['verified'] for b in output['branches']):
                raise ValueError('Incomplete snapshot restoration')
            report=dict(schema='omo.evaluation.v1',commission_id=w['id'],revision=w['revision'],market_title=w['request']['title'],
                        candidate=offer['name'],offer_sha256=offer['sha256'],candidate_daily_retainer_raw=offer['daily_price'],
                        workload=definition,measurement=output)
            identifier=digest(report)
            summary=dict(id=identifier,commission_id=w['id'],title=w['request']['title'],candidate=offer['name'],
                         workload=definition['title'],recorded_at=datetime.now(timezone.utc).isoformat(timespec='seconds'))
            encoded=zlib.compress(canonical(report).encode(),6)
            with closing(self._connect()) as db, db:
                db.execute('INSERT OR IGNORE INTO evaluation_reports VALUES(?,?,?,?,?)',
                           (identifier,body['token'],fingerprint,canonical(summary),encoded))
                db.execute('INSERT OR IGNORE INTO evaluation_tokens VALUES(?,?,?)',(body['token'],fingerprint,identifier))
                matched=db.execute('SELECT command_hash,report_id FROM evaluation_tokens WHERE token=?',(body['token'],)).fetchone()
                if matched!=(fingerprint,identifier):raise Conflict('Conflicting evaluation token')
                saved=db.execute('SELECT id,summary FROM evaluation_reports WHERE id=?',(identifier,)).fetchall()
                if len(saved)!=1 or saved[0][0]!=identifier:raise Conflict('Conflicting evaluation result')
            return json.loads(saved[0][1])
