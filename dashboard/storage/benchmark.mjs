import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, stat, statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { startLocalConvex } from '../../worker/start-local.mjs';
import { compactRange, openDashboardStore } from '../store.mjs';
import { dashboardReader } from '../read.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const args=process.argv.slice(2),keep=args.includes('--keep'),temporary=args.includes('--temp');
const [sizeArg,resumeArg]=args.filter(arg=>!['--keep','--temp'].includes(arg));
const size=Number(sizeArg||100_000);
if(!Number.isSafeInteger(size)||size<1000||size>1_000_000)throw Error('Choose 1,000 to 1,000,000 pools');
const scratchParent=temporary?tmpdir():resolve(root,'.daiboon');
await mkdir(scratchParent,{recursive:true});
const dataRoot=await realpath(scratchParent);
let lastCapacityCheck=0;
async function checkCapacity(){
  if(Date.now()-lastCapacityCheck<30000)return;
  const fs=await statfs(dataRoot);
  if(fs.bavail*fs.bsize<8*1024**3)throw Error('The benchmark scratch volume needs at least 8 GiB of free disk space');
  lastCapacityCheck=Date.now();
}
await checkCapacity();
const resume=resumeArg?await realpath(resolve(root,resumeArg)):null;
if(resume&&!/^dashboard-scale-[a-z0-9]+$/i.test(relative(dataRoot,resume)))throw Error('Resume a disposable dashboard-scale directory');
const dir=resume||await mkdtemp(resolve(dataRoot,'dashboard-scale-'));
const env={...process.env,DAIBOON_DASHBOARD_DATA_DIR:dir,DAIBOON_DASHBOARD_CONVEX_PORT:'0'};
const DAY=86400,clock=Date.UTC(2026,11,1)/1000,chainId=8453;
const hex=(value,length)=>'0x'+value.toString(16).padStart(length,'0');
const manager=hex(2000,40),zero=hex(0,40),hook=hex(1,40);
const identity={chainId,manager};
const position=(index,block,timestamp)=>({poolId:hex(index+1,64),blockNumber:block,blockHash:hex(block,64),transactionHash:hex(block+1_000_000,64),logIndex:index,timestamp});
const getMemory=()=>Object.fromEntries(Object.entries(process.memoryUsage()).map(([key,value])=>[key,Math.round(value/1024/1024)]));
const began=performance.now();
let highestRss=0;
const monitor=setInterval(()=>{highestRss=Math.max(highestRss,getMemory().rss);},100);
let backend;
let succeeded=false;

