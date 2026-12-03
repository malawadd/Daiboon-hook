import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { artifactDigest, mapWork, writeArtifact } from './archive.mjs';
import { compareCoreSwaps } from '../comparison.mjs';

const read=file=>readFile(file,'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
const poolKey=r=>[r.chainId,r.manager,r.poolId].join('/').toLowerCase();
const hookKey=r=>r.chainId+':'+r.hook.toLowerCase();
const idFor=r=>'log:'+r.chainId+':'+r.transactionHash+':'+r.logIndex;

export function receiptWitness(event, saved) {
  const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
  const receipt=saved?.receipt;
  if(saved?.chainId!==event.chainId || saved?.header?.number!==event.blockNumber ||
    !same(saved?.header?.hash,event.blockHash)||!same(receipt?.blockHash,event.blockHash)||
    !same(receipt?.transactionHash,event.transactionHash))return null;
  const log=receipt.logs?.find(l=>Number(l.logIndex)===event.logIndex);
  if(!log||log.removed||!same(log.address,event.manager)||!Array.isArray(event.rawTopics)||
    !same(log.data,event.rawData)||log.topics?.length!==event.rawTopics.length||
    !event.rawTopics.every((t,i)=>same(t,log.topics[i])))return null;
  return log;
}

export function receiptFile(directory,event) {
  if(!Number.isSafeInteger(event.chainId)||event.chainId<=0||
    ![event.transactionHash,event.blockHash].every(value=>/^0x[0-9a-f]{64}$/i.test(value??'')))return null;
  return join(directory,'receipts',String(event.chainId),event.blockHash.toLowerCase(),event.transactionHash.toLowerCase()+'.json');
}

export async function indexEventHistory({root,archiveKey,catalog,details,cutoff,signal}){
  if(!/^[0-9a-f]{64}\/\d+$/.test(archiveKey??''))return {};
  const directory=join(root,'archives',archiveKey);
  const rangeList=await read(join(directory,'ranges.json'));
  if(!rangeList)return {};
  const end=Math.floor(Date.parse(cutoff)/1000);
  const pools=new Map(),catalogIds=new Set(catalog.hooks.map(h=>h.chainId+':'+h.address.toLowerCase()));
  for(const profile of Object.values(details.details??{}))for(const pool of profile.pools??[]){
    if(pool.poolId&&pool.manager&&pool.hook&&Number.isFinite(pool.timestamp)&&pool.timestamp<=end)pools.set(poolKey(pool),pool);
  }
  const all=[];
  await mapWork(rangeList.ranges.filter(r=>r.count>0),8,async range=>{
    signal?.throwIfAborted();
    const span=await read(join(directory,'spans',String(range.chainId),range.manager,range.kind,range.fromBlock+'-'+range.toBlock+'.json'));
    if(!span)return;
    if(span.endHash!==range.endHash||artifactDigest(span.records)!==span.digest)throw Error('Archived event range failed its integrity check');
    for(const original of span.records){
      if(!Number.isSafeInteger(original.timestamp)||original.timestamp>end)continue;
      const record={...original,id:idFor(original),event:original.event??'Initialize'};
      if(record.event==='Initialize')pools.set(poolKey(record),record);
      all.push(record);
    }
  });
  all.sort((a,b)=>a.timestamp-b.timestamp||a.chainId-b.chainId||a.blockNumber-b.blockNumber||a.logIndex-b.logIndex);
  const grouped=new Map();
  for(const r of all){
    const pool=pools.get(poolKey(r));if(!pool)continue;
    const id=hookKey(pool);if(!catalogIds.has(id))continue;
    if(!grouped.has(id))grouped.set(id,new Map());
    grouped.get(id).set(r.id,r);
  }
  const transactions=Map.groupBy([...grouped.values()].flatMap(records=>[...records.values()]),
    row=>[row.chainId,row.blockHash,row.transactionHash].join('/'));
  await mapWork([...transactions.values()],12,async events=>{
    signal?.throwIfAborted();
    const file=receiptFile(directory,events[0]);
    const saved=file&&await read(file);
    if(!saved)return;
    const digest=artifactDigest(saved);
    for(const event of events)if(receiptWitness(event,saved))event.receiptHash=digest;
  });
  const chains=Map.groupBy(all.filter(r=>r.event==='Swap'),r=>r.chainId),output={};
  await mapWork([...grouped],4,async ([id,matched])=>{
    signal?.throwIfAborted();
    const [network,address]=id.split(':'),chainId=Number(network);
    const rows=[...matched.values()].reverse(),chunks=[],days={};
    for(const item of rows){
      const day=new Date(item.timestamp*1000).toISOString().slice(0,10);
      const bin=days[day]??={};bin[item.event]=(bin[item.event]??0)+1;
    }
    for(let start=0;start<rows.length;start+=50){
      const records=rows.slice(start,start+50);
      const sha=artifactDigest(records);
      await writeArtifact(join(root,'event-library',sha.slice(0,2),sha+'.json'),records);
      chunks.push({sha,count:records.length,newest:records[0].timestamp,oldest:records.at(-1).timestamp});
    }
    const range={from:catalog.range.from,to:Math.min(end,catalog.range.to)};
    const comparison=compareCoreSwaps({observations:chains.get(chainId)??[],pools,address,chainId,range});
    const ids=new Set(comparison.examples.flatMap(pair=>[pair.hookEvent,pair.controlEvent]));
    const witnesses=(chains.get(chainId)??[]).filter(row=>ids.has(row.id)).map(row=>({...row,hook:pools.get(poolKey(row))?.hook}));
    output[id]={count:rows.length,chunks,days,comparison:{...comparison,range,scope:'Recovered canonical swap legs with known pools',witnesses}};
  });
  return output;
}

export async function readHistoryPage(root,history,index,day,blobStore){
  if(!Number.isSafeInteger(index)||index<0)throw Object.assign(Error('Invalid event history page'),{status:400});
  if(day && (!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day))throw Object.assign(Error('Invalid UTC day'),{status:400});
  const start=day?Date.parse(day)/1000:0,end=day?start+86400:Infinity;
  const parts=(history?.chunks??[]).filter(part=>part.newest>=start&&part.oldest<end);
  const part=parts[index];
  const count=day?Object.values(history?.days?.[day]??{}).reduce((a,b)=>a+b,0):history?.count??0;
  if(!part)return {events:[],count,next:null};
  let events=await read(join(root,'event-library',part.sha.slice(0,2),part.sha+'.json')).catch(error=>{if(blobStore&&error instanceof SyntaxError)return null;throw error;});
  if((!events||artifactDigest(events)!==part.sha)&&blobStore){
    const bytes=await blobStore.bytes(part.sha);
    if(bytes)events=JSON.parse(bytes);
  }
  if(!events||artifactDigest(events)!==part.sha)throw Object.assign(Error('Captured event evidence failed its checksum'),{status:409});
  return {events:events.filter(r=>r.timestamp>=start&&r.timestamp<end),count,next:index+1<parts.length?index+1:null};
}

export async function inspectHistoryReceipt(root,archive,events,id,blobStore) {
  const event=events.find(row=>row.id===id);
  if(!event)throw Object.assign(Error('Choose an event on this edition page.'),{status:404});
  const file=/^[0-9a-f]{64}\/\d+$/.test(archive??'')&&receiptFile(join(root,'archives',archive),event);
  if(!event.receiptHash||!file)return {id,status:'unavailable',reason:'Only the original event was retained for this row in this edition.'};
  let packet=await read(file).catch(error=>{if(blobStore&&error instanceof SyntaxError)return null;throw error;});
  if((!packet||artifactDigest(packet)!==event.receiptHash)&&blobStore){
    const bytes=await blobStore.bytes(event.receiptHash);if(bytes)packet=JSON.parse(bytes);
  }
  if(!packet||artifactDigest(packet)!==event.receiptHash||!receiptWitness(event,packet))throw Object.assign(Error('Archived receipt does not match the selected event.'),{status:409});
  return {id,status:'verified',source:packet.source,receipt:packet.receipt,logIndex:event.logIndex};
}
