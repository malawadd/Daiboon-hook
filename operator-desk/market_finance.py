"""Build each issuer's statement from retained contract observations and mined receipt logs."""
from collections import defaultdict
from contextlib import closing
import hashlib
import json
import re
import sqlite3

from commissioning import _project
from evm_hash import keccak256
from mandates import canonical
from pilot_trial import _stage_receipts
from trader_market import _transferred


def topic(signature):
    return '0x' + keccak256(signature.encode()).hex()


SWAP = topic('Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)')
TRANSFER = topic('Transfer(address,address,uint256)')
CLAIM = topic('Claimed(uint256,address,uint256)')
FUNDED = topic('Funded(uint256)')
REFUND = topic('Refunded(uint256)')
VAULT_FUND = topic('Funded(address,address,uint256)')
WITHDRAW = topic('Withdrawn(address,address,uint256)')
FEES = topic('FeesCollected(bytes32,int128,int128)')
ADDRESS = re.compile(r'0x[0-9a-f]{40}')


def addr(word):
    return '0x' + word[-40:].lower()


def revision(value, default, maximum):
    if value is None or value == '':
        return default
    if not re.fullmatch(r'[1-9][0-9]{0,9}', str(value)) or int(value) > maximum:
        raise ValueError('Choose an existing commission revision')
    return int(value)


def observation(market):
    if market is None:
        return None
    s = _project(market)
    inv = market['inventory']
    return {
        'block': market['blockNumber'], 'block_hash': market['blockHash'], 'chain_timestamp': market['blockTimestamp'],
        'escrow_raw': s['escrow_balance'], 'reserved_raw': s['reserved'], 'refundable_raw': s['refundable'],
        'earned_raw': s['earned'], 'paid_raw': s['paid'], 'due_raw': s['unpaid'],
        'unvested_reserved_raw': str(int(s['reserved'])-int(s['unpaid'])),
        'inventory': inv, 'recovery': s['recovery'], 'operator': s['active_operator'],
    }


def decoded_movements(market, history):
    """Match the escrow's claim to its quote-token transfer in the same receipt."""
    contracts = {name: market['contracts'][name]['address'].lower() for name in ('quote','asset','escrow','vault')}
    tokens = {contracts['quote']: 'quote', contracts['asset']: 'asset'}
    esc, vault = contracts['escrow'], contracts['vault']
    issuer = market['roles'][market['issuerRole']].lower()
    entries = []
    seen = set()
    for action in history:
        for tx in action.get('receipts',[]):
            if tx['status'] != 1 or tx.get('ephemeral') or not tx.get('mined'):
                continue
            if tx['transactionHash'] in seen:
                continue
            seen.add(tx['transactionHash'])
            common = {'revision': action['revision'], 'action': action['action'], 'recorded_at': action['recorded_at'],
                      'tx_hash': tx['transactionHash'], 'block': tx['blockNumber'], 'block_hash': tx['blockHash'],
                      'signer': tx['signer']}
            signatures = defaultdict(list)
            for log in tx['logs']:
                if log['topics']:
                    signatures[(log['address'].lower(), log['topics'][0].lower())].append(log)
            claims = signatures[(esc,CLAIM)]
            for log in tx['logs']:
                topics = log['topics']
                if not topics:
                    continue
                contract = log['address'].lower()
                event = topics[0].lower()
                row = {**common, 'log_index': log['index'], 'contract': contract, 'agreement_id': None}
                if contract in tokens and event == TRANSFER and len(topics) == 3:
                    source, target = addr(topics[1]), addr(topics[2])
                    amount = int(log['data'],16)
                    if contract == contracts['quote'] and (source == esc or target == esc):
                        kind = 'escrow_in' if target == esc else 'escrow_out'
                        if target == esc and source == issuer and any(int(x['data'],16)==amount for x in signatures[(esc,FUNDED)]):
                            kind = 'service_funding'
                        elif source == esc and target == issuer and any(int(x['data'],16)==amount for x in signatures[(esc,REFUND)]):
                            kind = 'service_refund'
                        elif source == esc:
                            found = next((x for x in claims if addr(x['topics'][2]) == target and int(x['data'],16) == amount), None)
                            if found:
                                kind = 'provider_payment'
                                row.update(agreement_id=str(int(found['topics'][1],16)),claim_log_index=found['index'])
                                claims.remove(found)
                    elif target == vault and any(addr(x['topics'][1]) == source and addr(x['topics'][2]) == contract and int(x['data'],16) == amount for x in signatures[(vault,VAULT_FUND)]):
                        kind = 'capital_deposit'
                    elif source == vault and any(addr(x['topics'][1]) == contract and addr(x['topics'][2]) == target and int(x['data'],16) == amount for x in signatures[(vault,WITHDRAW)]):
                        kind = 'capital_recovery'
                    else:
                        continue
                    entries.append({**row,'kind':kind,'unit':tokens[contract],'amount_raw':str(amount),'from':source,'to':target})
                elif contract == vault and event == FEES:
                    data = bytes.fromhex(log['data'][2:])
                    if len(data) != 64:
                        raise ValueError('Malformed collected-fee log')
                    for idx, token in enumerate(market['poolKey'][:2]):
                        amount = int.from_bytes(data[idx*32:idx*32+32], 'big', signed=True)
                        if amount > 0:
                            entries.append({**row,'kind':'collected_lp_fees','unit':tokens[token.lower()],
                                            'amount_raw':str(amount),'from':None,'to':vault})
    return entries


