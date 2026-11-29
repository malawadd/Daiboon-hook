from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
from threading import RLock
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from issuer_accounts import IssuerAccounts,check_registered
from mandates import Conflict


class Node:
    def __init__(self,path):
        self.lock=RLock();self.directory=path;self.calls=0
    def run(self,request):
        self.calls+=1
        return {'ok':True,'result':{'role':request['issuerRole'],'address':'0x'+'7'*40}}


class IssuerAccountTests(unittest.TestCase):
    def setUp(self):
        f=tempfile.TemporaryDirectory();self.addCleanup(f.cleanup);self.folder=Path(f.name);self.db=self.folder/'issuer.db'
        self.node=Node(self.folder);self.owners=IssuerAccounts(self.db,self.node)

    def test_registers_one_distinct_wallet_and_recovers_retries(self):
        command={'name':'Acacia Capital','token':'registered-once'}
        value=self.owners.create(command)
        self.assertEqual(self.owners.create(command),value);self.assertEqual(self.node.calls,1)
        self.assertEqual(self.owners.list()['accounts'][-1],value)
        self.assertEqual(IssuerAccounts(self.db,None).list()['accounts'][-1],value)
        with self.assertRaises(Conflict):self.owners.create(dict(command,name='Different owner'))
        with self.assertRaises(Conflict):self.owners.create(dict(command,token='different-token',name='ACACIA CAPITAL'))
        with self.assertRaises(ValueError):self.owners.create(dict(command,name='Issuer 1'))
        with closing(sqlite3.connect(self.db)) as db, db:
            check_registered(db,value['role'])
            with self.assertRaisesRegex(ValueError,'registered'):check_registered(db,'issuer_'+'0'*24)
