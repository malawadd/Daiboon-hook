"""The customer surface for the commissioned v4 market and its local test wallet."""
from product_journal import connect as connect_product_journal, journal_configured

from contextlib import closing
import json
import hashlib
import re
import time
from uuid import uuid4

from commissioning import _now, _uint
from mandates import Conflict, canonical
from provider_offers import wallet_address


ID = re.compile(r"[0-9a-f]{32}")
BYTES32 = re.compile(r"0x[0-9a-fA-F]{64}")
TOKEN = re.compile(r"0x[0-9a-fA-F]{40}")
PAIR_FIELDS = {'network', 'token_in', 'token_out'}
DIRECTIONS = {'asset_to_quote': 'quoteOut', 'quote_to_asset': 'quoteIn'}
CAP_FIELDS = {'requested_amount', 'minimum_out', 'source_block_hash'}
ORIGINAL_MINIMUM = 'original_minimum_out'
TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'


def _view(w):
    m = w['market']
    expiry = m['policy'].get('validUntil')
    observed_at = m.get('blockTimestamp')
    reason = None
    if w['status'] != 'active':
        reason = 'The issuer has closed this market or has yet to open trading.'
    elif m['policy']['paused']:
        reason = 'The hook has paused the market.'
    elif expiry is not None and observed_at is not None and int(observed_at) >= int(expiry):
        reason = 'The issuer’s trading policy had expired at the observed block.'
    elif int(m['pool']['activeLiquidity']) == 0:
        reason = 'There is no active liquidity at the current price.'
    return dict(id=w['id'], title=w['request']['title'], status=w['status'], symbol=m['symbol'],
                objective=w['request']['objective'], suggested_amount=w['request']['trade_size'],
                open=not reason, reason=reason, market_id=m['id'], network=m['networkIdentity'],
                pool_id=m['poolId'], router=m['contracts']['router']['address'],
                asset=m['contracts']['asset']['address'], quote_token=m['contracts']['quote']['address'],
                block=m['blockNumber'], block_hash=m['blockHash'], remaining_outflow=m['policy']['remainingAllowance'],
                lp_fee=m['pool']['lpFee'], wallet=m['balances']['trader'], quote_symbol='dUSD')


def _pair(network, token_in, token_out):
    if not isinstance(network,str) or not BYTES32.fullmatch(network):
        raise ValueError('Supply the network identity from the local market catalogue')
    if any(not isinstance(token,str) or not TOKEN.fullmatch(token) or not int(token,16)
           for token in (token_in,token_out)):
        raise ValueError('Supply two nonzero ERC20 token addresses')
    token_in,token_out=token_in.lower(),token_out.lower()
    if token_in==token_out:
        raise ValueError('Input and output tokens must differ')
    return dict(network=network.lower(),token_in=token_in,token_out=token_out)


def _can_supply_output(candidate):
    return candidate['customer_direction'] == 'quote_to_asset' or int(candidate['remaining_outflow']) > 0


def _trade(row):
    result=row['result']
    receipt=result['receipt']
    ticket=row['body'].get('customer_ticket') or row['body'].get('customer_intent') or {}
    order=dict(order_id=ticket.get('id'), revision=row['revision'], time=row['recorded_at'], status='filled',
               direction=result['direction'], amount_in=result['amountIn'], amount_out=result['amountOut'],
               input_token=result['inputToken'], output_token=result['outputToken'], minimum_out=row['body']['minimum_out'],
               tx_hash=receipt['transactionHash'], block=receipt['blockNumber'], block_hash=receipt['blockHash'],
               gas_used=receipt['gasUsed'], trader=receipt['signer'])
    if ticket.get('cap_authorization'):
        order['cap_authorization']=ticket['cap_authorization']
    return order


