import { mutationGeneric } from 'convex/server';
import { v } from 'convex/values';

const DAY=86400;
export const ZERO='0x'+'0'.repeat(40);
const UNKNOWN_TIME=-1;
const dayOf=t=>Math.floor(t/DAY)*DAY;
export const byKey=(ctx,table,key)=>ctx.db.query(table).withIndex('key',q=>q.eq('key',key)).unique();
export const projection=ctx=>ctx.db.query('dashboardProjection').first();
export const queue=ctx=>ctx.db.query('dashboardProjectionQueue').first();
const logKey=(chainId,event)=>'log:'+chainId+':'+event.transactionHash+':'+event.logIndex;
const poolKey=(chainId,manager,id)=>[chainId,manager.toLowerCase(),id.toLowerCase()].join('/');

export function authorizeStorage(key) {
  if(!key||key!==process.env.DASHBOARD_COLLECTOR_KEY) throw Error('Collector credential required');
}

export function sameJson(left,right) {
  if(left===right)return true;
  if(!left||!right||typeof left!=='object'||typeof right!=='object')return false;
  if(Array.isArray(left)||Array.isArray(right))return Array.isArray(left)&&Array.isArray(right)&&left.length===right.length&&left.every((value,i)=>sameJson(value,right[i]));
  const keys=Object.keys(left);
  return keys.length===Object.keys(right).length&&keys.every(key=>Object.hasOwn(right,key)&&sameJson(left[key],right[key]));
}

export async function enqueueProjection(ctx,type,items,meta) {
  if(items.length||type==='addPiece'||type==='removePiece')await ctx.db.insert('dashboardProjectionQueue',{type,items,...(meta?{meta}:{})});
}

function writeKey(ctx,table,row,key,fields) {
  return row?ctx.db.patch(row._id,fields):ctx.db.insert(table,{key,...fields});
}

async function parallel(items,run,width=12){
  const result=[];
  for(let i=0;i<items.length;i+=width)result.push(...await Promise.all(items.slice(i,i+width).map((item,offset)=>run(item,i+offset))));
  return result;
}

