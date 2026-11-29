from contextlib import nullcontext
from pathlib import Path
import sqlite3
import sys
import tempfile
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from commissioning import Commissioning
from mandates import Conflict
from market_finance import CLAIM, SWAP, TRANSFER
from market_graph import (
    EVENT_TOPICS, OperatorHistory, Projection, RetainedEvidence, agreement_period, amount, market_graph,
    timeline, verification,
)
from test_commissioning import request
from test_market_finance import address, word


class HistoricalMarketGraphTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.database = Path(directory.name) / 'market-graph.sqlite3'
        self.commissioning = Commissioning(self.database)
        self.first = self.commissioning.create(request(token='create-first'))
        self.second = self.commissioning.create(request(token='create-second'))
        for action, token, role, fields in (
            ('review', 'review-first', 'curator', {'decision': 'approve', 'rationale': 'Within the mandate'}),
            ('select', 'select-first', 'issuer2', {}),
        ):
            self.first = self.commissioning.act(self.first['id'], {
                'action': action, 'role': role, 'token': token, 'revision': self.first['revision'],
                'offer_id': 'range', **fields,
            })

    def read(self, **query):
        return market_graph(self.database, None, {k: [str(v)] for k, v in {'id': self.first['id'], **query}.items()})

    def test_prefunding_uses_original_state_and_same_title_never_joins_another_market(self):
        selected = self.read(revision=3, compare=1)
        self.assertEqual(selected['summary']['selection']['provider'], 'operator')
        self.assertIsNone(selected['summary']['pool'])
        self.assertEqual([n['id'] for n in selected['comparison']['nodes']], ['issuer', 'rule:recovery'])
        self.assertIsNone(selected['comparison']['summary']['selection'])
        self.assertEqual(selected['summary']['terms']['outflowCap'], '20000000000')
        self.assertEqual(selected['coverage']['verification']['state'], 'not_applicable')
        self.assertEqual(selected['timeline'][-1]['action'], 'select')
        other = self.read(id=self.second['id'])
        self.assertEqual(other['title'], selected['title'])
        self.assertNotEqual(other['marketId'], selected['marketId'])
        self.assertIsNone(other['summary']['selection'])
        with sqlite3.connect(self.database) as db:
            incorrect = db.execute('SELECT response FROM commission_commands WHERE token=?', ('create-second',)).fetchone()[0]
            db.execute('UPDATE commission_commands SET response=? WHERE token=?', (incorrect, 'create-first'))
        with self.assertRaisesRegex(Conflict, 'exact saved snapshot'):
            self.read(revision=1)

    def test_cursor_keeps_swap_pairs_together_and_rejects_another_focus_or_market(self):
        graph = Projection(self.first, 'settlement')
        for n in range(11):
            for direction in ('in', 'out'):
                graph.edge(f'swap:{word(n)}:{direction}:0', 'customer', 'manager', 'Moves', 'swap',
                           event=True, revision_number=n + 1)
        first, more = graph.page('swaps', None)
        next_page, end = graph.page('swaps', more['nextCursor'])
        first_swaps = [edge for edge in first if edge['kind'] == 'swap']
        next_swaps = [edge for edge in next_page if edge['kind'] == 'swap']
        self.assertEqual((len(first_swaps), len(next_swaps)), (16, 6))
        self.assertEqual({edge['revision'] for edge in next_swaps}, {1, 2, 3})
        self.assertIsNone(end['nextCursor'])
        for projection, focus in ((graph, 'payments'), (Projection(self.second, 'settlement'), 'swaps')):
            with self.assertRaisesRegex(ValueError, 'different revision, lens or focus'):
                projection.page(focus, more['nextCursor'])


def retained_market():
    contracts = {name: {'address': address(index)} for index, name in enumerate(
        ('asset', 'quote', 'escrow', 'vault', 'manager', 'router'), 1)}
    return {'contracts': contracts, 'roles': {'issuer': address(20)}, 'issuerRole': 'issuer',
            'networkIdentity': word(100), 'id': 'test-market', 'poolId': word(101), 'poolKey': [address(1), address(2)]}


