import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { startLocalConvex } from '../../worker/start-local.mjs';
import { compactRange, openDashboardStore } from '../store.mjs';
import { dashboardReader } from '../read.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const chainId=8453, manager='0x'+'1'.repeat(40),hook='0x'+'2'.repeat(40),other='0x'+'0'.repeat(40);
const poolId='0x'+'a'.repeat(64),otherPool='0x'+'b'.repeat(64),hash='0x'+'3'.repeat(64);
const dt=Date.UTC(2026,11,1)/1000;
const id={chainId,manager};
function range(kind,n,records){return {...id,kind,fromBlock:n,toBlock:n,endHash:hash,source:'test',records};}
function log(pool,n,t){return {poolId:pool,blockNumber:n,blockHash:hash,transactionHash:'0x'+n.toString(16).padStart(64,'0'),logIndex:0,timestamp:t};}
test('isolated native Convex retains canonical ranges, rejects overlaps and competing leases, and rebuilds after a replaced block', {timeout:180000},async()=>{
  const dataRoot=await realpath(tmpdir());
  const dir=await mkdtemp(resolve(dataRoot,'dashboard-test-'));
  const env={...process.env,DAIBOON_DASHBOARD_DATA_DIR:dir,DAIBOON_DASHBOARD_CONVEX_PORT:'0'};
  let holdNewWrites=false;
  const beforeIngest=()=>{if(holdNewWrites)throw Error('New ingestion was held');};
  let backend;
  try {
    backend=await startLocalConvex({cwd:root,env,project:'dashboard'});
    const seedClient=new ConvexHttpClient(backend.url,{logger:false});
    const seed=(name,args)=>seedClient.mutation(makeFunctionReference(name),{...args,key:backend.workerKey});
    const currencies={currency0:other,currency1:'0x'+'e'.repeat(40)};
    const init=range('initialize',1,[{...log(poolId,1,dt),...currencies,hook},{...log(otherPool,1,dt),...currencies,hook:other,logIndex:1}]);
    const historicalChain=130;
    const legacy=[{record:init,chainId},
      {record:range('initialize',1,[{...log(poolId,10,dt),hook}]),chainId:historicalChain},
      {record:range('activity',2,[{...log(poolId,11,dt),event:'Swap'}]),chainId:historicalChain},
    ];
    for(const {record,chainId:chain} of legacy){
      const {records,fromBlock,toBlock,endHash,kind}=record;
      const digest=createHash('sha256').update(JSON.stringify(records)).digest('hex');
      await seed('census:commit',{scope:`${chain}/${manager}/${kind}`,fromBlock,toBlock,endHash,pieces:compactRange(kind,records),
        meta:{chainId:chain,manager,kind,digest,count:records.length}});
    }
    assert.equal((await seed('storageWrites:advance',{budget:1})).ready,false);
    let store=await openDashboardStore(backend.url,backend.workerKey);
    await store.putManagers([{chainId,name:'Base',address:manager,startBlock:1,cutoffBlock:3,status:'active',observedAt:dt},
      {chainId:historicalChain,name:'Archive',address:manager,startBlock:1,cutoffBlock:2,status:'historical',observedAt:dt},
    ]);
    assert.equal(await store.commitRange(init),null);
    await assert.rejects(store.commitRange({...init,endHash:'replaced'}));
    const otherStore=await openDashboardStore(backend.url,backend.workerKey);
    await store.withLease(id,async()=>{
      assert.equal(await otherStore.withLease(id,async()=>true),null);
      assert.equal(await otherStore.withLease({...id,manager:other},async()=>true),true);
      const swap={event:'Swap',amount0:'-1000',amount1:'997',liquidity:'1000000',fee:3000};
      await store.commitRange(range('activity',2,[{...log(poolId,2,dt),...swap},{...log(otherPool,2,dt),...swap,logIndex:1}]));
    });
    otherStore.storage.stop();
    store.storage.stop();
    await backend.stop();
    backend=await startLocalConvex({cwd:root,env,project:'dashboard'});
    store=await openDashboardStore(backend.url,backend.workerKey);
    const read=dashboardReader(store.memory,()=>dt+1);
    const overview=()=>read(new URLSearchParams({view:'overview',chain:String(chainId)}));
    let summary=await overview();
    assert.equal(summary.totals.hooks,1);assert.equal(summary.totals.allSwaps,2);assert.equal(summary.totals.hookedSwaps,1);
    assert.equal((await read(new URLSearchParams({view:'overview',chain:String(historicalChain)}))).totals.hookedSwaps,1);
    assert.equal(summary.chains[0].status,'partial');
    await store.storage.synchronize();
    const pendingClient=new ConvexHttpClient(backend.url,{logger:false});
    const runPending=(operation,args)=>pendingClient.mutation(makeFunctionReference(operation),{...args,key:backend.workerKey});
    const pendingRange=range('activity',12,[{...log(poolId,30,dt),blockNumber:12,event:'Swap'},{...log(otherPool,31,dt),blockNumber:12,event:'Swap'}]);
    const {records,fromBlock,toBlock,endHash,kind}=pendingRange;
    const pendingId=await runPending('census:commit',{scope:`${historicalChain}/${manager}/${kind}`,fromBlock,toBlock,endHash,pieces:compactRange(kind,records),
      meta:{chainId:historicalChain,manager,kind,digest:createHash('sha256').update(JSON.stringify(records)).digest('hex'),count:records.length}});
    const pinVersion=()=>pendingClient.query(makeFunctionReference('storageRead:pinVersion'),{key:backend.workerKey});
    assert.deepEqual((await pinVersion()).pendingSpans,[pendingId]);
    const cold=dashboardReader(store.memory,()=>dt+1);
    const custom=new URLSearchParams({view:'overview',chain:String(historicalChain),from:'2026-11-30',to:'2026-12-02'});
    const beforeAppend=await cold(custom);
    assert.equal(beforeAppend.totals.allSwaps,1);
    assert.equal(beforeAppend.chains[0].activity.rangeCount,1);
    assert.equal((await runPending('storageWrites:advance',{budget:1})).ready,false);
    assert.equal((await pinVersion()).ready,false);
    const categoryBefore=await cold(new URLSearchParams({view:'category',category:'unclassified',chain:String(historicalChain),from:'2026-12-01',to:'2026-12-01'}));
    assert.equal(categoryBefore.category.swaps,1);
    await store.storage.synchronize();
    const completedAppend=await cold(custom);
    assert.equal(completedAppend.totals.allSwaps,3);
    assert.equal(completedAppend.chains[0].activity.rangeCount,2);
    const scope=new URLSearchParams({view:'hook',address:hook,chain:String(chainId)});
    const embedded=(await read(scope)).comparison;
    const direct=(await read(new URLSearchParams({...Object.fromEntries(scope),view:'comparison'}))).comparison;
    assert.equal(embedded.matched,1);assert.deepEqual(direct,embedded);
    assert.equal((await read(new URLSearchParams({...Object.fromEntries(scope),comparison:'0'}))).comparison,undefined);
    assert.equal(store.memory.pieces,undefined);assert.equal(store.memory.facts,undefined);assert.equal(store.memory.spans,undefined);
    await store.invalidateFrom({...id,fromBlock:2});
    await store.commitRange(range('activity',2,[{...log(otherPool,2,dt),event:'Swap'}]));
    summary=await overview();
    assert.equal(summary.totals.hookedSwaps,0);
    assert.equal(summary.totals.allSwaps,1);
    const hookView=await read(scope);
    assert.equal(hookView.pools.length,1);
    assert.equal((await read(new URLSearchParams({view:'evidence',id:hookView.pools[0].id}))).evidence.type,'Initialize');
    await assert.rejects(()=>read(new URLSearchParams({view:'overview',from:'2026-02-31'})),/date/i);

    const latePool='0x'+'c'.repeat(64),lateHash='0x'+'4'.repeat(64);
    const lateLog={...log(latePool,3,dt+1),transactionHash:lateHash,blockHash:lateHash};
    await store.commitRange(range('activity',3,[{...lateLog,event:'Swap'}]));
    assert.deepEqual(await store.unresolvedPools(chainId,manager),[{poolId:latePool,swaps:1}]);
    assert.equal((await overview()).totals.unresolvedSwaps,1);
    const proof={...lateLog,...id,hook,logIndex:1};
    await store.putPoolProofs([proof]);
    assert.equal((await overview()).totals.unresolvedSwaps,0);
    assert.equal((await overview()).totals.hookedSwaps,1);
    assert.deepEqual(await store.unresolvedPools(chainId,manager),[]);
    assert.equal((await read(scope)).pools.length,2);

    const raw=(10n**70n)+13n;
    const facts=Array.from({length:70},(_,n)=>({id:`amount-${n}`,chainId,blockNumber:3,blockHash:lateHash,hook,asset:other,
      timestamp:dt+n,txHash:'tx-'+Math.floor(n/2),stage:'accrued',beneficiaryRole:'protocol',amountRaw:String(raw),
      priceStatus:'priced',historicalUsdEstimate:'obsolete'}));
    await store.putEconomics({profiles:[],facts});
    const first=await read(scope);
    assert.equal(first.factTotal,70);assert.equal(first.facts.length,60);assert.ok(first.factNextCursor);
    assert.equal(first.feeSummary.amounts[0].amountRaw,String(raw*70n));
    assert.equal(first.feeSummary.transactions,35);
    const second=await read(new URLSearchParams({...Object.fromEntries(scope),factCursor:first.factNextCursor}));
    assert.equal(second.facts.length,10);assert.equal(second.factNextCursor,null);
    assert.equal(first.facts.some(f=>second.facts.some(other=>f.id===other.id)),false);
    const {historicalUsdEstimate,...replacement}=facts[0];
    await store.putEconomics({profiles:[],facts:[{...replacement,priceStatus:'unpriced'}]});
    const exact=await read(new URLSearchParams({view:'evidence',id:replacement.id}));
    assert.equal(exact.fact.historicalUsdEstimate,undefined);
    assert.equal((await overview()).feeSummary.pricedFacts,69);
    const independentRewind={chainId:historicalChain,manager,fromBlock:1};
    const currentClient=new ConvexHttpClient(backend.url,{logger:false});
    const markRewind=(name,args)=>currentClient.mutation(makeFunctionReference(name),{...args,key:backend.workerKey});
    await markRewind('census:beginRewind',independentRewind);
    assert.equal((await read(new URLSearchParams({view:'evidence',id:replacement.id}))).fact.amountRaw,exact.fact.amountRaw);
    await markRewind('census:endRewind',independentRewind);
    const secondHook='0x'+'5'.repeat(40);
    await store.putHookMetadata([hook,secondHook].map(address=>({chainId,address,category:'launches'})));
    await store.putEconomics({profiles:[],facts:[{...replacement,id:'shared-transaction',hook:secondHook}]});
    assert.equal((await overview()).feeSummary.transactions,35);
    const category=await read(new URLSearchParams({view:'category',category:'launches',chain:String(chainId)}));
    assert.equal(category.feeSummary.hooks,2);
    assert.equal(category.feeSummary.transactions,35);

    let started=0,signal,unblock;
    const bothStarted=new Promise(resolve=>{signal=resolve;});
    const written=new Promise(resolve=>{unblock=resolve;});
    const pin=()=>store.storage.withSnapshot(async snapshot=>{
      const selection={chain:chainId,from:dt,to:dt+86399};
      const before=await snapshot.read('networks',selection);
      if(++started===2)signal();
      await written;
      const after=await snapshot.read('networks',selection);
      assert.deepEqual(before,after);
      assert.equal(after.rows[0].counts.swaps,2);
    });
    const pinned=[pin(),pin()];
    await Promise.race([bothStarted,Promise.all(pinned)]);
    try{await store.commitRange(range('activity',4,[{...log(poolId,4,dt+4),event:'Swap'}]));}
    finally{unblock();}
    await Promise.all(pinned);
    assert.equal((await overview()).totals.allSwaps,3);

    async function checkViews(params){
      for(let i=0;i<5;i++){
        const result=await read(params);
        assert.equal(result.range.to,dt+86399);
        if(result.totals)assert.equal(result.totals.hookedSwaps+result.totals.unresolvedSwaps+result.totals.hooklessSwaps,result.totals.allSwaps);
      }
    }
    const ingest=(async()=>{
      for(let block=5;block<=9;block++)await store.commitRange(range('activity',block,[{...log(poolId,block,dt+block),event:'Swap'}]));
    })();
    const otherMarket=(async()=>{
      for(let block=3;block<=7;block++)await store.commitRange({
        ...range('activity',block,[{...log(poolId,20+block,dt+block),blockNumber:block,event:'Swap'}]),chainId:historicalChain,
      });
    })();
    await Promise.all([ingest,otherMarket,checkViews(new URLSearchParams({view:'overview'})),checkViews(new URLSearchParams({view:'directory'})),checkViews(scope)]);
    assert.equal((await overview()).totals.allSwaps,8);

    const convexClient=new ConvexHttpClient(backend.url,{logger:false});
    const rewind={...id,fromBlock:3};
    await convexClient.mutation(makeFunctionReference('census:beginRewind'),{...rewind,key:backend.workerKey});
    await assert.rejects(()=>read(new URLSearchParams({view:'evidence',id:replacement.id})),error=>error.status===503);
    assert.equal((await read(new URLSearchParams({view:'evidence',id:hookView.pools[0].id}))).evidence.type,'Initialize');
    await convexClient.mutation(makeFunctionReference('census:removeRange'),{scope:`${chainId}/${manager}/activity`,fromBlock:3,key:backend.workerKey});
    store.storage.stop();
    await backend.stop();
    backend=await startLocalConvex({cwd:root,env,project:'dashboard'});
    holdNewWrites=true;
    store=await openDashboardStore(backend.url,backend.workerKey,{beforeIngest});
    await assert.rejects(()=>store.commitRange(range('activity',3,[{...lateLog,event:'Swap'}])),/ingestion was held/i);
    await assert.rejects(()=>store.putPoolProofs([proof]),/ingestion was held/i);
    await assert.rejects(()=>store.putEconomics({profiles:[],facts:[facts[0]]}),/ingestion was held/i);
    await assert.rejects(()=>store.putReported([],{}),/ingestion was held/i);
    assert.equal((await store.storage.synchronize()).ready,true);
    holdNewWrites=false;
    await store.putEconomics({profiles:[],facts});
    const recovered=dashboardReader(store.memory,()=>dt+1);
    assert.equal((await recovered(scope)).factTotal,0);
    assert.equal((await recovered(scope)).pools.length,1);
    assert.equal((await recovered(new URLSearchParams({view:'overview',chain:String(chainId)}))).totals.allSwaps,1);
    await assert.rejects(()=>recovered(new URLSearchParams({view:'evidence',id:replacement.id})),/evidence record not found/i);
    await store.putManagers([{...id,address:manager,name:'Base',startBlock:1,cutoffBlock:2}]);
    await store.commitRange(range('initialize',2,[
      {...log(latePool,20,undefined),hook,blockNumber:2},
      {...log(latePool.replaceAll('c','d'),21,dt+86400),hook,blockNumber:2},
    ]));
    const historical=await recovered(scope);
    assert.equal(historical.total,2);
    assert.equal(historical.hook.firstSeen,dt);
    assert.equal(historical.hook.lastSeen,dt);
    assert.equal(historical.pools.find(p=>p.poolId===latePool).timestamp,undefined);
    const reportedCoverage=await recovered(new URLSearchParams({view:'coverage',chain:String(chainId)}));
    assert.equal(reportedCoverage.chains[0].discovery.status,'complete');
    assert.equal(reportedCoverage.chains[0].activity.status,'partial');
    assert.equal(reportedCoverage.chains[0].status,'partial');
    store.storage.stop();
  } finally {
    await backend?.stop();
    const actual=await realpath(dir);
    if(dirname(actual)===dataRoot&&basename(actual).startsWith('dashboard-test-'))await rm(actual,{recursive:true,force:true,maxRetries:4,retryDelay:200});
  }
});
