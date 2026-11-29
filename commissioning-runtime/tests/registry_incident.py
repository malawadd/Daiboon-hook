"""Revoke one shared provider in two live markets, then exercise independent issuer remedies."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

RUNTIME=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(RUNTIME.parent/'operator-desk'))
from commission_node import commissioning_node


def verify(binary):
    with tempfile.TemporaryDirectory() as directory, commissioning_node(directory,binary) as node:
        def action(kind,expected=True,**fields):
            r=node.run({'action':kind,**fields})
            assert r['ok']==expected,(kind,r.get('error'))
            return r
        ids=[]
        for i,issuer in enumerate(('issuer','issuer2')):
            first=action('createCommission',config={'name':f'Shared provider {i+1}','symbol':f'SHR{i+1}','issuerRole':issuer})
            mid=first['marketId'];ids.append(mid)
            for kind,role in [('accept','operator'),('accept','fallback'),('launch',issuer),('operate','operator')]:
                active=action(kind,marketId=mid,role=role)
            assert active['market']['vault']['managementReady']
        a,b=ids
        for market_id in ids:
            filled=action('swap',marketId=market_id,role='trader',direction='quoteOut',amount='100000000',minOutput='1')
            assert filled['result']['receipt']['status']==1 and int(filled['market']['policy']['netOutflow'])>0
        denied=action('providerApproval',expected=False,marketId=a,role='issuer',provider='operator',approved=False)
        changed=action('providerApproval',marketId=a,role='curator',provider='operator',approved=False)
        checks=changed['result']['affectedMarkets']
        assert changed['result']['priorApproval'] and len(checks)==2 and all(x['active'] and x['beforeReady'] and not x['afterReady'] and x['positionsPreserved'] and int(x['netOutflow'])>0 and x['probe']['outcome']=='reverted' for x in checks)
        new_offer=action('createCommission',expected=False,config={'name':'Attempt still-revoked operator','symbol':'BLOCK','issuerRole':'issuer2'})
        assert 'shared-registry approval' in new_offer['error']['message']
        sent=subprocess.run([os.getenv('OMO_NODE','node'),str(RUNTIME/'tests/revoked_wallet.mjs')],
                     input=json.dumps({'url':node.url,'data_dir':directory,'market':changed['market']}),
                     capture_output=True,text=True,check=True)
        rejected=json.loads(sent.stdout)
        post=action('state',marketId=a)['market']
        assert post['vault']['positions']==changed['market']['vault']['positions'] and post['policy']['netOutflow']==changed['market']['policy']['netOutflow']
        traded=action('swap',marketId=a,role='trader',direction='quoteIn',amount='1000000',minOutput='1')
        assert traded['result']['receipt']['status']==1
        other=action('state',marketId=b)['market']
        handoff=action('replace',role='issuer',marketId=a)
        assert handoff['market']['vault']['operator']==handoff['market']['roles']['fallback'] and handoff['market']['vault']['managementReady']
        second=action('closeCommission',role='issuer2',marketId=b)
        assert second['market']['flags']['recovered'] and int(second['market']['vault']['totalLiquidity'])==0
        restored=action('providerApproval',marketId=a,role='curator',provider='operator',approved=True)
        assert not restored['result']['affectedMarkets'] and restored['market']['vault']['operator']==handoff['market']['vault']['operator']
        return {'status':'passed','registry':changed['result'],'revocation_tx':changed['receipts'][0]['transactionHash'],
          'issuer_cannot_change_registry':denied['outcome'],'new_market_cannot_reinstate_revoked_provider':new_offer['outcome'],'mined_revoked_provider_refusal':rejected,
          'public_swap_during_provider_revocation':traded['result']['receipt']['transactionHash'],
          'issuer_one_handover':handoff['result'],'issuer_one_handover_tx':handoff['receipts'][0]['transactionHash'],
          'issuer_two_exit':second['result'],'issuer_two_last_recovery_tx':second['receipts'][-1]['transactionHash'],
          'issuer_two_original_vault':other['contracts']['vault']['address'],'reapproval_reinstated_superseded_provider':False}
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--anvil',required=True);parser.add_argument('--out',type=Path)
    args=parser.parse_args();out=verify(args.anvil)
    if args.out:args.out.write_text(json.dumps(out,indent=2)+'\n')
    print('Shared-registry change and two issuer-directed remedies passed.')
