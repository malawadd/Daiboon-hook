import { mutationGeneric,queryGeneric } from 'convex/server';
import { v } from 'convex/values';
import { packBytes,packMemberBytes,packMemberLimit } from '../atlas/blob-pack.mjs';
import { authorizeStorage } from './storageWrites.js';

const existing=(ctx,sha)=>ctx.db.query('atlasBlobs').withIndex('sha',q=>q.eq('sha',sha)).unique();
const valid=sha=>/^[0-9a-f]{64}$/.test(sha);
const prefixOf=sha=>sha.slice(0,2);
const prefixPages=(ctx,prefix)=>ctx.db.query('atlasBlobPackBuckets').withIndex('prefix',q=>q.eq('prefix',prefix));
const pageSize=256;
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');

export async function storedOriginal(ctx,sha){
  if(!valid(sha))return null;
  const standalone=await existing(ctx,sha);
  if(standalone)return standalone;
  for await(const page of prefixPages(ctx,prefixOf(sha))){
    const item=page.entries.find(entry=>entry.sha===sha);
    if(item)return item;
  }
  return null;
}

async function inventoryOfPacks(ctx,after){
  const table=ctx.db.query('atlasBlobPackBuckets');
  const pages=after?table.withIndex('prefix',q=>q.gte('prefix',prefixOf(after))):table.withIndex('prefix');
  const hashes=[];
  let prefix;
  for await(const page of pages){
    if(page.prefix!==prefix&&hashes.length>=pageSize)break;
    prefix=page.prefix;
    for(const entry of page.entries)if(after===null||entry.sha>after)hashes.push(entry.sha);
  }
  return hashes;
}

export const inventory=queryGeneric({
  args:{key:v.string(),after:v.union(v.string(),v.null())},
  handler:async(ctx,{key,after})=>{
    authorizeStorage(key);
    if(after!==null&&!valid(after))throw Error('Invalid evidence cursor');
    const table=ctx.db.query('atlasBlobs');
    const [rows,packed]=await Promise.all([
      (after?table.withIndex('sha',q=>q.gt('sha',after)):table.withIndex('sha')).take(pageSize),inventoryOfPacks(ctx,after),
    ]);
    const hashes=[...new Set([...rows.map(row=>row.sha),...packed])].sort().slice(0,pageSize);
    return {hashes,next:hashes.length===pageSize?hashes.at(-1):null};
  },
});

// Read each bucket once for the request. When the range of legacy rows is
// sparse, the range scan also avoids a lookup for each individual digest.
async function unsaved(ctx,hashes){
  return Promise.all([...Map.groupBy(hashes,prefixOf)].map(async([prefix,digests])=>{
    const pages=await prefixPages(ctx,prefix).collect();
    const present=new Set(pages.flatMap(page=>page.entries.map(entry=>entry.sha)));
    const missing=digests.filter(sha=>!present.has(sha)).sort();
    if(missing.length===0)return {prefix,pages,missing};
    const first=missing[0],last=missing.at(-1);
    const legacy=await ctx.db.query('atlasBlobs').withIndex('sha',q=>q.gte('sha',first).lte('sha',last)).take(missing.length+1);
    const legacyHashes=new Set(legacy.map(row=>row.sha));
    const unresolved=missing.filter(sha=>!legacyHashes.has(sha));
    if(legacy.length<=missing.length)return {prefix,pages,missing:unresolved};
    const end=legacy.at(-1).sha;
    const checked=await Promise.all(unresolved.map(async sha=>sha>end&&await existing(ctx,sha)?null:sha));
    return {prefix,pages,missing:checked.filter(Boolean)};
  }));
}

export const missing=queryGeneric({
  args:{key:v.string(),hashes:v.array(v.string())},
  handler:async(ctx,{key,hashes})=>{
    authorizeStorage(key);
    if(hashes.length>packMemberLimit||hashes.some(sha=>!valid(sha)))throw Error('Invalid evidence lookup batch');
    return (await unsaved(ctx,new Set(hashes))).flatMap(group=>group.missing);
  },
});

