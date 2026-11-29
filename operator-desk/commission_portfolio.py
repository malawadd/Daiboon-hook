"""Portfolio view of issuer terms, verified service payables and outstanding decisions."""
import json
import sqlite3
from contextlib import closing

def portfolio(database):
    with closing(sqlite3.connect(database)) as db:
        db.execute("BEGIN")
        rows = db.execute("""SELECT c.state, EXISTS(SELECT 1 FROM commission_commands o
                            WHERE o.commission_id=c.id AND o.status='pending')
                            FROM commissions c ORDER BY c.rowid DESC""").fetchall()
    cards, obligations = [], {}
    for state, pending in rows:
        w = json.loads(state)
        r, market, service = w['request'], w['market'], w['service']
        item = {'id':w['id'], 'revision':w['revision'], 'status':w['status'], 'title':r['title'],
                'issuer_role':r['issuer'], 'capital_owner_name':(w.get('capital_owner') or {}).get('name') or {'issuer':'Issuer 1','issuer2':'Issuer 2'}.get(r['issuer'],r['issuer']), 'operator':None, 'block':None, 'quote_token':None,
                'selected':(w.get('selection') or {}).get('offer_id'), 'pending':bool(pending),
                'escrow_balance':service.get('escrow_balance'), 'earned':service.get('earned'),
                'paid':service.get('paid'), 'unpaid':service.get('unpaid'), 'outage':w.get('outage'),
                'pending_roles':w.get('pending_roles', []), 'pool_id':None}
        if market:
            token = market['contracts']['quote']['address'].lower()
            item.update(operator=market['vault']['operator'], block=market['blockNumber'],
                        quote_token=token, pool_id=market['poolId'])
            for agreement in service['agreements']:
                key = (market['networkIdentity'],token,agreement['provider'].lower())
                total = obligations.setdefault(key, {'network':key[0], 'quote_token':token, 'provider':key[2],
                                                    'earned_raw':0, 'paid_raw':0, 'claimable_raw':0})
                for field, name in [('earned','earned_raw'),('paid','paid_raw'),('claimable','claimable_raw')]:
                    total[name] += int(agreement[field])
        cards.append(item)
    for total in obligations.values():
        for field in ('earned_raw','paid_raw','claimable_raw'):total[field] = str(total[field])
    return {'commissions':cards, 'provider_balances':list(obligations.values()),
            'scope':'Last recorded observation for each market. Individual blocks may differ.'}
