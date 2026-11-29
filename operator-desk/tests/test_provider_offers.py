import copy
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from commissioning import Commissioning, _actions, _prepare_supplier, _renewal_offer
from mandates import Conflict
from test_commissioning import request

SOURCE = """import { Wallet } from './commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {readFileSync} from 'node:fs';
const args = JSON.parse(readFileSync(0,'utf8'));
const wallet=args.key ? new Wallet(args.key) : Wallet.createRandom();
process.stdout.write(JSON.stringify(args.message ? {signature:await wallet.signMessage(args.message)} :
    {key:wallet.privateKey,address:wallet.address.toLowerCase()}));"""


def signer(**args):
    out=subprocess.run(['node','--input-type=module','-e',SOURCE],cwd=ROOT.parent,
                       input=json.dumps(args),capture_output=True,text=True,check=True)
    return json.loads(out.stdout)


class ProviderOfferTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.wallet=signer()

    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.app=Commissioning(Path(temp.name)/'desk.sqlite')
        self.w=self.app.create(request())
        self.terms=dict(id='custom_alpha',name='Separate provider',author='Provider X',policy='Use bounded range',
                        daily_price='20000000',max_deploy_bps=9000,fee_claim='retainer',
                        parameters=dict(lower=-2400,upper=2400,fee=3000,deployBps=7900))
        self.body=dict(id=self.w['id'],revision=1,token='bid',offer=self.terms,
                       provider_wallet=self.wallet['address'],role='operator3',execution_mode='provider_owned')

    def submit(self,ch):
        signed=dict(challenge_id=ch['challenge_id'],**signer(key=self.wallet['key'],message=ch['message']))
        return signed,self.app.submit_provider_offer(signed)

    def test_signature_covers_exact_request_and_both_retainer_amounts(self):
        ch=self.app.provider_challenge(self.body)
        self.assertEqual(ch,self.app.provider_challenge(self.body))
        self.assertEqual(ch,self.app.provider_challenge_info(ch['challenge_id']))
        payload=json.loads(ch['message'].splitlines()[-1])
        self.assertEqual(payload,{k:v for k,v in ch.items() if k!='message'})
        self.assertEqual(payload['offer'],self.terms)
        self.assertEqual(payload['request'],self.w['request'])
        self.assertEqual(payload['economics']['primary_price'],'16000000')
        self.assertEqual(payload['economics']['standby_price'],'4000000')
        with self.assertRaisesRegex(Conflict,'different terms'):
            self.app.provider_challenge(dict(self.body,execution_mode='desk_relay'))
        wrong=signer(key=self.wallet['key'],message=ch['message']+'x')
        with self.assertRaisesRegex(ValueError,'does not recover'):
            self.app.submit_provider_offer(dict(challenge_id=ch['challenge_id'],**wrong))
        signed,w=self.submit(ch)
        offer=w['offers'][-1]
        self.assertEqual(offer['provider_identity']['execution_wallet'],self.wallet['address'])
        self.assertTrue(offer['eligible'])
        self.assertEqual(w['status'],'requested')
        self.assertIsNone(offer['review'])
        with patch('commissioning.time.time',return_value=ch['expires_at']+1):
            self.assertEqual(self.app.submit_provider_offer(signed),w)
        def act(action,role,**extra):
            nonlocal w
            w=self.app.act(w['id'],dict(token=action,revision=w['revision'],action=action,role=role,**extra))
        act('review','curator',offer_id=offer['id'],decision='approve',rationale='Bounded quote')
        act('select','issuer2',offer_id=offer['id'])
        self.assertEqual(w['selection']['execution_wallet'],self.wallet['address'])
        native,_=self.app._prepare(w,dict(action='provision',role='issuer2'))
        self.assertEqual(native['primaryWallet'],self.wallet['address'])
        self.assertEqual(native['standby'],'fallback')
        renewal=_renewal_offer(w['request'],dict(term_seconds=3600,service_budget='100000000'),offer)
        self.assertEqual(renewal['provider_identity'],offer['provider_identity'])
        self.assertNotEqual(renewal['sha256'],offer['sha256'])

    def test_duplicate_concurrent_signed_submissions_only_record_one_offer(self):
        ch=self.app.provider_challenge(self.body)
        body=dict(challenge_id=ch['challenge_id'],**signer(key=self.wallet['key'],message=ch['message']))
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(self.app.submit_provider_offer,[body,body]))
        self.assertEqual(results[0],results[1])
        loaded=self.app.get(self.w['id'])
        self.assertEqual(loaded['revision'],2)
        self.assertEqual([o['id'] for o in loaded['offers']].count(self.terms['id']),1)
        self.assertEqual(sum(h['action']=='submit_provider_offer' for h in loaded['history']),1)

    def test_unconsumed_expiry_stale_revision_and_relay_disclosure(self):
        ch=self.app.provider_challenge(self.body)
        with patch('commissioning.time.time',return_value=ch['expires_at']):
            with self.assertRaisesRegex(Conflict,'expired'):self.submit(ch)
        relay=self.app.provider_challenge(dict(self.body,token='relay',execution_mode='desk_relay'))
        _,w=self.submit(relay)
        self.assertIsNone(w['offers'][-1]['provider_identity']['execution_wallet'])
        self.assertIn('desk role',w['offers'][-1]['authority'])
        with self.assertRaisesRegex(Conflict,'changed'):self.submit(ch)
        self.assertIsNone(w['market'])
        with self.assertRaisesRegex(ValueError,'provider wallet endpoint'):
            self.app.act(w['id'],dict(action='provider_submit',token='impersonation',role='operator',revision=w['revision']))

    def test_external_actions_require_actual_funded_provider_and_active_contract_authority(self):
        ch=self.app.provider_challenge(self.body);_,w=self.submit(ch)
        address=self.wallet['address'];role='external_'+address; zero='0x'+'00'*20
        m=dict(id='local1',roles={role:address},vault=dict(operator=zero,proposedOperator=address,
               fallback=zero,managementReady=False),policy=dict(paused=False))
        agreement=dict(id='8',role=role,provider=address,accepted=False,cancelled=False,claimable='0')
        w.update(market=m,epoch=2,service=dict(agreements=[agreement]),pending_roles=[role,'fallback'],
                 status='awaiting_acceptance',selection={'provider':role,'offer_id':self.terms['id']})
        b=dict(id=w['id'],token='tx',revision=w['revision'],role=role,provider_wallet=address,action='provider_prepare')
        self.assertNotIn({'action':'accept','role':role},_actions(w))
        self.assertIn({'action':'accept','role':'fallback'},_actions(w))
        self.assertEqual(_prepare_supplier(w,dict(b,step='accept_agreement'))['providerWallet'],address)
        with self.assertRaisesRegex(Conflict,'before the mandate'):_prepare_supplier(w,dict(b,step='accept_mandate'))
        agreement['accepted']=True
        self.assertEqual(_prepare_supplier(w,dict(b,step='accept_mandate'))['step'],'accept_mandate')
        m['vault'].update(operator=address,proposedOperator=zero,managementReady=True)
        w.update(status='active')
        self.assertNotIn({'action':'operate','role':role},_actions(w))
        cap=copy.deepcopy(self.terms['parameters']);cap['deployBps']=9001
        with self.assertRaisesRegex(ValueError,'deploy bps'):_prepare_supplier(w,dict(b,step='operate',parameters=cap))
        self.assertEqual(_prepare_supplier(w,dict(b,step='operate'))['parameters'],self.terms['parameters'])
        agreement.update(cancelled=True,claimable='123')
        w['selection']['offer_id']='range'
        with self.assertRaisesRegex(Conflict,'does not own'):_prepare_supplier(w,dict(b,step='operate'))
        self.assertEqual(_prepare_supplier(w,dict(b,step='claim',agreement_id='8'))['agreementId'],'8')
        with self.assertRaisesRegex(Conflict,'earned'):_prepare_supplier(w,dict(b,step='claim',agreement_id='7'))