def _cap_terms(body, amount):
    if not CAP_FIELDS <= body.keys():
        raise ValueError('Specify the original size, your reduced sale minimum and the observed block')
    original = _uint(body['requested_amount'], 'original input')
    minimum = _uint(body['minimum_out'], 'reduced sale minimum')
    source = body['source_block_hash']
    if int(original) <= int(amount):
        raise ValueError('Choose an exact sale amount smaller than the original input')
    if not isinstance(source, str) or not BYTES32.fullmatch(source):
        raise ValueError('Specify the source block hash of the cap observation')
    return dict(requestedAmount=original, minimumOut=minimum, sourceBlock=source.lower(), **_original_minimum(body))


def _original_minimum(body):
    return {'originalMinimumOut': _uint(body[ORIGINAL_MINIMUM], 'original minimum')} if ORIGINAL_MINIMUM in body else {}


def _transferred(logs, token, wallet, incoming):
    total=0
    for log in logs:
        topics=log.get('topics',[])
        if log['address'].lower()!=token.lower() or len(topics)!=3 or topics[0]!=TRANSFER:
            continue
        signs = (1,-1) if incoming else (-1,1)
        for topic,sign in zip((topics[2],topics[1]),signs):
            if topic[-40:].lower()==wallet[2:].lower():
                total+=sign*int(log['data'],16)
    return total