def customer_settlements(market, history):
    """Keep customer token movements separate from deposits, fees and service payments."""
    contracts = {name:market['contracts'][name]['address'].lower() for name in ('asset','quote','manager','router')}
    pool_id = market['poolId'].lower()
    settlements = []
    for row in history:
        if row['action'] != 'trade':
            continue
        result = row['result']
        body = row['body']
        ticket = body.get('customer_intent') or body.get('customer_ticket') or {}
        receipt = next((r for r in row['receipts'] if r['transactionHash']==result['receipt']['transactionHash']),None)
        if receipt is None:
            raise ValueError('Customer settlement has no retained swap receipt')
        wallet = receipt['signer'].lower()
        swap = next((log for log in receipt['logs'] if log['address'].lower()==contracts['manager']
                    and len(log['topics'])==3 and log['topics'][0].lower()==SWAP and log['topics'][1].lower()==pool_id
                    and addr(log['topics'][2])==contracts['router']),None)
        if not swap:
            raise ValueError('Customer settlement has no matching swap event for this pool and router')
        input_unit,output_unit = result['inputToken'],result['outputToken']
        if {input_unit,output_unit}!={'asset','quote'}:
            raise ValueError('Unexpected customer settlement tokens')
        debit = _transferred(receipt['logs'],contracts[input_unit],wallet,False)
        credit = _transferred(receipt['logs'],contracts[output_unit],wallet,True)
        floor = int(body['minimum_out'])
        expected_wallet = ticket.get('customer') or ticket.get('trader') or result.get('customer')
        expected_pool = ticket.get('poolId') or ticket.get('pool_id')
        if ((expected_wallet and expected_wallet.lower()!=wallet) or (expected_pool and expected_pool.lower()!=pool_id)
                or (ticket.get('router') and ticket['router'].lower()!=contracts['router'])
                or (ticket.get('amount') and str(ticket['amount'])!=str(debit))
                or (ticket.get('minimum') is not None and int(ticket['minimum'])!=floor)):
            raise ValueError('The recorded customer order identifies different settlement terms')
        if debit!=int(result['amountIn']) or credit!=int(result['amountOut']) or debit<=0 or credit < floor:
            raise ValueError('Customer debit, credit or floor does not reconcile with this receipt')
        transfers = [{'log_index':log['index'],'token':log['address'].lower(),'from':addr(log['topics'][1]),
                      'to':addr(log['topics'][2]),'amount_raw':str(int(log['data'],16))}
                     for log in receipt['logs'] if len(log['topics'])==3 and log['topics'][0].lower()==TRANSFER
                     and log['address'].lower() in (contracts[input_unit],contracts[output_unit])
                     and wallet in (addr(log['topics'][1]),addr(log['topics'][2]))]
        settlements.append({'revision':row['revision'],'recorded_at':row['recorded_at'],'order_id':ticket.get('id'),
                            'wallet':wallet,'recipient':wallet,'pool_id':pool_id,'router':contracts['router'],
                            'manager':contracts['manager'],'swap_log_index':swap['index'],'direction':result['direction'],
                            'input_unit':input_unit,'input_token':contracts[input_unit],'input_debited_raw':str(debit),
                            'output_unit':output_unit,'output_token':contracts[output_unit],'output_credited_raw':str(credit),
                            'minimum_out_raw':str(floor),'tx_hash':receipt['transactionHash'],'block':receipt['blockNumber'],
                            'block_hash':receipt['blockHash'],'transfers':transfers})
    return settlements