function rollups(ctx) {
  const net=new Map(),hooks=new Map(),totals=new Map();
  function add(map,key,identity,delta) {
    const pending=map.get(key)||{identity,delta:{}};
    for(const [field,value] of Object.entries(delta))pending.delta[field]=(pending.delta[field]||0)+value;
    map.set(key,pending);
    return pending;
  }
  function markTime(pending,time,sign){
    if(sign<0)pending.recheck=true;
    else {pending.first=Math.min(pending.first??Infinity,time);pending.last=Math.max(pending.last??0,time);}
  }
  function pool(row,sign) {
    const {chainId,hook,timestamp}=row,day=dayOf(timestamp),dated=timestamp>=0;
    if(dated)add(net,`${chainId}/${day}`,{chainId,day},{pools:sign});
    if(hook===ZERO)return;
    if(dated){
      const pending=add(hooks,`${chainId}/${hook}/${day}`,{chainId,hook,day},{pools:sign});
      markTime(pending.init??={},timestamp,sign);
    }
    const total=add(totals,`${chainId}/${hook}`,{chainId,hook},{pools:sign,undated:dated?0:sign});
    if(dated)markTime(total,timestamp,sign);
  }
  function activity(row,sign,network=true) {
    const {chainId,day,hook,swaps,liquidityChanges,donations}=row;
    add(net,`${chainId}/${day}`,{chainId,day},{
      swaps:network?sign*swaps:0,liquidityChanges:network?sign*liquidityChanges:0,
      donations:network?sign*donations:0,hookedSwaps:hook&&hook!==ZERO?sign*swaps:0,unresolvedSwaps:hook===null?sign*swaps:0,
    });
    if(!hook||hook===ZERO)return;
    const pending=add(hooks,`${chainId}/${hook}/${day}`,{chainId,hook,day},{swaps:sign*swaps,liquidityChanges:sign*liquidityChanges,donations:sign*donations});
    markTime(pending.activity??={},row.lastSample||0,sign);
  }
  function fee(row,sign,hookTx,networkTx) {
    const {chainId,day,hook}=row;
    const delta={facts:sign,pricedFacts:(row.value.priceStatus==='priced'?sign:0)};
    add(net,`${chainId}/${day}`,{chainId,day},{...delta,feeTransactions:networkTx}).fees=true;
    add(hooks,`${chainId}/${hook}/${day}`,{chainId,hook,day},{...delta,feeTransactions:hookTx}).fees=true;
  }
  async function getPoolTimes(chainId,hook,day) {
    const rows=()=>ctx.db.query('dashboardPools').withIndex('hookTime',q=>{
      const scope=q.eq('chainId',chainId).eq('hook',hook);
      return day===undefined?scope.gte('timestamp',0):scope.gte('timestamp',day).lt('timestamp',day+DAY);
    });
    const [first,last]=await Promise.all([rows().first(),rows().order('desc').first()]);
    const fallback=day===undefined?UNKNOWN_TIME:0;
    return [first?.timestamp??fallback,last?.timestamp??fallback];
  }
  async function flushDay(table,key,{identity,delta,init,activity,fees}) {
    const row=await byKey(ctx,table,key),counts={...row?.counts};
    for(const [field,value] of Object.entries(delta))counts[field]=(counts[field]||0)+value;
    if(init){
      if(init.recheck)[counts.firstInit,counts.lastInit]=await getPoolTimes(identity.chainId,identity.hook,identity.day);
      else {
        counts.firstInit=Math.min(row?.counts?.pools?row.counts.firstInit:Infinity,init.first);
        counts.lastInit=Math.max(counts.lastInit||0,init.last);
      }
    }
    if(activity){
      if(activity.recheck){
        const last=await ctx.db.query('dashboardPoolDays').withIndex('hookSample',q=>q.eq('chainId',identity.chainId).eq('hook',identity.hook).eq('day',identity.day)).order('desc').first();
        counts.lastSample=last?.lastSample||0;
      }else counts.lastSample=Math.max(counts.lastSample||0,activity.last);
    }
    if(fees){
      const {chainId,hook,day}=identity;
      const base=ctx.db.query('dashboardFeeRefs');
      const rows=hook?base.withIndex('hookTime',q=>q.eq('chainId',chainId).eq('hook',hook).gte('timestamp',day).lt('timestamp',day+DAY))
        :base.withIndex('chainTime',q=>q.eq('chainId',chainId).gte('timestamp',day).lt('timestamp',day+DAY));
      const last=await rows.order('desc').first();
      counts.lastFact=last?.timestamp||0;
    }
    if(Object.values(counts).some(Boolean))await writeKey(ctx,table,row,key,{...identity,counts});
    else if(row)await ctx.db.delete(row._id);
  }
  async function flushTotal(key,{identity,delta,recheck,first,last}) {
    const row=await byKey(ctx,'dashboardHookTotals',key),pools=(row?.pools||0)+delta.pools;
    if(!pools){if(row)await ctx.db.delete(row._id);return;}
    if(recheck)[first,last]=await getPoolTimes(identity.chainId,identity.hook);
    else {
      const oldFirst=row?.first??UNKNOWN_TIME;
      first=first===undefined?oldFirst:oldFirst<0?first:Math.min(first,oldFirst);
      last=Math.max(row?.last??UNKNOWN_TIME,last??UNKNOWN_TIME);
    }
    await writeKey(ctx,'dashboardHookTotals',row,key,{...identity,pools,undated:(row?.undated||0)+delta.undated,first,last});
  }
  async function flush() {
    for(const [table,staged] of [['dashboardNetworks',net],['dashboardHookDays',hooks]]){
      await parallel([...staged],([key,update])=>flushDay(table,key,update));
    }
    await parallel([...totals],([key,update])=>flushTotal(key,update));
  }
  return {pool,activity,fee,flush};
}

