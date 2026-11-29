"""Read-only issuer audit across commissioning, customer tickets and the operating casebook."""
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
import json
import re
import sqlite3

from commission_journal import open_journal, use_convex
from mandates import Conflict, canonical
from market_finance import decoded_movements
from trader_market import _trade, _transferred
from pilot_trial import _stage_receipts


TX = re.compile(r'0x[0-9a-fA-F]{64}')
OBSERVATIONS = {'quote','refresh','provider_prepare'}
SIMULATIONS = {'compare','evaluate'}


def verify_retained_receipt(stored, tx, block):
    def logs_match(a, b):
        return (a['address'].lower()==b['address'].lower() and a['topics']==b['topics']
                and a['data'].lower()==b['data'].lower() and a['index']==int(b['logIndex'],16))

    return bool(tx and block and tx['transactionHash'].lower()==stored['transactionHash'].lower()
                and block['hash']==tx['blockHash']==stored['blockHash']
                and int(tx['blockNumber'],16)==stored['blockNumber'] and int(tx['status'],16)==stored['status']
                and int(tx['gasUsed'],16)==int(stored['gasUsed']) and tx['from'].lower()==stored['signer'].lower()
                and len(tx['logs'])==len(stored['logs'])
                and all(logs_match(a,b) for a,b in zip(stored['logs'],tx['logs'])))


def row(key,at,action,kind,status,role,summary,*,revision=None,block=None,block_hash=None,tx_hash=None,details=None):
    return dict(key=key,at=at,action=action,kind=kind,status=status,role=role,summary=summary,revision=revision,
                block=block,block_hash=block_hash,tx_hash=tx_hash,details=details or {})


def tx_rows(w,history):
    market=w['market']
    effects=defaultdict(list)
    if market:
        for action in history:
            if action.get('receipts') and not _stage_receipts(action,market,w['id']):
                raise Conflict("A saved receipt does not match this commission. Reconcile its action before viewing the audit.")
        for entry in decoded_movements(market,history):
            effects[entry['tx_hash'].lower()].append({k:v for k,v in entry.items() if k not in
                                                      ('tx_hash','block','block_hash','recorded_at','revision','action','signer')})
    events=[]
    receipts={}
    consent_by_revision={c['revision']+1:c for c in w.get('consents',[])}

    for h in history:
        action=h['action']
        result=h.get('result') or {}
        revision=h['revision']
        roles=h['role']
        body=h.get('body') or {}
        txs=[r for r in h.get('receipts',[]) if r.get('mined') and not r.get('ephemeral')]
        consent=consent_by_revision.get(revision)
        base={'requested_role':roles}
        if consent and consent['action']==action:
            e=consent['evidence']
            base['issuer_consent']={'role':'issuer','wallet':e['issuer_wallet'],'terms_sha256':e['terms_sha256'],
                                    'scheme':e['scheme'],'authorized_revision':consent['revision']}
        for r in txs:
            key=r['transactionHash'].lower()
            if key in receipts:continue
            extra=dict(base,gas_used=str(r['gasUsed']),sender=r.get('signer'),movements=effects.get(key,[]))
            if action=='trade' and result.get('receipt',{}).get('transactionHash','').lower()==key and market:
                order=_trade(h)
                debit=_transferred(r['logs'],market['contracts'][order['input_token']]['address'],order['trader'],False)
                credit=_transferred(r['logs'],market['contracts'][order['output_token']]['address'],order['trader'],True)
                extra['order']={'order_id':order['order_id'],'trader':order['trader'],'amount_in':order['amount_in'],
                                'amount_out':order['amount_out'],'minimum_out':order['minimum_out'],'input_token':order['input_token'],
                                'output_token':order['output_token'],'input_debited':str(debit),'output_credited':str(credit),
                                'transfers_match':debit==int(order['amount_in']) and credit==int(order['amount_out']) and credit>=int(order['minimum_out'])}
            event=row('tx:'+key,h['recorded_at'],action,'transaction','settled' if r['status']==1 else 'reverted',
                      r.get('role') or roles,r.get('label') or action,revision=revision,block=r['blockNumber'],
                      block_hash=r['blockHash'],tx_hash=key,details=extra)
            events.append(event)
            receipts[key]=(event,r)
        if not txs:
            kind='observation' if action in OBSERVATIONS else 'rehearsal' if action in SIMULATIONS else 'decision'
            status=result.get('decision') or 'recorded'
            for name in ('rationale','decision','offer_id','offer_sha256','provider_wallet','intentId','step','message'):
                if name in result and isinstance(result[name],(str,int)):base[name]=result[name]
                elif name in body and isinstance(body[name],(str,int)):base[name]=body[name]
            if action=='create':
                base['objective']=w['request']['objective']
            if action=='submit_provider_offer':
                offer=next((x for x in w['offers'] if x['id']==result.get('offer_id')),None)
                identity=(offer or {}).get('provider_identity') or {}
                base.update({k:identity[k] for k in ('execution_mode','provider_wallet','signed_offer_sha256','signed_revision') if k in identity})
            label=base.get('rationale') or action.replace('_',' ')
            events.append(row('commission:'+str(revision),h['recorded_at'],action,kind,status,roles,label,
                              revision=revision,block=h.get('block'),block_hash=h.get('block_hash'),details=base))
    return events,receipts


