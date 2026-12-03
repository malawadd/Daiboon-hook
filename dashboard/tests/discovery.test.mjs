import assert from 'node:assert/strict';
import test from 'node:test';
import { AbiCoder } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { advanceDiscovery, corroboratePool, prepareDiscovery, publicSource } from '../discovery.mjs';
import { eventTopics } from '../indexer/events.mjs';

const at=Date.parse('2026-12-02T12:00:00Z')/1000;
const hex='0123456789abcdef';
const chainIds={base:8453,robinhood:4663,ethereum:1};
const hexHash=digit=>'0x'+digit.repeat(64);
const hexAddress=digit=>'0x'+digit.repeat(40);
const row=(chain,digit)=>({chain,chainId:chainIds[chain],address:hexAddress(digit),pools:4});

function memoryStore(previous={}) {
  const seen=new Map();
  let external=previous;
  return {
    seen,
    async putReported(rows,patch){
      let added=0;
      for(const entry of rows){
        const key=entry.chain+'/'+entry.address;
        if(!seen.has(key))added++;
        seen.set(key,entry);
      }
      external={...external,...patch,collected:(external.collected??0)+added};
      return external;
    },
    async getState(){return external;},
  };
}

test('resumes a capped legacy installation using fair chain and address-prefix scopes',async()=>{
  const store=memoryStore({day:'2026-12-02',status:'enumerating',page:501,collected:25174,issue:'Unusable discovery page'});
  const calls=[];
  const options={chainKeys:['base','robinhood'],pageLimit:3};
  const api=async path=>{
    calls.push(path);
    if(path==='stats')return {hooks:25177};
    const query=new URL('https://unihooks.com/api/'+path).searchParams;
    const chain=query.get('chain'),page=Number(query.get('page')),prefix=query.get('q');
    assert.ok(page<=3);
    if(!prefix&&page===3)return {page,hasMore:chain==='base',hooks:chain==='base'?[row(chain,'a')]:[]};
    if(prefix==='0xb')return {page,hasMore:false,hooks:[row(chain,'b')]};
    if(chain==='robinhood'&&page===1)return {page,hasMore:false,hooks:[row(chain,'c')]};
    return {page,hasMore:false,hooks:[]};
  };
  let state=await prepareDiscovery(store,api,await store.getState(),at,options);
  assert.equal(state.page,null);
  assert.equal(state.collected,25174);
  state=await advanceDiscovery(store,api,state,at,options);
  assert.equal(state.activeChain,'base');
  assert.equal(state.scopesTotal,17);
  state=await advanceDiscovery(store,api,state,at,options);
  assert.equal(state.activeChain,'robinhood');
  state=await advanceDiscovery(store,api,state,at,options);
  const resumed=await prepareDiscovery(store,api,await store.getState(),at,options);
  assert.equal(resumed.activeChain,'base');
  assert.equal(resumed.activePrefix,'0x0');
  assert.equal(resumed.scopesDone,1);
  assert.deepEqual(calls.map(p=>p.replace('&sort=newest','')),[
    'stats','hooks?chain=base&page=3','hooks?chain=robinhood&page=3','hooks?chain=base&page=1&q=0x0',
  ]);
  state=resumed;
  while(state.status==='enumerating')state=await advanceDiscovery(store,api,state,at,options);
  assert.equal(state.status,'source_pages_exhausted');
  assert.equal(state.scopesDone,17);
  assert.equal(state.collected,25177);
  assert.equal(state.unseenAgainstReported,0);
  assert.ok(store.seen.has('base/'+hexAddress('b')));
});

test('exhausting a capped partition finishes with an explicit gap and stops API calls',async()=>{
  const store=memoryStore();
  const options={chainKeys:['base'],pageLimit:2,maxPrefixDigits:0};
  const calls=[];
  const api=async path=>{
    calls.push(path);
    if(path==='stats')return {hooks:175};
    return {page:2,hasMore:true,hooks:[row('base','d')]};
  };
  let state=await prepareDiscovery(store,api,{},at,options);
  state=await advanceDiscovery(store,api,state,at,options);
  assert.equal(state.status,'partial');
  assert.equal(state.scopesLimited,1);
  assert.equal(state.unseenAgainstReported,174);
  assert.match(state.sourceLimitIssue,/2 pages/);
  const prior=calls.length;
  assert.equal(await advanceDiscovery(store,api,state,at,options),state);
  assert.equal(calls.length,prior);
  state=await prepareDiscovery(store,api,state,at+86400,options);
  state=await advanceDiscovery(store,api,state,at+86400,options);
  assert.equal(state.status,'partial');
  assert.equal(calls.length,prior+1);
  assert.equal(calls.at(-1),'stats');
});

test('a rejected address filter preserves the gap and schedules documented positive permissions',async()=>{
  const store=memoryStore();
  const options={chainKeys:['base'],pageLimit:2};
  const api=async path=>{
    if(path==='stats')return {hooks:175};
    const query=new URL('https://unihooks.com/api/'+path).searchParams;
    if(query.has('q'))throw Object.assign(Error('Filter unavailable'),{status:400});
    return {page:2,hasMore:true,hooks:[row('base','d')]};
  };
  let state=await prepareDiscovery(store,api,{},at,options);
  state=await advanceDiscovery(store,api,state,at,options);
  assert.deepEqual(state.scopes.map(scope=>scope.prefix),[...hex]);
  state=await advanceDiscovery(store,api,state,at,options);
  assert.equal(state.scopesLimited,1);
  assert.equal(state.scopes.filter(scope=>scope.permission).length,14);
  assert.equal(state.status,'enumerating');
  assert.match(state.sourceLimitIssue,/rejected a documented filter/);
  state=await advanceDiscovery(store,api,state,at,options);
  assert.equal(state.scopes.filter(scope=>scope.permission).length,14);
});

test('concurrent UniHooks clients share the public request budget',async()=>{
  const starts=[];
  const fetcher=async()=>{
    starts.push(Date.now());
    return new Response('{}');
  };
  const client1=publicSource(undefined,fetcher),client2=publicSource(undefined,fetcher);
  await Promise.all([client1('stats'),client2('chains')]);
  assert.ok(starts[1]-starts[0]>=1000);
});

test('external pool evidence verifies both receipt and log transaction identity',async()=>{
  const manager={address:hexAddress('a'),chainId:8453,finalizedBlock:15};
  const candidate={address:hexAddress('b')};
  const poolId=hexHash('2'),creationTx=hexHash('3'),blockHash=hexHash('4');
  const detail={chainId:8453,poolId,creationTx,hook:{address:candidate.address}};
  const word=address=>'0x'+address.slice(2).padStart(64,'0');
  const log={address:manager.address,topics:[eventTopics.Initialize,poolId,word(hexAddress('0')),word(hexAddress('c'))],
    data:AbiCoder.defaultAbiCoder().encode(['uint24','int24','address','uint160','int24'],[3000,10,candidate.address,1,0]),
    blockNumber:12,blockHash,transactionHash:creationTx,logIndex:0};
  const probe=async(receiptHash,logHash)=>{
    const source={label:'fixture',async receipt(){
      return {transactionHash:receiptHash,status:'0x1',blockNumber:'0xc',blockHash,logs:[{...log,transactionHash:logHash}]};
    },async block(){return {hash:blockHash,timestamp:at};}};
    return corroboratePool({candidate,detail,manager,sources:{chain:[source]}});
  };
  assert.equal(await probe(hexHash('5'),creationTx),null);
  assert.equal(await probe(creationTx,hexHash('5')),null);
  assert.equal((await probe(creationTx,creationTx))?.transactionHash,creationTx);
});
