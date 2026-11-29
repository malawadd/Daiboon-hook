import sys
from pathlib import Path
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from market_finance import CLAIM, FEES, TRANSFER, decoded_movements, escrow_change, revision


def address(n):
    return '0x'+format(n,'040x')


def word(n):
    return '0x'+format(n%(2**256),'064x')


class FinanceMovementTests(unittest.TestCase):
    def setUp(self):
        self.market={'contracts':{k:{'address':address(i)} for i,k in enumerate(('asset','quote','escrow','vault'),1)},
                     'roles':{'issuer':address(5)},'issuerRole':'issuer','poolKey':[address(2),address(1)]}
        self.tx={'status':1,'ephemeral':False,'mined':True,'transactionHash':word(10),'blockNumber':9,
                 'blockHash':word(9),'signer':address(7),'logs':[]}
        self.history=[{'action':'provider_submit','revision':10,'recorded_at':'2026-11-26','receipts':[self.tx]}]

    def log(self, contract, topics, data):
        logs=self.tx['logs']
        logs.append({'address':address(contract),'topics':topics,'data':data,'index':len(logs)})

    def test_wrong_token_missing_transfer_and_internal_simulation_are_not_payments(self):
        self.log(3,[CLAIM,word(0),word(7)],word(12))
        self.log(1,[TRANSFER,word(3),word(7)],word(12))
        self.log(2,[TRANSFER,word(3),word(8)],word(12))
        entries=decoded_movements(self.market,self.history)
        self.assertEqual([(e['kind'],e['to']) for e in entries],[('escrow_out',address(8))])
        self.assertEqual(escrow_change(entries,address(3)),-12)
        self.tx['ephemeral']=True
        self.assertEqual(decoded_movements(self.market,self.history),[])

    def test_exact_transaction_matches_agreement_and_retains_multiple_partial_claims(self):
        self.log(2,[TRANSFER,word(3),word(7)],word(12))
        self.log(3,[CLAIM,word(2),word(7)],word(12))
        self.log(2,[TRANSFER,word(3),word(7)],word(7))
        self.log(3,[CLAIM,word(0),word(7)],word(7))
        self.history[0]['receipts'].append(self.tx)
        entries=decoded_movements(self.market,self.history)
        self.assertEqual([(e['agreement_id'],e['amount_raw'],e['claim_log_index']) for e in entries],[('2','12',1),('0','7',3)])
        self.assertEqual(escrow_change(entries,address(3)),-19)

    def test_negative_fee_word_and_reversed_pool_order_respect_contract_counters(self):
        self.log(4,[FEES,word(8)],word(15)+word(-3)[2:])
        entries=decoded_movements(self.market,self.history)
        self.assertEqual([(e['kind'],e['unit'],e['amount_raw']) for e in entries],[('collected_lp_fees','quote','15')])

    def test_revision_bounds(self):
        self.assertEqual(revision(None,3,12),3)
        for invalid in ['0','13','2.1','-1',' 2']:
            with self.assertRaises(ValueError):
                revision(invalid,1,12)


if __name__=='__main__':unittest.main()
