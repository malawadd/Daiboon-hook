from contextlib import closing
"""Keep supplier authorship, agreement payees and historical term attribution separate."""
from pathlib import Path
import sqlite3
import json
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from supplier_directory import SupplierDirectory


class DirectoryTest(unittest.TestCase):
    def test_renewal_between_commercial_wallets_using_one_desk_payee(self):
        wallet_a,wallet_b,relay,standby,token,wallet_c=['0x'+n*40 for n in 'abcdef']
        def offer(key,author):
            return dict(id=key,name='The same name',author='The same author',strategy='external',policy='Fixed range',
                        total_price='20',daily_price='20',term_seconds=86400,max_deploy_bps=8500,fee_claim='retainer',
                        eligible=True,reasons=[],review=None,sha256='hash'+key,provider_identity={
                            'provider_wallet':author,'execution_mode':'desk_relay','signed_offer_sha256':key,'signed_revision':1})
        def agreement(i,p,paid):
            return dict(id=str(i),provider=p,total='20',earned=paid,paid=paid,claimable='0',accepted=True,cancelled=i<2)
        def term(event,rev,i,fields):
            return dict(action=event,revision=rev,body=fields,result=dict(primaryAgreementId=str(i),standbyAgreementId=str(i+1)))
        def operated(rev):
            tx=dict(transactionHash='management'+str(rev),signer=relay,gasUsed='200',mined=True,ephemeral=False,status=1,blockNumber=rev)
            return dict(action='operate',revision=rev,body={},result={'receipt':tx},receipts=[tx])
        transfers=[dict(kind='provider_payment',agreement_id=aid,to=relay,amount_raw=amount,tx_hash='pay'+aid,block=9,block_hash='block9')
                   for aid,amount in [('0','7'),('2','3')]]
        req=dict(id='first',request=dict(title='First',issuer='issuer'),status='closed',offers=[offer('first',wallet_a),offer('second',wallet_b)],
          market=dict(networkIdentity='local-A',poolId='one',contracts={'quote':{'address':token}},blockNumber=19),
          service={'agreements':[agreement(0,relay,'7'),agreement(1,standby,'0'),agreement(2,relay,'3'),agreement(3,standby,'0')]},
          history=[dict(action='select',revision=4,result={'offer_id':'first'},body={}),term('provision',5,0,{}),operated(6),
                   term('renew',7,2,{'offer_id':'second'}),operated(8)])
        unsigned=offer('unsig',wallet_c)
        unsigned.pop('provider_identity')
        two=dict(id='second',request={'title':'Second','issuer':'issuer2'},status='requested',offers=[unsigned],
                 market=None,service={'agreements':[]},history=[])
        three={**two,'id':'third'}
        with tempfile.TemporaryDirectory() as tmp,patch('supplier_directory.decoded_movements',return_value=transfers):
            db=Path(tmp)/'dir.sqlite'
            with closing(sqlite3.connect(db)) as conn, conn:
                conn.execute('CREATE TABLE commissions(state TEXT)')
                conn.executemany('INSERT INTO commissions VALUES(?)',[(json.dumps(w),) for w in (req,two,three)])
            data=SupplierDirectory(db).catalog()
        rows={p['id']:p for p in data['providers']}
        for key,paid,aid,rev in [(wallet_a,'7','0',6),(wallet_b,'3','2',8)]:
            p=rows['wallet-'+key];group=p['balances'][0]
            self.assertEqual((len(p['mandates']),p['mandates'][0]['agreement_id'],p['operations'][0]['revision']),(1,aid,rev))
            self.assertEqual((group['paid_raw'],group['matched_transfer_raw'],group['paid_to_commercial_wallet_raw']),(paid,paid,'0'))
            self.assertEqual(p['mandates'][0]['recipient'],relay)
        self.assertEqual(len([p for p in rows.values() if p['kind']=='unsigned_import']),2)
        self.assertEqual(len(data['open_requests']),2)
        self.assertTrue(all(m['payment_verification'] == 'no_payout' for m in rows['reference-fallback']['mandates']))
        self.assertEqual(rows['wallet-'+wallet_a]['mandates'][0]['payment_verification'], 'matched')


if __name__=='__main__':
    unittest.main()
