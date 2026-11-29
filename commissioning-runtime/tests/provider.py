"""Verify independent EOA transaction signing, custody, and handover on a fresh local chain."""
from contextlib import ExitStack
from pathlib import Path
import argparse
import json
import subprocess
import sys
import tempfile
from uuid import uuid4

RUNTIME=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(RUNTIME.parent/'operator-desk'))
from commission_node import commissioning_node


def verify(binary):
    with ExitStack() as stack:
        def outside_wallet():
            p=stack.enter_context(subprocess.Popen(['node',str(RUNTIME/'tests/outside_wallet.mjs')],text=True,
                stdin=subprocess.PIPE,stdout=subprocess.PIPE))
            stack.callback(p.stdin.close)
            addr=p.stdout.readline().strip()
            def sign(unsigned):
                p.stdin.write(json.dumps(unsigned)+'\n')
                p.stdin.flush()
                return p.stdout.readline().strip()
            return addr,sign

        address,sign=outside_wallet()
        _,wrong_sign=outside_wallet()
        work=Path(stack.enter_context(tempfile.TemporaryDirectory()))
        node=stack.enter_context(commissioning_node(work,binary))
        assert node.rpc('eth_accounts')==[]
        def run(action,*,expected=True,**args):
            outcome=node.run({'action':action,'requestId':uuid4().hex,**args})
            assert outcome['ok']==expected,(action,outcome.get('error'))
            if not expected:assert outcome['outcome']=='rolled_back',outcome
            return outcome

        def scoped(action,**args):
            return run(action,marketId=mid,**args)
        created=run('createCommission',primaryWallet=address,config={'name':'Outside Provider Market','symbol':'OUT'})
        mid=created['marketId']
        alias=created['market']['primaryRole']
        assert alias=='external_'+address.lower()
        assert created['market']['service']['agreements'][0]['provider']==address
        assert set(json.loads((work/'test-wallets.json').read_text()))==set(created['market']['roles'])-{alias}
        assert sum(a.lower()==address.lower() for a in created['market']['roles'].values())==1
        submitted=[]
        refusals=[]
        def prep(step,**args):
            return scoped('providerPrepare',providerWallet=address,step=step,**args)['result']
        def relay(row,raw,expected=True):
            return scoped('providerSubmit',providerWallet=address,intentId=row['intentId'],rawTransaction=raw,expected=expected)
        def submit(row):
            u=row['unsignedTransaction']
            raw=sign(u)
            res=relay(row,raw)
            r=res['result']; receipt=r['receipt']
            assert r['rehearsal']['restoredState']['verified'] and r['rehearsal']['ephemeralReceipt']['ephemeral']
            assert len(res['receipts'])==1 and not receipt['ephemeral']
            tx=node.rpc('eth_getTransactionByHash',r['transactionHash'])
            rc=node.rpc('eth_getTransactionReceipt',r['transactionHash'])
            assert tx['from'].lower()==address.lower() and tx['to'].lower()==u['to'].lower() and tx['input']==u['data']
            assert node.rpc('eth_getRawTransactionByHash',r['transactionHash'])==raw
            assert int(rc['status'],16)==1 and int(tx['chainId'],16)==31337 and rc['blockHash']==receipt['blockHash']
            submitted.append({'step':r['step'],'hash':r['transactionHash'],'from':tx['from'],'to':tx['to'],
                'blockNumber':receipt['blockNumber'],'blockHash':receipt['blockHash'],'gasUsed':receipt['gasUsed'],
                'unsignedHash':r['unsignedHash'],'rehearsalRestored':True,'feeWei':str(int(rc['gasUsed'],16)*int(rc['effectiveGasPrice'],16))})
            return res
        agreement=prep('accept_agreement')
        for test,raw in [('mis-signed',wrong_sign(agreement['unsignedTransaction'])),
                         ('changed value',sign({**agreement['unsignedTransaction'],'value':'1'}))]:
            refused=relay(agreement,raw,False); refusals.append({'test':test,'message':refused['error']['message']})
        accepted=submit(agreement)
        assert accepted['market']['service']['agreements'][0]['accepted'] and not accepted['market']['flags']['primaryAccepted']
        mandate=submit(prep('accept_mandate'))['market']
        assert mandate['vault']['operator']==address
        scoped('accept',role='fallback')
        scoped('launch',role='issuer')
        params={'lower':-1020,'upper':2280,'fee':3300,'deployBps':7500}
        active=submit(prep('operate',parameters=params,rationale='Provider sets an asymmetric test range.',maxDeployBps=8000))
        assert active['market']['pool']['lpFee']==3300 and active['market']['vault']['positions'][0]['lower']==-1020
        assert active['result']['proposal']['parameters']==params
        tape=[{'direction':'quoteIn','amount':'200000000','exactInput':True},{'direction':'quoteOut','amount':'400000000','exactInput':True}]
        compare=scoped('compareOffers',role=alias,strategy='supplier-offer',parameters=params,tape=tape)
        context=compare['result']['authorityContext']
        assert context['temporaryHandover'] and context['canonicalHeadBefore']==context['canonicalHeadRestored']==active['market']['blockHash']
        assert context['canonicalServicePayee']==address and context['measurementSigner']==active['market']['roles']['fallback']
        assert all('error' not in b and b['restoredState']['verified'] and not any('error' in s for s in b['steps'] if s['kind']=='management') for b in compare['result']['branches'])
        assert compare['result']['restoredState']['blockHash']==active['market']['blockHash']
        assert not compare['receipts']
        old=prep('operate',parameters={**params,'fee':4500},maxDeployBps=8000)
        raw=sign(old['unsignedTransaction'])
        scoped('advanceTime',seconds=120)
        replaced=scoped('replace',role='issuer')['market']
        assert replaced['vault']['operator']==replaced['roles']['fallback']
        for test,r in [('stale signed plan after replacement',relay(old,raw,False)),
                       ('fresh plan from removed signer',scoped('providerPrepare',step='operate',providerWallet=address,parameters=params,maxDeployBps=8000,expected=False))]:
            refusals.append({'test':test,'message':r['error']['message']})
        claim=submit(prep('claim',agreementId='0'))['market']
        paid=claim['service']['agreements'][0]['paid']
        assert int(paid)>0 and claim['balances'][alias]['quote']==paid
        renewed=scoped('renew',role='issuer',primaryWallet=address,primary='operator',standby='fallback',serviceSeconds=7200,serviceBudget='9000000')['market']
        assert renewed['primaryRole']==alias and renewed['service']['agreements'][2]['provider']==address
        submit(prep('accept_agreement'))
        rmarket=submit(prep('accept_mandate'))['market']
        assert rmarket['vault']['operator']==address
        scoped('accept',role='fallback')
        live=scoped('startCoverage',role='issuer')['market']
        assert live['vault']['managementReady'] and live['service']['currentAgreementId']=='2'
        return {'scope':'Isolated private Anvil 31337 with synthetic assets. Two disposable outside wallet processes, zero node accounts. No supplier participation or employer affiliation was observed.',
            'providerWallet':address,'primaryRole':alias,'pool':created['market']['poolId'],'actualEscrowPayee':claim['service']['agreements'][0]['provider'],
            'selectedParameters':params,'transactions':submitted,'refusals':refusals,'earnedPaidRaw':paid,
            'renewedAgreementId':live['service']['currentAgreementId'],'comparisonAuthority':context,
            'replacement':replaced['vault']['operator'],'stalePlanNonce':old['planNonce'],'externalWalletAbsentFromDeskWallets':True}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--anvil');parser.add_argument('--out',type=Path)
    args=parser.parse_args();result=verify(args.anvil)
    if args.out:args.out.write_text(json.dumps(result,indent=2)+'\n')
    print(json.dumps(result,indent=2))
