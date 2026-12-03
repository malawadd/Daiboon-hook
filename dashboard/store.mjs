import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { openProjection, retryDashboardRead } from './storage/client.mjs';

const DAY = 86400;
export const addressKey = (chain, address) => chain + '/' + address.toLowerCase();
export const rangeKey = (chain, manager, kind) => addressKey(chain, manager) + '/' + kind;
const clean = value => JSON.parse(JSON.stringify(value));
function chunks(values, count) {
  const result=[];
  for(let start=0;start<values.length;start+=count) result.push(values.slice(start,start+count));
  return result;
}

// Keep every pool declaration. Store sparse UTC pool-day counts for ordinary events
// and a representative receipt for each count. Re-query the named canonical ranges for other receipts.
export function compactRange(kind, records) {
  function decoded(record){
    // The raw log is reproducible using these decoded fields and its ABI.
    // Keep its coordinates for independent receipt retrieval.
    const {rawData,rawTopics,permissions,...rest}=record;
    return rest;
  }
  if(kind==='initialize') return chunks(records.map(decoded),80);
  const buckets=new Map();
  for(const r of records) {
    if(!Number.isSafeInteger(r.timestamp) || r.timestamp<0 || !r.poolId) throw Error('Activity is missing its block time or pool ID');
    const day=Math.floor(r.timestamp/DAY)*DAY;
    const key=day+'/'+r.poolId;
    let b=buckets.get(key);
    if(!b) { b={day,poolId:r.poolId,swaps:0,liquidityChanges:0,donations:0,samples:{}}; buckets.set(key,b); }
    if(r.event==='Swap') b.swaps++;
    else if(r.event==='ModifyLiquidity') b.liquidityChanges++;
    else if(r.event==='Donate') b.donations++;
    else throw Error('Unknown PoolManager event');
    if(!b.samples[r.event]) b.samples[r.event]=decoded(r);
  }
  return chunks([...buckets.values()],60);
}

