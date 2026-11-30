"""Translate changed desk observations without re-reading a commission's receipt history."""
from collections import defaultdict
from datetime import datetime
import json
from urllib.parse import urlencode

from commission_journal import open_journal
from product_journal import ProductJournal

COLLECTIONS=('trader_quotes','customer_wallet_intents','operator_cases','trader_quote_refusals','evaluation_reports')


def observations(collection, data):
    key,mid,*rest=data
    def entry(event,at,label,kind,status,description,revision,relations=(),amounts=(),audiences=()):
        if not at:
            return
        stamp=int(at*1000) if isinstance(at,(int,float)) else int(datetime.fromisoformat(at).timestamp()*1000)
        evidence='/desk/activity?'+urlencode({'id':mid,'event':event})
        e=dict(key=event,at=stamp,label=label,description=description,kind=kind,status=status,revision=revision,
               amounts=list(amounts),relationships=list(relations),evidence=[dict(label='Saved desk record',href=evidence)])
        yield mid,'desk',e
        for audience in audiences:
            section='wallet' if audience.startswith('desk:wallet:') else 'trade'
            yield mid,audience,{**e,'evidence':[dict(label='Trading workspace',href=f'/desk/{section}?id={mid}')]}
    def rel(identifier,label,role):
        return dict(id=identifier,label=label,role=role)
    if collection=='evaluation_reports':
        summary=json.loads(data[3])
        mid=summary.get('commission_id')
        if mid:
            yield from entry('report:'+key,summary.get('recorded_at') or summary.get('created_at'),'Policy evaluation','policy','rehearsed',
                             'Recorded policy comparison for this commission.',summary.get('revision'))
    elif collection=='operator_cases':
        case=json.loads(rest[0])
        for change in case.get('events',[]):
            yield from entry('case:'+key+':'+str(change['revision']),change['at'],case['title'],'authority',change['status'],
                str(change.get('note') or change['action']),None,[rel('case:'+key,case['title'],'incident')])
    elif collection=='trader_quote_refusals':
        r=json.loads(rest[0])
        yield from entry('refusal:'+key,r.get('recorded_at'),'Quote request refused','failure','refused',r['reason'],None,
                         [rel('refusal:'+r['code'],r['code'].replace('_',' ').title(),'refusal reason')],audiences=['desk:trader'])
    elif collection=='trader_quotes':
        q=json.loads(rest[0]); when=q.get('issued_at')
        relation=rel('order:'+mid+':'+key,'Order '+key[:9],'order')
        # A ticket and its order are distinct observations. A fill is counted from its receipt.
        yield from entry('quote:'+key,when,'Quote issued','lifecycle','quoted','A customer received a quote. '+q.get('direction',''),
                         q.get('revision'),[relation],audiences=['desk:trader'])
        if rest[1] is not None:
            outcome=json.loads(rest[2]) if rest[2] else {}
            status=outcome.get('status','pending')
            # The commission receipt already represents a fill, including the same order identity.
            if status == 'filled' and outcome.get('tx_hash'):
                return
            yield from entry('order:'+key,outcome.get('recorded_at'),'Order instruction','failure' if status in ('refused','failed','reverted') else 'lifecycle',
                             status,outcome.get('reason') or 'Customer order submitted against this quote.',q.get('revision'),
                             [relation],audiences=['desk:trader'])
    elif collection=='customer_wallet_intents':
        intent=json.loads(rest[1])
        wallet=intent.get('customer','').lower()
        if not wallet: return
        yield from entry('intent:'+key,intent.get('issuedAt'),'Wallet instruction prepared','lifecycle','prepared',
            'The wallet prepared '+intent.get('step','an instruction')+'. Execution requires a separate receipt.',rest[0],
            [rel('order:'+mid+':'+key,'Order '+key[:9],'order')],audiences=['desk:wallet:'+wallet])


def history_products(database,params):
    name=params.get('collection',[''])[0]
    if name not in COLLECTIONS: raise ValueError('Unknown history source.')
    journal=ProductJournal(database)
    if 'after' not in params:
        return {h['collection']:h['revision'] for h in journal.call('headers',collections=list(COLLECTIONS))}
    through=int(params['through'][0]); after=int(params['after'][0])
    page=journal.call('historyChanges',collection=name,after=after,through=through,
                      page={'numItems':12,'cursor':params.get('cursor',[None])[0]})
    streams=defaultdict(lambda:defaultdict(list))
    for value in page['page']:
        for mid,audience,event in observations(name,json.loads(journal.body(value))):
            streams[mid][audience].append(event)
    commissions=open_journal(database)
    batches=[]
    for mid,audiences in streams.items():
        raw,_=commissions.read_state(mid,history=False)
        if not raw: continue
        current=json.loads(raw)
        batches.append(dict(marketId=mid,label=current['request']['title'],status=current['status'],latestRevision=current['revision'],streams=audiences))
    return {'batches':batches,'cursor':None if page['isDone'] else page['continueCursor']}
