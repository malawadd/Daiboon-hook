import { setTimeout as delay } from 'node:timers/promises';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';

const problem=(message,status)=>Object.assign(new Error(message),{status});
// Analytics may use the last completed projection during a short write.
// Evidence uses a separate canonical check at a fresh Convex timestamp.
const snapshotReuseMs=15000;
const unready=()=>problem('The local dashboard is indexing saved evidence. Try again shortly.',503);
const unavailable=()=>problem('The dashboard index was temporarily unavailable. Try again shortly.',503);
const transient=error=>/InternalServerError|snapshot expired|timestamp.{0,40}(expired|too old|outside)|timed out|fetch failed|econnreset/i.test(error?.message||'');

export async function retryDashboardRead(run,{rawError=false}={}){
  for(let attempt=0;;attempt++){
    try{return await run();}
    catch(error){
      if(!transient(error))throw error;
      if(attempt)throw rawError?error:unavailable();
      await delay(120);
    }
  }
}

export function openProjection(client, key, beforeWrite) {
  const mutate=(name,args={})=>client.mutation(makeFunctionReference(name),{...args,key});
  const progress=()=>retryDashboardRead(()=>client.query(makeFunctionReference('storageRead:version'),{key}));
  let draining,pinning,stable;
  let journalTail=Promise.resolve();
  let activeWrites=0;
  let publication=Promise.withResolvers(),pauseAppends=null,waitingReaders=0;
  let stopped=false;
  let budget=64,successful=0;
  function journalWrite(run){
    activeWrites++;
    const turn=journalTail.then(run).finally(()=>{activeWrites--;});
    journalTail=turn.catch(()=>{});
    return turn;
  }
  async function append(run){
    while(pauseAppends)await pauseAppends.promise;
    return journalWrite(run);
  }
  function pinQueries(){
    // A short-lived client pins all pages of a request to one MVCC timestamp.
    const began=Date.now();
    const pinned=new ConvexHttpClient(client.url,{logger:false});
    return (name,args={})=>{
      if(Date.now()-began>27000)throw problem('The local dashboard snapshot expired. Try again shortly.',503);
      return retryDashboardRead(()=>pinned.consistentQuery(makeFunctionReference(name),{...args,key}),{rawError:true});
    };
  }

  function snapshot(){
    if(pinning)return pinning;
    pinning=(async()=>{
      const at=Date.now(),query=pinQueries();
      const state=await query('storageRead:pinVersion');
      if(!state.ready)return null;
      stable={at,stamp:state.stamp,query,pendingSpans:new Set(state.pendingSpans||[])};
      publication.resolve(stable);
      publication=Promise.withResolvers();
      return stable;
    })().finally(()=>{pinning=null;});
    return pinning;
  }

  function synchronize() {
    if(draining)return draining;
    draining=(async()=>{
      while(!stopped){
        if(beforeWrite)await beforeWrite();
        let state;
        try{
          // Hold admission for one step and its ready timestamp. Other writes
          // may enter between incomplete projection steps.
          state=await journalWrite(async()=>{
            const result=await mutate('storageWrites:advance',{budget});
            if(result.ready||(result.checkpoint&&(!stable||Date.now()-stable.at>=4000))){
              if(pinning)await pinning.catch(()=>null);
              if(result.ready)await snapshot();
              else await snapshot().catch(()=>null);
            }
            return result;
          });
        }
        catch(error){
          if(budget<=1||!/too many system operations|timed out/i.test(error.message))throw error;
          budget=Math.max(1,Math.floor(budget/2));
          successful=0;
          continue;
        }
        if(state.ready){budget=Math.min(80,budget);return state;}
        if(++successful===6){budget=Math.min(state.phase==='live'?80:320,budget+16);successful=0;}
      }
      return null;
    })().finally(()=>{draining=null;});
    return draining;
  }

  async function waitForPublication(){
    const published=publication.promise;
    // A cold read gets a brief admission window. Incomplete jobs and rewinds
    // can finish; new appends resume as soon as this window closes.
    pauseAppends??=Promise.withResolvers();
    waitingReaders++;
    try{
      return await Promise.race([published,synchronize().then(()=>stable&&Date.now()-stable.at<snapshotReuseMs?stable:null),delay(6000,null,{ref:false})]);
    }finally{
      if(--waitingReaders===0){pauseAppends.resolve();pauseAppends=null;}
    }
  }

  async function withSnapshot(build) {
    for(let attempt=0;;attempt++){
      let state;
      try{
        state=await snapshot();
        if(!state&&stable&&Date.now()-stable.at<snapshotReuseMs)state=stable;
        if(!state)state=await waitForPublication();
        if(!state)throw unready();
        const {stamp,query,pendingSpans}=state;
        const read=async(kind,args)=>{
          const result=await query('storageRead:read',{kind,stamp,allowPrefix:pendingSpans.size>0,args});
          if(result?.retry)throw problem('The local dashboard snapshot expired. Try again shortly.',503);
          return result;
        };
        async function* pages(kind,args){
          let cursor=null;
          do{
            const result=await read(kind,{...args,cursor});
            yield* result.rows;
            cursor=result.next;
          }while(cursor);
        }
        const queryCensus=async (name,args)=>{
          const result=await query(`census:${name}`,args);
          if(name!=='ranges'||!pendingSpans.size)return result;
          return result.map(row=>pendingSpans.has(row._id)?{...row,pendingProjection:true}:row);
        };
        return await build({read,pages,stamp,queryCensus,at:state.at});
      }catch(error){
        if(!transient(error))throw error;
        if(attempt)throw unavailable();
        if(state&&stable===state)stable=null;
      }
    }
  }

  async function removeEvidence({chainId,manager,fromBlock}) {
    for(const phase of ['proof','fact']){
      let cursor=null;
      do cursor=await journalWrite(()=>mutate('storageRead:removeEvidence',{chainId,manager:manager.toLowerCase(),fromBlock,phase,cursor}));
      while(cursor);
    }
  }

  return {withSnapshot,synchronize,removeEvidence,progress,journalWrite,append,
    evidence:id=>retryDashboardRead(()=>client.query(makeFunctionReference('storageRead:evidence'),{key,id})),
    isChanging:()=>Boolean(draining||activeWrites),
    publishedStamp:()=>stable?.stamp,
    coverageQuery(){
      const query=pinQueries();
      return async (name,args)=>{
        try{return await query(`census:${name}`,args);}
        catch(error){throw transient(error)?unavailable():error;}
      };
    },
    stop(){stopped=true;},
    missing:(chainId,manager,limit)=>client.query(makeFunctionReference('storageRead:missingPools'),{key,chainId,manager:manager.toLowerCase(),limit})};
}