export async function openDashboardStore(url, credential, {beforeProjection,beforeIngest,prepareProjection=true}={}) {
  const client=new ConvexHttpClient(url,{logger:false});
  const query=(name,args)=>client.query(makeFunctionReference('census:'+name),{...args,key:credential});
  const mutate=(name,args)=>client.mutation(makeFunctionReference('census:'+name),clean({...args,key:credential}));
  const memory={managers:new Map(),profiles:new Map(),state:new Map(),revision:0};
  const storage=openProjection(client,credential,beforeProjection);
  async function journalMutate(name,args){
    if(name!=='commit'&&name!=='put')return storage.journalWrite(()=>mutate(name,args));
    if(beforeIngest)await beforeIngest();
    return storage.append(()=>mutate(name,args));
  }
  memory.storage=storage;
  const ownership=new AsyncLocalStorage();
  async function loadTable(table) {
    let cursor=null;
    do {
      const result=await query('page',{table,cursor,count:180});
      for(const row of result.page)memory[table].set(row.key,row.value);
      cursor=result.isDone?null:result.continueCursor;
    } while(cursor);
  }
  await Promise.all(['managers','profiles','state'].map(loadTable));
  async function put(table,rows) {
    for(const batch of chunks(rows,60)) {
      const write=table==='facts'||table==='poolProofs'?journalMutate:mutate;
      await write('put',{table,rows:batch});
      if(memory[table])for(const {key,value} of batch) memory[table].set(key,{...memory[table].get(key),...value});
      memory.revision++;
    }
  }
  async function* rangePages({chainId,manager,kind},runQuery=query) {
    const scope=rangeKey(chainId,manager,kind);
    let after=-1;
    while(true) {
      const rows=await runQuery('ranges',{scope,after});
      for(const r of rows)if(!r.pendingProjection)yield {...r.meta,fromBlock:r.fromBlock,toBlock:r.toBlock,endHash:r.endHash};
      if(rows.length<500)return;
      after=rows.at(-1).fromBlock;
    }
  }
  async function ranges(args){
    const found=[];
    for await(const range of rangePages(args))found.push(range);
    return found;
  }
  storage.rangePages=rangePages;
  async function invalidateFrom({chainId,manager,fromBlock}) {
    manager=manager.toLowerCase();
    fromBlock=await journalMutate('beginRewind',{chainId,manager,fromBlock});
    await storage.synchronize();
    for(const kind of ['initialize','activity']) {
      const scope=rangeKey(chainId,manager,kind);
      let span;
      while((span=await journalMutate('removeRange',{scope,fromBlock})))memory.revision++;
    }
    await storage.removeEvidence({chainId,manager,fromBlock});
    await storage.synchronize();
    await journalMutate('endRewind',{chainId,manager,fromBlock});
    memory.revision++;
  }
  async function prepare() {
    for(const row of await query('pendingRewinds',{}))await invalidateFrom(row);
    await storage.synchronize();
  }
  if(prepareProjection){
    for(const row of await query('pendingRewinds',{}))await invalidateFrom(row);
    void storage.synchronize().catch(()=>{});
  }
  return {
    memory,ranges,storage,invalidateFrom,prepare,
    queryReported:args=>retryDashboardRead(()=>query('reported',args)),
    async putReported(rows,checkpoint){
      if(beforeIngest)await beforeIngest();
      const v=await mutate('reportPage',{rows,checkpoint});
      memory.state.set('external',v);
      // External directory additions do not change the canonical activity index.
      return v;
    },
    listManagers:async()=>[...memory.managers.values()],
    putManagers: rows=>put('managers',rows.map(value=>({key:addressKey(value.chainId,value.address),value}))),
    putHookMetadata: rows=>put('profiles',rows.map(r=>({key:addressKey(r.chainId,r.address),value:{chainId:r.chainId,address:r.address,reference:r}}))),
    getHookMetadataRevision:async()=>memory.state.get('registryRevision')?.hash,
    putHookMetadataRevision:hash=>put('state',[{key:'registryRevision',value:{hash}}]),
    async putPoolProofs(rows){
      await put('poolProofs',rows.map(r=>({key:addressKey(r.chainId,r.manager)+'/'+r.poolId.toLowerCase(),value:r})));
      await storage.synchronize();
    },
    async unresolvedPools(chainId,manager,limit=5){
      await storage.synchronize();
      return storage.missing(chainId,manager,limit);
    },
    putEconomics:async({profiles,facts,coverage})=>{
      await put('profiles',profiles.map(value=>({key:addressKey(value.chainId,value.address),value})));
      await put('facts',facts.map(value=>({key:value.id,value})));
      if(coverage) await put('state',[{key:'feeCoverage',value:{records:coverage}}]);
      if(facts.length)await storage.synchronize();
    },
    noteIssue:({chainId,manager,kind,message,...other})=>put('state',[{key:'issue/'+rangeKey(chainId,manager,kind),value:{...other,message,at:Math.floor(Date.now()/1000)}}]),
    setState:(key,value)=>put('state',[{key,value}]),
    getState:async key=>(await query('setting',{name:key}))?.value,
    async withLease({chainId,manager},task) {
      const resource=addressKey(chainId,manager),owner=randomUUID(),lease=release=>mutate('lease',{resource,owner,release});
      if(!await lease(false)) return null;
      const timer=setInterval(()=>lease(false).catch(()=>{}),40_000);
      try { return await ownership.run({resource,owner},task); }
      finally { clearInterval(timer); await lease(true); }
    },
    async commitRange({chainId,manager,kind,fromBlock,toBlock,endHash,records,...extras}) {
      const scope=rangeKey(chainId,manager,kind);
      const digest=createHash('sha256').update(JSON.stringify(records)).digest('hex');
      const meta=clean({...extras,chainId,manager,kind,digest,count:records.length});
      const pieces=compactRange(kind,records);
      const fields={scope,fromBlock,toBlock,endHash,meta};
      const lease=ownership.getStore();
      const span=await journalMutate('commit',{...fields,pieces,owner:lease?.owner});
      if(span){memory.revision++;await storage.synchronize();}
      return span;
    },
  };
}