try {
  if(!resume)backend=await startLocalConvex({cwd:root,env,project:'dashboard'});
  const client=backend?new ConvexHttpClient(backend.url,{logger:false}):null;
  const mutate=(name,args={})=>client.mutation(makeFunctionReference(name),{...args,key:backend.workerKey});
  let block=0,expectedHook=0,expectedSwaps=0,expectedHookSwaps=0;
  const append=async(kind,timestamp,records)=>{
    if(resume)return;
    await checkCapacity();
    const endHash=hex(block,64);
    const digest=createHash('sha256').update(JSON.stringify(records)).digest('hex');
    await mutate('census:commit',{scope:`${chainId}/${manager}/${kind}`,fromBlock:block,toBlock:block,endHash,
      meta:{...identity,kind,digest,count:records.length,startTimestamp:timestamp,endTimestamp:timestamp,source:'generated benchmark'},
      pieces:compactRange(kind,records)});
  };
  for(let start=0;start<size;start+=600){
    block++;
    const timestamp=clock-(Math.floor(start/600)%90)*DAY,records=[];
    for(let n=start;n<Math.min(size,start+600);n++){
      const addr=n%4===0?zero:hex(n%240+1,40);
      if(addr!==zero)expectedHook++;
      records.push({...position(n,block,timestamp),hook:addr,currency0:zero,currency1:hex(n+1,40),fee:3000,tickSpacing:60});
    }
    await append('initialize',timestamp,records);
  }
  for(let start=0;start<size;start+=6000){
    block++;
    const timestamp=clock-(Math.floor(start/6000)%30)*DAY,records=[];
    for(let n=start;n<Math.min(size,start+6000);n+=20){
      // This deliberately mixes hookless and hooked events and creates a sparse daily journal.
      const index=Math.min(size-1,n+(n%3));
      expectedSwaps++;if(index%4!==0)expectedHookSwaps++;
      records.push({...position(index,block,timestamp),event:'Swap',amount0:'-10000',amount1:'9970',liquidity:'1000000',fee:3000});
    }
    await append('activity',timestamp,records);
  }
  let ingestMs=null;
  if(!resume){
    await mutate('census:put',{table:'managers',rows:[{key:`${chainId}/${manager}`,
      value:{chainId,address:manager,name:'Benchmark',startBlock:1,cutoffBlock:block,status:'active',observedAt:clock}}]});
    ingestMs=Math.round(performance.now()-began);
    for(let i=0;i<8;i++)assert.equal((await mutate('storageWrites:advance')).ready,false);
    await backend.stop();
  }

  backend=await startLocalConvex({cwd:root,env,project:'dashboard'});
  const coldMemory=getMemory(),before=performance.now(),store=await openDashboardStore(backend.url,backend.workerKey,{beforeProjection:checkCapacity});
  const openMs=Math.round(performance.now()-before);
  assert.equal(store.memory.pieces,undefined);
  assert.equal(store.memory.facts,undefined);
  assert.equal(store.memory.spans,undefined);
  await store.storage.synchronize();
  const migrationMs=Math.round(performance.now()-before);
  const memoryAfterMigration=getMemory();

  const read=dashboardReader(store.memory,()=>clock);
  const overview=new URLSearchParams({range:'all',view:'overview'});
  let timer=performance.now();
  const summary=await read(overview),overviewMs=Math.round(performance.now()-timer);
  assert.equal(summary.totals.pools,expectedHook);
  assert.equal(summary.totals.allSwaps,expectedSwaps);
  assert.equal(summary.totals.hookedSwaps,expectedHookSwaps);
  timer=performance.now();
  const directory=await read(new URLSearchParams({range:'all',view:'directory',limit:'30'}));
  const directoryMs=Math.round(performance.now()-timer);
  assert.equal(directory.hooks.length,30);
  const selected=directory.hooks[0]?.address||hook;
  const detail=new URLSearchParams({range:'all',view:'hook',chain:String(chainId),address:selected,limit:'20',comparison:'0'});
  timer=performance.now();
  const page=await read(detail),detailMs=Math.round(performance.now()-timer);
  assert.equal(page.pools.length,Math.min(20,page.total));
  if(page.nextCursor){
    detail.set('cursor',page.nextCursor);
    const second=await read(detail);
    assert.equal(second.pools.length,Math.min(20,page.total-20));
    assert.equal(second.pools.some(p=>page.pools.some(a=>a.id===p.id)),false);
  }
  timer=performance.now();
  const result=await read(new URLSearchParams({view:'evidence',id:page.pools[0].id}));
  const evidenceMs=Math.round(performance.now()-timer);
  const index=page.pools[0].logIndex,initBlock=Math.floor(index/600)+1;
  const expected=position(index,initBlock,clock-((initBlock-1)%90)*DAY);
  for(const [key,value] of Object.entries(expected)){
    assert.equal(page.pools[0][key],value);
    assert.equal(result.evidence[key],value);
  }
  assert.equal(result.evidence.type,'Initialize');
  assert.equal(result.evidence.hookAddress,selected);
  timer=performance.now();
  await read(overview);
  const warmOverviewMs=Math.round(performance.now()-timer);
  const afterReads=getMemory();
  const bytes=(await stat(resolve(dir,'workspace.sqlite3'))).size;
  succeeded=true;
  console.log(JSON.stringify({pools:size,activityRows:expectedSwaps,observedHookPools:expectedHook,uniqueHooks:summary.totals.hooks,hookedSwaps:expectedHookSwaps,
    ingestMs,openMs,migrationMs,overviewMs,warmOverviewMs,directoryMs,detailMs,evidenceMs,
    coldMemory,memoryAfterMigration,afterReads,highestRss,workspaceMiB:Math.round(bytes/1024/1024),retainedDirectory:keep||resume?dir:null},null,2));
}finally{
  clearInterval(monitor);
  await backend?.stop();
  const actual=await realpath(dir);
  if(succeeded&&!keep&&!resume&&dirname(actual)===dataRoot&&basename(actual).startsWith('dashboard-scale-')){
    await rm(actual,{recursive:true,force:true,maxRetries:4,retryDelay:200});
  }
  if(!succeeded)console.error('Benchmark workspace retained for replay at '+actual);
}