const poolDefault=({chainId,manager,poolId})=>({chainId,manager:manager.toLowerCase(),poolId:poolId.toLowerCase(),known:false,hook:null,swaps:0,timestamp:0});
const pairOf=p=>p?.currency0&&p?.currency1?`${p.currency0}/${p.currency1}`:'';
function poolInfo(value,locator) {
  if(!value)return null;
  const {hook,timestamp,currency0,currency1,transactionHash,logIndex,blockNumber}=value;
  return {hook:hook.toLowerCase(),timestamp:Number.isSafeInteger(timestamp)?timestamp:UNKNOWN_TIME,transactionHash,logIndex,blockNumber,locator,...(currency0&&currency1?{currency0,currency1}:{})};
}

async function replacePool(ctx,aggregate,identity,field,value,after,budget,knownRow) {
  const key=poolKey(identity.chainId,identity.manager,identity.poolId);
  const row=knownRow===undefined?await byKey(ctx,'dashboardPools',key):knownRow,fields={...poolDefault(identity)};
  if(row){fields.init=row.init;fields.proof=row.proof;fields.swaps=row.swaps;}
  const old=row?.init||row?.proof;
  fields[field]=value||undefined;
  const next=fields.init||fields.proof;
  let changedDays=0;
  if(old?.hook!==next?.hook||pairOf(old)!==pairOf(next)){
    if(row){
      const days=await ctx.db.query('dashboardPoolDays').withIndex('poolDay',q=>q.eq('pool',key).gt('day',after??-1)).take(budget+1);
      for(const day of days.slice(0,budget)){
        aggregate.activity(day,-1,false);
        const role={hook:next?.hook??null,pair:pairOf(next)};
        await ctx.db.patch(day._id,role);
        aggregate.activity({...day,...role},1,false);
      }
      changedDays=days.length;
      if(days.length>budget)return {history:days[budget-1].day};
    }
  }
  if(old)aggregate.pool({chainId:identity.chainId,...old},-1);
  if(next)aggregate.pool({chainId:identity.chainId,...next},1);
  fields.hook=next?.hook??null;fields.known=Boolean(next);fields.timestamp=next?.timestamp??0;
  fields.evidence=next?logKey(identity.chainId,next):undefined;
  fields.proofBlock=fields.proof?.blockNumber;
  if(!next&&!fields.swaps&&row){
    const active=await ctx.db.query('dashboardPoolDays').withIndex('poolDay',q=>q.eq('pool',key)).first();
    if(!active){await ctx.db.delete(row._id);return {changedDays};}
  }
  await writeKey(ctx,'dashboardPools',row,key,fields);
  return {changedDays};
}

async function applyActivity(ctx,aggregate,identity,row,locator,sign) {
  const {chainId,manager}=identity,{day,poolId}=row;
  const pool=poolKey(chainId,manager,poolId),key=`${pool}/${day}`;
  const [current,previous]=await Promise.all([byKey(ctx,'dashboardPools',pool),byKey(ctx,'dashboardPoolDays',key)]);
  for(const [event,sample] of Object.entries(row.samples)){
    const evidence=logKey(chainId,sample),existing=sign<0?await byKey(ctx,'dashboardLogs',evidence):null;
    if(sign<0){if(existing)await ctx.db.delete(existing._id);}
    else await ctx.db.insert('dashboardLogs',{key:evidence,pool,day,timestamp:sample.timestamp,value:{...locator,event}});
  }
  const fields={pool,chainId,day,hook:current?.hook??null,pair:pairOf(current?.init||current?.proof)};
  for(const field of ['swaps','liquidityChanges','donations'])fields[field]=(previous?.[field]||0)+sign*row[field];
  if(fields.swaps||fields.liquidityChanges||fields.donations){
    if(sign>0)fields.lastSample=Math.max(previous?.lastSample||0,...Object.values(row.samples).map(s=>s.timestamp));
    else fields.lastSample=(await ctx.db.query('dashboardLogs').withIndex('sample',q=>q.eq('pool',pool).eq('day',day)).order('desc').first())?.timestamp||0;
    await writeKey(ctx,'dashboardPoolDays',previous,key,fields);
  }else if(previous)await ctx.db.delete(previous._id);
  const swaps=(current?.swaps||0)+sign*row.swaps;
  if(current){
    if(!current.known&&!swaps&&!(await ctx.db.query('dashboardPoolDays').withIndex('poolDay',q=>q.eq('pool',pool)).first()))await ctx.db.delete(current._id);
    else if(row.swaps)await ctx.db.patch(current._id,{swaps});
  }else await ctx.db.insert('dashboardPools',{key:pool,...poolDefault({chainId,manager,poolId}),swaps});
  aggregate.activity({...row,chainId,hook:fields.hook,lastSample:fields.lastSample},sign);
}

