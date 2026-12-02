import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from commissioning import Commissioning, _project, _config
from mandates import Conflict


def request(**changes):
    return dict({'token':'one','title':'Second issuer launch','issuer':'issuer2','objective':'Reliable secondary conversion',
                 'asset_inventory':'100000000000','quote_inventory':'100000000000','service_budget':'1000000000',
                 'term_seconds':86400,'trade_size':'1000000000','flow_budget':'20000000000','direction':'asset_to_quote',
                 'max_deploy_bps':9500,'fee_rights':'issuer','exit_right':'issuer_recall','reference':'Declared raw 1:1'},
                **changes)


class CommissionTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory();self.addCleanup(folder.cleanup)
        self.path=Path(folder.name)/'commissions.sqlite'
        self.app=Commissioning(self.path)
        self.w=self.app.create(request())

    def act(self,action,role,**inputs):
        b={'token':self.w['id']+str(self.w['revision'])+action,'revision':self.w['revision'],'action':action,'role':role,**inputs}
        self.w=self.app.act(self.w['id'],b)
        return b

    def selected(self):
        self.act('review','curator',offer_id='inventory',decision='approve',rationale='Adaptive range within budget')
        self.act('select','issuer2',offer_id='inventory')

    def test_fee_terms_reach_registration_and_legacy_defaults_are_preserved(self):
        self.selected()
        prior = _config(self.w)
        self.assertEqual((prior['minFee'],prior['initialFee'],prior['maxFee']),(500,3000,10000))
        self.w=self.app.create(request(token='bounded',lp_fee_terms=dict(minimum=200,opening=400,maximum=500)))
        self.selected()
        selected = _config(self.w)
        self.assertEqual((selected['minFee'],selected['initialFee'],selected['maxFee']),(200,400,500))
        for bounds in [dict(minimum=200,opening=501,maximum=500),dict(minimum=-1,opening=300,maximum=500),
                       dict(minimum=200,opening=True,maximum=500),dict(opening=200)]:
            with self.assertRaises(ValueError):
                self.app.create(request(token='bad-fees',lp_fee_terms=bounds))

    def test_create_and_decision_replay_persist_in_same_slot_and_protect_stale_authority(self):
        self.assertEqual(self.app.create(request()),self.w)
        with self.assertRaises(Conflict):self.app.create(request(title='Other name'))
        data=self.act('review','curator',offer_id='range',decision='approve',rationale='Bounded fees')
        self.assertEqual(Commissioning(self.path).act(self.w['id'],data),self.w)
        with self.assertRaises(Conflict):self.app.act(self.w['id'],dict(data,rationale='Changed'))
        with self.assertRaises(Conflict):self.app.act(self.w['id'],dict(data,token='new'))
        with self.assertRaises(Conflict):self.act('select','issuer',offer_id='range')
        self.assertEqual(len(self.app.list()['requests']),1)

    def test_rejected_fee_claim_cannot_be_approved_and_corrected_offer_needs_new_review(self):
        old=self.w['offers'][0]['sha256']
        self.act('propose','operator',offer_id='range',fee_claim='lp_fees')
        self.assertFalse(self.w['offers'][0]['eligible'])
        self.assertNotEqual(self.w['offers'][0]['sha256'],old)
        with self.assertRaisesRegex(ValueError,'must be rejected'):
            self.act('review','curator',offer_id='range',decision='approve',rationale='arbitrary label')
        self.act('review','curator',offer_id='range',decision='reject',rationale='Vault owns LP fee')
        self.act('propose','operator',offer_id='range',fee_claim='retainer')
        self.assertIsNone(self.w['offers'][0]['review'])
        with self.assertRaises(Conflict):self.act('select','issuer2',offer_id='range')

    def test_passive_and_budget_refusal_do_not_originate_an_unfunded_market(self):
        w=self.app.create(request(token='other',service_budget='0'))
        self.assertEqual([x['id'] for x in w['offers'] if x['eligible']],['self'])
        self.w=w
        self.act('review','curator',offer_id='self',decision='approve',rationale='Keep uncommitted inventory')
        self.act('select','issuer2',offer_id='self')
        self.assertEqual(self.w['status'],'self_managed')
        self.assertIsNone(self.w['service']['earned'])
        self.assertFalse(self.w['allowed_actions'])

    def test_external_offer_binds_author_separately_from_local_supplier_and_rejects_out_of_bounds(self):
        external={'id':'custom_public','name':'External reference provider','author':'Independent developer',
                  'policy':'Set a fixed deployed band','daily_price':'50000000','max_deploy_bps':9000,'fee_claim':'retainer',
                  'parameters':{'lower':-2400,'upper':2400,'fee':3000,'deployBps':8000}}
        with self.assertRaises(ValueError):
            self.act('import_offer','operator3',offer={**external,'parameters':{**external['parameters'],'upper':2401}})
        self.act('import_offer','operator3',offer=external)
        offer=self.w['offers'][-1]
        self.assertEqual((offer['role'],offer['author'],offer['primary_price'],offer['standby_price']),
                         ('operator3','Independent developer','40000000','10000000'))
        self.act('review','curator',offer_id=external['id'],decision='approve',rationale='Within explicit limits')
        self.act('select','issuer2',offer_id=external['id'])
        self.assertEqual(self.w['selection']['terms_sha256'],offer['sha256'])

    def test_recovery_replays_exact_reserved_command_after_loss_without_revalidating_expired_consent(self):
        calls=[]; consents=[]
        wallet='0x'+'12'*20
        self.w=self.app.create(request(token='wallet',issuer_wallet=wallet))
        self.selected()
        def consent(w,b):
            if consents:raise ValueError('Expired')
            consents.append(True);return {'expires':4000000000,'verified':True}
        def offline(b):
            calls.append(dict(b));return {'ok':False,'outcome':'uncertain','error':'lost reply'}
        self.app=Commissioning(self.path,offline,consent)
        body={'role':'issuer2','token':'activate','revision':self.w['revision'],'action':'provision','consent_id':'sig'}
        with self.assertRaisesRegex(ValueError,'original token'):self.app.act(self.w['id'],body)
        self.assertEqual(self.app.get(self.w['id'])['pending_token'],'activate')
        with self.assertRaisesRegex(Conflict,'outstanding'):self.app.act(self.w['id'],dict(body,token='different'))
        with self.assertRaisesRegex(ValueError,'original token'):self.app.act(self.w['id'],body)
        self.assertEqual(len(consents),1)
        self.assertEqual(calls[0],calls[1])
        self.assertEqual(calls[0]['issuerConsentExpires'],4000000000)
        self.app.run=lambda b:{'ok':False,'outcome':'rolled_back','error':'unavailable'}
        with self.assertRaisesRegex(ValueError,'restored the prior state'):self.app.act(self.w['id'],body)
        self.assertIsNone(self.app.get(self.w['id'])['pending_token'])
        with self.assertRaisesRegex(Conflict,'different inputs'):
            self.app.act(self.w['id'],dict(body,consent_id='other'))


if __name__=='__main__':unittest.main()
