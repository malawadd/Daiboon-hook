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
from market_finance import CLAIM, SWAP, TRANSFER, addr, customer_settlements, decoded_movements, topic
from trader_market import _trade, _transferred
from pilot_trial import _stage_receipts


TX = re.compile(r'0x[0-9a-fA-F]{64}')
OBSERVATIONS = {'quote','refresh','provider_prepare'}
SIMULATIONS = {'compare','evaluate'}
AUTHORITY = {'accept', 'end', 'launch', 'operate', 'outage', 'provider_approval', 'renew', 'replace', 'select'}
MONEY = {'claim', 'close', 'trade'}
INITIALIZE = topic('Initialize(bytes32,address,address,uint24,int24,address,uint160,int24)')
APPROVAL = topic('Approval(address,address,uint256)')
JOURNALS = {
    'case': 'casebook', 'command': 'commission_attempts', 'quote': 'customer_quotes',
    'order': 'customer_orders', 'refusal': 'quote_refusals', 'intent': 'wallet_intents',
    'report': 'evaluation_reports',
}


def activity_query(service, path, params):
    def optional(name):
        values = params.get(name, [])
        if len(values) > 1:
            raise ValueError('Provide one ' + name)
        return values[0] if values else None

    identifier = optional('id')
    if not identifier:
        raise ValueError('Provide id')
    if path == '/api/activity-event':
        return service.event(identifier, optional('event'), optional('log'))
    return service.feed(identifier, **{key: optional(key) for key in ('role', 'action', 'kind', 'cursor', 'status', 'lane')})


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
    details = details or {}
    lane = 'money' if details.get('movements') or action in MONEY else (
        'authority' if action in AUTHORITY or action == 'provider_submit' else 'desk')
    return dict(key=key,at=at,action=action,kind=kind,status=status,role=role,summary=summary,revision=revision,
                block=block,block_hash=block_hash,tx_hash=tx_hash,details=details,lane=lane)


def tx_rows(w,history):
    market=w['market']
    effects=defaultdict(list)
    if market:
        for action in history:
            if action.get('receipts') and not _stage_receipts(action,market,w['id']):
                raise Conflict("A saved receipt does not match this commission. Reconcile its action before viewing the audit.")
        try:
            for entry in decoded_movements(market,history):
                effects[entry['tx_hash'].lower()].append({k:v for k,v in entry.items() if k not in
                                                          ('tx_hash','block','block_hash','recorded_at','revision','action','signer')})
            settlements = {item['tx_hash'].lower(): item for item in customer_settlements(market, history)}
        except ValueError as exc:
            raise Conflict(str(exc)) from exc
    else:
        settlements = {}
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
        if action == 'outage':
            base.update(operator_role=result.get('operator'), scope=result.get('scope'))
        if action == 'replace':
            base.update({key:result[key] for key in ('previousOperator','currentOperator','oldEpoch','newEpoch') if key in result})
        if result.get('step'):
            base['step'] = result['step']
        if consent and consent['action']==action:
            e=consent['evidence']
            base['issuer_consent']={'role':'issuer','wallet':e['issuer_wallet'],'terms_sha256':e['terms_sha256'],
                                    'scheme':e['scheme'],'authorized_revision':consent['revision']}
        for r in txs:
            key=r['transactionHash'].lower()
            if key in receipts:continue
            extra=dict(base,gas_used=str(r['gasUsed']),sender=r.get('signer'),movements=effects.get(key,[]))
            if key in settlements:
                extra['settlement'] = settlements[key]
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


