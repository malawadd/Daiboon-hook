import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { buildSources } from './indexer/sources.mjs';
import { normalizeLogs, eventTopics } from './indexer/events.mjs';

const origin='https://unihooks.com';
const chains=new Map([['ethereum',1],['base',8453],['arbitrum',42161],['unichain',130],['bnb',56],['robinhood',4663]]);
const address=/^0x[0-9a-f]{40}$/i,hash=/^0x[0-9a-f]{64}$/i;
const planVersion=2;
const remotePageLimit=500;
const hexadecimal='0123456789abcdef';
const discoveryLease={chainId:0,manager:'0x0000000000000000000000000000000000000000'};
const permissions=[
  'beforeInitialize','afterInitialize','beforeAddLiquidity','afterAddLiquidity','beforeRemoveLiquidity','afterRemoveLiquidity',
  'beforeSwap','afterSwap','beforeDonate','afterDonate','beforeSwapReturnDelta','afterSwapReturnDelta',
  'afterAddLiquidityReturnDelta','afterRemoveLiquidityReturnDelta',
];
const finished=new Set(['exhausted','limited']);
let requestTail=Promise.resolve();
let nextRequest=0;

export function listedHook(row,at) {
  if(!row||chains.get(row.chain)!==row.chainId||!address.test(row.address)||/^0x0{40}$/i.test(row.address))return null;
  const addr=row.address.toLowerCase();
  const count=k=>Number.isSafeInteger(row[k])&&row[k]>=0?row[k]:null;
  return {chainId:row.chainId,chain:row.chain,address:addr,name:String(row.name||addr).slice(0,180),
    reportedPools:count('pools'),trades7d:count('trades7d'),trades30d:count('trades30d'),
    firstSeenAt:row.firstSeenAt||null,asOf:at,url:origin+'/hook/'+row.chain+'/'+addr};
}
export function publicSource(signal,fetcher=fetch){
  return path=>{
    const response=requestTail.then(async()=>{
      signal?.throwIfAborted();
      const remaining=Math.max(0,nextRequest-performance.now());
      if(remaining) await delay(remaining,undefined,{signal});
      nextRequest=performance.now()+1200;
      const timeout=AbortSignal.timeout(12000);
      const res=await fetcher(origin+'/api/'+path,{redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout});
      if(!res.ok){
        const retry=res.headers.get('retry-after'),seconds=Number(retry);
        if(res.status===429) {
          const retryDate=Date.parse(retry);
          const wait=retry&&Number.isFinite(seconds)?seconds*1000
            : Number.isFinite(retryDate)?retryDate-Date.now():60000;
          nextRequest=Math.max(nextRequest,performance.now()+wait);
        }
        throw Object.assign(Error('UniHooks HTTP '+res.status),{status:res.status});
      }
      return res.json();
    });
    requestTail=response.catch(()=>{});
    return response;
  };
}
export async function corroboratePool({candidate,detail,manager,sources}) {
  const poolId=detail?.poolId?.toLowerCase(),tx=detail?.creationTx?.toLowerCase();
  if(!hash.test(poolId)||!hash.test(tx)||detail.chainId!==manager.chainId||detail.hook?.address?.toLowerCase()!==candidate.address)return null;
  for(const source of sources.chain) {
    try{
      const receipt=await source.receipt(tx),n=Number(receipt.blockNumber);
      if(receipt.transactionHash?.toLowerCase()!==tx||Number(receipt.status)!==1||!Number.isSafeInteger(n)||n<0
          ||n>manager.finalizedBlock||!Number.isSafeInteger(manager.finalizedBlock))continue;
      const block=await source.block(n);
      if(!hash.test(block.hash)||block.hash!==receipt.blockHash?.toLowerCase())continue;
      const raw=receipt.logs.filter(l=>l.address.toLowerCase()===manager.address&&l.topics[0]?.toLowerCase()===eventTopics.Initialize&&l.topics[1]?.toLowerCase()===poolId);
      const [log]=normalizeLogs(raw,manager.address,'initialize',n,n);
      if(raw.length!==1||log?.hook!==candidate.address||log.blockHash!==block.hash||log.transactionHash!==tx)continue;
      return {...log,chainId:manager.chainId,manager:manager.address,source:'UniHooks discovery',receiptSource:source.label,timestamp:block.timestamp,
        token0Symbol:log.currency0===detail.token0?.address?.toLowerCase()?String(detail.token0.symbol||'').slice(0,30):null,
        token1Symbol:log.currency1===detail.token1?.address?.toLowerCase()?String(detail.token1.symbol||'').slice(0,30):null};
    }catch{ /* A different free provider can supply a canonical receipt. */ }
  }
  return null;
}
async function confirmLeaders(store,api,signal,chain,candidates) {
  const manager=(await store.listManagers()).find(c=>c.chainId===chains.get(chain)&&Number.isSafeInteger(c.finalizedBlock));
  if(!manager)return;
  const sources=buildSources(manager,{signal,timeout:5000});
  for(const row of candidates.slice(0,2)){
    if(signal.aborted)return;
    try {
      const profile=await api('hooks/'+chain+'/'+row.address);
      const candidate=profile.newestPools?.[0];
      if(!candidate?.poolId||!hash.test(candidate.poolId))continue;
      const detail=await api('pools/'+chain+'/'+candidate.poolId);
      const proof=await corroboratePool({candidate:row,detail,manager,sources});
      if(proof)await store.putPoolProofs([proof]);
    } catch(error) {
      if(error?.status!==404) throw error;
    }
  }
}

