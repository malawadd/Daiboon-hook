"""Replay an active supplier, passive supplier and an untouched position on a shared market state."""
import argparse
import json
from pathlib import Path
import sys
import tempfile

RUNTIME=Path(__file__).resolve().parents[1]
DESK=RUNTIME.parent/'operator-desk'
sys.path.insert(0,str(DESK))
from commission_node import commissioning_node


def verify(binary):
    with tempfile.TemporaryDirectory() as directory, commissioning_node(directory,binary) as node:
        def run(action,**body):
            outcome=node.run({'action':action,**body})
            assert outcome['ok'],outcome.get('error')
            return outcome
        first=run('createCommission',config={'name':'Matched market','symbol':'MATCH'})
        mid=first['marketId']
        for action,role in [('accept','operator'),('accept','fallback'),('launch','issuer'),('operate','operator')]:
            run(action,marketId=mid,role=role)
        tape=[{'direction':'quoteOut','amount':'1000000000','exactInput':True},
              {'direction':'quoteIn','amount':'500000000','exactInput':True},
              {'direction':'quoteOut','amount':'23000000000','exactInput':False}]
        measured=run('compareOffers',marketId=mid,role='operator',tape=tape)
        result=measured['result']
        assert not measured['receipts'] and result['restoredState']['verified']
        out={'method':result['kind'],'pool':measured['market']['poolId'],'tape':tape,
             'block':result['restoredState'],'branches':[]}
        for branch in result['branches']:
            assert not branch.get('error') and branch['restoredState']['verified']
            assert len([s for s in branch['steps'] if s['kind']=='trade'])==len(tape)
            out['branches'].append({k:branch[k] for k in ('strategy','metrics','valuation','restoredState')})
        assert [x['strategy'] for x in out['branches']]==['passive','inventory','unmanaged']
        assert out['branches'][-1]['metrics']['managementGas']=='0'
        return out


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--anvil',required=True);parser.add_argument('--out',type=Path)
    args=parser.parse_args();out=verify(args.anvil)
    if args.out:args.out.write_text(json.dumps(out,indent=2)+'\n')
    print('Compared three branches on the same restored private chain.')
