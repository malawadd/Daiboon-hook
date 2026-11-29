import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'operator-desk'))
from evaluation_studio import EvaluationStudio, MANIFEST_SHA, WORKLOADS, digest
from mandates import Conflict

class EmptyCommissioning:
    def list(self):
        return {'requests':[]}

class EvaluationTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory();self.addCleanup(folder.cleanup)
        self.evaluation=EvaluationStudio(Path(folder.name)/'desk.sqlite',EmptyCommissioning(),None)

    def test_offline_catalog_lists_runtime_workloads(self):
        catalog=self.evaluation.catalog()
        self.assertEqual(catalog['manifest_sha256'],MANIFEST_SHA)
        self.assertFalse(catalog['connected'])
        self.assertEqual({r['id'] for r in catalog['workloads']},set(WORKLOADS))
    def test_stale_manifest_and_unknown_report(self):
        body=dict(id='fake',revision=1,offer_id='inventory',workload='whipsaw',token='first-run',manifest_sha256='wrong')
        with self.assertRaises(Conflict):
            self.evaluation.run(body)
        with self.assertRaisesRegex(ValueError,'private platform'):
            self.evaluation.run(dict(body,manifest_sha256=MANIFEST_SHA))
        with self.assertRaises(KeyError):self.evaluation.get('0'*64)
        with self.assertRaises(ValueError):self.evaluation.get('../')