function newScope(chain,prefix='',phase='scan',permission) {
  return {chain,prefix,phase,page:1,...(permission?{permission}:{})};
}

function statusFor(scopes) {
  const scopesLimited=scopes.filter(({phase})=>phase==='limited').length;
  const scopesDone=scopes.filter(({phase})=>phase==='exhausted').length;
  return {scopesTotal:scopes.length,scopesDone,scopesLimited};
}

function retired(state) {
  return state.status==='source_pages_exhausted'||state.status==='partial';
}

export async function prepareDiscovery(store,api,state,at,{pageLimit=remotePageLimit,chainKeys=[...chains.keys()]}={}) {
  const day=new Date(at*1000).toISOString().slice(0,10);
  const migration=state.planVersion!==planVersion||!Array.isArray(state.scopes);
  if(!migration&&state.day===day)return state;
  const stats=await api('stats');
  const hookCount=stats?.hooks;
  const reportedTotal=(typeof hookCount==='number'||typeof hookCount==='string'&&/^\d+$/.test(hookCount))
    &&Number.isSafeInteger(Number(hookCount))&&Number(hookCount)>=0?Number(hookCount):null;
  const freshPlan=migration||retired(state);
  const scopes=migration?chainKeys.map(chain=>newScope(chain,'','probe')):freshPlan
    ? state.scopes.map(scope=>scope.phase==='limited'?scope:newScope(scope.chain,scope.prefix,'scan',scope.permission))
    : state.scopes;
  return store.putReported([],{
    name:'UniHooks',url:origin+'/api',chains:chainKeys.length,reportedTotal,reportedTotalAt:at,fetchedAt:at,day,
    planVersion,pageLimit,scopes,...statusFor(scopes),leadersDone:[],status:'enumerating',issue:null,
    ...(freshPlan?{page:null,pagesRead:0,nextChain:0,scopeCursors:{},enumerationStartedAt:at,enumerationCompletedAt:null,
      unseenAgainstReported:null,activeChain:null,activePrefix:null,sourceLimitIssue:null}:{}),
  });
}

function nextScope(state,chainKeys) {
  const chainStart=state.nextChain??0;
  for(let offset=0;offset<chainKeys.length;offset++){
    const chainNumber=(chainStart+offset)%chainKeys.length,chain=chainKeys[chainNumber];
    const candidates=state.scopes.map((scope,index)=>({scope,index}))
      .filter(item=>item.scope.chain===chain&&!finished.has(item.scope.phase));
    if(!candidates.length)continue;
    const position=(state.scopeCursors?.[chain]??0)%candidates.length;
    return {...candidates[position],position,nextChain:(chainNumber+1)%chainKeys.length};
  }
  return null;
}

