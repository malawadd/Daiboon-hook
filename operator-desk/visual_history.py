"""Project a bounded range of saved revisions into evidence-linked market and role histories."""
from collections import defaultdict
from datetime import datetime
import json
import re
from pathlib import Path
from urllib.parse import urlencode

from activity_feed import receipt_logs, tx_rows
from commission_journal import open_journal

KINDS = {
    'trade':'trade', 'quote':'lifecycle', 'claim':'compensation', 'outage':'authority',
    'replace':'authority', 'accept':'authority', 'end':'authority', 'operate':'policy',
    'provider_prepare':'lifecycle', 'provider_submit':'authority', 'close':'capital',
    'provision':'lifecycle', 'launch':'lifecycle', 'create':'lifecycle', 'select':'authority',
    'submit_provider_offer':'lifecycle', 'review':'lifecycle', 'propose':'lifecycle',
    'renew':'authority', 'compare':'policy', 'assess':'lifecycle', 'refresh':'lifecycle',
}
MOVEMENT = {'provider_payment':('compensation','Provider payment'), 'service_refund':('capital','Service escrow refund'),
            'capital_recovery':('capital','Inventory returned to issuer'), 'capital_deposit':('capital','Issuer inventory deposited'),
            'service_funding':('capital','Service escrow funded'), 'collected_lp_fees':('capital','Liquidity fees collected')}
ADDRESS = re.compile(r'0x[0-9a-fA-F]{40}\Z')
ZERO = '0x' + '0'*40


def number(raw):
    whole, fraction = divmod(abs(int(raw)), 10**6)
    return ('-' if int(raw)<0 else '') + (f'{whole}.{fraction:06d}'.rstrip('0').rstrip('.'))