def receipt_logs(receipt, market):
    from market_graph import EVENT_TOPICS

    contracts = {name: value['address'].lower() for name, value in (market or {}).get('contracts', {}).items()}
    tokens = {contracts[name]: name for name in ('asset', 'quote') if name in contracts}
    logs = []
    for log in receipt['logs']:
        signature, *indexed = log['topics'] or ['']
        signature = signature.lower()
        contract = log['address'].lower()
        name, fields = 'Contract event', {}
        match = EVENT_TOPICS.get(signature)
        if match and contract == contracts.get(match[1]):
            _, scope, label = match
            if scope != 'hook' or indexed and indexed[0].lower() == market['poolId'].lower():
                name = label
        if signature in (TRANSFER, APPROVAL) and contract in tokens:
            name = 'Transfer' if signature == TRANSFER else 'Approval'
            if len(indexed) == 2 and len(log['data']) == 66:
                fields = {'unit': tokens[contract], 'amount_raw': str(int(log['data'], 16)),
                          'from': addr(indexed[0]), 'to': addr(indexed[1])}
        elif signature == CLAIM and contract == contracts.get('escrow'):
            name = 'Claimed'
            if len(indexed) == 2 and len(log['data']) == 66:
                fields = {'agreement_id': str(int(indexed[0], 16)), 'to': addr(indexed[1]),
                          'amount_raw': str(int(log['data'], 16)), 'unit': 'quote'}
        elif signature in (INITIALIZE, SWAP) and contract == contracts.get('manager') and indexed and indexed[0].lower() == market['poolId'].lower():
            name = 'Initialize' if signature == INITIALIZE else 'Swap'
            fields = {'pool_id': indexed[0]}
        elif match and name == match[2]:
            kind = match[0]
            if kind == 'accepted' and len(indexed) == 2:
                name = 'OperatorAccepted'
                fields = {'previous_operator': addr(indexed[0]), 'current_operator': addr(indexed[1]),
                          'epoch': str(int(log['data'], 16))}
            elif kind == 'cancelled' and len(indexed) == 1:
                name = 'Cancelled'
                fields = {'agreement_id': str(int(indexed[0], 16))}
                if len(log['data']) == 130:
                    fields.update(earned_raw=str(int(log['data'][2:66], 16)),
                                  released_raw=str(int(log['data'][66:], 16)), unit='quote')
            elif kind == 'fee' and len(log['data']) == 66:
                name = 'FeeChanged'
                fields = {'pool_id': indexed[0], 'fee_pips': int(log['data'], 16)}
            elif kind in ('flow','position') and len(indexed)==1:
                payload=bytes.fromhex(log['data'][2:])
                size=3 if kind=='flow' else 5
                if len(payload)==32*size:
                    words=[int.from_bytes(payload[i*32:(i+1)*32], 'big', signed=kind=='position' or i!=1) for i in range(size)]
                    if kind=='flow':
                        name='FlowAccounted'
                        fields={'pool_id':indexed[0],'quote_delta_raw':str(words[0]),'protocol_fee_raw':str(words[1]),'net_outflow_raw':str(words[2])}
                    else:
                        name='PositionChanged'
                        fields={'position_id':indexed[0],'tick_lower':words[0],'tick_upper':words[1],
                                'liquidity_delta':str(words[2]),'amount0_raw':str(words[3]),'amount1_raw':str(words[4])}
        logs.append({**log, 'name': name, 'fields': fields})
    return logs


def role_wallet(market, role):
    return (market or {}).get('roles', {}).get(role)