function leanFact(value) {
  const {chainId,hook,timestamp,id,asset,symbol,decimals,stage,beneficiaryRole,amountRaw,priceStatus,txHash,blockNumber,manager}=value;
  const day=dayOf(timestamp),receipt=[chainId,day,txHash].join('/');
  const group=[chainId,day,hook,asset,stage,beneficiaryRole].join('/');
  return {chainId,hook,timestamp,day,group,receipt,blockNumber,...(manager?{manager:manager.toLowerCase()}:{}),
    value:{id,asset,symbol:symbol??null,decimals:decimals??null,stage,beneficiaryRole,amountRaw,priceStatus:priceStatus??null}};
}

async function adjustFee(ctx,aggregate,row,sign) {
  const {chainId,hook,day,group,receipt}=row;
  const [amount,tx]=await Promise.all([byKey(ctx,'dashboardFeeAmounts',group),byKey(ctx,'dashboardFeeReceipts',receipt)]);
  const count=(amount?.count||0)+sign;
  if(!count){if(amount)await ctx.db.delete(amount._id);}
  else {
    let reference=amount?.reference||row.value;
    if(sign<0&&reference.id===row.value.id){
      const other=await ctx.db.query('dashboardFeeRefs').withIndex('group',q=>q.eq('group',group)).first();
      reference=other?.value||row.value;
    }
    const amountRaw=(BigInt(amount?.amountRaw||'0')+BigInt(sign)*BigInt(row.value.amountRaw)).toString();
    await writeKey(ctx,'dashboardFeeAmounts',amount,group,{chainId,hook,day,amountRaw,count,reference});
  }
  const hooks={...tx?.hooks},hookTx=(hooks[hook]||0)+sign;
  if(hookTx)hooks[hook]=hookTx;
  else delete hooks[hook];
  const size=Object.keys(hooks).length;
  if(size)await writeKey(ctx,'dashboardFeeReceipts',tx,receipt,{chainId,day,hooks,shared:size>1});
  else if(tx)await ctx.db.delete(tx._id);
  aggregate.fee(row,sign,hookTx===(sign>0?1:0)?sign:0,Boolean(tx)!==Boolean(size)?sign:0);
}

async function reconcileFact(ctx,aggregate,key) {
  const [canonical,previous]=await Promise.all([byKey(ctx,'facts',key),byKey(ctx,'dashboardFeeRefs',key)]);
  const next=canonical?leanFact(canonical.value):null;
  if(previous&&next&&previous.timestamp===next.timestamp&&previous.group===next.group&&previous.receipt===next.receipt
    &&previous.blockNumber===next.blockNumber&&previous.manager===next.manager&&sameJson(previous.value,next.value))return;
  if(previous){await ctx.db.delete(previous._id);await adjustFee(ctx,aggregate,previous,-1);}
  if(next){await ctx.db.insert('dashboardFeeRefs',{key,...next});await adjustFee(ctx,aggregate,next,1);}
}