export const savePack=mutationGeneric({
  args:{key:v.string(),data:v.bytes(),members:v.array(v.object({sha:v.string(),bytes:v.number()}))},
  handler:async(ctx,{key,data,members})=>{
    authorizeStorage(key);
    if(!members.length||members.length>packMemberLimit||data.byteLength>packBytes)throw Error('Invalid evidence pack size');
    const originals=new Map();
    const body=new Uint8Array(data);
    let offset=0;
    for(const {sha,bytes} of members){
      if(!valid(sha)||originals.has(sha)||!Number.isSafeInteger(bytes)||bytes<0||bytes>packMemberBytes||offset+bytes>body.byteLength)
        throw Error('Invalid evidence pack member');
      originals.set(sha,body.subarray(offset,offset+bytes));
      offset+=bytes;
    }
    if(offset!==body.byteLength)throw Error('Evidence pack has unclaimed bytes');
    await Promise.all([...originals].map(async([sha,bytes])=>{
      const actual=hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
      if(actual!==sha)throw Error('Native pack member digest disagrees with the edition');
    }));

    const groups=await unsaved(ctx,originals.keys());
    const retained=groups.flatMap(group=>group.missing);
    if(!retained.length)return;
    const slices=retained.map(sha=>originals.get(sha));
    const storage=await ctx.storage.store(new Blob(slices,{type:'application/octet-stream'}));
    offset=0;
    for(const {prefix,pages,missing} of groups){
      if(!missing.length)continue;
      const entries=missing.map(sha=>{
        const bytes=originals.get(sha).byteLength;
        const item={sha,storage,offset,bytes};
        offset+=bytes;
        return item;
      });
      const last=pages.at(-1);
      if(last&&last.entries.length<pageSize){
        const extra=entries.splice(0,pageSize-last.entries.length);
        await ctx.db.patch(last._id,{entries:[...last.entries,...extra]});
      }
      if(entries.length)await ctx.db.insert('atlasBlobPackBuckets',{prefix,entries});
    }
  },
});

export const prepare=mutationGeneric({
  args:{key:v.string(),hashes:v.array(v.string())},
  handler:async(ctx,{key,hashes})=>{
    authorizeStorage(key);
    if(hashes.length>40||hashes.some(sha=>!valid(sha)))throw Error('Invalid evidence upload batch');
    const jobs=[];
    for(const sha of new Set(hashes))if(!await storedOriginal(ctx,sha))jobs.push({sha,url:await ctx.storage.generateUploadUrl()});
    return jobs;
  },
});
export const confirm=mutationGeneric({
  args:{key:v.string(),files:v.array(v.object({sha:v.string(),storage:v.id('_storage')}))},
  handler:async(ctx,{key,files})=>{
    authorizeStorage(key);
    if(files.length>40)throw Error('Invalid confirmation batch');
    for(const {sha,storage} of files){
      const record=await ctx.db.system.get('_storage',storage);
      const actual=record&&Array.from(atob(record.sha256),c=>c.charCodeAt(0).toString(16).padStart(2,'0')).join('');
      if(!valid(sha)||actual!==sha)throw Error('Native file digest disagrees with the edition');
      if(!await storedOriginal(ctx,sha))await ctx.db.insert('atlasBlobs',{sha,storage,bytes:record.size});
    }
  },
});
export const locate=queryGeneric({
  args:{key:v.string(),sha:v.string()},
  handler:async(ctx,{key,sha})=>{
    authorizeStorage(key);
    const item=valid(sha)?await existing(ctx,sha):null;
    return item?await ctx.storage.getUrl(item.storage):null;
  },
});

export const locateOriginal=queryGeneric({
  args:{key:v.string(),sha:v.string()},
  handler:async(ctx,{key,sha})=>{
    authorizeStorage(key);
    const item=await storedOriginal(ctx,sha);
    if(!item)return null;
    const url=await ctx.storage.getUrl(item.storage);
    if(!url)throw Error('The native evidence file is unavailable');
    return {url,bytes:item.bytes,...(item.offset===undefined?{}:{offset:item.offset})};
  },
});