def historical_context(journal, w, event, logs, events):
    """Describe the selected event using the balances and roles saved at its revision."""
    from market_finance import observation
    from market_graph import role_label, same_address, snapshot

    revision = event['revision']
    action = event['action']
    if revision is None or action not in ('outage', 'replace', 'launch'):
        return {}
    history = w['history']
    if action == 'outage':
        result = history[revision - 1].get('result') or {}
        context = {'actor_role': role_label(event['role']), 'operator_role': role_label(result.get('operator')),
                   'observed_block': result.get('observed_block'), 'authority_effect': result.get('scope')}
        try:
            market = snapshot(journal, w, revision)['market']
        except Conflict:
            return {**context, 'snapshot_unavailable': True}
        if market:
            context.update(actor=role_wallet(market, event['role']), operator=market['vault']['operator'],
                           epoch=market['vault']['epoch'])
        return context
    if action == 'launch':
        init = next((log for log in logs if log['name'] == 'Initialize'), None)
        if not init:
            return {}
        context = {'pool_id': init['fields']['pool_id'], 'initialize_log': init['index']}
        if fee := next((log for log in logs if log['name'] == 'FeeChanged'), None):
            context.update(fee_pips=fee['fields']['fee_pips'], fee_log=fee['index'])
        return context

    accepted = next((log for log in logs if log['name'] == 'OperatorAccepted'), None)
    if not accepted:
        return {}
    context = {**accepted['fields'], 'appointment_log': accepted['index']}
    cancelled = [log for log in logs if log['name'] == 'Cancelled']
    if cancelled:
        agreements = [log['fields']['agreement_id'] for log in cancelled]
        context['cancellations'] = [{'agreement_id': log['fields']['agreement_id'], 'index': log['index']}
                                    for log in cancelled]
        for later in reversed(events):
            if (later['revision'] or 0) <= revision:
                continue
            payment = next((movement for movement in (later['details'].get('movements') or [])
                            if movement['kind'] == 'provider_payment' and movement['agreement_id'] in agreements
                            and same_address(movement['to'], context['previous_operator'])), None)
            if payment:
                context['later_payment'] = {'key': later['key'], 'revision': later['revision'],
                                            'index': payment['log_index'], 'amount_raw': payment['amount_raw']}
                break
    try:
        before = snapshot(journal, w, revision - 1)['market']
        after = snapshot(journal, w, revision)['market']
    except Conflict:
        return {**context, 'snapshot_unavailable': True}
    if before and after:
        def summary(market, selected):
            return {'revision': selected, 'block': market['blockNumber'], 'pool_id': market['poolId'],
                    'network': market['networkIdentity'], 'manager': market['contracts']['manager']['address'],
                    'vault': market['contracts']['vault']['address'], 'positions': market['vault']['positions'], 'escrow_raw': observation(market)['escrow_raw'],
                    'epoch': market['vault']['epoch']}
        context.update(before=summary(before, revision - 1), after=summary(after, revision))
        context['same_pool'] = all(context['before'][key].lower() == context['after'][key].lower()
                                   for key in ('network', 'manager', 'pool_id'))
        context['same_positions'] = (context['same_pool'] and same_address(context['before']['vault'], context['after']['vault'])
                                     and before['vault']['positions'] == after['vault']['positions'])
        for name, market in (('previous', before), ('current', after)):
            role = next((role for role, wallet in market['roles'].items() if same_address(wallet, context[name + '_operator'])), None)
            context[name + '_role'] = role_label(role)
    return context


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
        market = w.get('market') or {}
        info={'id':w['id'],'title':w['request']['title'],'revision':w['revision'],'status':w['status'],
              'pool_id':market.get('poolId'),'network':market.get('networkIdentity'),
              'symbols':{'asset':market.get('symbol'),'quote':'dUSD'}, 'decimals':{'asset':6,'quote':6}}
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
        return journal,w,info,events,receipts

    def feed(self,identifier,role=None,action=None,kind=None,cursor=None,status=None,lane=None):
        _,_,info,events,_=self._read(identifier)
        filters={'role':role,'action':action,'kind':kind,'status':status}
        options={k:sorted({e[k] for e in events}) for k in filters}
        counts = {item: 0 for item in ('desk', 'authority', 'money')}
        filtered = [e for e in events if all(not v or e[k] == v for k, v in filters.items())]
        for event in filtered:
            counts[event['lane']] += 1
        matches = [event for event in filtered if not lane or event['lane'] == lane]
        index=0
        if cursor:
            index=next((i+1 for i,e in enumerate(matches) if e['key']==cursor),None)
            if index is None:raise Conflict('The activity cursor is no longer available with these filters. Reload the feed.')
        page=matches[index:index+40]
        return {'market':info,'options':options,'lanes':counts,'events':page,'matched':len(matches),'total':len(events),
                'next_cursor':page[-1]['key'] if index+len(page)<len(matches) else None}

    def _verify(self, stored):
        tx_hash = stored['transactionHash']
        verification={'status':'stored','source':'commission_journal'}
        if self.node:
            try:
                with self.node.lock.read():
                    tx=self.node.rpc('eth_getTransactionReceipt',tx_hash)
                    block=self.node.rpc('eth_getBlockByNumber',hex(stored['blockNumber']),False)
            except (OSError, RuntimeError):
                return {'status':'unavailable','source':'commission_journal'}
            agrees=verify_retained_receipt(stored,tx,block)
            verification={'status':'canonical' if agrees else 'mismatch','source':'private_rpc','chain_id':31337}
            if agrees:
                verification.update(recipient=tx.get('to'),created=tx.get('contractAddress'),chain_timestamp=int(block['timestamp'],16))
        return verification

    def receipt(self,identifier,tx_hash):
        if not isinstance(tx_hash,str) or not TX.fullmatch(tx_hash):raise ValueError('Enter a 32-byte transaction hash')
        w,info=self._commission(open_journal(self.database),identifier)
        _,receipts=tx_rows(w,w['history'])
        match=receipts.get(tx_hash.lower())
        if not match:raise KeyError('The selected market has no retained receipt for this hash')
        event,stored=match
        return {'market':info,'entry':event,'receipt':stored,'verification':self._verify(stored)}

    def event(self, identifier, key, log=None):
        if not isinstance(key, str) or not key or len(key) > 200:
            raise ValueError('Provide an activity event ID')
        if key.startswith('tx:'):
            key = key.lower()
            if not TX.fullmatch(key[3:]):
                raise ValueError('Enter a 32-byte transaction hash')
        if log is not None and (not key.startswith('tx:') or not re.fullmatch(r'0|[1-9][0-9]{0,9}', str(log))):
            raise ValueError('Choose a nonnegative receipt log index for a transaction')
        journal,w,info,events,receipts = self._read(identifier)
        entry = next((event for event in events if event['key'] == key), None)
        if not entry:
            raise KeyError('The selected market has no activity for this event ID')
        stored = receipts[key[3:]][1] if entry['tx_hash'] else None
        logs = receipt_logs(stored, w['market']) if stored else []
        selected = next((item for item in logs if item['index'] == int(log)), None) if log is not None else None
        source = JOURNALS.get(key.partition(':')[0], 'commission_journal')
        return {'market':info,'entry':entry,'receipt':stored,'logs':logs,'selected_log':selected,
                'verification':self._verify(stored) if stored else {'status':'journal','source':source},
                'context':historical_context(journal,w,entry,logs,events)}

    def export(self,identifier):
        _,_,info,events,receipts=self._read(identifier)
        record={'schema':'omo.market-activity.v1','market':info,'events':events,
                'receipts':{h:v[1] for h,v in receipts.items()},
                'source':'Saved desk decisions, test-chain receipts, customer tickets, case records and saved rehearsal results. Historical tickets without a recorded issue time are shown undated.'}
        record['sha256']=sha256(canonical(record).encode()).hexdigest()
        return record
