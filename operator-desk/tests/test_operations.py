from concurrent.futures import ThreadPoolExecutor
import tempfile
from pathlib import Path
import sys
import unittest
from uuid import uuid4

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from commissioning import Commissioning
from mandates import Conflict
from operations import Operations, market_summary
from test_commissioning import request


class OperationsTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path=Path(temp.name)/'commissions.sqlite3'
        self.service=Commissioning(self.path)
        self.desk=Operations(self.path,self.service)
        self.w=self.service.create(request())
        self.other=self.service.create(request(token='two',issuer='issuer',title='Other issuer'))

    def case_body(self,**extra):
        return dict(token=uuid4().hex,actor='Lead',note='Observed by local operator',**extra)

    def test_review_is_canonical_idempotent_and_cannot_change_terms_or_impersonate_issuer(self):
        offer=self.desk.overview()['offers'][-3]
        body=dict(id=offer['commission_id'],token='curator-1',revision=offer['revision'],offer_id=offer['id'],
                  offer_sha256=offer['sha256'],rationale='Quoted retainer fits',decision='approve')
        first=self.desk.review(body)
        self.assertEqual(first,self.desk.review(body))
        self.assertEqual(self.service.get(body['id'])['history'][-1]['result'],first['review'])
        self.assertEqual(len(self.desk.history(body['id'])['history']),2)
        self.assertEqual(len(self.desk.history(body['id'],2)['history']),1)
        with self.assertRaises(ValueError):self.desk.review(dict(body,role='issuer'))
        with self.assertRaises(Conflict):self.desk.review(dict(body,offer_sha256='0'*64))
        with self.assertRaises(Conflict):self.desk.review(dict(body,token='new',decision='reject'))
        self.assertEqual(self.service.get(self.other['id'])['revision'],1)

    def test_concurrent_assignment_preserves_full_audit_and_resolution(self):
        first=self.case_body(action='create',commission_id=self.w['id'],title='Liquidity provider failed',severity='urgent')
        created=self.desk.change(first)
        self.assertEqual(created,self.desk.change(first))
        with self.assertRaises(Conflict):self.desk.change(dict(first,note='Other description'))
        command=self.case_body(action='assign',case_id=created['id'],revision=1,assignee='One')
        def attempt(n):
            try:return self.desk.change(dict(command,token=uuid4().hex,assignee=n))
            except Conflict:return None
        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes=list(pool.map(attempt,['One','Two']))
        self.assertEqual(sum(bool(x) for x in outcomes),1)
        assigned=self.desk.case(created['id'])
        self.assertEqual(len(assigned['events']),2)
        def change(action,revision):
            return self.desk.change(self.case_body(action=action,case_id=created['id'],revision=revision))
        change('acknowledge',2);change('note',3);resolved=change('resolve',4)
        self.assertEqual(resolved,self.desk.case(created['id']))
        with self.assertRaises(Conflict):change('acknowledge',5)
        reopened=change('reopen',5)
        self.assertEqual(reopened['status'],'open')
        again=Operations(self.path,Commissioning(self.path))
        self.assertEqual(reopened,again.case(created['id']))
        self.assertEqual(self.service.get(self.w['id'])['revision'],1)
        with self.assertRaises(ValueError):self.desk.report_outage({'id':self.other['id'],'token':'outage','revision':1,
            'case_id':created['id'],'rationale':'Different market'})

    def test_time_alerts_use_recorded_chain_clock_and_network_identity(self):
        w=dict(self.w,pending=False,status='active',market={'networkIdentity':'local','blockNumber':15,'blockTimestamp':2500,
               'policy':{'paused':False},'vault':{'operator':'0x123','fallback':'0x321','managementReady':True}},
               service={'agreements':[{'cancelled':False,'end':2501,'role':'operator','claimable':'0'}]})
        row=market_summary(w,{'local':18,'other':90000000})
        self.assertEqual((row['seconds_left'],row['block_lag']),(1,3))
        self.assertEqual([s['kind'] for s in row['signals']],['renewal','refresh'])
        w['market']['blockTimestamp']=2510
        self.assertEqual(market_summary(w,{'local':15})['signals'][0]['label'],'Coverage expired')
        self.assertIsNone(self.desk.overview()['markets'][0]['seconds_left'])

if __name__=='__main__':unittest.main()