async function applyPiece(ctx,aggregate,type,item,meta,position,budget,scopes,rewinding,bootstrap,joined) {
  const add=type==='addPiece',marker=await byKey(ctx,'dashboardProjectedPieces',item);
  if(add&&marker)return {skipped:true};
  const id=ctx.db.normalizeId('pieces',item),piece=bootstrap?.pieces.get(item)||(id&&await ctx.db.get(id));
  if(!piece)return {skipped:true};
  if(!add&&!marker){await ctx.db.delete(id);return {skipped:true};}
  if(bootstrap&&!bootstrap.spans.has(piece.span))bootstrap.spans.set(piece.span,await ctx.db.get(piece.span));
  const scope=meta||(bootstrap?bootstrap.spans.get(piece.span):await ctx.db.get(piece.span))?.meta;
  if(!scope)return {skipped:true};
  const resource=`${scope.chainId}/${scope.manager.toLowerCase()}`;
  const start=position.offset||0;
  const rowLimit=Math.min(80,budget),batch=piece.value.slice(start,start+rowLimit);
  let cold=false;
  if(scope.kind==='activity'){
    if(joined)return {deferred:true};
    scopes?.add(resource);
    const byPool=new Map();
    for(const [offset,row] of batch.entries()){
      const key=row.poolId.toLowerCase();
      if(!byPool.has(key))byPool.set(key,[]);
      byPool.get(key).push({row,locator:{piece:item,row:start+offset}});
    }
    await parallel([...byPool.values()],async entries=>{
      for(const {row,locator} of entries)await applyActivity(ctx,aggregate,scope,row,locator,add?1:-1);
    });
  }else {
    if(!add)scopes?.add(resource);
    const {chainId,manager}=scope;
    const keys=batch.map(row=>poolKey(chainId,manager,row.poolId));
    const independent=add&&position.history===undefined&&new Set(keys).size===keys.length;
    // Canonical PoolManager Initialize uniquely creates the pool. Before a
    // manager's activity and targeted proofs are projected, there is no
    // existing partial pool to join on a fresh projection.
    const fresh=independent&&scopes&&!scopes.has(resource)&&!rewinding;
    const candidates=independent&&!fresh?await parallel(keys,key=>byKey(ctx,'dashboardPools',key)):null;
    const independentRows=fresh||candidates?.every(row=>!row);
    cold=Boolean(bootstrap&&independentRows&&!rewinding);
    if(joined&&!cold)return {deferred:true};
    const apply=(row,offset,knownRow)=>replacePool(ctx,aggregate,{...scope,poolId:row.poolId},'init',
      add?poolInfo(row,{piece:item,row:start+offset}):null,offset===0?position.history:undefined,rowLimit,knownRow);
    if(independentRows)await parallel(batch,(row,offset)=>apply(row,offset,null));
    else {
      let changedDays=0;
      for(const [offset,row] of batch.entries()){
        const result=await apply(row,offset,candidates?.[offset]);
        const index=start+offset;
        if(result.history!==undefined)return {continuation:{offset:index,history:result.history},meta:scope};
        changedDays+=result.changedDays;
        if(offset+1+changedDays>=rowLimit&&index+1<piece.value.length)return {continuation:{offset:index+1},meta:scope};
      }
    }
  }
  if(start+batch.length<piece.value.length)return {continuation:{offset:start+batch.length},meta:scope};
  if(add)await ctx.db.insert('dashboardProjectedPieces',{key:item});
  else {await ctx.db.delete(marker._id);await ctx.db.delete(id);}
  return {cost:batch.length,cold};
}

