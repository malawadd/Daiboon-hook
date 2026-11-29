"""Restart the private node after a partial commission; verify exact old head and a committed replay."""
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
    with tempfile.TemporaryDirectory(prefix='omo-full-restart-') as private:
        directory=Path(private)
        def start():
            with socket.socket() as sock:
                sock.bind(('127.0.0.1',0))
                port=sock.getsockname()[1]
            args=[str(binary),'--host','127.0.0.1','--port',str(port),'--chain-id','31337','--hardfork','cancun','--gas-limit','60000000','--accounts','0','--silent']
            checkpoint=directory/'chain.json'
            if checkpoint.exists():
                args.extend(['--load-state',str(checkpoint)])
            node=subprocess.Popen(args)
            for _ in range(200):
                try:
                    socket.create_connection(('127.0.0.1',port),.1).close();break
                except OSError:time.sleep(.03)
            return node,f'http://127.0.0.1:{port}'
        def get_block(url):
            query=Request(url,data=json.dumps(dict(jsonrpc='2.0',id=1,method='eth_getBlockByNumber',params=['latest',False])).encode(),headers={'Content-Type':'application/json'})
            with urlopen(query,timeout=5) as response:return json.load(response)['result']
        req={'action':'createCommission','requestId':'first-irreversible-local','config':{'name':'Restart one','symbol':'RSTA'}}
        node,url=start()
        try:
            original=run_action(req,directory,url)
            assert original['ok'],original
            before=get_block(url)
            interrupt={'action':'createCommission','requestId':'interrupted','config':{'name':'Second test issuer','symbol':'RSTB','issuerRole':'issuer2'}}
            child=subprocess.Popen([os.getenv('OMO_NODE','node'),str(RUNTIME/'chain.mjs'),str(directory)],stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,text=True,env={**os.environ,'OMO_COMMISSION_RPC':url})
            child.stdin.write(json.dumps(interrupt));child.stdin.close()
            for _ in range(3000):
                changed=get_block(url)
                if (directory/'inflight.json').exists() and int(changed['number'],16)>int(before['number'],16):
                    child.kill();child.wait();break
                if child.poll() is not None:raise AssertionError('Could not interrupt the first attempt')
                time.sleep(.005)
            assert child.poll() is not None and (directory/'inflight.json').exists()
        finally:
            node.terminate();node.wait()
        node,url=start()
        try:
            restored=get_block(url)
            assert restored['hash']==before['hash']
            prior=run_action(req,directory,url)
            assert prior==original and not (directory/'inflight.json').exists()
            new=run_action(interrupt,directory,url)
            assert new['ok'] and new['market']['policy']['issuer']!=original['market']['policy']['issuer']
            accepted=run_action({'action':'accept','requestId':'accept-original','role':'operator','marketId':original['marketId']},directory,url)
            assert accepted['ok'],accepted
            return {'status':'passed','original_block':before['hash'],'restored_block':restored['hash'],
                    'discarded_partial_height':int(changed['number'],16),'last_durable_height':int(before['number'],16),
                    'replayed_original_receipt':prior['receipts'][-1]['transactionHash'],'same_response':prior==original,
                    'recovered_both_markets':[original['marketId'],new['marketId']],
                    'fresh_action_after_restart':accepted['receipts'][-1]['transactionHash']}
        finally:
            node.terminate();node.wait()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--anvil',required=True);parser.add_argument('--out',type=Path)
    args=parser.parse_args();out=verify(args.anvil)
    if args.out:args.out.write_text(json.dumps(out,indent=2)+'\n')
    print(json.dumps(out,indent=2))
