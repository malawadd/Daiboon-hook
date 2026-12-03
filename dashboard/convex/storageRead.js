import { mutationGeneric, queryGeneric } from 'convex/server';
import { v } from 'convex/values';
import { authorizeStorage, byKey, enqueueProjection, projection, queue, ZERO } from './storageWrites.js';

async function status(ctx,{allowPrefix=false}={}) {
  const control=await projection(ctx);
  const stamp=control?.stamp??0;
  const work=control?.work;
  const savedPhase=work&&!work.job?({addPiece:'pieces',proof:'poolProofs',fact:'facts'})[work.type]:null;
  if(control?.phase!=='live'||work)return {ready:false,phase:savedPhase||control?.phase||'pieces',stamp};
  if(await ctx.db.query('dashboardRewinds').first())return {ready:false,phase:'rewinding',stamp};
  if(await queue(ctx)){
    if(allowPrefix){
      const pending=await ctx.db.query('dashboardProjectionQueue').take(17);
      // Live appends do not replace canonical evidence already projected. The
      // bound keeps publication checks cheap even after a large replay.
      if(pending.length<=16&&pending.every(job=>job.type==='addPiece'&&job.meta?.liveAppend===true&&job.meta.projectionSpan)){
        return {ready:true,phase:'live',stamp,pendingSpans:pending.map(job=>job.meta.projectionSpan)};
      }
    }
    return {ready:false,phase:'live',stamp};
  }
  return {ready:true,phase:'live',stamp};
}
export const version=queryGeneric({args:{key:v.string()},handler:(ctx,{key})=>{authorizeStorage(key);return status(ctx);}});
export const pinVersion=queryGeneric({args:{key:v.string()},handler:(ctx,{key})=>{authorizeStorage(key);return status(ctx,{allowPrefix:true});}});

const findByDay=(ctx,table,chain,from,to)=>chain
  ?ctx.db.query(table).withIndex('chainDay',q=>q.eq('chainId',chain).gte('day',from).lte('day',to))
  :ctx.db.query(table).withIndex('day',q=>q.gte('day',from).lte('day',to));

async function readPage(rows,cursor,numItems,hydrate) {
  const result=await rows.paginate({cursor,numItems,maximumRowsRead:Math.min(3800,numItems*8),maximumBytesRead:2_000_000});
  const page=hydrate?await Promise.all(result.page.map(hydrate)):result.page;
  return {rows:page.filter(Boolean),next:result.isDone?null:result.continueCursor};
}

function hydratePieces(ctx) {
  const pieces=new Map();
  return async locator=>{
    if(locator.proof)return (await byKey(ctx,'poolProofs',locator.proof))?.value;
    if(!pieces.has(locator.piece)){
      const id=ctx.db.normalizeId('pieces',locator.piece);
      pieces.set(locator.piece,id?ctx.db.get(id):null);
    }
    const row=(await pieces.get(locator.piece))?.value[locator.row];
    return locator.event?row?.samples?.[locator.event]:row;
  };
}

async function canonicalLocator(ctx,locator){
  if(locator.proof)return Boolean(await byKey(ctx,'poolProofs',locator.proof));
  const piece=ctx.db.normalizeId('pieces',locator.piece);
  const row=piece&&await ctx.db.get(piece);
  return Boolean(row&&await ctx.db.get(row.span));
}

async function affectsEvidence(ctx,{chainId,manager,blockNumber}){
  if(!Number.isSafeInteger(blockNumber))return false;
  if(manager){
    const rewind=await byKey(ctx,'dashboardRewinds',`${chainId}/${manager.toLowerCase()}`);
    return Boolean(rewind&&rewind.fromBlock<=blockNumber);
  }
  const prefix=`${chainId}/`;
  return Boolean(await ctx.db.query('dashboardRewinds').withIndex('key',q=>q.gte('key',prefix).lt('key',prefix+'~'))
    .filter(q=>q.lte(q.field('fromBlock'),blockNumber)).first());
}

const coordinate=(chainId,event)=>`log:${chainId}:${event.transactionHash}:${event.logIndex}`;