class TraderMarket:
    def __init__(self, commissions, node):
        self.commissions=commissions
        self.node=node
        self.database=commissions.path
        with closing(self._db()) as db,db:
            db.execute("""CREATE TABLE IF NOT EXISTS trader_quotes(
                id TEXT PRIMARY KEY, commission_id TEXT NOT NULL, payload TEXT NOT NULL,
                order_floor TEXT, outcome TEXT)""")
            db.execute("CREATE TABLE IF NOT EXISTS trader_quote_refusals(id TEXT PRIMARY KEY, commission_id TEXT NOT NULL, record TEXT NOT NULL)")
            db.execute("CREATE INDEX IF NOT EXISTS trader_refusals_market ON trader_quote_refusals(commission_id)")
            db.execute("CREATE TABLE IF NOT EXISTS customer_wallet_intents(id TEXT PRIMARY KEY, commission_id TEXT NOT NULL, revision INTEGER NOT NULL, intent TEXT NOT NULL)")
            db.execute("CREATE INDEX IF NOT EXISTS trader_quotes_commission ON trader_quotes(commission_id)")

    def _db(self):
        return connect_product_journal(self.database, tables=('trader_quotes', 'trader_quote_refusals', 'customer_wallet_intents'),timeout=20)

    def quote_market(self, quote_id):
        if not isinstance(quote_id, str) or not ID.fullmatch(quote_id):
            raise ValueError('Invalid quote ID')
        with closing(self._db()) as db:
            saved = db.execute('SELECT commission_id FROM trader_quotes WHERE id=?', (quote_id,)).fetchone()
        if not saved:
            raise KeyError('Unknown trader quote')
        return saved[0]

    def _listed(self):
        for entry in self.commissions.list()['requests']:
            w=self.commissions.get(entry['id'],history=False)
            if w['market']:
                yield w,_view(w)

    def markets(self):
        result=[view for _,view in self._listed()]
        result.sort(key=lambda m:(not m['open'],m['title'].casefold()))
        return {'connected':self.node is not None,'markets':result}

    def service_check(self, body):
        required = {'id', 'direction', 'amount', 'minimum_out'}
        if not isinstance(body, dict) or not required <= body.keys() <= required | {'wallet', 'block_hash', 'window'}:
            raise ValueError('Specify a market, direction, exact input and minimum output')
        if not isinstance(body['id'], str) or not ID.fullmatch(body['id']):
            raise ValueError('Invalid market ID')
        if not isinstance(body['direction'], str) or body['direction'] not in DIRECTIONS:
            raise ValueError('Choose a supported trade direction')
        request = dict(action='serviceCheck', direction=body['direction'],
                       amount=_uint(body['amount'], 'exact input'), minimum_out=_uint(body['minimum_out'], 'minimum output'))
        if 'wallet' in body:
            request['wallet'] = wallet_address(body['wallet'])
        if 'window' in body:
            window = body['window']
            if ('block_hash' in body or not isinstance(window, dict) or window.keys() != {'first', 'last', 'count'}
                    or any(type(n) is not int for n in window.values())
                    or not 0 <= window['first'] < window['last'] <= 2**40
                    or not 2 <= window['count'] <= min(12, 1 + window['last'] - window['first'])):
                raise ValueError('Choose 2 to 12 distinct samples across a committed block interval')
            request['window'] = window
        if 'block_hash' in body:
            if not isinstance(body['block_hash'], str) or not BYTES32.fullmatch(body['block_hash']):
                raise ValueError('Supply a 32-byte block hash')
            request['block_hash'] = body['block_hash'].lower()
        w = self.commissions.get(body['id'], history=False)
        if not w['market']:
            raise ValueError('A deployed market is required')
        if not self.node:
            raise Conflict('The private chain is offline. No service observation is available.')
        view = _view(w)
        request['marketId'] = view['market_id']
        response = self.node.run(request)
        if not response.get('ok'):
            raise Conflict('The private chain could not verify a stable observation. Check again.')
        observed = response['result']
        pair = (view['asset'], view['quote_token'])
        if request['direction'] == 'quote_to_asset':
            pair = pair[::-1]
        if (observed['network'] != view['network'] or observed['pool_id'] != view['pool_id']
                or observed['router'].lower() != view['router'].lower()
                or (observed['token_in'].lower(), observed['token_out'].lower()) != tuple(token.lower() for token in pair)):
            raise Conflict('The observed deployment differs from the registered market.')
        wallet = request.get('wallet') or view['wallet']['address']
        if (observed['wallet'].lower() != wallet.lower() or observed['direction'] != request['direction']
                or observed['requested_in'] != request['amount'] or observed['minimum_out'] != request['minimum_out']
                or ('window' not in request and observed.get('block_hash') is None and observed['status'] != 'unknown')
                or (request.get('block_hash') and observed.get('block_hash') not in (None, request['block_hash']))):
            raise Conflict('The simulation differs from the requested holder order.')
        if 'window' in request:
            sample = request['window']
            expected = [sample['first'] + i * (sample['last'] - sample['first']) // (sample['count'] - 1)
                        for i in range(sample['count'])]
            if [row['block'] for row in observed['samples']] != expected:
                raise Conflict('The sampled blocks differ from the requested period.')
            return dict(observed, commission_id=w['id'], evidence='sampled_block_simulations')
        return dict(observed, commission_id=w['id'], evidence='block_simulation')

    def _pair_matches(self,pair):
        matches=[]
        sent=(pair['token_in'],pair['token_out'])
        for w,view in self._listed():
            if not view['open'] or view['network'].lower()!=pair['network']:
                continue
            forward=(view['asset'].lower(),view['quote_token'].lower())
            if sent==forward:
                direction='asset_to_quote'
            elif sent==forward[::-1]:
                direction='quote_to_asset'
            else:
                continue
            candidate={field:view[field] for field in ('id','title','symbol','open','network','pool_id','router','asset','quote_token','block','block_hash')}
            candidate.update(customer_direction=direction,remaining_outflow=view['remaining_outflow'],
                             market_url='/api/trader-market?id='+view['id'])
            matches.append((w,view,candidate))
        return sorted(matches,key=lambda match:(match[2]['title'].casefold(),match[2]['id']))

    def pair_markets(self,network,token_in,token_out):
        pair=_pair(network,token_in,token_out)
        return {'connected':self.node is not None,**pair,'markets':[
            candidate for _,_,candidate in self._pair_matches(pair) if _can_supply_output(candidate)]}

    def market(self,identifier):
        if not isinstance(identifier,str) or not ID.fullmatch(identifier):raise ValueError('Invalid market ID')
        w=self.commissions.get(identifier)
        if not w['market']:
            raise KeyError('This request has no deployed pool')
        orders=[_trade(r) for r in reversed(w['history']) if r['action']=='trade']
        with closing(self._db()) as db:
            refusals=[json.loads(row[0]) for row in db.execute("SELECT record FROM trader_quote_refusals WHERE commission_id=? ORDER BY rowid DESC LIMIT 30",(identifier,))]
            rows=db.execute("SELECT id,order_floor,outcome FROM trader_quotes WHERE commission_id=? AND order_floor IS NOT NULL ORDER BY rowid DESC",(identifier,)).fetchall()
        lookup={o['order_id']:o for o in orders if o['order_id']}
        attempts=[]
        for quote_id,floor,outcome in rows:
            if quote_id in lookup:
                if outcome:
                    lookup[quote_id].update(json.loads(outcome))
            else:
                attempts.append(json.loads(outcome) if outcome else dict(order_id=quote_id,status='pending',minimum_out=floor))
        return {**_view(w),'orders':orders,'attempts':attempts,'quote_refusals':refusals,'connected':self.node is not None}

    def _refused_quote(self,w,body,code,reason):
        record=dict(id=uuid4().hex,status='refused',code=code,reason=reason,recorded_at=_now(),amount=body['amount'],
                    direction=body['direction'],pool_id=w['market']['poolId'],commission_id=w['id'])
        with closing(self._db()) as db,db:
            db.execute("INSERT INTO trader_quote_refusals VALUES(?,?,?)",(record['id'],w['id'],canonical(record)))
        return record

    def quote(self,body):
        if not isinstance(body,dict):
            raise ValueError('Specify a market and direction or a network and token pair, with an input amount')
        options = {key: body[key] for key in body.keys() & (CAP_FIELDS | {'wallet', ORIGINAL_MINIMUM})}
        main = body.keys() - options.keys()
        if 'wallet' in options and options.keys() & CAP_FIELDS:
            raise ValueError('Use the customer wallet preparation to authorize a reduced sale from your wallet')
        pair_fields = PAIR_FIELDS | {'amount'}
        selected_fields = pair_fields | {'id', 'pool_id'}
        if main in (pair_fields, selected_fields):
            pair=_pair(**{field:body[field] for field in PAIR_FIELDS})
            amount=_uint(body['amount'],'input amount')
            matches=self._pair_matches(pair)
            if 'id' in body:
                if not isinstance(body['id'], str) or not ID.fullmatch(body['id']):
                    raise ValueError('Invalid market ID')
                if not isinstance(body['pool_id'], str) or not BYTES32.fullmatch(body['pool_id']):
                    raise ValueError('Invalid pool ID')
                matches = [match for match in matches if match[2]['id'] == body['id']
                           and match[2]['pool_id'].lower() == body['pool_id'].lower()]
            if not matches:
                return {**pair,'status':'refused','code':'NO_MATCHING_MARKET',
                        'reason':'No open market matches this selection on the specified local network.'}
            available = [match for match in matches if options or _can_supply_output(match[2])]
            if not available:
                reason = 'The remaining quote outflow was zero at the observed block for every matching pool.'
                if len(matches) == 1:
                    w, _, candidate = matches[0]
                    request = dict(amount=amount, direction=candidate['customer_direction'])
                    return {**pair, **self._refused_quote(w, request, 'OUTFLOW_LIMIT', reason),
                            'customer_direction': candidate['customer_direction']}
                return {**pair, 'status':'refused', 'code':'OUTFLOW_LIMIT', 'reason':reason}
            matches = available
            if len(matches)>1:
                return {**pair,'status':'choose_market','markets':[
                    {**candidate,'quote_request':dict(pair, id=candidate['id'], pool_id=candidate['pool_id'], amount=amount, **options)}
                    for _,_,candidate in matches]}
            w,view,candidate=matches[0]
            selection=dict(id=w['id'],direction=candidate['customer_direction'],amount=amount,**options)
            result=self._quote_market(w,view,selection,amount,require_current_revision=True)
            return {**result,**pair,'customer_direction':selection['direction']}
        if main!={'id','direction','amount'}:
            raise ValueError('Specify a market and direction or a network and token pair, with an input amount')
        if not isinstance(body['id'],str) or not ID.fullmatch(body['id']):raise ValueError('Invalid market ID')
        amount=_uint(body['amount'],'input amount')
        if not isinstance(body['direction'],str) or body['direction'] not in DIRECTIONS:
            raise ValueError('Choose a supported trade direction')
        w=self.commissions.get(body['id'],history=False)
        if not w['market']:
            raise ValueError('This request has no deployed pool')
        return self._quote_market(w,_view(w),body,amount)

    def _quote_market(self,w,view,body,amount,*,require_current_revision=False):
        if not self.node:
            raise ValueError('Start the private commissioning chain to obtain an executable quote')
        if not view['open']:
            return self._refused_quote(w,body,'MARKET_UNAVAILABLE',view['reason'])
        direction=DIRECTIONS[body['direction']]
        original_minimum = _original_minimum(body)
        if direction != 'quoteOut' and body.keys() & (CAP_FIELDS | {'wallet', ORIGINAL_MINIMUM}):
            raise ValueError('A cap-aware quote requires an asset sale')
        if body.keys() & (CAP_FIELDS | {'wallet'}):
            return self._cap_quote(w,view,body,amount)
        response=self.node.run(dict(action='quote',role='trader',marketId=view['market_id'],
                                    direction=direction,amount=amount,exactInput=True))
        if not response.get('ok'):
            if response.get('outcome')!='rolled_back':
                raise Conflict('The node could not confirm the quote. Check the local runtime.')
            error=response.get('error',{})
            reason=error.get('message','The pool refused this quote.')
            code='OUTFLOW_LIMIT' if 'BudgetExceeded(' in reason else error.get('code','QUOTE_REFUSED')
            if code=='OUTFLOW_LIMIT' and direction=='quoteOut':
                return self._cap_quote(w,view,body,amount,after_refusal=True)
            return self._refused_quote(w,body,code,reason)
        q=response['result']
        if q['amountIn']!=amount:
            return self._refused_quote(w,body,'PARTIAL_INPUT','The available route can fill only part of this exact input.')
        if original_minimum and int(q['amountOut']) < int(original_minimum['originalMinimumOut']):
            return self._refused_quote(w,body,'BELOW_MINIMUM','The full sale does not meet your minimum proceeds.')
        if q['route']['poolId']!=view['pool_id'] or q['route']['router'].lower()!=view['router'].lower():
            raise Conflict('Quoted pool or router differs from the selected market')
        if require_current_revision:
            observed=response.get('market') or {}
            expected_tokens = ('asset','quote') if body['direction']=='asset_to_quote' else ('quote','asset')
            if (q.get('inputToken'),q.get('outputToken')) != expected_tokens:
                raise Conflict('The quote did not confirm the selected token direction')
            if (observed.get('networkIdentity'),observed.get('blockNumber'),observed.get('blockHash'))!=(
                    view['network'],q['blockNumber'],q['blockHash']):
                raise Conflict('The quote did not confirm the selected network and block')
            if self.commissions.get(w['id'],history=False)['revision']!=w['revision']:
                raise Conflict('The selected market changed during quoting. Request a fresh quote.')
        now=int(time.time())
        ticket=dict(id=uuid4().hex,commission_id=w['id'],revision=w['revision'],market_id=view['market_id'],
                    pool_id=view['pool_id'],network=view['network'],router=view['router'],direction=direction,
                    amount=amount,amount_out=q['amountOut'],issued_at=_now(),deadline=q['deadline'],expires_at=now+300,
                    state_hash=q['stateHash'],block=q['blockNumber'],block_hash=q['blockHash'],
                    input_token=q['inputToken'],output_token=q['outputToken'],trader=view['wallet']['address'])
        return self._save_ticket(ticket)

    def _save_ticket(self,ticket):
        with closing(self._db()) as db,db:
            db.execute("INSERT INTO trader_quotes(id,commission_id,payload) VALUES(?,?,?)",
                       (ticket['id'],ticket['commission_id'],canonical(ticket)))
        return {**ticket,'status':'quoted'}

    def _cap_quote(self,w,view,body,amount,*,after_refusal=False):
        terms = _cap_terms(body, amount) if body.keys() & CAP_FIELDS else _original_minimum(body)
        wallet = {'wallet':wallet_address(body['wallet'])} if 'wallet' in body else {}
        response = self.node.run(dict(action='capSaleQuote', marketId=view['market_id'], amount=amount, **terms, **wallet))
        if not response.get('ok'):
            error = response.get('error', {})
            if error.get('code') == 'STALE_QUOTE':
                raise Conflict(error['message'])
            if response.get('outcome') == 'rolled_back' and error.get('code') == 'QUOTE_REFUSED':
                return self._refused_quote(w,body,'QUOTE_REFUSED',error['message'])
            raise Conflict('The private chain could not confirm the cap-aware quote. Check again.')
        observed = response['result']
        expected_wallet = wallet.get('wallet',view['wallet']['address'])
        if (observed['network'] != view['network'] or observed['pool_id'] != view['pool_id']
                or observed['router'].lower() != view['router'].lower()
                or observed['wallet'].lower() != expected_wallet.lower()
                or observed.get(ORIGINAL_MINIMUM) != terms.get('originalMinimumOut')):
            raise Conflict('The cap-aware quote differs from the selected market or wallet')
        if self.commissions.get(w['id'],history=False)['revision'] != w['revision']:
            raise Conflict('The selected market changed during quoting. Request a fresh quote.')
        if observed['status'] == 'refused':
            return {**self._refused_quote(w,body,observed['code'],observed['reason']),
                    'cap_option':observed.get('cap_option'), 'remaining_outflow':observed['remaining_outflow'],
                    'block':observed['block'], 'block_hash':observed['block_hash'],
                    **({ 'cap_option_code':observed['cap_option_code'] } if 'cap_option_code' in observed else {})}
        if after_refusal:
            raise Conflict('The market changed after the refusal. Request a fresh quote.')
        if wallet:
            return observed
        if (observed['status'], observed['amount'], observed['requested_amount'], observed['minimum_out'], observed['block_hash']) != (
                'quoted', amount, terms['requestedAmount'], terms['minimumOut'], terms['sourceBlock']):
            raise Conflict('The cap-aware quote differs from the authorized reduced sale')
        cap = {key: observed[key] for key in ('requested_amount','amount','minimum_out','unfilled_amount','remaining_outflow','block','block_hash')}
        if ORIGINAL_MINIMUM in observed:
            cap[ORIGINAL_MINIMUM] = observed[ORIGINAL_MINIMUM]
        return self._save_ticket(dict(id=uuid4().hex, commission_id=w['id'], revision=w['revision'], market_id=view['market_id'],
                    pool_id=view['pool_id'], network=view['network'], router=view['router'], direction='quoteOut', amount=amount,
                    amount_out=observed['amount_out'], issued_at=_now(), deadline=observed['deadline'], expires_at=int(time.time())+300,
                    state_hash=observed['state_hash'], block=observed['block'], block_hash=observed['block_hash'],
                    input_token='asset', output_token='quote', trader=expected_wallet, cap_authorization=cap))

    def order(self,body):
        if not isinstance(body,dict) or set(body)!={'quote_id','minimum_out'}:
            raise ValueError('Submit a saved quote and a positive minimum output')
        if not isinstance(body['quote_id'],str) or not ID.fullmatch(body['quote_id']):raise ValueError('Invalid quote ID')
        floor=_uint(body['minimum_out'],'minimum output')
        if not self.node:
            raise ValueError('Start the private commissioning chain to settle a trade')
        with closing(self._db()) as db,db:
            db.execute('BEGIN IMMEDIATE')
            row=db.execute("SELECT payload,order_floor,outcome FROM trader_quotes WHERE id=?",(body['quote_id'],)).fetchone()
            if not row:
                raise KeyError('Unknown trader quote')
            q=json.loads(row[0])
            if q.get('cap_authorization') and floor != q['cap_authorization']['minimum_out']:
                raise Conflict('Submit the minimum you set for this reduced sale. Request a new quote to change it.')
            if row[1] is not None and row[1]!=floor:
                raise Conflict('This quote already has an order with a different minimum')
            if row[2]:
                return json.loads(row[2])
            if int(floor)>int(q['amount_out']):
                raise ValueError('Minimum output exceeds this quote')
            if row[1] is None and int(time.time())>=q['expires_at']:
                raise Conflict('Quote expired. Request a fresh quote.')
            db.execute("UPDATE trader_quotes SET order_floor=? WHERE id=?",(floor,q['id']))
        token='trader-order-'+q['id']
        action=dict(role='trader',action='trade',token=token,revision=q['revision'],customer_ticket=q,minimum_out=floor)
        try:
            w=self.commissions.settle_customer_quote(q['commission_id'],action)
        except (ValueError,Conflict) as exc:
            if journal_configured():
                from commission_journal import open_journal
                saved = open_journal(self.database).command(token)
                status = saved['status'] if saved else None
            else:
                with closing(self._db()) as db:
                    saved=db.execute('SELECT status FROM commission_commands WHERE token=?',(token,)).fetchone()
                status = saved[0] if saved else None
            if status in ('pending','done'):
                raise Conflict('Order needs reconciliation. Retry the same quote and minimum.') from exc
            message=str(exc)
            # Another action may already be in flight on this commission. Retrying this order can still succeed.
            if 'outstanding command' in message:
                raise
            code='ORDER_REFUSED'
            if 'revision changed' in message or 'market changed' in message.lower():code='STALE_QUOTE'
            elif 'deadline has expired' in message:code='QUOTE_EXPIRED'
            outcome={'status':'refused','order_id':q['id'],'minimum_out':floor,'reason':message,'code':code,'recorded_at':_now()}
        else:
            row=next(r for r in reversed(w['history']) if r['requestId']==q['commission_id']+':'+token)
            outcome=self._verify(q,row,w['market'])
        with closing(self._db()) as db,db:
            db.execute("UPDATE trader_quotes SET outcome=? WHERE id=?",(canonical(outcome),q['id']))
        return outcome

    def _verify(self,q,row,m):
        order=_trade(row)
        with self.node.lock:
            receipt=self.node.rpc('eth_getTransactionReceipt',order['tx_hash'])
            block=self.node.rpc('eth_getBlockByNumber',hex(order['block']),False)
        if (not receipt or not block or block['hash']!=order['block_hash'] or receipt['blockHash']!=block['hash']
                or int(receipt['status'],16)!=1 or receipt['from'].lower()!=q['trader'].lower()
                or receipt['to'].lower()!=q['router'].lower()):
            raise Conflict('Cannot reconcile the order with its canonical router receipt. Retry the same order.')
        token=lambda which:m['contracts'][which]['address']
        debit=_transferred(receipt['logs'],token(order['input_token']),q['trader'],False)
        credit=_transferred(receipt['logs'],token(order['output_token']),q['trader'],True)
        if debit!=int(q['amount']) or debit!=int(order['amount_in']) or credit!=int(order['amount_out']) or credit<int(order['minimum_out']):
            raise Conflict('Token transfers and order balances differ. Retry reconciliation for this order.')
        return {**order,'verified_at_execution':True,'route':q['router'],'pool_id':q['pool_id'],'input_debited':str(debit),
                'output_credited':str(credit),'quote_block':q['block']}

    def wallet(self,operation,body):
        required={'state':{'id','wallet'},'fund':{'id','wallet','signature'},'prepare':{'id','wallet','direction','amount'},
                  'submit':{'id','wallet','intent_id','raw_transaction'}}
        if operation not in required or not isinstance(body,dict):
            raise ValueError('Unknown customer wallet request')
        allowed=required[operation]|(CAP_FIELDS | {ORIGINAL_MINIMUM} if operation=='prepare' else set())
        if not required[operation]<=body.keys()<=allowed:
            raise ValueError('Customer wallet request contains missing or unexpected fields')
        if not self.node:
            raise ValueError('Start the private commissioned network')
        if not isinstance(body['id'],str) or not ID.fullmatch(body['id']):
            raise ValueError('Invalid market identifier')
        address=wallet_address(body['wallet'])
        w=self.commissions.get(body['id'])
        if not w['market']:
            raise ValueError('A deployed market is required')
        if operation=='prepare' and (w['status']!='active' or w['market']['policy']['paused']):
            raise Conflict('The selected market is not accepting orders')
        if operation=='submit':
            return self._signed(w,address,body)
        action={'state':'customerWalletState','fund':'customerFaucet','prepare':'customerPrepare'}[operation]
        payload=dict(action=action,marketId=w['market']['id'],customerWallet=address)
        if operation=='prepare':
            if body['direction'] not in DIRECTIONS:raise ValueError('Choose buy or sell')
            payload.update(direction=DIRECTIONS[body['direction']],amount=_uint(body['amount'],'input'))
            if 'minimum_out' in body:payload['minimumOut']=_uint(body['minimum_out'],'minimum output')
            if body.keys() & ((CAP_FIELDS - {'minimum_out'}) | {ORIGINAL_MINIMUM}):
                if payload['direction']!='quoteOut':raise ValueError('A cap-aware quote requires an asset sale')
                payload.update(_cap_terms(body, payload['amount']))
        if operation=='fund':
            signature=body['signature']
            if not isinstance(signature,str) or not re.fullmatch(r'0x[0-9a-fA-F]{130}',signature):raise ValueError('Supply the signed faucet message')
            payload['signature']=signature
        response=self.node.run(payload)
        if not response.get('ok'):
            if response.get('error',{}).get('code')=='STALE_QUOTE':
                raise Conflict(response['error']['message'])
            raise ValueError(response.get('error',{}).get('message','Customer wallet request refused'))
        result=response['result']
        if operation=='prepare':
            with closing(self._db()) as db,db:
                db.execute('INSERT INTO customer_wallet_intents VALUES(?,?,?,?)',(result['id'],w['id'],w['revision'],canonical(result)))
        if operation=='state':
            result['orders']=[_trade(row) for row in reversed(w['history']) if row['action']=='trade'
                              and row['role']=='customer_'+address]
        return result

    def _signed(self,w,address,body):
        raw=body['raw_transaction']
        if not isinstance(raw,str) or not re.fullmatch(r'0x(?:[0-9a-fA-F]{2}){1,3200}',raw):
            raise ValueError('Supply a signed EIP-1559 order')
        if not isinstance(body['intent_id'],str):raise ValueError('Invalid transaction preparation')
        with closing(self._db()) as db:
            row=db.execute('SELECT revision,intent FROM customer_wallet_intents WHERE id=? AND commission_id=?',(body['intent_id'],w['id'])).fetchone()
        if not row:raise KeyError('Unknown customer preparation')
        revision,encoded=row;intent=json.loads(encoded)
        if intent['customer'].lower()!=address:
            raise Conflict('The prepared transaction belongs to a different wallet')
        token='wallet-trade-'+hashlib.sha256(bytes.fromhex(raw[2:])).hexdigest()
        arg=dict(action='trade' if intent['step']=='swap' else 'customer_approval',role='customer_'+address,
                 customer_intent=intent,revision=revision,token=token,raw_transaction=raw)
        if intent['step']=='swap':arg['minimum_out']=intent['minimum']
        completed=self.commissions.settle_wallet_order(w['id'],arg)
        row=next(r for r in reversed(completed['history']) if r['requestId']==w['id']+':'+token)
        observed=row['result']
        if intent['step']=='approve':
            return {'status':'approved','wallet':address,'tx_hash':observed['transactionHash'],'receipt':observed['receipt'],'balances':observed['after']}
        q=dict(id=intent['id'],trader=intent['customer'],router=intent['router'],pool_id=intent['poolId'],
               block=intent['sourceNumber'],amount=intent['amount'])
        result=self._verify(q,row,completed['market'])
        return {**result,'balances':observed['after']}