function splitOrLimit(scope,reason,maxPrefixDigits) {
  if(!scope.permission&&reason!=='filter_rejected'&&scope.prefix.length<maxPrefixDigits) {
    return [...hexadecimal].map(digit=>newScope(scope.chain,scope.prefix+digit));
  }
  return [{...scope,phase:'limited',reason}];
}

function cataloguePage(scope,page) {
  const query=new URLSearchParams({chain:scope.chain,sort:'newest',page:String(page)});
  if(scope.prefix)query.set('q','0x'+scope.prefix);
  if(scope.permission)query.set('perm',scope.permission);
  return 'hooks?'+query;
}

function readableLimits(scopes,pageLimit,unseen) {
  const limited=scopes.filter(({phase})=>phase==='limited');
  if(limited.length) {
    const affected=[...new Set(limited.map(({chain})=>chain))].join(', ');
    return `${limited.length} query partitions hit the public API limit of up to ${pageLimit} pages or rejected a documented filter (${affected}).`;
  }
  return unseen>0?`${unseen.toLocaleString('en-US')} addresses separate the saved listings from the source’s reported total. The directory changes during pagination.`:null;
}

async function settleDiscovery(store,state,at) {
  const unseen=Number.isSafeInteger(state.reportedTotal)&&Number.isSafeInteger(state.collected)
    ? Math.max(0,state.reportedTotal-state.collected):null;
  const sourceLimitIssue=readableLimits(state.scopes,state.pageLimit,unseen);
  return store.putReported([],{
    ...statusFor(state.scopes),status:sourceLimitIssue?'partial':'source_pages_exhausted',
    enumerationCompletedAt:at,unseenAgainstReported:unseen,issue:sourceLimitIssue,sourceLimitIssue,
    activeChain:null,activePrefix:null,
  });
}

function decodePage(listing,scope,page,limit,at) {
  if(!Number.isSafeInteger(listing?.page)||listing.page<1||listing.page>page
      ||!Array.isArray(listing.hooks)||typeof listing.hasMore!=='boolean')throw Error('Unusable UniHooks discovery page');
  const rows=listing.hooks.map(row=>listedHook(row,at)).filter(row=>row&&row.chain===scope.chain
    &&(!scope.prefix||row.address.startsWith('0x'+scope.prefix)));
  const fingerprint=createHash('sha256').update(listing.hooks.map(row=>String(row?.address??'')).join(',')).digest('hex');
  const invalidPrefix=scope.prefix&&listing.hooks.length>0&&rows.length===0;
  const problem=invalidPrefix?'filter_rejected':listing.page!==page||listing.hasMore&&!listing.hooks.length
    ||scope.lastPageFingerprint===fingerprint&&listing.hooks.length>0
    ||listing.hasMore&&page>=limit?'page_cap':null;
  return {rows,problem,fingerprint,hasMore:listing.hasMore};
}