def matching_agreements(market, provider):
    return [a for a in (market['service']['agreements'] if market else [])
            if not provider or provider == a['provider'].lower()]


def escrow_change(entries, escrow):
    return sum((int(e['to'] == escrow) - int(e['from'] == escrow)) * int(e['amount_raw'])
               for e in entries if e['unit'] == 'quote')


class MarketFinance:
    def __init__(self, database):
        self.database = database

    def catalog(self):
        rows = []
        with closing(sqlite3.connect(self.database)) as db:
            for raw, in db.execute("SELECT state FROM commissions ORDER BY rowid"):
                w = json.loads(raw)
                m = w.get('market')
                if not m:
                    continue
                payees = {a['provider'].lower():a['role'] for a in m['service']['agreements']}
                rows.append({'id':w['id'],'title':w['request']['title'],'issuer':w['request']['issuer'],'status':w['status'],
                             'revision':w['revision'],'payees':payees,'symbol':m['symbol'], 'pool_id':m['poolId'],
                             'periods':[{'revision':h['revision'],'action':h['action'],'recorded_at':h['recorded_at']}
                                        for h in w['history']]})
        return {'markets':rows}

    @staticmethod
    def _historical_market(db, w, number):
        if number == w['revision']:
            return w['market']
        if number < 1 or not any(h['action']=='provision' and h['revision']<=number for h in w['history']):
            return None
        event = next(h for h in w['history'] if h['revision']==number)
        token = event['requestId'].removeprefix(w['id']+':')
        row = db.execute("SELECT json_extract(response,'$.market'),json_extract(response,'$.revision') FROM commission_commands WHERE commission_id=? AND token=? AND status='done'",
                         (w['id'],token)).fetchone()
        if row is None or row[1] != number or not row[0]:
            raise ValueError('The requested historical market snapshot is unavailable')
        return json.loads(row[0])

    def statement(self, identifier, first=None, last=None, provider=None):
        with closing(sqlite3.connect(self.database)) as db:
            db.execute('BEGIN')
            row = db.execute('SELECT state FROM commissions WHERE id=?',(identifier,)).fetchone()
            if not row:
                raise KeyError('Unknown commission')
            w = json.loads(row[0])
            lower = revision(first,1,w['revision'])
            upper = revision(last,w['revision'],w['revision'])
            if lower > upper:
                raise ValueError('The first revision must precede or equal the last')
            before = self._historical_market(db,w,lower-1)
            m = self._historical_market(db,w,upper)
        if not m:
            raise ValueError('Choose an ending revision after the market was funded')
        if provider:
            provider = provider.lower()
            if not ADDRESS.fullmatch(provider) or not matching_agreements(m,provider):
                raise ValueError('The payee has no agreement in the selected market at this revision')
        history = [h for h in w['history'] if h['revision'] <= upper]
        opening, closing_balance = observation(before), observation(m)
        period_history = [h for h in history if h['revision']>=lower]
        for h in period_history:
            if h.get('receipts') and not _stage_receipts(h,m,identifier):
                raise ValueError('A journal receipt does not match this market and block. Reconcile the commission before exporting.')
        entries = decoded_movements(m,period_history)
        contracts = {n:m['contracts'][n]['address'].lower() for n in ('escrow','vault','asset','quote')}
        terms = {}
        for h in history:
            if h['action'] not in ('provision','renew'):
                continue
            for position in ('primary','standby'):
                aid = h['result'][position+'AgreementId']
                terms[str(aid)] = {'created_revision':h['revision'],'role_in_term':position}
        old = {str(a['id']):a for a in matching_agreements(before,provider)}
        agreements = []
        for a in matching_agreements(m,provider):
            aid = str(a['id'])
            prev = old.get(aid,{})
            payments = [e for e in entries if e['kind']=='provider_payment' and e['agreement_id']==aid and e['to']==a['provider'].lower()]
            paid = int(a['paid'])-int(prev.get('paid',0))
            amounts = {'period_'+key+'_raw':str(int(a[key])-int(prev.get(key,0))) for key in ('paid','earned')}
            keys = ('id','provider','role','start','end','cancelledAt','accepted','cancelled','covers','earned','paid','total','claimable')
            agreements.append({**{k:a[k] for k in keys}, **terms.get(aid,{}), **amounts,
                               'matched_payments_raw':str(sum(int(e['amount_raw']) for e in payments)),
                               'payment_evidence_matches':sum(int(e['amount_raw']) for e in payments)==paid,
                               'payment_receipts':[e['tx_hash'] for e in payments]})
        actual_delta = int(closing_balance['escrow_raw'])-int(opening['escrow_raw'] if opening else 0)
        recorded_delta = escrow_change(entries,contracts['escrow'])
        totals = {key: str(sum(int(a[field]) for a in agreements)) for key,field in
                  [('earned_raw','earned'),('paid_raw','paid'),('due_raw','claimable'),
                   ('period_earned_raw','period_earned_raw'),('period_paid_raw','period_paid_raw')]}
        movement_totals = defaultdict(int)
        for e in entries:
            movement_totals[(e['kind'],e['unit'])] += int(e['amount_raw'])
        flow_totals = [{'kind':kind, 'unit':unit, 'amount_raw':str(amount)}
                       for (kind,unit),amount in sorted(movement_totals.items())]
        report = {
            'schema':'omo.market-finance.v1','request_id':identifier,'title':w['request']['title'],
            'issuer_role':w['request']['issuer'],'issuer':m['roles'][m['issuerRole']].lower(),
            'market_id':m['id'],'network':m['networkIdentity'],'pool_id':m['poolId'],'contracts':contracts,
            'symbols':{'asset':m['symbol'],'quote':'dUSD'},'decimals':{'asset':6,'quote':6},
            'period':{'first_revision':lower,'last_revision':upper,'final_at_export':upper==w['revision'],
                      'first_recorded_at':history[lower-1]['recorded_at'],'last_recorded_at':history[-1]['recorded_at']},
            'provider_filter':provider or None,'opening':opening,'closing':closing_balance,'agreements':agreements,
            'market_flow_totals':flow_totals,'customer_settlements':customer_settlements(m,period_history),
            'payee_totals':totals,'entries':entries if not provider else [e for e in entries if e['kind']=='provider_payment' and e['to']==provider],
            'reconciliation':{'market_escrow_change_raw':str(actual_delta),'market_escrow_net_transfer_raw':str(recorded_delta),
                              'market_escrow_residual_raw':str(actual_delta-recorded_delta),
                              'all_selected_payments_matched':all(a['payment_evidence_matches'] for a in agreements)},
            'scope':'Private chain. Closing and opening balances cover the whole market. Payee filters apply to agreements, payee totals and service movements. Customer settlements cover the whole market and do not increase service income. LP fees belong to the issuer vault. Collected fees exclude uncollected fees. Service payouts use test tokens.',
        }
        report['sha256'] = hashlib.sha256(canonical(report).encode()).hexdigest()
        return report