async function workOn(ctx,work,budget,scopes,rewinding,bootstrap) {
  const aggregate=rollups(ctx);
  const start=work.index||0;
  let index=start,spent=0;
  for(;index<work.items.length;index++){
    const key=work.items[index];
    if(work.type==='fact')await reconcileFact(ctx,aggregate,key);
    else if(work.type==='proof'){
      const canonical=work.target===undefined?await byKey(ctx,'poolProofs',key):null;
      const [chainId,manager,poolId]=key.split('/'),target=work.target===undefined?poolInfo(canonical?.value,{proof:key}):work.target;
      scopes?.add(`${chainId}/${manager}`);
      const result=await replacePool(ctx,aggregate,{chainId:Number(chainId),manager,poolId},'proof',target,work.position?.history,Math.min(80,budget));
      if(result.history!==undefined){await aggregate.flush();return {...work,index,target,position:result};}
      delete work.target;delete work.position;
    }else {
      const result=await applyPiece(ctx,aggregate,work.type,key,work.meta,work.position||{},budget-spent,scopes,rewinding,bootstrap,spent>0);
      if(result.deferred){await aggregate.flush();return {...work,index};}
      if(result.continuation){await aggregate.flush();return {...work,index,meta:result.meta,position:result.continuation};}
      delete work.position;
      if(!work.job)delete work.meta;
      if(result.skipped&&index-start+1<budget)continue;
      if(result.cold){spent+=result.cost;if(spent<budget)continue;}
      if(index+1<work.items.length){await aggregate.flush();return {...work,index:index+1};}
    }
    // A stale pool proof may have a deep trading history. Flush each proof before taking another.
    if(work.type==='proof'&&index+1<work.items.length){await aggregate.flush();return {...work,index:index+1};}
    if(work.type==='fact'&&index-start+1>=Math.ceil(Math.min(80,budget)/3)&&index+1<work.items.length){
      await aggregate.flush();return {...work,index:index+1};
    }
  }
  await aggregate.flush();
  return null;
}

const phases=['pieces','poolProofs','facts','live'];
const types={pieces:'addPiece',poolProofs:'proof',facts:'fact'};

export const advance = mutationGeneric({
  args:{key:v.string(),budget:v.optional(v.number())},
  handler:async(ctx,{key,budget=32})=>{
    authorizeStorage(key);
    budget=Math.min(320,Math.max(1,Math.trunc(budget)||32));
    let status=await projection(ctx);
    if(!status){
      const id=await ctx.db.insert('dashboardProjection',{phase:'pieces',cursor:null,stamp:0,activityScopes:[]});
      status=await ctx.db.get(id);
    }
    let work=status.work,phase=status.phase,cursor=status.cursor,bootstrap;
    if(!work&&phase!=='live'){
      const result=await ctx.db.query(phase).paginate({cursor,numItems:phase==='pieces'?4:20});
      if(phase==='pieces')bootstrap={pieces:new Map(result.page.map(row=>[row._id,row])),spans:new Map()};
      work={type:types[phase],items:result.page.map(r=>phase==='pieces'?r._id:r.key)};
      cursor=result.isDone?null:result.continueCursor;
      if(result.isDone)phase=phases[phases.indexOf(phase)+1];
    }
    if(!work){
      const next=await queue(ctx);
      if(!next)return {ready:true,checkpoint:true,stamp:status.stamp};
      work={type:next.type,items:next.items,job:next._id,...(next.meta?{meta:next.meta}:{})};
    }
    const scopes=status.activityScopes?new Set(status.activityScopes)
      :status.phase==='pieces'&&!await ctx.db.query('dashboardPoolDays').first()?new Set():null;
    const rewinding=scopes&&await ctx.db.query('dashboardRewinds').first();
    if(!bootstrap&&work.type==='addPiece'&&!work.job)bootstrap={pieces:new Map(),spans:new Map()};
    const remainder=await workOn(ctx,work,work.job?Math.min(80,budget):budget,scopes,rewinding,bootstrap);
    if(!remainder&&work.job)await ctx.db.delete(work.job);
    const stamp=status.stamp+1;
    await ctx.db.patch(status._id,{phase,cursor,stamp,work:remainder||undefined,...(scopes?{activityScopes:[...scopes]}:{})});
    const pending=phase!=='live'||Boolean(remainder)||Boolean(await queue(ctx));
    return {ready:!pending,checkpoint:phase==='live'&&!remainder,stamp,phase};
  },
});