def retained_action(market, identifier, *, action, n, logs, result, role, body=None, signer=None):
    receipt = {'status': 1, 'ephemeral': False, 'mined': True, 'transactionHash': word(n + 200),
               'blockNumber': n, 'blockHash': word(n), 'signer': signer or address(20), 'logs': logs}
    return {'revision': n, 'recorded_at': '2026-11-29', 'action': action, 'role': role,
            'requestId': f'{identifier}:{n}', 'market_id': market['id'], 'network_identity': market['networkIdentity'],
            'receipts': [receipt], 'block': n, 'block_hash': word(n), 'result': result, 'body': body or {}}


def log(contract, index, topics, data):
    return {'address': address(contract), 'index': index, 'topics': topics, 'data': data}


class RetainedGraphEvidenceTests(unittest.TestCase):
    def test_appointment_end_from_retained_handover_and_renewal_preserves_observation_boundary(self):
        market = retained_market()
        market.update(vault={'operator': address(8), 'epoch': '4'}, blockNumber=17)
        signatures = {key: signature for signature, (key, _, _) in EVENT_TOPICS.items()}

        def transition(revision, action, event, indexed, epoch):
            return retained_action(market, 'commission', action=action, n=revision, role='issuer',
                                   logs=[log(4, 0, [signatures[event], *[word(x) for x in indexed]], word(epoch))],
                                   result={})

        history = [transition(7, 'accept', 'accepted', [0, 8], 1),
                   transition(14, 'replace', 'accepted', [8, 9], 2),
                   transition(15, 'renew', 'revoked', [9], 3),
                   transition(16, 'accept', 'accepted', [0, 8], 4)]
        operators = OperatorHistory({'id': 'commission', 'revision': 17, 'market': market, 'history': history})
        primary = operators.interval(address(8), '1', {'revision': 13, 'block': 13, 'coverageActive': True})
        standby = operators.interval(address(9), '2', {'revision': 14, 'block': 14, 'coverageActive': True})
        renewed = operators.interval(address(8), '4', {'revision': 16, 'block': 16, 'coverageActive': False})
        missing = operators.interval(address(8), '0', {'revision': 6, 'block': 6, 'coverageActive': False})
        self.assertEqual((primary['start']['revision'], primary['end']['revision'], primary['end']['action']),
                         (7, 14, 'replaced'))
        self.assertTrue(primary['end']['afterSelectedRevision'])
        self.assertEqual(primary['selectedObservation']['revision'], 13)
        self.assertEqual((standby['start']['revision'], standby['end']['revision'], standby['end']['action']),
                         (14, 15, 'revoked'))
        self.assertEqual(standby['end']['evidence']['tx'], word(215))
        self.assertEqual(renewed['start']['revision'], 16)
        self.assertIsNone(renewed['end'])
        self.assertEqual(renewed['latestMatchingObservation'], {'revision': 17, 'block': 17})
        self.assertIsNone(missing['start'])
        self.assertIsNone(missing['end'])

    def test_cancelled_agreement_records_its_vesting_cutoff_separately_from_the_claim(self):
        cancelled = {'start': 100, 'end': 500, 'cancelledAt': 140, 'cancelled': True,
                     'accepted': True, 'covers': False, 'claimable': '3888'}
        pending = {**cancelled, 'start': 510, 'end': 650, 'cancelled': False, 'accepted': False}
        claim = agreement_period(cancelled, claim=True)
        self.assertEqual((claim['kind'], claim['scheduledEnd'], claim['cancelledAt'], claim['vestingCutoff']),
                         ('vested_claim', 500, 140, 140))
        next_standby = agreement_period(pending)
        self.assertEqual((next_standby['kind'], next_standby['start'], next_standby['accepted']),
                         ('service_agreement', 510, False))
        self.assertIsNone(next_standby['cancelledAt'])

    def test_same_token_symbol_and_identical_addresses_get_distinct_network_keys(self):
        market = {**retained_market(), 'symbol': 'DEMO'}
        different_network = {**market, 'networkIdentity': word(102)}
        first, second = [amount(100, 'asset', m) for m in (market, different_network)]
        self.assertEqual(first['symbol'], second['symbol'])
        self.assertEqual(first['identity']['address'], second['identity']['address'])
        self.assertNotEqual(first['identityKey'], second['identityKey'])
        pools, contracts, agreements = [], [], []
        for record in (market, different_network):
            projection = Projection.__new__(Projection)
            projection.market, projection.nodes = record, {}
            projection.entry = {'revision': 7, 'block': 10}
            projection.node('pool', 'Uniswap v4 pool', 'pool')
            projection.node('vault', 'Issuer vault', 'vault', account=projection.contract('vault'))
            pools.append(projection.nodes['pool'])
            contracts.append(projection.nodes['vault'])
            agreements.append(projection.agreement_identity('0'))
        self.assertEqual(pools[0]['identity']['poolId'], pools[1]['identity']['poolId'])
        self.assertEqual(contracts[0]['address'], contracts[1]['address'])
        self.assertNotEqual(pools[0]['identityKey'], pools[1]['identityKey'])
        self.assertNotEqual(contracts[0]['identityKey'], contracts[1]['identityKey'])
        self.assertEqual(agreements[0]['agreementId'], agreements[1]['agreementId'])
        self.assertNotEqual(agreements[0]['networkIdentity'], agreements[1]['networkIdentity'])

    def test_signed_payout_link_matches_cancelled_agreement_and_previous_provider(self):
        market = retained_market()
        identifier, previous = 'commission', address(8)
        cancelled = next(signature for signature, (key, _, _) in EVENT_TOPICS.items() if key == 'cancelled')
        handover = retained_action(market, identifier, action='replace', n=14, role='issuer',
                                   logs=[log(3, 0, [cancelled, word(1)], word(3888))],
                                   result={'previousOperator': previous})

        def claim(revision, payee, agreement, raw):
            return retained_action(market, identifier, action='provider_submit', n=revision, role='external_' + address(payee),
                                   logs=[log(2, 0, [TRANSFER, word(3), word(payee)], word(raw)),
                                         log(3, 1, [CLAIM, word(agreement), word(payee)], word(raw))],
                                   result={'step': 'claim'}, signer=address(payee))

        support_payment, same_payee_other_agreement, payout = claim(18, 9, 2, 100), claim(19, 8, 6, 100), claim(21, 8, 1, 3888)
        repeated = dict(payout, revision=22)
        history = [handover, support_payment, same_payee_other_agreement, payout, repeated]
        workspace = {'id': identifier, 'market': market, 'history': history}
        retained = RetainedEvidence(workspace)
        self.assertEqual(len(retained.movements), 3)
        rows = timeline(workspace, retained)
        self.assertEqual(rows[0]['payout'], {'revision': 21, 'focus': f'payment:{word(221)}:0', 'provider': previous,
                                             'tx': word(221), 'logIndex': 0, 'claimLogIndex': 1, 'agreementId': '1'})
        self.assertEqual(rows[3]['tags'], ['payment'])

    def test_swap_uses_transfer_counterparties_and_pool_association(self):
        market = retained_market()
        market['symbol'] = 'DEMO'
        identifier = 'commission'

        def swap(n, first, last, credit):
            row = retained_action(market, identifier, action='trade', n=n, role='trader', body={'minimum_out': credit},
                                  logs=[log(5, 0, [SWAP, market['poolId'], word(6)], word(0)),
                                        log(1, 1, [TRANSFER, word(first), word(5)], word(100000000)),
                                        log(2, 2, [TRANSFER, word(5), word(last)], word(credit))],
                                  result={'direction': 'quoteOut', 'inputToken': 'asset', 'outputToken': 'quote',
                                          'amountIn': '100000000', 'amountOut': str(credit)}, signer=address(first))
            row['result']['receipt'] = row['receipts'][0]
            return row

        history = [swap(12, 11, 11, 96000000), swap(13, 12, 12, 99372983)]
        graph = Projection.__new__(Projection)
        graph.market, graph.entry, graph.nodes, graph.edges, graph.events = market, history[-1], {}, [], []
        graph.retained = RetainedEvidence({'id': identifier, 'market': market, 'history': history})
        graph.node('pool', 'Uniswap v4 pool', 'pool')
        graph.add_swaps()
        last = [edge for edge in graph.events if edge['revision'] == 13]
        customer = 'customer:' + address(12)
        self.assertEqual([(edge['source'], edge['target'], edge['amount']['raw']) for edge in last],
                         [(customer, 'manager', '100000000'), ('manager', customer, '99372983')])
        self.assertEqual(last[1]['association'], {'kind': 'pool', 'networkIdentity': market['networkIdentity'],
                                                  'manager': address(5), 'poolId': market['poolId']})
        self.assertEqual((last[1]['transfer']['from'], last[1]['transfer']['to']), (address(5), address(12)))
        self.assertEqual([p['logIndex'] for p in last[1]['evidence']], [0, 2])
        self.assertEqual(last[1]['time']['kind'], 'event')

    def test_verification_distinguishes_retained_canonical_and_mismatched_logs(self):
        stored_log = log(2, 0, [TRANSFER, word(1), word(4)], word(55))
        stored = {'transactionHash': word(121), 'blockNumber': 21, 'blockHash': word(21), 'status': 1,
                  'gasUsed': '1000', 'signer': address(9), 'logs': [stored_log]}
        on_chain = {'transactionHash': word(121), 'blockNumber': hex(21), 'blockHash': word(21), 'status': '0x1',
                    'gasUsed': hex(1000), 'from': address(9), 'logs': [{**stored_log, 'logIndex': '0x0'}]}
        projection = SimpleNamespace(market={'blockNumber': 21, 'blockHash': word(21)},
                                     retained=SimpleNamespace(receipts={word(121): stored}))
        proof = {'tx': word(121), 'status': 'stored'}
        graph = {'edges': [{'evidence': [proof]}]}
        self.assertEqual(verification(projection, graph, None, {}, {})['state'], 'stored')

        def rpc(method, *_):
            return {'hash': word(21)} if method == 'eth_getBlockByNumber' else on_chain

        node = SimpleNamespace(lock=SimpleNamespace(read=nullcontext), rpc=rpc)
        verified = verification(projection, graph, node, {}, {})
        self.assertEqual((verified['state'], proof['status'], verified['canonical']), ('canonical', 'canonical', 1))
        on_chain['logs'][0]['logIndex'] = '0x3'
        bad = verification(projection, graph, node, {}, {})
        self.assertEqual((bad['state'], proof['status'], bad['mismatch']), ('mismatch', 'mismatch', 1))
        on_chain['logs'][0]['logIndex'] = '0x0'
        later_receipt = {**stored, 'transactionHash': word(122), 'blockNumber': 22, 'blockHash': word(22)}
        future = {'tx': word(122), 'revision': 22, 'status': 'stored'}
        projection.selected = 21
        projection.operators = SimpleNamespace(receipts={word(122): later_receipt})
        graph['edges'][0]['validity'] = {'start': None, 'end': {'evidence': future}}
        checked = verification(projection, graph, node, {}, {})
        self.assertEqual((checked['state'], proof['status']), ('canonical', 'canonical'))
        self.assertEqual((checked['laterTransitions']['mismatch'], future['status']), (1, 'mismatch'))


if __name__ == '__main__':
    unittest.main()
