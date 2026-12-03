import test from 'node:test';
import assert from 'node:assert/strict';
import { listedHook,corroboratePool } from '../discovery.mjs';
import { compareCoreSwaps } from '../comparison.mjs';
import { receiptLoader } from '../receipt.mjs';
import { networkSummary } from '../service.mjs';

const manager='0x'+'a'.repeat(40),hook='0x'+'b'.repeat(40),none='0x'+'0'.repeat(40),hash='0x'+'4'.repeat(64);
test('network coverage includes each PoolManager while the atlas counts a chain once',()=>{
  const initial={chainId:1,name:'Ethereum',manager,hooks:9,allSwaps:370,status:'complete',discovery:{status:'complete'},activity:{status:'complete'}};
  const newer={...initial,manager:hook,status:'partial',activity:{status:'unscanned'}};
  const [network]=networkSummary([initial,newer]);
  assert.equal(network.managerCount,2);
  assert.equal(network.hooks,9);
  assert.equal(network.allSwaps,370);
  assert.equal(network.status,'partial');
  assert.equal(network.discovery.status,'complete');
  assert.equal(network.activity.status,'partial');
  assert.equal(network.manager,undefined);
});
test('secondary directory claims remain distinct from canonical pool evidence',async()=>{
  const row=listedHook({chain:'base',chainId:8453,address:hook,pools:11,trades7d:15,trades30d:100},100);
  assert.equal(row.reportedPools,11);
  assert.equal(row.pools,undefined);
  assert.equal(listedHook({...row,chainId:1},100),null);
  assert.equal(listedHook({...row,address:none},100),null);
  const actual=await corroboratePool({candidate:row,detail:{poolId:hash,creationTx:hash,chainId:8453,hook:{address:hook}},
    manager:{chainId:8453,address:manager,finalizedBlock:4},sources:{chain:[{receipt:async()=>({status:'0x1',blockNumber:3,blockHash:hash,logs:[]}),block:async()=>({hash})}]}});
  assert.equal(actual,null);
});
test('swap comparison requires the same pair, direction, period, active liquidity and size',()=>{
  const pair={currency0:'0x0',currency1:'0x1'},chainId=1;
  const pools=new Map(['h','a','b','c','d','e'].map(id=>['1/'+manager+'/'+id,{...pair,hook:id==='h'?hook:none,...(id==='e'?{currency1:'0x2'}:{})}]));
  const swap=(id,amount0,amount1,liquidity=1000,timestamp=901)=>({chainId,manager,poolId:id,event:'Swap',liquidity:String(liquidity),amount0:String(amount0),amount1:String(amount1),timestamp,transactionHash:hash,logIndex:id.charCodeAt(0),fee:3000});
  const rows=[swap('h',-100,102),swap('a',-100,100),swap('b',-121,100),swap('c',100,-100),swap('d',-100,101,3000),swap('e',-100,100)];
  const answer=compareCoreSwaps({observations:rows,pools,address:hook,chainId,range:{from:800,to:1000}});
  assert.equal(answer.matched,1);assert.equal(answer.medianDifferenceBps,'200');
  assert.equal(answer.examples[0].controlEvent.endsWith(':97'),true);
});
test('raw receipt retrieval checks canonical hash and supporting log before caching',async()=>{
  const store={memory:{managers:new Map([['key',{chainId:1,address:manager}]])}};
  let calls=0;
  const loader=receiptLoader(store,()=>({chain:[{label:'test RPC',block:async()=>({hash,number:5}),receipt:async()=>{calls++;return {status:'0x1',transactionHash:hash,blockHash:hash,blockNumber:5,logs:[{address:hook,logIndex:'0x3',topics:[hash],data:'0x'}]};}}]}));
  const evidence={chainId:1,txHash:hash,blockHash:hash,logs:[{logIndex:3,topic0:hash,address:hook}]};
  assert.equal((await loader({...evidence,logs:[{logIndex:7}]})).status,'unavailable');
  assert.equal((await loader(evidence)).status,'verified');
  assert.equal((await loader(evidence)).logs[0].logIndex,3);
  assert.equal(calls,2);
  assert.equal((await loader({...evidence,logs:[{logIndex:1,address:manager}]})).status,'unavailable');
  assert.equal((await loader({...evidence,txHash:'0x'+'0'.repeat(64)})).status,'unavailable');
  assert.equal((await loader({...evidence,blockNumber:6})).status,'unavailable');
});