export const evidence=queryGeneric({
  args:{key:v.string(),id:v.string()},
  handler:async(ctx,{key,id})=>{
    authorizeStorage(key);
    const fact=(await byKey(ctx,'facts',id))?.value;
    if(fact)return await affectsEvidence(ctx,fact)?{rewinding:true}:{fact};
    const hydrate=hydratePieces(ctx);
    const log=await byKey(ctx,'dashboardLogs',id);
    if(log){
      const [chain,manager]=log.pool.split('/'),chainId=Number(chain);
      const event=await hydrate(log.value);
      if(event&&coordinate(chainId,event)===id){
        if(await affectsEvidence(ctx,{...event,chainId,manager}))return {rewinding:true};
        if(await canonicalLocator(ctx,log.value)){
          const pool=await byKey(ctx,'dashboardPools',log.pool);
          let hookAddress=null;
          for(const declared of [pool?.init,pool?.proof]){
            if(!declared||!await canonicalLocator(ctx,declared.locator))continue;
            hookAddress=(await hydrate(declared.locator))?.hook??null;
            if(hookAddress)break;
          }
          return {event:{...event,chainId,manager,hookAddress}};
        }
      }
    }
    const pool=await ctx.db.query('dashboardPools').withIndex('evidence',q=>q.eq('evidence',id)).first();
    if(pool){
      const {chainId,manager}=pool,locator=(pool.init||pool.proof).locator,event=await hydrate(locator);
      if(event&&coordinate(chainId,event)===id){
        if(await affectsEvidence(ctx,{...event,chainId,manager}))return {rewinding:true};
        if(await canonicalLocator(ctx,locator))return {event:{...event,event:'Initialize',chainId,manager,hookAddress:event.hook}};
      }
    }
    return {indexing:(await projection(ctx))?.phase!=='live'};
  },
});

const byHook=(ctx,table,index,chain,hook)=>ctx.db.query(table).withIndex(index,q=>q.eq('chainId',chain).eq('hook',hook));

export const read=queryGeneric({
  args:{key:v.string(),kind:v.string(),stamp:v.number(),allowPrefix:v.optional(v.boolean()),args:v.any()},
  handler:async(ctx,{key,kind,stamp,allowPrefix,args})=>{
    authorizeStorage(key);
    const current=await status(ctx,{allowPrefix});
    if(!current.ready||stamp!==current.stamp)return {retry:true};
    const {chain,hook,from,to,cursor=null,limit=100,pair}=args;
    const hydrate=hydratePieces(ctx);
    switch(kind){
      case 'networks':return readPage(findByDay(ctx,'dashboardNetworks',chain,from,to),cursor,400);
      case 'hookTotals':{
        if(hook){const row=await byKey(ctx,'dashboardHookTotals',`${chain}/${hook}`);return {rows:row?[row]:[],next:null};}
        const table=ctx.db.query('dashboardHookTotals');
        return readPage(chain?table.withIndex('chain',q=>q.eq('chainId',chain)):table,cursor,450);
      }
      case 'hookDays':
      case 'historical':{
        let rows=hook?ctx.db.query('dashboardHookDays').withIndex('hookDay',q=>q.eq('chainId',chain).eq('hook',hook).gte('day',from).lte('day',to))
          :findByDay(ctx,'dashboardHookDays',chain,from,to);
        if(kind==='historical')rows=rows.filter(q=>q.gt(q.field('counts.pools'),0));
        return readPage(rows,cursor,kind==='hookDays'&&!hook?1200:500);
      }
      case 'hookDayBounds':{
        const rows=()=>findByDay(ctx,'dashboardHookDays',chain,from,to);
        const [first,last]=await Promise.all([rows().first(),rows().order('desc').first()]);
        return first?{from:first.day,to:last.day}:null;
      }
      case 'amounts':{
        const rows=hook?ctx.db.query('dashboardFeeAmounts').withIndex('hookDay',q=>q.eq('chainId',chain).eq('hook',hook).gte('day',from).lte('day',to))
          :findByDay(ctx,'dashboardFeeAmounts',chain,from,to);
        return readPage(rows,cursor,200);
      }
      case 'sharedReceipts':return readPage(ctx.db.query('dashboardFeeReceipts').withIndex('sharedDay',q=>q.eq('shared',true).gte('day',from).lte('day',to)),cursor,350);
      case 'pools':{
        const pools=ctx.db.query('dashboardPools').withIndex('hookTime',q=>q.eq('chainId',chain).eq('hook',hook).lte('timestamp',to));
        return readPage(pools,cursor,Math.min(100,limit),async p=>({...(await hydrate((p.init||p.proof).locator)),chainId:p.chainId,manager:p.manager}));
      }
      case 'facts':{
        const facts=ctx.db.query('dashboardFeeRefs').withIndex('hookTime',q=>q.eq('chainId',chain).eq('hook',hook).gte('timestamp',from).lte('timestamp',to)).order('desc');
        return readPage(facts,cursor,Math.min(60,limit),async fact=>(await byKey(ctx,'facts',fact.key))?.value);
      }
      case 'recent':{
        const dayRows=await ctx.db.query('dashboardPoolDays')
          .withIndex('hookSample',q=>q.eq('chainId',chain).eq('hook',hook).gte('day',from).lte('day',to)).order('desc').take(10);
        const logs=(await Promise.all(dayRows.map(row=>ctx.db.query('dashboardLogs').withIndex('sample',q=>q.eq('pool',row.pool).eq('day',row.day)).order('desc').take(10)))).flat();
        logs.sort((a,b)=>b.timestamp-a.timestamp||a.key.localeCompare(b.key));
        return Promise.all(logs.slice(0,10).map(async log=>({...await hydrate(log.value),id:log.key})));
      }
      case 'comparisonPools':{
        const rows=hook?ctx.db.query('dashboardPoolDays').withIndex('hookSample',q=>q.eq('chainId',chain).eq('hook',hook).gte('day',from).lte('day',to))
          :ctx.db.query('dashboardPoolDays').withIndex('hooklessPair',q=>q.eq('chainId',chain).eq('pair',pair).eq('hook',ZERO).gte('day',from).lte('day',to));
        return readPage(rows.order('desc').filter(q=>q.gt(q.field('swaps'),0)),cursor,120,p=>({pool:p.pool,day:p.day,pair:p.pair}));
      }
      case 'comparisonPairs':{
        const matches=await Promise.all(args.pairs.slice(0,16).map(async assetPair=>{
          const exists=await ctx.db.query('dashboardPoolDays')
            .withIndex('hooklessPair',q=>q.eq('chainId',chain).eq('pair',assetPair).eq('hook',ZERO).gte('day',from).lte('day',to)).first();
          return exists?assetPair:null;
        }));
        return matches.filter(Boolean);
      }
      case 'comparisonLogs':{
        const selected=args.pools.slice(0,4);
        const output=[];
        for(const p of selected){
          const [pool,rows]=await Promise.all([byKey(ctx,'dashboardPools',p.pool),ctx.db.query('dashboardLogs').withIndex('sample',q=>q.eq('pool',p.pool).eq('day',p.day)).order('desc').filter(q=>q.eq(q.field('value.event'),'Swap')).take(33)]);
          if(!pool?.known)continue;
          const value=pool.init||pool.proof;
          const events=await Promise.all(rows.slice(0,32).map(r=>hydrate(r.value)));
          output.push({key:p.pool,pool:{chainId:pool.chainId,manager:pool.manager,poolId:pool.poolId,hook:value.hook,currency0:value.currency0??null,currency1:value.currency1??null},events:events.filter(Boolean).map(r=>({...r,chainId:pool.chainId,manager:pool.manager})),limited:rows.length>32});
        }
        return output;
      }
      default:throw Error('Invalid dashboard projection view');
    }
  },
});