// Scope completion tracks the provider's reachable pages. The live catalogue
// can move while scanning, so its total is shown alongside locally saved rows.
export async function advanceDiscovery(store,api,state,at,{chainKeys=[...chains.keys()],maxPrefixDigits=40}={}) {
  if(retired(state))return state;
  const selected=nextScope(state,chainKeys);
  if(!selected)return settleDiscovery(store,state,at);
  const {scope,index,position,nextChain}=selected;
  const limit=state.pageLimit??remotePageLimit;
  const page=scope.phase==='probe'?limit:scope.page;
  let result,reason;
  try {
    result=decodePage(await api(cataloguePage(scope,page)),scope,page,limit,at);
    reason=result.problem;
  } catch(error) {
    if(error?.status!==400&&error?.status!==404&&error?.status!==422)throw error;
    reason=scope.phase==='probe'?'probe_rejected':scope.prefix?'filter_rejected':'page_cap';
  }
  let updated;
  if(scope.phase==='probe'&&reason==='probe_rejected') updated=[newScope(scope.chain)];
  else if(reason)updated=splitOrLimit(scope,reason,maxPrefixDigits);
  else if(scope.phase==='probe') updated=[newScope(scope.chain)];
  else if(result.hasMore)updated=[{...scope,page:page+1,lastPageFingerprint:result.fingerprint}];
  else updated=[{...scope,phase:'exhausted'}];
  const advancesInPlace=updated.length===1&&!finished.has(updated[0].phase)&&updated[0].prefix===scope.prefix;
  const scopeCursors={...state.scopeCursors,[scope.chain]:position+Number(advancesInPlace)};
  const scopes=[...state.scopes];
  scopes.splice(index,1,...updated);

  // Permission filters are a documented fallback if address search stops
  // honoring its scope. They overlap and have no complement, so the rejected
  // partition remains explicitly limited even if these pages are exhausted.
  if(reason==='filter_rejected'&&!scopes.some(item=>item.chain===scope.chain&&item.permission)) {
    scopes.push(...permissions.map(permission=>newScope(scope.chain,'','scan',permission)));
  }
  const progress=statusFor(scopes),sourceLimitIssue=readableLimits(scopes,limit,null);
  const saved=await store.putReported(result?.rows??[],{
    scopes,nextChain,scopeCursors,...progress,sourceLimitIssue,issue:null,
    pagesRead:(state.pagesRead??0)+Number(Boolean(result)),fetchedAt:at,
    activeChain:scope.chain,activePrefix:scope.prefix?'0x'+scope.prefix:null,
  });
  return progress.scopesDone+progress.scopesLimited===progress.scopesTotal?settleDiscovery(store,saved,at):saved;
}

// Source listings are discovery leads. Only a matching PoolManager receipt
// promoted by corroboratePool enters canonical ecosystem counts.
async function collectFeed(store,signal,waitForSpace){
  const api=publicSource(signal);
  let retry=5000;
  while(!signal.aborted){
    try{
      await waitForSpace();
      signal.throwIfAborted();
      const at=Math.floor(Date.now()/1000);
      let state=await prepareDiscovery(store,api,await store.getState('external')||{},at);
      if(!retired(state))state=await advanceDiscovery(store,api,state,at);
      const pending=[...chains.keys()].find(chain=>!(state.leadersDone||[]).includes(chain));
      if(pending){
        try {
          const listing=await api('hooks?sort=traded30d&chain='+pending+'&page=1');
          if(!Array.isArray(listing.hooks))throw Error('UniHooks omitted the ranking page');
          const rows=listing.hooks.map(h=>listedHook(h,at)).filter(row=>row?.chain===pending);
          await store.putReported(rows,{fetchedAt:at});
          await confirmLeaders(store,api,signal,pending,rows);
        } catch(error) {
          if(signal.aborted)break;
          await store.putReported([],{leaderIssue:String(error.message).slice(0,240)});
        }
        await store.putReported([],{leadersDone:[...(state.leadersDone||[]),pending]});
      }else if(retired(state))await delay(60000,undefined,{signal});
      retry=5000;
    }catch(error){
      if(signal.aborted)break;
      await store.putReported([],{issue:String(error.message).slice(0,240)});
      await delay(retry,undefined,{signal}).catch(()=>{});retry=Math.min(retry*2,300000);
    }
  }
}

export async function collectDiscovery(store,signal,waitForSpace=async()=>{}){
  if(!store.withLease)return collectFeed(store,signal,waitForSpace);
  while(!signal.aborted){
    const held=await store.withLease(discoveryLease,async()=>{
      // A previous process's last request may still be inside its time slot.
      await delay(1200,undefined,{signal}).catch(()=>{});
      await collectFeed(store,signal,waitForSpace);
      return true;
    });
    if(held!==null)return;
    await delay(15000,undefined,{signal}).catch(()=>{});
  }
}
