"""Portfolio view of issuer terms, verified service payables and outstanding decisions."""
import json
from commission_journal import open_journal


def relationship_summary(state):
    """Only expose roles recorded for this market, including retired operators."""
    market = state.get('market') or {}
    vault = market.get('vault') or {}
    providers = {}
    agreements = state['service'].get('agreements', [])
    history = state.get('history', [])
    milestones = []
    handover = None

    def record(address, role):
        if not address or address.lower() == '0x' + '0' * 40:
            return
        roles = providers.setdefault(address.lower(), [])
        if role not in roles:
            roles.append(role)

    for row in history:
        action, result = row['action'], row.get('result') or {}
        point = {'revision': row['revision'], 'action': action, 'block': row.get('block')}
        if action == 'replace':
            record(result.get('previousOperator'), 'Operated previously')
            record(result.get('currentOperator'), 'Activated at handover')
            handover = {**point, 'previous': result.get('previousOperator'), 'current': result.get('currentOperator')}
        milestones.append(point)

    record(vault.get('operator'), 'Operating' if vault.get('managementReady') else 'Vault operator')
    for agreement in agreements:
        provider = agreement['provider']
        if (provider.lower() == (vault.get('fallback') or '').lower()
                and agreement.get('accepted') and agreement.get('covers') and not agreement.get('cancelled')):
            record(provider, 'Accepted standby')
        elif agreement.get('accepted'):
            record(provider, 'Agreement accepted')
        else:
            record(provider, 'Agreement offered')

    investigation = None
    if handover:
        outage = next((p for p in reversed(milestones) if p['action'] == 'outage'
                       and p['revision'] < handover['revision']), None)
        payment = None
        if any(entry.get('receipts') for entry in history):
            from market_graph import timeline
            transition = next(row for row in timeline(state) if row['revision'] == handover['revision'])
            if payout := transition.get('payout'):
                point = next(p for p in milestones if p['revision'] == payout['revision'])
                payment = {**point, 'focus': payout['focus']}
        recovery = next((p for p in milestones if p['action'] == 'close' and p['revision'] > handover['revision']), None)
        if recovery:
            from market_finance import decoded_movements
            closing = next(row for row in history if row['revision'] == recovery['revision'])
            blocks = []
            if market and closing.get('receipts'):
                blocks = sorted({entry['block'] for entry in decoded_movements(market, [closing])
                                 if entry['kind'] == 'capital_recovery'})
            recovery = {**recovery, 'inventoryBlocks': blocks}
        investigation = {'handover': handover, 'outage': outage, 'payment': payment, 'recovery': recovery}
    return {
        'network': market.get('networkIdentity'),
        'providers': [{'address': addr, 'roles': roles} for addr, roles in providers.items()],
        'activity': milestones[-24:],
        'investigation': investigation,
    }


def portfolio(database):
    cards, obligations = [], {}
    for state, pending in open_journal(database).states():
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
        item.update(relationship_summary(w))
        cards.append(item)
    for total in obligations.values():
        for field in ('earned_raw','paid_raw','claimable_raw'):total[field] = str(total[field])
    return {'commissions':cards, 'provider_balances':list(obligations.values()),
            'scope':'Last recorded observation for each market. Individual blocks may differ.'}
