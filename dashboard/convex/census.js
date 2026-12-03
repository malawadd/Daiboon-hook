import { internalMutationGeneric, mutationGeneric, queryGeneric } from 'convex/server';
import { v } from 'convex/values';
import { byKey, enqueueProjection, projection, sameJson } from './storageWrites.js';

function authorize(key) {
  if (!key || key !== process.env.DASHBOARD_COLLECTOR_KEY) throw Error('Collector credential required');
}
const tables = ['managers','profiles','facts','state','poolProofs'];
async function entry(ctx, table, key) {
  return ctx.db.query(table).withIndex('key', q => q.eq('key', key)).unique();
}
async function write(ctx, table, key, value) {
  const previous = await entry(ctx, table, key);
  if (previous) await ctx.db.patch(previous._id, { value });
  else await ctx.db.insert(table, {key, value});
}
export const put = mutationGeneric({
  args: {key:v.string(),table:v.string(),rows:v.array(v.any())},
  handler: async (ctx, args) => {
    authorize(args.key);
    if (!tables.includes(args.table)) throw Error('Unknown table');
    const changed=[];
    for (const row of args.rows) {
      const previous = await entry(ctx, args.table, row.key);
      if(args.table==='facts'&&row.value.blockHash&&await byKey(ctx,'dashboardInvalidFacts',row.key+'/'+row.value.blockHash))continue;
      const value = args.table==='facts'||args.table==='poolProofs'?row.value:{...previous?.value, ...row.value};
      if(previous&&sameJson(previous.value,value))continue;
      if (previous) await ctx.db.patch(previous._id,{value});
      else await ctx.db.insert(args.table, {key:row.key,value});
      changed.push(row.key);
    }
    if(changed.length&&['facts','poolProofs'].includes(args.table)&&await projection(ctx)){
      await enqueueProjection(ctx,args.table==='facts'?'fact':'proof',changed);
    }
  },
});
export const page = queryGeneric({
  args: {key:v.string(),table:v.string(),cursor:v.union(v.string(),v.null()),count:v.number()},
  handler: async (ctx,args) => {
    authorize(args.key);
    if (![...tables,'spans','pieces'].includes(args.table)) throw Error('Unknown table');
    return ctx.db.query(args.table).paginate({cursor:args.cursor,numItems:Math.min(250,args.count)});
  },
});
export const ranges = queryGeneric({
  args:{key:v.string(),scope:v.string(),after:v.number()},
  handler:async(ctx,args)=>{
    authorize(args.key);
    return ctx.db.query('spans').withIndex('start',q=>q.eq('scope',args.scope).gt('fromBlock',args.after)).take(500);
  },
});
export const setting=queryGeneric({
  args:{key:v.string(),name:v.string()},
  handler:(ctx,a)=>{authorize(a.key); return entry(ctx,'state',a.name);},
});
export const beginRewind=mutationGeneric({
  args:{key:v.string(),chainId:v.number(),manager:v.string(),fromBlock:v.number()},
  handler:async(ctx,{key,chainId,manager,fromBlock})=>{
    authorize(key);
    const resource=chainId+'/'+manager,previous=await byKey(ctx,'dashboardRewinds',resource);
    if(previous){
      fromBlock=Math.min(fromBlock,previous.fromBlock);
      await ctx.db.patch(previous._id,{fromBlock});
    }else await ctx.db.insert('dashboardRewinds',{key:resource,chainId,manager,fromBlock});
    return fromBlock;
  },
});
export const endRewind=mutationGeneric({
  args:{key:v.string(),chainId:v.number(),manager:v.string(),fromBlock:v.number()},
  handler:async(ctx,{key,chainId,manager,fromBlock})=>{
    authorize(key);
    const row=await byKey(ctx,'dashboardRewinds',chainId+'/'+manager);
    if(row?.fromBlock===fromBlock)await ctx.db.delete(row._id);
  },
});
export const pendingRewinds=queryGeneric({
  args:{key:v.string()},
  handler:(ctx,{key})=>{authorize(key);return ctx.db.query('dashboardRewinds').take(100);},
});
export const commit = mutationGeneric({
  args:{key:v.string(),scope:v.string(),owner:v.optional(v.string()),fromBlock:v.number(),toBlock:v.number(),endHash:v.string(),meta:v.any(),pieces:v.array(v.any())},
  handler:async(ctx,a)=>{
    authorize(a.key);
    if (a.fromBlock<0 || a.toBlock<a.fromBlock) throw Error('Invalid block range');
    if (a.owner) {
      const lease = await ctx.db.query('leases').withIndex('resource',q=>q.eq('resource',a.scope.slice(0,a.scope.lastIndexOf('/')))).unique();
      if (!lease || lease.owner!==a.owner || lease.until<=Date.now()) throw Error('Collector lease expired');
    }
    const next = await ctx.db.query('spans').withIndex('end',q=>q.eq('scope',a.scope).gte('toBlock',a.fromBlock)).first();
    if (next && next.fromBlock<=a.toBlock) {
      if (next.fromBlock===a.fromBlock && next.toBlock===a.toBlock && next.endHash === a.endHash && next.meta.digest===a.meta.digest) return null;
      throw Error('Canonical range overlaps a previous commit');
    }
    const span = await ctx.db.insert('spans',{scope:a.scope,fromBlock:a.fromBlock,toBlock:a.toBlock,endHash:a.endHash,meta:a.meta});
    const pieces=[];
    for(const value of a.pieces)pieces.push(await ctx.db.insert('pieces',{span,value}));
    const control=await projection(ctx);
    if(control)await enqueueProjection(ctx,'addPiece',pieces,{...a.meta,projectionSpan:span,liveAppend:control.phase==='live'});
    return span;
  },
});
export const removeRange = mutationGeneric({
  args:{key:v.string(),scope:v.string(),fromBlock:v.number()},
  handler:async(ctx,a)=>{
    authorize(a.key);
    const row = await ctx.db.query('spans').withIndex('end',q=>q.eq('scope',a.scope).gte('toBlock',a.fromBlock)).first();
    if (!row) return null;
    const pieces=await ctx.db.query('pieces').withIndex('span',q=>q.eq('span',row._id)).collect();
    await enqueueProjection(ctx,'removePiece',pieces.map(p=>p._id),row.meta);
    await ctx.db.delete(row._id);
    return row._id;
  },
});
export const lease = mutationGeneric({
  args:{key:v.string(),resource:v.string(),owner:v.string(),release:v.boolean()},
  handler:async(ctx,a)=>{
    authorize(a.key);
    const now=Date.now(), row=await ctx.db.query('leases').withIndex('resource',q=>q.eq('resource',a.resource)).unique();
    if(a.release) {if(row?.owner===a.owner) await ctx.db.delete(row._id); return true;}
    if(row && row.owner!==a.owner && row.until>now) return false;
    const value={resource:a.resource,owner:a.owner,until:now+120_000};
    if(row) await ctx.db.patch(row._id,value); else await ctx.db.insert('leases',value);
    return true;
  },
});
export const daily = internalMutationGeneric({
  args:{},
  handler:async(ctx)=>write(ctx,'state','daily',{through:new Date(Date.now()-86400000).toISOString().slice(0,10)}),
});
export const reportPage=mutationGeneric({
  args:{key:v.string(),rows:v.array(v.any()),checkpoint:v.any()},
  handler:async(ctx,a)=>{
    authorize(a.key);
    const previous=(await entry(ctx,'state','external'))?.value;
    let added=0;
    for(const value of a.rows){
      const key=value.chainId+'/'+value.address;
      const existing=await entry(ctx,'reportedHooks',key);
      const doc={key,chain:value.chainId,address:value.address,search:[value.name,value.address].join(' '),value};
      if(existing)await ctx.db.patch(existing._id,doc);
      else {await ctx.db.insert('reportedHooks',doc);added++;}
    }
    const state={...previous,...a.checkpoint,collected:(previous?.collected||0)+added};
    await write(ctx,'state','external',state);
    return state;
  },
});
export const reported=queryGeneric({
  args:{key:v.string(),chain:v.union(v.number(),v.null()),address:v.string(),q:v.string(),cursor:v.union(v.string(),v.null()),limit:v.number()},
  handler:async(ctx,a)=>{
    authorize(a.key);
    if(a.address&&a.chain) return (await entry(ctx,'reportedHooks',a.chain+'/'+a.address))?.value||null;
    let rows;
    if(a.q) rows=ctx.db.query('reportedHooks').withSearchIndex('names',q=>a.chain?q.search('search',a.q).eq('chain',a.chain):q.search('search',a.q));
    else if(a.chain)rows=ctx.db.query('reportedHooks').withIndex('chainAddress',q=>q.eq('chain',a.chain));
    else rows=ctx.db.query('reportedHooks').withIndex('key');
    const result=await rows.paginate({cursor:a.cursor,numItems:a.limit});
    return {hooks:result.page.map(r=>r.value),nextCursor:result.isDone?null:result.continueCursor};
  },
});