def project(saved, row):
    market = saved.get('market') or {}
    mid, rev, action = saved['id'], row['revision'], row['action']
    contracts = {k:v['address'].lower() for k,v in market.get('contracts',{}).items()}
    network = market.get('networkIdentity','')
    symbols = {'asset':market.get('symbol','asset'),'quote':'dUSD'}
    at = int(datetime.fromisoformat(row['recorded_at']).timestamp()*1000)
    streams = defaultdict(list)

    def wallet(addr, role):
        if isinstance(addr,str) and ADDRESS.fullmatch(addr) and addr.lower()!=ZERO:
            return {'id':network+':wallet:'+addr.lower(), 'label':addr[:8]+'…'+addr[-6:], 'role':role}

    def agreement(n):
        if n is not None and 'escrow' in contracts:
            return {'id':network+':agreement:'+contracts['escrow']+':'+str(n),'label':'Agreement '+str(n),'role':'service agreement'}

    def money(label,unit,raw):
        return {'label':label,'symbol':symbols[unit],'decimals':6,'raw':str(raw),
                'assetId':network+':token:'+contracts[unit]}

    events, receipts = tx_rows(saved, [row])
    for src in events:
        details, tx = src['details'],src.get('tx_hash')
        href='/desk/activity?'+urlencode({'id':mid,**({'tx':tx} if tx else {'event':src['key']})})
        proof = [{'label':'Retained receipt' if tx else 'Saved desk record','href':href}]
        refs, amounts = [], []
        kind = KINDS.get(action,'unknown')
        label = src['summary']
        description='Recorded by '+str(src['role'])+' during '+action.replace('_',' ')+'.'
        result=row.get('result') or {}
        status='retained' if tx else 'desk record'
        if src.get('block') is not None:
            description+=' Block '+str(src['block'])+'.'
        signer=details.get('sender')
        refs.append(wallet(signer,'signer'))
        if action in ('replace','outage'):
            label='Standby took over' if action=='replace' else 'Operator outage reported'
            if action=='replace':
                refs += [wallet(result.get('previousOperator'),'outgoing operator'),wallet(result.get('currentOperator'),'incoming operator')]
                description='Authority passed from '+str(result.get('previousOperator','unknown'))+' to '+str(result.get('currentOperator','unknown'))+'.'
            else:
                description=str(result.get('rationale') or label)+'. The report records an incident. Authority changes on acceptance.'
        logs=receipt_logs(receipts[tx][1],market) if tx else []
        for lg in logs:
            proof.append({'label':lg['name'],'href':href+'&log='+str(lg['index']),'logIndex':lg['index']})
            if lg['name'] in ('Claimed','Cancelled'): refs.append(agreement(lg['fields'].get('agreement_id')))
            if lg['name']=='PositionChanged' and 'position_id' in lg['fields']:
                pos=lg['fields']['position_id']
                refs.append({'id':network+':position:'+contracts['vault']+':'+pos,'label':'Position '+pos[:10],'role':'vault position'})
        pool=market.get('poolId')
        if pool and any(lg['name'] in ('Swap','Initialize','PositionChanged','FlowAccounted','FeeChanged') for lg in logs):
            refs.append({'id':network+':pool:'+contracts.get('manager','')+':'+pool.lower(),'label':saved['request']['title']+' pool','role':'v4 pool'})
        for mv in details.get('movements',[]):
            if mv['kind'] not in MOVEMENT: continue
            kind,label=MOVEMENT[mv['kind']]
            value=money(label,mv['unit'],mv['amount_raw'])
            transfer_index=mv['log_index']
            value['actionId']=f"{network}:{tx}:{transfer_index}:{mv['unit']}"
            value['logIndices']=[transfer_index]
            if mv.get('claim_log_index') is not None:
                value['logIndices'].append(mv['claim_log_index'])
            if mv.get('to'):
                value['recipient']=mv['to'].lower()
            if mv.get('agreement_id') is not None:
                value['agreement']=agreement(mv['agreement_id'])['id']
            amounts.append(value)
            refs.extend([wallet(mv.get('from'),'sender'),wallet(mv.get('to'),'recipient'),agreement(mv.get('agreement_id'))])
            description=label+' · '+number(mv['amount_raw'])+' '+symbols[mv['unit']]+'.'
        if len(amounts)>1:
            label='Multiple recorded movements'
            description=' · '.join(a['label']+' '+number(a['raw'])+' '+a['symbol'] for a in amounts)
        order=details.get('settlement')
        if order:
            kind,label='trade','Customer swap settled'
            amounts=[money('Wallet debit',order['input_unit'],order['input_debited_raw']),money('Wallet credit',order['output_unit'],order['output_credited_raw'])]
            for amount,token in zip(amounts,[order['input_token'],order['output_token']]):
                amount['actionId']=f"{network}:{tx}:{order['swap_log_index']}"
                amount['logIndices']=[t['log_index'] for t in order['transfers'] if t['token']==token]+[order['swap_log_index']]
            description='The settlement reconciles the wallet debit and credit with the recorded pool swap.'
            refs.append(wallet(order['wallet'],'customer'))
            if order.get('order_id'): refs.append({'id':'order:'+mid+':'+order['order_id'],'label':'Order '+order['order_id'][:9],'role':'order'})
        if src.get('status')=='reverted':
            kind,status,label,amounts='failure','reverted','Transaction reverted',[]
        event={'key':src['key'],'revision':rev,'at':at,'label':label,'description':description,'kind':kind,'status':status,
               'evidence':proof,'amounts':amounts,'relationships':list({r['id']:r for r in refs if r}.values())}
        if tx: event['txHash']=tx
        if src.get('block') is not None: event['block']=src['block']
        streams['desk'].append(event)
        if order:
            for audience, section in [('desk:trader','trade'),('desk:wallet:'+order['wallet'].lower(),'wallet')]:
                link='/desk/'+section+'?'+urlencode({'id':mid,'receipt':tx})+'#order-receipt'
                streams[audience].append({**event,'evidence':[{'label':'Recorded wallet settlement','href':link}]+
                    [{'label':'Token transfer','logIndex':x['log_index']} for x in order['transfers']]+
                    [{'label':'Pool swap','logIndex':order['swap_log_index']}]})
        if action=='quote' and not tx:
            # A saved commission quote is a desk record. Link to its order only when an explicit identity exists.
            streams['desk:trader'].append({**event,'label':'Customer quote recorded','evidence':[{'label':'Market quote record','href':'/desk/trade?id='+mid}]})
        # Only publish own-signer transactions, own agreement payments, and authority records concerning the wallet.
        interested=set()
        if action=='provider_submit' and signer: interested.add(signer.lower())
        if action in ('replace','outage'):
            for key in ('previousOperator','currentOperator','operator'):
                value=result.get(key)
                if isinstance(value,str) and ADDRESS.fullmatch(value): interested.add(value.lower())
        for mv in details.get('movements',[]):
            if mv['kind']=='provider_payment': interested.add(mv['to'].lower())
        for addr in interested-{ZERO}:
            own_signed=tx and signer and signer.lower()==addr and action=='provider_submit'
            own_amounts=[a for a in amounts if a.get('recipient')==addr and a['label']=='Provider payment']
            agreements={a.get('agreement') for a in own_amounts}
            allowed_refs=[r for r in event['relationships'] if r['id'].endswith(addr) or r['id'] in agreements]
            evidence=[{'label':'Invited supplier workspace','href':'/desk/supplier'}]
            if own_signed: evidence=[{**p,'href':'/desk/supplier?receipt='+tx} for p in proof]
            else:
                indices={i for a in own_amounts for i in a['logIndices']}
                evidence += [{'label':p['label'],'logIndex':p['logIndex']} for p in proof if p.get('logIndex') in indices]
            scoped={**event,'relationships':allowed_refs,'evidence':evidence,'amounts':own_amounts}
            if own_amounts:
                scoped.update(kind='compensation',label='Provider payment',
                              description='The service escrow paid the invited wallet under its recorded agreement.')
            streams['desk:supplier:'+addr].append(scoped)
    points=[]
    if market:
        units={'inventory.asset':('Vault inventory',market['inventory'].get('totalAsset'),'asset'),
               'inventory.quote':('Vault inventory',market['inventory'].get('totalQuote'),'quote'),
               'service.due':('Provider obligations',saved['service'].get('unpaid'),'quote'),
               'service.paid':('Service payments to date',saved['service'].get('paid'),'quote'),
               'hook.remaining':('Remaining outflow allowance',market['policy'].get('remainingAllowance'),'quote')}
        for metric,(label,value,unit) in units.items():
            if value is not None:
                points.append(dict(at=at,revision=rev,metric=metric,label=label,unit=symbols[unit],value=number(value),
                                   blockHash=market['blockHash'].lower(),blockNumber=market['blockNumber']))
        returned=defaultdict(int)
        for src in events:
            for movement in src['details'].get('movements',[]):
                if movement['kind']=='capital_recovery':
                    returned[movement['unit']]+=int(movement['amount_raw'])
        for unit,value in returned.items():
            points.append(dict(at=at,revision=rev,metric='inventory.returned.'+unit,label='Inventory returned this revision',
                unit=symbols[unit],value=number(value),blockHash=market['blockHash'].lower(),blockNumber=market['blockNumber']))
    return dict(streams=streams,checkpoints=points)


