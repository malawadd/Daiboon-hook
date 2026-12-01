from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from uuid import uuid4

DESK = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(DESK))
from commissioning import Commissioning
from mandates import Conflict
from pilot_trial import PilotTrials, _hash, _now
from test_commissioning import request


class PilotTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.db = Path(temp.name)/'trials.sqlite'
        self.desk = Commissioning(self.db)
        self.rows = [self.desk.create(request(token=issuer, issuer=issuer, title=issuer + ' case'))
                     for issuer in ('issuer', 'issuer2')]
        self.app = PilotTrials(self.db, self.desk.get)
        self.form = dict(token='register', buyer='Test buyer', incumbent='Manual process', observer='Test observer',
                         currency='USD', measurement_terms='Match active time and total costs including fees.',
                         stages=['launch'], issuers=[dict(request_id=w['id'], incumbent_reference=w['id']) for w in self.rows],
                         thresholds=dict(min_minutes_saved=2, min_cost_saved_minor=1, max_waivers=0))
        self.trial = self.app.create(self.form)

    def journal(self, case, transform=None):
        w = self.rows[case]
        market = dict(id='market-' + w['id'], networkIdentity='net', poolId='pool-' + str(case))
        block = '0x' + 'ab'*32
        row = dict(action='launch', revision=2, requestId=w['id']+':launch', recorded_at=_now(),
                   block=1, block_hash=block, market_id=market['id'], network_identity='net',
                   receipts=[dict(transactionHash='0x'+'cd'*32, blockNumber=1, blockHash=block, status=1,
                                  gasUsed='21000', role='issuer', ephemeral=False, mined=True)], result={'launched': True})
        if transform:
            transform(row)
        with closing(sqlite3.connect(self.db)) as db, db:
            saved = json.loads(db.execute('SELECT state FROM commissions WHERE id=?', (w['id'],)).fetchone()[0])
            saved.update(revision=2, market=market)
            saved['history'].append(row)
            db.execute('UPDATE commissions SET state=? WHERE id=?', (json.dumps(saved), w['id']))
        # Only the projections used by the trial are required for synthetic journal rows.
        self.app.commission_get = self.read_workspace

    def read_workspace(self, identifier):
        with closing(sqlite3.connect(self.db)) as db, db:
            return json.loads(db.execute('SELECT state FROM commissions WHERE id=?', (identifier,)).fetchone()[0])

    def form_obs(self, case, side, **changes):
        data = dict(token=uuid4().hex, id=self.trial['id'], revision=self.trial['revision'], request_id=self.rows[case]['id'],
                    side=side, observer='Test observer', scope='private_rehearsal', outcome='completed',
                    minutes=4 if side == 'omo' else 10, cost_minor=3 if side == 'omo' else 10,
                    waivers=[], evidence_reference='unit test fixture sheet', evidence_sha256='ab'*32,
                    notes='Synthetic unit test', started_at=self.trial['registered_at'], finished_at=_now())
        return dict(data, **changes)

    def add(self, case, side, **changes):
        form = self.form_obs(case, side, **changes)
        self.trial = self.app.observe(form)
        return form

    def form_report(self, milestone, case=0, **changes):
        details = (dict(minutes=42, route_reference='fixture caller and release') if milestone == 'independent_integration'
                   else dict(paid_minor=25000, decision_reference=f'fixture decision {milestone}',
                             terms_reference=f'fixture agreement {milestone}'))
        digest = {'independent_integration': 'ef', 'first_purchase': 'ac', 'second_purchase': 'de'}[milestone]
        return dict(dict(token=uuid4().hex, id=self.trial['id'], revision=self.trial['revision'],
                         milestone=milestone, scope='external_operation', request_id=self.rows[case]['id'],
                         chain_id=1, pool_id='0x' + ('1a' if case == 0 else '2b') * 32,
                         actor='Fixture outside subject', observed_at=_now(),
                         evidence_reference=f'fixture evidence {milestone}', evidence_sha256=digest * 32,
                         **details), **changes)

    def test_outside_reports_are_frozen_separately_from_rehearsal(self):
        decision = self.trial['decision']
        self.add(0, 'incumbent')
        workflow = self.trial['observations']
        first = self.form_report('first_purchase', observed_at=self.trial['registered_at'])
        self.trial = self.app.observe(first)
        integration = self.form_report('independent_integration')
        self.trial = self.app.observe(integration)
        second = self.form_report('second_purchase', 1)
        self.trial = self.app.observe(second)
        restored = PilotTrials(self.db, self.desk.get)
        self.assertEqual(restored.observe(second), self.trial)
        self.assertEqual(restored.get(self.trial['id']), self.trial)
        self.assertEqual(self.trial['observations'], workflow)
        self.assertEqual(self.trial['admitted_external_outcomes'], [])
        self.assertEqual(self.trial['decision']['status'], decision['status'])
        self.assertEqual(self.trial['decision']['external_buyer_gate'], 'unverified')
        reports = self.trial['adoption_evidence']
        self.assertEqual([r['milestone'] for r in reports], ['first_purchase', 'independent_integration', 'second_purchase'])
        self.assertEqual({r['verification'] for r in reports}, {'unverified'})
        self.assertEqual({r['buyer'] for r in reports}, {'Test buyer'})
        self.assertEqual(reports[0]['currency'], 'USD')
        self.assertEqual(self.app.list()['trials'][0]['adoption_report_count'], 3)
        with self.assertRaisesRegex(Conflict, 'already frozen'):
            self.app.observe(self.form_report('first_purchase'))
        with closing(sqlite3.connect(self.db)) as db, db:
            saved = json.loads(db.execute('SELECT state FROM buyer_trials WHERE id=?', (self.trial['id'],)).fetchone()[0])
            saved['adoption_evidence'][2]['paid_minor'] += 1
            db.execute('UPDATE buyer_trials SET state=? WHERE id=?', (json.dumps(saved), self.trial['id']))
        with self.assertRaisesRegex(Conflict, 'adoption report checksum'):
            restored.get(self.trial['id'])

    def test_outside_reports_require_dated_evidence_registered_markets_and_positive_metrics(self):
        future = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
        for field, invalid in (
            ('scope', 'private_rehearsal'), ('request_id', 'unregistered-market'), ('chain_id', 31337),
            ('observed_at', '2020-01-01T00:00:00Z'), ('observed_at', future), ('observed_at', '2026-12-01'),
            ('pool_id', 'another-pool'), ('actor', ' '), ('evidence_reference', ''),
            ('evidence_sha256', '0'*64), ('minutes', 0), ('minutes', True),
        ):
            with self.subTest(field=field, invalid=invalid), self.assertRaises(ValueError):
                self.app.observe(self.form_report('independent_integration', **{field: invalid}))
        with self.assertRaisesRegex(ValueError, 'paid amount'):
            self.app.observe(self.form_report('first_purchase', paid_minor=0))
        with self.assertRaisesRegex(ValueError, 'budget decision'):
            self.app.observe(self.form_report('first_purchase', decision_reference=''))
        with self.assertRaisesRegex(ValueError, 'service terms'):
            self.app.observe(self.form_report('first_purchase', terms_reference=''))
        with self.assertRaisesRegex(ValueError, 'first purchase'):
            self.app.observe(self.form_report('second_purchase', 1))
        first = self.form_report('first_purchase', observed_at=self.trial['registered_at'])
        self.trial = self.app.observe(first)
        with self.assertRaisesRegex(Conflict, 'trial changed'):
            self.app.observe(self.form_report('second_purchase', 1, revision=1))
        with self.assertRaisesRegex(ValueError, 'after the reported first purchase'):
            self.app.observe(self.form_report('second_purchase', 1, observed_at=first['observed_at']))
        with self.assertRaisesRegex(ValueError, 'other registered market'):
            self.app.observe(self.form_report('second_purchase'))
        with self.assertRaisesRegex(ValueError, 'its own external market identity'):
            self.app.observe(self.form_report('second_purchase', 1, pool_id=first['pool_id'].upper().replace('0X', '0x')))
        with self.assertRaisesRegex(ValueError, 'separate budget decision'):
            self.app.observe(self.form_report('second_purchase', 1, decision_reference=first['decision_reference']))
        with self.assertRaisesRegex(ValueError, 'its own external market identity'):
            self.app.observe(self.form_report('independent_integration', pool_id='0x' + 'f0'*32))
        self.assertEqual(self.app.get(self.trial['id']), self.trial)

    def test_external_proof_cannot_be_reused_across_milestones_or_trials(self):
        self.add(0, 'incumbent')
        row = self.trial['observations'][0]
        with self.assertRaisesRegex(Conflict, 'already been used'):
            self.app.observe(self.form_report('first_purchase', evidence_sha256=row['evidence_sha256']))
        first = self.form_report('first_purchase')
        self.trial = self.app.observe(first)
        with self.assertRaisesRegex(Conflict, 'already been used'):
            self.app.observe(self.form_report('independent_integration', evidence_reference=first['evidence_reference'].upper()))
        self.trial = self.app.create(dict(self.form, token='register-separate-trial'))
        with self.assertRaisesRegex(Conflict, 'already been used'):
            self.app.observe(self.form_report('first_purchase', evidence_sha256=first['evidence_sha256']))

    def test_pre_registration_and_retries_survive_restart(self):
        self.assertEqual(self.trial, self.app.create(self.form))
        self.assertEqual(self.trial['decision']['status'], 'inconclusive')
        self.assertEqual(self.app.list()['trials'][0]['id'], self.trial['id'])
        with self.assertRaises(Conflict):
            self.app.create(dict(self.form, currency='GBP'))
        with self.assertRaises(ValueError):
            self.app.create(dict(self.form,token='same-role',issuers=[self.form['issuers'][0]]*2))
        self.journal(0)
        with self.assertRaisesRegex(ValueError, 'before provisioning'):
            self.app.create(dict(self.form, token='late'))
        saved = self.add(0,'incumbent')
        restored = PilotTrials(self.db, self.read_workspace)
        self.assertEqual(restored.observe(saved), self.trial)
        with self.assertRaises(Conflict):
            restored.observe(dict(saved, token='stale'))

    def test_matching_requires_receipts_scopes_and_actual_metrics(self):
        with self.assertRaisesRegex(ValueError, 'matching receipt'):
            self.app.observe(self.form_obs(0, 'omo'))
        self.journal(0, lambda row: row['receipts'][0].update(ephemeral=True))
        with self.assertRaisesRegex(ValueError, 'matching receipt'):
            self.app.observe(self.form_obs(0, 'omo'))
        with self.assertRaises(ValueError):
            self.app.observe(self.form_obs(0, 'incumbent', minutes=None))
        with self.assertRaises(ValueError):
            self.app.observe(self.form_obs(0, 'incumbent', started_at='2001-01-01T00:00:00Z'))
        with self.assertRaises(ValueError):
            self.app.observe(self.form_obs(0, 'omo', scope='external_operation'))
        form = self.add(0,'incumbent',scope='external_operation')
        self.assertEqual(self.trial['admitted_external_outcomes'],[])
        self.assertEqual(self.trial['observations'][0]['provenance'],'observer_reported')
        with self.assertRaises(Conflict):
            self.app.observe(dict(form,token='overwrite',revision=self.trial['revision']))

    def test_thresholds_for_both_pairs_and_tampered_journal(self):
        for case in (0,1):
            self.journal(case)
            self.add(case,'incumbent')
            self.add(case,'omo')
        outcome = self.trial['decision']
        self.assertEqual(outcome['status'],'thresholds_met')
        self.assertFalse(outcome['full_service_coverage'])
        self.assertEqual([p['cost_saved_minor'] for p in outcome['pairs']],[7,7])
        result = dict(self.trial)
        digest = result.pop('export_sha256')
        self.assertEqual(_hash(result),digest)
        original_get = self.app.commission_get
        def altered(identifier):
            w = original_get(identifier)
            w['history'][-1]['receipts'][0]['transactionHash'] = '0x' + '88'*32
            return w
        self.app.commission_get = altered
        self.assertEqual(self.app.get(self.trial['id'])['decision']['status'],'inconclusive')

    def test_cost_loss_and_failed_delivery_do_not_pass(self):
        for case in (0,1):
            self.journal(case)
            self.add(case,'incumbent')
            self.add(case,'omo',cost_minor=55, outcome='failed' if case else 'completed')
        self.assertEqual(self.trial['decision']['status'],'thresholds_missed')
        self.assertEqual(self.trial['decision']['pairs'][0]['cost_saved_minor'],-45)
        self.assertEqual(self.trial['decision']['pairs'][1]['omo_outcome'],'failed')

    def test_mismatched_scope_or_waiver_stays_inconclusive(self):
        for case in (0,1):
            self.journal(case)
            self.add(case,'incumbent', scope='external_operation' if case else 'private_rehearsal',
                     waivers=[] if case else ['Independent review'])
            self.add(case,'omo')
        decision = self.trial['decision']
        self.assertEqual(decision['status'],'inconclusive')
        self.assertEqual(len(decision['gaps']),2)
        self.assertFalse(decision['pairs'])

    def test_corrupt_saved_observation_refused_on_export(self):
        self.add(0,'incumbent')
        with closing(sqlite3.connect(self.db)) as db, db:
            record = json.loads(db.execute('SELECT state FROM buyer_trials').fetchone()[0])
            record['observations'][0]['minutes'] += 500
            db.execute('UPDATE buyer_trials SET state=?',(json.dumps(record),))
        with self.assertRaisesRegex(Conflict,'checksum'):
            self.app.get(self.trial['id'])

    def record_trader_cases(self, second_entry, incumbent_outputs=('99', '101'), second_network='net'):
        from market_finance import SWAP, TRANSFER
        cases = [dict(entry, delivery=dict(normal_entry=mode, minimum_output_raw='90'))
                 for entry, mode in zip(self.form['issuers'], ('direct_pool', second_entry))]
        self.trial = self.app.create(dict(self.form, token='customer-test', issuers=cases, stages=['launch', 'trade']))
        self.assertEqual(self.trial['schema'], 'omo.buyer-trial.v2')
        self.assertEqual(self.app.get(self.trial['id']), self.trial)
        for case in (0, 1):
            self.journal(case)
            identifier = self.rows[case]['id']
            saved = self.read_workspace(identifier)
            launch = saved['history'][-1]
            asset, quote, router, manager, wallet = ('0x' + digit * 40 for digit in '12345')
            saved['market']['contracts'] = {name: dict(address=address) for name, address in
                                            zip(('asset', 'quote', 'router', 'manager'), (asset, quote, router, manager))}
            def topic(address):
                return '0x' + address[2:].rjust(64, '0')
            amount = self.rows[case]['request']['trade_size']
            tx = '0x' + 'ed' * 32
            logs = [
                dict(index=0, address=manager, topics=[SWAP, saved['market']['poolId'], topic(router)], data='0x'),
                dict(index=1, address=asset, topics=[TRANSFER, topic(wallet), topic(manager)], data=hex(int(amount))),
                dict(index=2, address=quote, topics=[TRANSFER, topic(manager), topic(wallet)], data=hex(100)),
            ]
            receipt = dict(launch['receipts'][0], transactionHash=tx, signer=wallet, logs=logs)
            saved['history'].append(dict(launch, requestId=identifier + ':trade', revision=3, action='trade',
                                         body=dict(minimum_out='90'), receipts=[receipt],
                                         result=dict(exactInput=True, inputToken='asset', outputToken='quote', direction='quoteOut',
                                                     amountIn=amount, amountOut='100', receipt=dict(transactionHash=tx))))
            with closing(sqlite3.connect(self.db)) as db, db:
                db.execute('UPDATE commissions SET state=? WHERE id=?', (json.dumps(saved), identifier))
            self.add(case, 'incumbent', delivered_output_raw=incumbent_outputs[case],
                     delivered_output_token=quote, delivered_network='net' if not case else second_network)
            self.add(case, 'omo')
        return self.trial['decision']

    def test_saving_effort_cannot_outweigh_worse_trader_delivery(self):
        decision = self.record_trader_cases('direct_pool')
        self.assertEqual(decision['status'], 'thresholds_missed')
        self.assertEqual([p['trader_delivery']['passed'] for p in decision['pairs']], [True, False])
        self.assertEqual(decision['pairs'][1]['trader_delivery']['credited_raw'], '100')

    def test_pinned_receipt_cannot_satisfy_customer_router_selection(self):
        decision = self.record_trader_cases('router_selected')
        self.assertEqual(decision['status'], 'inconclusive')
        self.assertEqual(len(decision['pairs']), 1)
        self.assertIn('registered customer route', decision['gaps'][0])

    def test_failed_delivery_decides_trial_with_other_route_still_unknown(self):
        decision = self.record_trader_cases('router_selected', ('101', '101'))
        self.assertEqual(decision['status'], 'thresholds_missed')
        self.assertIn('registered customer route', decision['gaps'][0])

    def test_same_token_address_on_another_network_is_incomparable(self):
        decision = self.record_trader_cases('direct_pool', second_network='different local chain')
        self.assertEqual(decision['status'], 'inconclusive')
        self.assertIn('same network and output token', decision['gaps'][0])

    def test_predecessor_settlement_requires_final_matched_payment(self):
        from pilot_trial import _paid_predecessor, CLAIMED, TRANSFER
        provider, escrow, token = ('0x' + c*40 for c in '123')
        topic = lambda address: '0x'+address[2:].rjust(64, '0')
        block = '0x'+'ab'*32
        market = dict(id='market', networkIdentity='network', contracts={'escrow':{'address':escrow},'quote':{'address':token}})
        w = dict(id='A', market=market, service={'agreements':[dict(id='0',provider=provider,cancelled=True,
                                                                    paid='10',earned='10',claimable='0')]})
        earlier = [dict(action='provision', revision=2, result={'primaryAgreementId':'0'}),
                   dict(action='replace', revision=3, result={'previousOperator':provider})]
        def payment(n, value):
            amount = '0x'+format(value,'064x')
            logs = [{'address':escrow,'topics':[CLAIMED, '0x'+'0'*64, topic(provider)],'data':amount},
                    {'address':token,'topics':[TRANSFER, topic(escrow), topic(provider)],'data':amount}]
            receipt = dict(mined=True, ephemeral=False, status=1, transactionHash='0x'+format(n,'064x'),
                           blockNumber=n, blockHash=block, logs=logs)
            return dict(action='claim', revision=n, requestId='A:claim'+str(n), network_identity='network',
                        market_id='market',block=n,block_hash=block,receipts=[receipt])
        partial, final = payment(4,3), payment(5,7)
        self.assertIsNone(_paid_predecessor(partial, w, earlier))
        result = _paid_predecessor(final, w, earlier+[partial])
        self.assertEqual(result['vested_paid_raw'],'10')
        self.assertEqual(result['claim_transfer_raw'],'7')
        final['receipts'][0]['logs'][1]['address'] = escrow
        self.assertIsNone(_paid_predecessor(final, w, earlier+[partial]))