export const missingPools=queryGeneric({
  args:{key:v.string(),chainId:v.number(),manager:v.string(),limit:v.number()},
  handler:async(ctx,{key,chainId,manager,limit})=>{
    authorizeStorage(key);
    const rows=await ctx.db.query('dashboardPools')
      .withIndex('missing',q=>q.eq('chainId',chainId).eq('manager',manager).eq('known',false).gt('swaps',0)).order('desc').take(limit);
    return rows.map(({poolId,swaps})=>({poolId,swaps}));
  },
});

export const removeEvidence=mutationGeneric({
  args:{key:v.string(),chainId:v.number(),manager:v.string(),fromBlock:v.number(),phase:v.string(),cursor:v.union(v.string(),v.null())},
  handler:async(ctx,{key,chainId,manager,fromBlock,phase,cursor})=>{
    authorizeStorage(key);
    const isProof=phase==='proof';
    const rows=isProof?ctx.db.query('dashboardPools').withIndex('proofBlock',q=>q.eq('chainId',chainId).eq('manager',manager).gte('proofBlock',fromBlock))
      :ctx.db.query('dashboardFeeRefs').withIndex('chainBlock',q=>q.eq('chainId',chainId).gte('blockNumber',fromBlock)).filter(q=>q.or(q.eq(q.field('manager'),undefined),q.eq(q.field('manager'),manager)));
    const page=await rows.paginate({cursor,numItems:55,maximumRowsRead:250});
    const changed=[];
    for(const item of page.page){
      const table=isProof?'poolProofs':'facts',record=await byKey(ctx,table,item.key);
      if(!record||record.value.blockNumber<fromBlock)continue;
      if(!isProof&&record.value.manager&&record.value.manager.toLowerCase()!==manager)continue;
      if(!isProof&&record.value.blockHash){
        const blocked=item.key+'/'+record.value.blockHash;
        if(!await byKey(ctx,'dashboardInvalidFacts',blocked))await ctx.db.insert('dashboardInvalidFacts',{key:blocked});
      }
      await ctx.db.delete(record._id);
      changed.push(item.key);
    }
    await enqueueProjection(ctx,phase,changed);
    return page.isDone?null:page.continueCursor;
  },
});