class ActivityFeed:
    def __init__(self,database,commission_service,node=None):
        self.database=database
        self.service=commission_service
        self.node=node

    def catalog(self):
        return self.service.list()

    @staticmethod
    def _commission(journal,identifier):
        saved,_=journal.read_state(identifier)
        if saved is None:raise KeyError('Unknown commission')
        w=json.loads(saved)
        info={'id':w['id'],'title':w['request']['title'],'revision':w['revision'],'status':w['status'],
              'pool_id':(w['market'] or {}).get('poolId'),'network':(w['market'] or {}).get('networkIdentity')}
        return w,info

    def _read(self,identifier):
        journal=open_journal(self.database)
        w,info=self._commission(journal,identifier)
        if use_convex():
            from product_journal import connect
            connection=connect(self.database, tables=('operator_cases','trader_quotes','trader_quote_refusals',
                                                      'customer_wallet_intents','evaluation_reports'), timeout=20)
        else:
            connection=sqlite3.connect(self.database,timeout=20)
        with closing(connection) as db:
            db.execute('BEGIN')
            tables={r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            events,receipts=tx_rows(w,w['history'])
            if 'operator_cases' in tables:
                for (state,) in db.execute('SELECT state FROM operator_cases WHERE commission_id=?',(identifier,)):
                    case=json.loads(state)
                    for change in case['events']:
                        events.append(row('case:'+case['id']+':'+str(change['revision']),change['at'],'case_'+change['action'],
                                          'incident',change['status'],'desk_staff',case['title'],
                                          details=dict(case_id=case['id'],case_revision=change['revision'],staff_label=change['actor'],
                                                       assignee=change.get('assignee'),note=change['note'])))
            for attempt in journal.attempts(identifier):
                if attempt['status'] not in ('pending','rolled_back'):continue
                digest=attempt['digest']
                invocation=json.loads(attempt['native']) if attempt['native'] else {}
                events.append(row('command:'+digest,None,invocation.get('action','runtime_attempt'),'command',attempt['status'],
                                  invocation.get('role','unrecorded'),
                                  'Private runtime command outcome',details={'command_digest':digest,'market_id':invocation.get('marketId')}))
            settled_orders={e['details']['order']['order_id'] for e in events if 'order' in e['details']}
            if 'trader_quotes' in tables:
                for ticket_id,payload,floor,raw_outcome in db.execute('SELECT id,payload,order_floor,outcome FROM trader_quotes WHERE commission_id=?',(identifier,)):
                    q=json.loads(payload)
                    events.append(row('quote:'+ticket_id,q.get('issued_at'),'quote_ticket','observation','quoted','trader','Customer quote issued',
                                      revision=q['revision'],block=q['block'],block_hash=q['block_hash'],
                                      details={k:q.get(k) for k in ('direction','amount','amount_out','trader','deadline','expires_at','pool_id')}))
                    if floor is not None:
                        outcome=json.loads(raw_outcome) if raw_outcome else {}
                        if ticket_id not in settled_orders:
                            status=outcome.get('status','pending')
                            extra={'quote_id':ticket_id,'minimum_out':floor,'reason':outcome.get('reason'),'code':outcome.get('code')}
                            events.append(row('order:'+ticket_id,outcome.get('recorded_at'),'order_attempt','order',status,
                                              'trader',outcome.get('reason') or 'Order awaiting reconciliation',revision=q['revision'],details=extra))
            if 'trader_quote_refusals' in tables:
                for (raw,) in db.execute('SELECT record FROM trader_quote_refusals WHERE commission_id=?',(identifier,)):
                    refusal=json.loads(raw)
                    events.append(row('refusal:'+refusal['id'],refusal.get('recorded_at'),'quote_request','observation',
                                      'refused','trader',refusal['reason'],
                                      details={k:refusal.get(k) for k in ('code','direction','amount','pool_id')}))
            if 'customer_wallet_intents' in tables:
                for intent_id,revision,raw in db.execute('SELECT id,revision,intent FROM customer_wallet_intents WHERE commission_id=?',(identifier,)):
                    intent=json.loads(raw)
                    issued=intent.get('issuedAt')
                    at=datetime.fromtimestamp(issued,timezone.utc).isoformat() if type(issued) is int else None
                    events.append(row('intent:'+intent_id,at,'prepare_'+intent['step'],'observation','prepared',
                                      'customer_'+intent['customer'].lower(),'Customer wallet prepared an instruction',
                                      revision=revision,block=intent.get('sourceNumber'),block_hash=intent.get('sourceBlock'),
                                      details={k:intent.get(k) for k in ('id','customer','step','direction','amount','output',
                                                                       'minimum','deadline','expiresAt','unsignedHash')}))
            if 'evaluation_reports' in tables:
                for (raw,) in db.execute('SELECT summary FROM evaluation_reports WHERE json_extract(summary,\'$.commission_id\')=?',(identifier,)):
                    report=json.loads(raw)
                    events.append(row('report:'+report['id'],report['recorded_at'],'evaluate','rehearsal','evaluated',w['request']['issuer'],
                                      report['workload'],details=dict(candidate=report['candidate'],report_id=report['id'])))
        events.sort(key=lambda e:(e['at'] or '',e['revision'] or 0,e['block'] or 0,e['key']),reverse=True)
        return info,events,receipts

    def feed(self,identifier,role=None,action=None,kind=None,cursor=None,status=None):
        info,events,_=self._read(identifier)
        filters={'role':role,'action':action,'kind':kind,'status':status}
        options={k:sorted({e[k] for e in events}) for k in filters}
        matches=[e for e in events if all(not v or e[k]==v for k,v in filters.items())]
        index=0
        if cursor:
            index=next((i+1 for i,e in enumerate(matches) if e['key']==cursor),None)
            if index is None:raise Conflict('The activity cursor is no longer available with these filters. Reload the feed.')
        page=matches[index:index+40]
        return {'market':info,'options':options,'events':page,'matched':len(matches),'total':len(events),
                'next_cursor':page[-1]['key'] if index+len(page)<len(matches) else None}

    def receipt(self,identifier,tx_hash):
        if not isinstance(tx_hash,str) or not TX.fullmatch(tx_hash):raise ValueError('Enter a 32-byte transaction hash')
        w,info=self._commission(open_journal(self.database),identifier)
        _,receipts=tx_rows(w,w['history'])
        match=receipts.get(tx_hash.lower())
        if not match:raise KeyError('The selected market has no retained receipt for this hash')
        event,stored=match
        verification={'status':'stored','source':'commission_journal'}
        if self.node:
            with self.node.lock.read():
                tx=self.node.rpc('eth_getTransactionReceipt',tx_hash)
                block=self.node.rpc('eth_getBlockByNumber',hex(stored['blockNumber']),False)
            agrees=verify_retained_receipt(stored,tx,block)
            verification={'status':'canonical' if agrees else 'mismatch','source':'private_rpc','chain_id':31337}
            if agrees:
                verification.update(recipient=tx.get('to'),created=tx.get('contractAddress'),chain_timestamp=int(block['timestamp'],16))
        return {'market':info,'entry':event,'receipt':stored,'verification':verification}

    def export(self,identifier):
        info,events,receipts=self._read(identifier)
        record={'schema':'omo.market-activity.v1','market':info,'events':events,
                'receipts':{h:v[1] for h,v in receipts.items()},
                'source':'Saved desk decisions, test-chain receipts, customer tickets, case records and saved rehearsal results. Historical tickets without a recorded issue time are shown undated.'}
        record['sha256']=sha256(canonical(record).encode()).hexdigest()
        return record
