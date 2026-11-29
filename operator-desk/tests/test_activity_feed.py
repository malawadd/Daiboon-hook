from pathlib import Path
import sys
import tempfile
import unittest
from uuid import uuid4

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from activity_feed import ActivityFeed
from commissioning import Commissioning
from mandates import Conflict
from operations import Operations
from test_commissioning import request


class ActivityFeedTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path=Path(folder.name)/'desk.sqlite3'
        self.commissions=Commissioning(self.path)
        self.a=self.commissions.create(request())
        self.b=self.commissions.create(request(token='second',title='Other market'))
        self.audit=ActivityFeed(self.path,self.commissions)

    def test_optional_sources_and_stable_pagination_with_new_changes(self):
        self.assertEqual(self.audit.feed(self.a['id'])['total'],1)
        for _ in range(42):
            w=self.commissions.get(self.a['id'])
            self.commissions.act(w['id'],dict(action='review',token=uuid4().hex,role='curator',revision=w['revision'],
                                             offer_id='range',decision='approve',rationale='Version reviewed'))
        first=self.audit.feed(self.a['id'],role='curator')
        self.assertEqual((first['total'],first['matched'],len(first['events'])),(43,42,40))
        w=self.commissions.get(self.a['id'])
        self.commissions.act(w['id'],dict(action='review',token='another',role='curator',revision=w['revision'],
                                         offer_id='range',decision='reject',rationale='Issuer kept its existing mandate'))
        later=self.audit.feed(self.a['id'],role='curator',cursor=first['next_cursor'])
        self.assertEqual(len(later['events']),2)
        self.assertFalse({x['key'] for x in first['events']} & {x['key'] for x in later['events']})
        self.assertEqual(self.audit.feed(self.a['id'],status='reject')['matched'],1)
        with self.assertRaises(Conflict):self.audit.feed(self.a['id'],role='issuer',cursor=first['next_cursor'])
        with self.assertRaises(KeyError):self.audit.receipt(self.a['id'],'0x'+'ab'*32)
        self.assertEqual(self.audit.feed(self.b['id'])['total'],1)

    def test_incident_timeline_retains_separate_revisions_and_actor_source(self):
        ops=Operations(self.path,self.commissions)
        c=ops.change(dict(action='create',commission_id=self.b['id'],title='Terms unclear',severity='routine',token='test',
                     actor='Staff label',note='Read offer rights'))
        ops.change(dict(case_id=c['id'],action='resolve',actor='Staff label',note='Issuer confirmed terms',
                        revision=1,token='resolve'))
        b=self.audit.feed(self.b['id'],kind='incident',status='resolved')
        self.assertEqual(b['matched'],1)
        self.assertEqual(b['events'][0]['details']['case_revision'],2)
        self.assertIsNone(b['events'][0]['revision'])
        self.assertEqual(self.audit.export(self.a['id'])['receipts'],{})
        self.assertEqual(self.audit.feed(self.a['id'],kind='incident')['matched'],0)

if __name__=='__main__':unittest.main()
