"""Read commercial bids, funded agreements and native receipts from the same commission."""
from collections import defaultdict
import json

from commission_journal import open_journal
from market_finance import decoded_movements


def signed_receipts(workspace, wallet):
    receipts = []
    for event in reversed(workspace.get('history', [])):
        if event['action'] != 'provider_submit':
            continue
        result = event.get('result') or {}
        for receipt in event.get('receipts', []):
            if (receipt.get('signer') or '').lower() == wallet.lower() and not receipt.get('ephemeral'):
                receipts.append({'step': result.get('step'), 'revision': event['revision'],
                                 'block': receipt['blockNumber'], 'hash': receipt['transactionHash']})
    return receipts


def identity(commission_id, offer):
    signed = offer.get('provider_identity')
    if signed:
        wallet = signed['provider_wallet'].lower()
        return 'wallet-' + wallet, 'signed_wallet', wallet
    if offer['strategy'] == 'external':
        return 'import-' + commission_id + '-' + offer['id'], 'unsigned_import', None
    return 'reference-' + offer['id'], 'desk_reference', None


def profile(key, kind, label, wallet=None):
    return dict(id=key, kind=kind, label=label, commercial_wallet=wallet, offers=[], mandates=[], operations=[])


def add_workspace(profiles, w):
    rid, name, market = w['id'], w['request']['title'], w.get('market')
    bids = {}
    for offer in w['offers']:
        if offer['id'] == 'self':
            continue
        key, kind, wallet = identity(rid, offer)
        signed = offer.get('provider_identity') or {}
        who = offer.get('author') or offer['name']
        record = profiles.setdefault(key,profile(key,kind,who,wallet))
        bid = dict(commission_id=rid, commission_title=name, market_status=w['status'],
                   offer_id=offer['id'], name=offer['name'], author=who, policy=offer['policy'],
                   strategy=offer['strategy'], deployment_cap_bps=offer['max_deploy_bps'],
                   fee_claim=offer['fee_claim'], daily_price_raw=offer['daily_price'], term_price_raw=offer['total_price'],
                   term_seconds=offer['term_seconds'], eligible=offer['eligible'], reasons=offer['reasons'],
                   review=(offer.get('review') or {}).get('decision'), execution_mode=signed.get('execution_mode','desk_relay'),
                   source_sha256=offer['sha256'], signed_offer_sha256=signed.get('signed_offer_sha256'),
                   signed_revision=signed.get('signed_revision'), selections=[])
        record['offers'].append(bid)
        bids[offer['id']] = record,bid

    agreements = {str(a['id']):a for a in w['service']['agreements']}
    paid = defaultdict(list)
    if market:
        for entry in decoded_movements(market,w['history']):
            if entry['kind'] == 'provider_payment':
                paid[(entry['agreement_id'],entry['to'])].append(
                    {k:entry[k] for k in ('tx_hash','amount_raw','block','block_hash','to')})
    choice = None
    active = {}
    for row in w['history']:
        action,result,body = row['action'],row.get('result') or {},row.get('body') or {}
        if action == 'select':
            choice = result['offer_id']
            if choice in bids:
                bids[choice][1]['selections'].append({'revision':row['revision'],'terms_sha256':result.get('terms_sha256')})
        if action in ('provision','renew') and market:
            if action == 'renew' and body.get('offer_id'):
                choice = body['offer_id']
                if choice in bids:
                    bids[choice][1]['selections'].append({'revision':row['revision'],'terms_sha256':None})
            if choice not in bids:
                continue
            active = {}
            for slot in ('primary','standby'):
                aid = str(result[slot+'AgreementId'])
                a = agreements[aid]
                recipient = a['provider'].lower()
                if slot == 'standby':
                    key = 'reference-fallback'
                    supplier = profiles.setdefault(key,profile(key,'desk_reference','Accepted standby'))
                else:
                    supplier = bids[choice][0]
                transfers = paid.get((aid,recipient),[])
                paid_amount = int(a['paid'])
                matched = sum(int(tx['amount_raw']) for tx in transfers) == paid_amount
                verification = ('no_payout' if not transfers and paid_amount == 0
                                else 'matched' if matched else 'mismatch')
                term = dict(commission_id=rid,commission_title=name,market_status=w['status'],issuer=w['request']['issuer'],
                            network=market['networkIdentity'],quote_token=market['contracts']['quote']['address'].lower(),
                            pool_id=market['poolId'],agreement_id=aid,slot=slot,source_revision=row['revision'],
                            observed_block=market['blockNumber'],recipient=recipient,contracted_raw=a['total'],earned_raw=a['earned'],
                            paid_raw=a['paid'],claimable_raw=a['claimable'],accepted=a['accepted'],cancelled=a['cancelled'],
                            start=a.get('start'),end=a.get('end'),cancelled_at=a.get('cancelledAt') if a['cancelled'] else None,
                            covers=a.get('covers'),transfers=transfers,receipt_matches=matched,
                            payment_verification=verification)
                supplier['mandates'].append(term)
                active[recipient] = supplier
        if action != 'operate' and not (action=='provider_submit' and result.get('step')=='operate'):
            continue
        # Native operating results identify the specific management receipt. Other actions and
        # hypothetical comparison branches cannot count as performance by the supplier.
        expected = (result.get('receipt') or {}).get('transactionHash')
        receipt = next((r for r in row['receipts'] if r['transactionHash']==expected and r['status']==1
                        and r['mined'] and not r['ephemeral']),None)
        if not receipt:
            continue
        sender = receipt['signer'].lower()
        if sender in active:
            active[sender]['operations'].append(dict(commission_id=rid,commission_title=name,revision=row['revision'],
                signer=sender,hash=expected,block=receipt['blockNumber'],gas_used=str(receipt['gasUsed'])))


class SupplierDirectory:
    def __init__(self, database):
        self.database=database

    def catalog(self):
        profiles = {}
        requested = []
        for raw,_ in open_journal(self.database).states(newest=False):
            w=json.loads(raw)
            if w['status']=='requested':
                requested.append(dict(id=w['id'],title=w['request']['title'],issuer=w['request']['issuer']))
            add_workspace(profiles,w)
        for p in profiles.values():
            groups = {}
            for m in p['mandates']:
                key=m['network'],m['quote_token']
                group=groups.setdefault(key,dict(network=key[0],quote_token=key[1],earned_raw=0,paid_raw=0,due_raw=0,
                                                 matched_transfer_raw=0,paid_to_commercial_wallet_raw=0))
                group['earned_raw']+=int(m['earned_raw'])
                group['paid_raw']+=int(m['paid_raw'])
                group['due_raw']+=int(m['claimable_raw'])
                observed=sum(int(t['amount_raw']) for t in m['transfers'])
                group['matched_transfer_raw']+=observed
                if p['commercial_wallet']==m['recipient']:
                    group['paid_to_commercial_wallet_raw']+=observed
            p['balances']=[{k:str(v) if k.endswith('_raw') else v for k,v in g.items()} for g in groups.values()]
        return {'providers':sorted(profiles.values(),key=lambda p:(p['kind'],p['label'].casefold(),p['id'])),
                'open_requests':requested,
                'scope':'Saved proposals and contract observations from this issuer desk. Unsigned imports retain their individual request identity.'}