def history_batch(database,params):
    identifier=params.get('id',[''])[0]
    if not re.fullmatch(r'[0-9a-f]{32}',identifier): raise ValueError('Invalid market.')
    after=int(params.get('after',['0'])[0])
    if after < 0: raise ValueError('Invalid revision.')
    journal=open_journal(database)
    raw,_=journal.read_state(identifier,history=False)
    if not raw: raise KeyError('Unknown market.')
    latest=json.loads(raw)
    batches=[]
    for row in journal.history(identifier,after=after,through=min(after+8,latest['revision'])):
        rev=row['revision']
        raw_revision=journal.read_revision(identifier,rev,history=False,entry=row)
        if not raw_revision: raise ValueError('Missing original state at revision '+str(rev))
        saved=json.loads(raw_revision)
        if saved['revision']!=rev or saved['id']!=identifier: raise ValueError('Historical revision mismatch.')
        batches.append(dict(revision=rev,**project(saved,row)))
    return {'marketId':identifier,'label':latest['request']['title'],'status':latest['status'],'latestRevision':latest['revision'],'batches':batches}


def safe_archive(label=None):
    """Read the frozen synthetic branches; every row retains its own identified block."""
    folder=Path(__file__).resolve().parents[1]/'execution-comparison-2026-11-25/evidence/independent-execution/full-001'
    with (folder/'summary.json').open(encoding='utf-8') as source:
        summary=json.load(source)
    requests={f"{r['series']}/{r['arm']}/{r['index']}":r for r in summary['requests']}
    events=[]
    with (folder/'transactions.ndjson').open(encoding='utf-8') as source:
        for line in source:
            item=json.loads(line)
            receipt=item['receipt']
            name=item['label']
            key=receipt['blockHash']+':'+item['hash']+':'+name
            if label is not None:
                if label==key: return item
                continue
            request=requests.get(name)
            related=[dict(id=item['category'],label=item['category'].replace('_',' '),role='operation')]
            if request:
                related.extend([dict(id=request['series'],label=request['series'],role='workload'),
                                dict(id=request['arm'],label=request['arm'],role='comparison arm')])
            block=receipt['blockNumber']
            stamp=receipt['blockTimestamp']
            events.append(dict(key=key,at=int(stamp,0)*1000 if isinstance(stamp,str) else stamp*1000,revision=None,
                kind='failure' if not item['success'] else 'trade' if request else 'lifecycle',
                status='archived execution' if item['success'] else 'archived revert',label=name,
                description=('Settled' if item['success'] else 'Reverted')+' in the recorded private rehearsal branch.',
                block=int(block,0) if isinstance(block,str) else block,txHash=item['hash'],receiptId=receipt['blockHash']+':'+item['hash'],
                relationships=related,amounts=[],evidence=[dict(label='Archived receipt and transaction',
                    href='/api/market-history?'+urlencode({'source':'safe','view':'proof','event':key}))]))
    if label is not None: raise KeyError('Unknown archived receipt.')
    return events
