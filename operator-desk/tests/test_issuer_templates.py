from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from commissioning import Commissioning
from issuer_templates import IssuerTemplates
from mandates import Conflict
from test_commissioning import request


class TemplateTests(unittest.TestCase):
    def setUp(self):
        directory=tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.db=Path(directory.name)/'commissions.sqlite3'
        self.comm=Commissioning(self.db)
        self.source=self.comm.create(request(issuer_wallet='0x'+'71'*20))
        self.app=IssuerTemplates(self.db,self.comm)
        self.saved=self.app.save({'source_id':self.source['id'],'source_revision':1,'label':'Issuer operations','token':'store'})
        self.base={'id':self.saved['id'],'version':1}

    def test_historic_reuse_has_no_approval_or_money_and_copies_are_independent(self):
        self.assertNotIn('issuer_wallet',self.saved['terms'])
        self.assertNotIn('token',self.saved['terms'])
        body={**self.base,'token':'revise','label':'Shorter term','terms':dict(self.saved['terms'],term_seconds=7200)}
        revised=self.app.revise(body)
        self.assertEqual(revised,self.app.revise(body))
        with self.assertRaises(Conflict):self.app.revise(dict(body,token='stale'))
        self.assertNotEqual(self.saved['terms_sha256'],revised['terms_sha256'])
        self.assertEqual(self.app.get(self.saved['id'],1)['terms'],self.saved['terms'])
        duplicate=self.app.duplicate({**self.base,'token':'copy','label':'Copied original'})
        self.assertNotEqual(self.saved['id'],duplicate['id'])
        self.assertEqual(self.saved['terms'],duplicate['terms'])
        created=self.app.instantiate({**self.base,'token':'make','terms':dict(self.saved['terms'],issuer='issuer')})
        w=self.comm.get(created['request_id'])
        self.assertEqual(w['status'],'requested')
        self.assertIsNone(w['market'])
        self.assertIsNone(w['selection'])
        self.assertEqual(w['consents'],[])
        self.assertIsNone(w['request']['issuer_wallet'])
        o=self.app.origin(w['id'])['origin']
        self.assertEqual(o['version'],1)
        self.assertNotEqual(o['request_terms_sha256'],o['template_terms_sha256'])

    def test_duplicate_click_after_lost_native_commit_is_idempotent_even_concurrently(self):
        native=self.comm.create
        def lost(body):
            native(body)
            raise RuntimeError('test: response lost')
        body={**self.base,'token':'retry','issuer_wallet':'0x'+'81'*20}
        with patch.object(self.comm,'create',side_effect=lost),self.assertRaises(RuntimeError):self.app.instantiate(body)
        with ThreadPoolExecutor(3) as pool:
            results=list(pool.map(self.app.instantiate,[body]*3))
        self.assertEqual(len({r['request_id'] for r in results}),1)
        self.assertEqual(len(self.comm.list()['requests']),2)
        self.assertEqual(self.app.list()['templates'][0]['requests_created'],1)
        self.assertEqual(len(self.app.get(self.saved['id'],1)['requests']),1)
        self.assertEqual(self.comm.get(results[0]['request_id'])['request']['issuer_wallet'],body['issuer_wallet'])
        with self.assertRaises(Conflict):self.app.instantiate(dict(body,issuer_wallet=None))

    def test_bad_terms_do_not_consume_a_key_or_allow_outside_fields(self):
        body={**self.base,'token':'safe','terms':dict(self.saved['terms'],selection='some-provider')}
        with self.assertRaises(ValueError):self.app.instantiate(body)
        with self.assertRaises(ValueError):self.app.instantiate(dict(body,terms=dict(self.saved['terms'],issuer_wallet='0x'+'11'*20)))
        with self.assertRaises(ValueError):self.app.instantiate(dict(body,terms=dict(self.saved['terms'],term_seconds=0)))
        saved=self.app.instantiate({**self.base,'token':'safe'})
        self.assertEqual(saved['template_version'],1)
        with self.assertRaises(Conflict):
            self.app.save({'source_id':self.source['id'],'source_revision':77,'label':'Changed','token':'stale-source'})


if __name__=='__main__':unittest.main()
