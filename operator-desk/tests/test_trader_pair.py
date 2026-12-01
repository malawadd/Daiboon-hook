import json
import sys
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from unittest.mock import Mock
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from mandates import Conflict
from trader_gateway import trader_listener
from trader_market import TraderMarket


NETWORK = '0x' + 'ab' * 32
OTHER_NETWORK = '0x' + 'bc' * 32
ASSET = '0x' + 'de' * 20
QUOTE = '0x' + 'fa' * 20
OTHER_ASSET = '0x' + '11' * 20
ROUTER = '0x' + '22' * 20
TRADER = '0x' + '33' * 20


def workspace(index, *, network=NETWORK, asset=ASSET, paused=False, status='active', liquidity='1000'):
    identifier = f'{index:032x}'
    return {
        'id': identifier, 'revision': 7, 'status': status, 'history': [],
        'request': {'title': f'Market {index}', 'objective': 'Issuer inventory', 'trade_size': '100'},
        'market': {
            'id': f'market-{index}', 'symbol': 'TEST', 'networkIdentity': network,
            'poolId': f'0x{index:064x}', 'policy': {'paused': paused, 'remainingAllowance': '2000'},
            'pool': {'activeLiquidity': liquidity, 'lpFee': 3000},
            'contracts': {'asset': {'address': asset}, 'quote': {'address': QUOTE}, 'router': {'address': ROUTER}},
            'blockNumber': 10, 'blockHash': '0x' + '55' * 32, 'balances': {'trader': {'address': TRADER}},
        },
    }


class CommissionStore:
    def __init__(self, path):
        self.path = path
        self.rows = {}
        self.listed = []
        self.reads = []

    def add(self, row, *, visible=True):
        self.rows[row['id']] = row
        if visible:
            self.listed.append(row['id'])
        return row['id']

    def list(self):
        return {'requests': [{'id': identifier} for identifier in self.listed]}

    def get(self, identifier, *, history=True):
        self.reads.append((identifier, history))
        result = deepcopy(self.rows[identifier])
        if not history:
            result.pop('history')
        return result


class TraderPairTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.commissions = CommissionStore(Path(directory.name) / 'desk.sqlite')
        self.market_id = self.commissions.add(workspace(1))
        self.node = Mock()
        self.node.run.side_effect = self.quote_response
        self.trader = TraderMarket(self.commissions, self.node)
        self.pair = dict(network=NETWORK, token_in=ASSET, token_out=QUOTE)

    def quote_response(self, request):
        w = next(w for w in self.commissions.rows.values() if w['market']['id'] == request['marketId'])
        direction = ('asset', 'quote') if request['direction'] == 'quoteOut' else ('quote', 'asset')
        return {'ok': True, 'market': {'networkIdentity': w['market']['networkIdentity'],
                                       'blockNumber': 12, 'blockHash': '0x' + 'fa' * 32}, 'result': {
            'amountIn': request['amount'], 'amountOut': '99', 'deadline': 9999999999,
            'stateHash': '0x' + 'ab' * 32, 'blockNumber': 12, 'blockHash': '0x' + 'fa' * 32,
            'inputToken': direction[0], 'outputToken': direction[1],
            'route': {'poolId': w['market']['poolId'], 'router': ROUTER},
        }}

    def test_holder_check_binds_evidence_to_wallet_pair_order_and_requested_block(self):
        pinned = '0x' + 'ac' * 32
        order = dict(id=self.market_id, direction='quote_to_asset', amount='100', minimum_out='95',
                     block_hash=pinned, wallet=TRADER)
        observed = dict(network=NETWORK, pool_id=workspace(1)['market']['poolId'], router=ROUTER, wallet=TRADER,
                        direction='quote_to_asset', requested_in='100', minimum_out='95', token_in=QUOTE,
                        token_out=ASSET, block_hash=pinned, status='met', code='FULL_INPUT')
        self.node.run.side_effect = None
        self.node.run.return_value = {'ok': True, 'result': observed}
        self.assertEqual(self.trader.service_check(order)['evidence'], 'block_simulation')
        for field, value in [('wallet', OTHER_ASSET), ('token_in', ASSET), ('block_hash', NETWORK),
                             ('block_hash', None), ('minimum_out', '1')]:
            with self.subTest(field=field), self.assertRaises(Conflict):
                self.node.run.return_value = {'ok': True, 'result': dict(observed, **{field: value})}
                self.trader.service_check(order)
        self.node.run.return_value = {'ok': True, 'result': dict(observed, status='unknown', code='BLOCK_UNAVAILABLE', block_hash=None)}
        self.assertEqual(self.trader.service_check(order)['status'], 'unknown')

    def test_matching_exact_pair_selects_market_and_keeps_existing_ticket(self):
        self.commissions.add(workspace(2, asset=OTHER_ASSET))
        match = self.trader.pair_markets(NETWORK.upper().replace('0X', '0x'), ASSET.upper().replace('0X', '0x'), QUOTE)
        self.assertEqual([market['id'] for market in match['markets']], [self.market_id])
        self.assertEqual(match['markets'][0]['customer_direction'], 'asset_to_quote')
        self.assertEqual(match['markets'][0]['asset'], ASSET)
        self.assertEqual(match['markets'][0]['quote_token'], QUOTE)
        self.node.run.assert_not_called()
        ticket = self.trader.quote(dict(self.pair, amount='100'))
        self.assertEqual(ticket['customer_direction'], 'asset_to_quote')
        self.assertEqual(ticket['direction'], 'quoteOut')
        self.assertEqual(ticket['block'], 12)
        self.assertEqual(self.trader.quote_market(ticket['id']), self.market_id)
        self.node.run.assert_called_once_with(dict(action='quote', role='trader', marketId='market-1',
                                                   direction='quoteOut', amount='100', exactInput=True))
        explicit = self.trader.quote(dict(id=self.market_id, direction='asset_to_quote', amount='100'))
        self.assertNotIn('customer_direction', explicit)
        self.assertEqual(explicit['pool_id'], ticket['pool_id'])
        self.assertTrue(self.commissions.reads)
        self.assertTrue(all(not history for _, history in self.commissions.reads))

    def test_multiple_markets_return_market_scoped_choices_in_reverse_direction(self):
        other = self.commissions.add(workspace(2))
        answer = self.trader.quote(dict(network=NETWORK, token_in=QUOTE, token_out=ASSET, amount='200'))
        self.assertEqual(answer['status'], 'choose_market')
        self.node.run.assert_not_called()
        self.assertEqual([row['id'] for row in answer['markets']], [self.market_id, other])
        self.assertTrue(all(row['customer_direction'] == 'quote_to_asset' for row in answer['markets']))
        ticket = self.trader.quote(answer['markets'][1]['quote_request'])
        self.assertEqual(self.trader.quote_market(ticket['id']), other)
        self.assertEqual(ticket['direction'], 'quoteIn')
        self.assertEqual((ticket['token_in'], ticket['token_out']), (QUOTE, ASSET))
        selected = answer['markets'][1]['quote_request']
        self.node.run.reset_mock()
        self.commissions.rows[other]['market']['poolId'] = '0x' + 'cc' * 32
        self.assertEqual(self.trader.quote(selected)['code'], 'NO_MATCHING_MARKET')
        self.node.run.assert_not_called()

    def test_unlisted_or_unavailable_markets_do_not_create_a_ticket(self):
        self.commissions.listed.clear()
        self.commissions.add(workspace(2, paused=True))
        self.commissions.add(workspace(3, status='closed'))
        self.commissions.add(workspace(4, liquidity='0'))
        self.commissions.add(workspace(5, network=OTHER_NETWORK))
        self.assertEqual(self.trader.pair_markets(**self.pair)['markets'], [])
        self.assertEqual(self.trader.quote(dict(self.pair, amount='100'))['code'], 'NO_MATCHING_MARKET')
        self.node.run.assert_not_called()
        self.assertEqual(len(self.trader.markets()['markets']), 4)

    def test_pair_discovery_checks_policy_expiry_at_the_observed_block(self):
        m = self.commissions.rows[self.market_id]['market']
        m['policy']['validUntil'] = 5000
        m['blockTimestamp'] = 4999
        self.assertEqual(len(self.trader.pair_markets(**self.pair)['markets']), 1)
        m['blockTimestamp'] = 5000
        self.assertEqual(self.trader.pair_markets(**self.pair)['markets'], [])
        view = self.trader.market(self.market_id)
        self.assertFalse(view['open'])
        self.assertIn('expired', view['reason'])
        self.node.run.assert_not_called()

    def test_exhausted_pool_can_only_supply_the_inflow_direction(self):
        m = self.commissions.rows[self.market_id]['market']
        m['policy']['remainingAllowance'] = '0'
        self.assertEqual(self.trader.pair_markets(**self.pair)['markets'], [])
        refusal = self.trader.quote(dict(self.pair, amount='100'))
        self.assertEqual((refusal['code'], refusal['commission_id']), ('OUTFLOW_LIMIT', self.market_id))
        self.node.run.assert_not_called()
        reverse = dict(network=NETWORK, token_in=QUOTE, token_out=ASSET)
        self.assertEqual(self.trader.pair_markets(**reverse)['markets'][0]['id'], self.market_id)
        funded = self.commissions.add(workspace(2))
        ticket = self.trader.quote(dict(self.pair, amount='100'))
        self.assertEqual(ticket['commission_id'], funded)
        self.commissions.rows[funded]['market']['policy']['remainingAllowance'] = '0'
        self.assertEqual(self.trader.quote(dict(self.pair, amount='100'))['code'], 'OUTFLOW_LIMIT')
        self.commissions.rows[funded]['market']['policy']['remainingAllowance'] = '2000'
        m['policy']['remainingAllowance'] = '1'
        self.assertEqual(len(self.trader.pair_markets(**self.pair)['markets']), 2)

    def test_latest_revision_is_required_for_pair_ticket(self):
        def changing_quote(request):
            self.commissions.rows[self.market_id]['revision'] = 8
            return self.quote_response(request)

        self.node.run.side_effect = changing_quote
        with self.assertRaisesRegex(Conflict, 'changed during quoting'):
            self.trader.quote(dict(self.pair, amount='100'))

    def test_quoted_state_must_confirm_the_discovered_network(self):
        def mismatched_quote(request):
            response = self.quote_response(request)
            response['market']['networkIdentity'] = OTHER_NETWORK
            return response

        self.node.run.side_effect = mismatched_quote
        with self.assertRaisesRegex(Conflict, 'selected network and block'):
            self.trader.quote(dict(self.pair, amount='100'))

    def test_invalid_pairs_and_amounts_are_refused_before_simulation(self):
        invalid = [dict(token_out=ASSET), dict(token_out='0x' + '0' * 40), dict(token_in='TEST'),
                   dict(network='31337'), dict(network=123), dict(token_out=None), dict(amount='0'), dict(amount=1)]
        for fields in invalid:
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                self.trader.quote(dict(dict(self.pair, amount='100'), **fields))
        self.node.run.assert_not_called()

    def test_quote_must_confirm_spend_and_receive_direction(self):
        def reversed_quote(request):
            response = self.quote_response(request)
            response['result'].update(inputToken='quote', outputToken='asset')
            return response

        self.node.run.side_effect = reversed_quote
        with self.assertRaisesRegex(Conflict, 'token direction'):
            self.trader.quote(dict(self.pair, amount='100'))

    def test_http_uses_existing_trader_role_and_validation(self):
        desk = Mock()
        desk.product.return_value = self.trader
        with trader_listener(desk) as server:
            base = f'http://127.0.0.1:{server.server_port}'

            def call(route, body=None, *, origin=None):
                headers = {'Content-Type': 'application/json'} if body is not None else {}
                if origin:
                    headers['Origin'] = origin
                req = Request(base + route, None if body is None else json.dumps(body).encode(), headers=headers)
                try:
                    with urlopen(req, timeout=5) as response:
                        return response.status, json.load(response)
                except HTTPError as error:
                    with error:
                        return error.code, json.load(error)

            route = '/api/trader-markets?' + urlencode(self.pair)
            status, result = call(route)
            self.assertEqual(status, 200)
            self.assertEqual(result['markets'][0]['id'], self.market_id)
            self.assertEqual(call(route + '&token_in=' + ASSET)[0], 400)
            self.assertEqual(call('/api/trader-markets?token_in=')[0], 400)
            self.assertEqual(call('/api/trader-quote', dict(self.pair, amount='100'), origin='http://unrelated.invalid')[0], 403)
            self.assertEqual(call('/api/trader-quote', dict(self.pair, token_out='TEST', amount='100'))[0], 400)
            refusal = call('/api/trader-quote', dict(self.pair, network=OTHER_NETWORK, amount='100'))
            self.assertEqual((refusal[0], refusal[1]['code']), (200, 'NO_MATCHING_MARKET'))
            status, ticket = call('/api/trader-quote', dict(self.pair, amount='100'))
            self.assertEqual((status, ticket['status']), (200, 'quoted'))
            self.assertEqual(self.trader.quote_market(ticket['id']), self.market_id)
            self.assertEqual(call('/api/commission?id=' + self.market_id)[0], 404)
