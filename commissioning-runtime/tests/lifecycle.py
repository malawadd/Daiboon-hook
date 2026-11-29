"""Fresh private-chain commissioning lifecycle; no unlocked accounts or existing chain state."""
import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
from urllib.request import Request,urlopen

RUNTIME=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(RUNTIME))
from chain_runtime import run_action


def verify(binary):
    with tempfile.TemporaryDirectory(prefix='omo-commission-check-') as work:
        work=Path(work)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port=sock.getsockname()[1]
        url=f'http://127.0.0.1:{port}'
        node=subprocess.Popen([str(binary),'--host','127.0.0.1','--port',str(port),'--chain-id','31337',
                               '--hardfork','cancun','--accounts','0','--gas-limit','60000000','--silent'])
        def rpc(method,params):
            q=Request(url,data=json.dumps({'jsonrpc':'2.0','id':1,'method':method,'params':params}).encode(),
                      headers={'Content-Type':'application/json'})
            with urlopen(q,timeout=5) as response:
                result=json.load(response)
            if 'error' in result:raise ValueError(result['error'])
            return result['result']
        try:
            for _ in range(200):
                try:
                    socket.create_connection(('127.0.0.1',port),.1).close()
                    break
                except OSError:time.sleep(.02)
            assert rpc('eth_accounts',[])==[], 'Node must have zero unlocked accounts'
            evidence={'scope':'Fresh private Anvil, chain 31337, zero RPC accounts; all native and token funding is synthetic.',
                      'chain_id':31337,'unlocked_accounts':[],'steps':[]}
            signatures=[]
            def call(action,expected=True,**terms):
                req={'action':action,'requestId':f'op-{len(evidence["steps"])}',**terms}
                r=run_action(req,work,url)
                if r['ok']!=expected:
                    raise AssertionError(f'{action}: {r.get("error")}')
                rows=[]
                for tx in r.get('receipts',[]):
                    if tx.get('ephemeral') or r['outcome']!='committed':continue
                    h=tx['transactionHash']
                    rc=rpc('eth_getTransactionReceipt',[h]);body=rpc('eth_getTransactionByHash',[h])
                    assert rc['blockHash']==tx['blockHash'] and int(rc['status'],16)==tx['status']
                    assert body['from'].lower()==tx['signer'].lower() and body['from'] not in rpc('eth_accounts',[])
                    assert int(body['type'],16)==2 and int(body['chainId'],16)==31337
                    signatures.append({'hash':h,'signer':tx['signer'],'raw':rpc('eth_getRawTransactionByHash',[h])})
                    rows.append({'label':tx['label'],'signer':tx['signer'],'role':tx['role'],'hash':h,
                                 'block':tx['blockNumber'],'block_hash':tx['blockHash'],'status':tx['status'],
                                 'type':2,'execution_fee_wei':str(int(rc['gasUsed'],16)*int(rc['effectiveGasPrice'],16))})
                evidence['steps'].append({'action':action,'result':r['outcome'],'receipts':rows,'error':r.get('error')})
                return r
            first=call('createCommission',config={'name':'Commission One','symbol':'ISS1','issuerRole':'issuer'})
            mid=first['marketId']
            def act(action,**fields):
                return call(action,marketId=mid,**fields)
            for role in ('operator','fallback'):
                act('accept',role=role)
            act('launch',role='issuer')
            opened=act('operate',role='operator',strategy='inventory')
            assert opened['market']['vault']['totalLiquidity']!='0'
            assert opened['result']['typedAuthorization']['recovered']==opened['market']['roles']['operator']
            evidence['operator_typed_authorization']=opened['result']['typedAuthorization']
            evidence['operator_mined_calldata_hash']=rpc('web3_sha3',[rpc('eth_getTransactionByHash',[opened['receipts'][0]['transactionHash']])['input']])
            assert evidence['operator_mined_calldata_hash']==evidence['operator_typed_authorization']['message']['calldataHash']
            q=act('quote',role='trader',direction='quoteOut',amount='1000000000')
            swap_args={'role':'trader','direction':'quoteOut','amount':'1000000000',
                       'quotedStateHash':q['result']['stateHash'],'deadline':q['result']['deadline'],
                       'minOutput':q['result']['amountOut'],'requestId':'lost-success-response'}
            settled=act('swap',**swap_args)
            block=rpc('eth_blockNumber',[])
            repeat=run_action({'action':'swap','marketId':mid,**swap_args},work,url)
            assert repeat==settled and rpc('eth_blockNumber',[])==block
            evidence['lost_response_retry']={'original_tx':settled['receipts'][0]['transactionHash'],
                'same_response':repeat==settled,'additional_blocks':0,'scope':'Successful response deliberately discarded and the same request replayed.'}
            refused=act('swap',role='trader',direction='quoteOut',exactInput=False,amount='25000000000',allowRevert=True)
            assert refused['result']['receipt']['status']==0 and not int(refused['result']['amountIn'])
            assert refused['market']['policy']['netOutflow']==settled['market']['policy']['netOutflow']
            act('advanceTime',seconds=60)
            old=act('state')['market']
            replaced=act('replace',role='issuer')['market']
            assert old['vault']['positions']==replaced['vault']['positions'] and old['policy']['netOutflow']==replaced['policy']['netOutflow']
            assert replaced['vault']['operator']==replaced['roles']['fallback']
            assert int(replaced['service']['agreements'][0]['claimable'])>0
            rejected=act('operate',expected=False,role='operator',strategy='passive')
            assert rejected['outcome']=='rolled_back'
            act('operate',role='fallback',strategy='passive')
            renewed=act('renew',role='issuer',primary='fallback',standby='operator3',serviceBudget='800000000',serviceSeconds=3600)
            assert len(renewed['market']['service']['agreements'])==4
            assert renewed['market']['vault']['operator']==('0x'+'0'*40)
            for role in ('fallback','operator3'):
                act('accept',role=role)
            started=act('startCoverage',role='issuer')
            assert started['market']['vault']['managementReady']
            act('operate',role='fallback',strategy='inventory')
            act('advanceTime',seconds=65)
            paused=act('pause',role='curator')
            unavailable=act('quote',role='trader',direction='quoteIn',amount='1000000',expected=False)
            assert unavailable['error']['code']=='QUOTE_REFUSED'
            act('resume',role='issuer')
            closed=act('closeCommission',role='issuer')['market']
            assert closed['balances']['vault']['asset']==closed['balances']['vault']['quote']=='0'
            assert int(closed['vault']['positionCount'])==0 and closed['policy']['paused']
            claimable=sum(int(a['claimable']) for a in closed['service']['agreements'])
            assert claimable==int(closed['balances']['escrow']['quote'])==int(closed['service']['reserved'])>0
            for agreement in closed['service']['agreements']:
                if int(agreement['claimable']):
                    final=act('claim',role=agreement['role'],agreementId=agreement['id'])['market']
            assert int(final['balances']['escrow']['quote'])==0
            evidence['continuity']={'first_market':mid,'pool':first['market']['poolId'],
                'primary':old['vault']['operator'],'replacement':replaced['vault']['operator'],
                'previous_epoch':old['vault']['epoch'],'replaced_epoch':replaced['vault']['epoch'],
                'net_outflow_at_handover':old['policy']['netOutflow'],'old_claims_at_replacement':replaced['service']['agreements'][0]['claimable'],
                'close_liabilities':str(claimable),'final_claim_reserve':final['service']['reserved'],'final_escrow_cash':final['balances']['escrow']['quote'],
                'final_vault_balances':final['balances']['vault'],'service_agreements':final['service']['agreements']}
            second=call('createCommission',primary='operator3',standby='operator',config={'name':'Second Issuer','symbol':'ISS2','issuerRole':'issuer2'})
            other=second['marketId']
            for action,role in [('accept','operator3'),('accept','operator'),('launch','issuer2'),('operate','operator3')]:
                current=call(action,marketId=other,role=role)
            assert current['market']['flags']['launched'] and int(current['market']['vault']['totalLiquidity'])>0
            assert current['market']['policy']['issuer']!=first['market']['policy']['issuer'] and current['market']['poolId']!=first['market']['poolId']
            evidence['second_issuer']={'first_issuer':first['market']['policy']['issuer'],'second_issuer':current['market']['policy']['issuer'],
                'second_pool':current['market']['poolId'],'second_market':other,'executed_liquidity':current['market']['vault']['totalLiquidity']}
            challenge={'action':'createCommission','requestId':'deliberately-interrupted','config':{'name':'Will roll back','symbol':'ROLL'}}
            before=rpc('eth_getBlockByNumber',['latest',False])
            proc=subprocess.Popen([os.getenv('OMO_NODE','node'),str(RUNTIME/'chain.mjs'),str(work)],
                    stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,env={**os.environ,'OMO_COMMISSION_RPC':url})
            proc.stdin.write(json.dumps(challenge));proc.stdin.close()
            for _ in range(3000):
                if (work/'inflight.json').exists() and int(rpc('eth_blockNumber',[]),16)>int(before['number'],16):
                    proc.kill();proc.wait();break
                if proc.poll() is not None:raise AssertionError('Failed to interrupt partial operation')
                time.sleep(.005)
            assert proc.poll() is not None and (work/'inflight.json').exists()
            act('state')
            after=rpc('eth_getBlockByNumber',['latest',False])
            assert before['hash']==after['hash'] and not (work/'inflight.json').exists()
            evidence['interrupted_composite']={'restored_block':after['hash'],'height':int(after['number'],16),
                'verified':'Killed local bridge after at least one mined transaction; fresh invocation restored its pre-command branch and saved configuration.'}
            checked=subprocess.run([os.getenv('OMO_NODE','node'),str(RUNTIME/'tests/verify_raw_signatures.mjs')],
                                   input=json.dumps(signatures),capture_output=True,text=True,check=True)
            evidence['software_wallet_signatures']=json.loads(checked.stdout)
            evidence['status']='passed'
            return evidence
        finally:
            node.terminate()
            node.wait()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--anvil',required=True);parser.add_argument('--out',type=Path)
    args=parser.parse_args();result=verify(args.anvil)
    if args.out:args.out.write_text(json.dumps(result,indent=2)+'\n')
    print('Passed',len(result['steps']),'steps;',sum(len(s['receipts']) for s in result['steps']),'canonical transactions')
