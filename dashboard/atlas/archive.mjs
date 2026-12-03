import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { buildSources, RangeSizeError } from '../indexer/sources.mjs';
import { normalizeLogs } from '../indexer/events.mjs';

export async function writeArtifact(file, data) {
  await mkdir(dirname(file),{recursive:true});
  const temporary=file+'.'+randomUUID()+'.tmp';
  await writeFile(temporary,JSON.stringify(data));
  await rename(temporary,file);
}

export function artifactDigest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

async function fromProviders(providers, run, signal) {
  const reasons=[];
  for(const provider of providers) {
    signal?.throwIfAborted();
    try{return await run(provider);}
    catch(error){reasons.push(provider.label+': '+String(error.message).replace(/https?:\/\/\S+/gi,'[endpoint]').slice(0,120));}
  }
  throw new Error(reasons.join(' / ') || 'No configured source for this chain');
}

// Keep the deployment's observation time separate from the edition's UTC cutoff.
export async function collectBoundary(manager, cutoff, {sourceFactory=buildSources,signal}={}) {
  const end=Math.floor(Date.parse(cutoff)/1000);
  if(!Number.isFinite(end))throw Error('Invalid snapshot cutoff');
  const {chain}=sourceFactory(manager,{signal,timeout:5500});
  const base={chainId:manager.chainId,cutoff:new Date(end*1000).toISOString()};
  try {
    return await fromProviders(chain,async provider=>{
      const finalized=await provider.block('finalized');
      let block=finalized,next=null;
      if(block.timestamp>end){
        let low=0,high=block.number;
        // A timestamp search also works on chains whose block times have changed.
        while(low<high){
          const middle=Math.ceil((low+high)/2);
          const item=await provider.block(middle);
          if(item.timestamp<=end)low=middle;else high=middle-1;
        }
        block=await provider.block(low);
        if(block.timestamp>end)throw Error('No finalized block existed by the cutoff');
        next=await provider.block(low+1);
        if(next.parentHash!==block.hash || next.timestamp<=end)throw Error('Cutoff successor disagrees with selected block');
      }
      return {...base,status:'finalized',number:block.number,hash:block.hash,timestamp:block.timestamp,
        source:provider.label,finalizedHead:finalized.number,successor:next,
        endsAtFinalizedHead:block.number===finalized.number};
    },signal);
  } catch(error){
    signal?.throwIfAborted();
    return {...base,status:'unavailable',reason:error.message};
  }
}

export async function mapWork(values, concurrency, run) {
  let index=0;
  const result=new Array(values.length);
  await Promise.all(Array.from({length:Math.min(concurrency,values.length)},async()=>{
    while(index<values.length){const position=index++;result[position]=await run(values[position],position);}
  }));
  return result;
}

export async function saveBoundaries(directory,managers,cutoff,{signal}={}) {
  const networks=[...new Map(managers.map(m=>[m.chainId,m])).values()];
  const boundaries=await mapWork(networks,5,async manager=>{
    const file=join(directory,'chains',manager.chainId+'.json');
    const prior=await readFile(file,'utf8').then(JSON.parse).catch(()=>null);
    if(prior?.status==='finalized' && prior.cutoff===cutoff)return prior;
    const item=await collectBoundary(manager,cutoff,{signal});
    await writeArtifact(file,item);
    return item;
  });
  await writeArtifact(join(directory,'boundaries.json'),boundaries);
  return boundaries;
}

async function logsWithin(provider, manager, range, from, to, signal) {
  signal?.throwIfAborted();
  try{return await provider.logs(manager.address,range.kind,from,to);}
  catch(error){
    if(!(error instanceof RangeSizeError) || from===to)throw error;
    const middle=Math.floor((from+to)/2);
    const left=await logsWithin(provider,manager,range,from,middle,signal);
    const right=await logsWithin(provider,manager,range,middle+1,to,signal);
    return left.concat(right);
  }
}

// Rehydrate all events in a previously committed range, including non-representative logs.
export async function archiveRange(manager, range, boundary, {sourceFactory=buildSources,signal}={}) {
  if(!boundary || boundary.status!=='finalized' || range.toBlock>boundary.number)throw Error('Range outside the verified edition boundary');
  if(!range.endHash || !Number.isSafeInteger(range.count))throw Error('Missing saved range hash or expected log count');
  const sources=sourceFactory(manager,{signal,timeout:6000});
  const header=await fromProviders(sources.chain,p=>p.block(range.toBlock),signal);
  if(header.hash!==range.endHash)throw Error('Saved block was replaced');
  const result=await fromProviders(sources.logs,async p=>{
    const raw=await logsWithin(p,manager,range,range.fromBlock,range.toBlock,signal);
    const records=normalizeLogs(raw,manager.address,range.kind,range.fromBlock,range.toBlock);
    if(records.length!==range.count)throw Error('Recovered events disagree with saved range count');
    return {records,source:p.label};
  },signal);
  const blocks=new Map();
  const heights=[...new Set(result.records.map(r=>r.blockNumber))];
  for(let first=0;first<heights.length;first+=20){
    const group=heights.slice(first,first+20);
    const bulk=sources.chain.filter(p=>typeof p.blocks==='function');
    if(group.length>1&&bulk.length){
      try{
        const rows=await fromProviders(bulk,async p=>{
          const results=await p.blocks(group);
          if(results.length!==group.length||!group.every(h=>results.some(b=>b.number===h)))throw Error('Incomplete block header batch');
          return results;
        },signal);
        for(const block of rows)blocks.set(block.number,block);
        continue;
      }catch{signal?.throwIfAborted();}
    }
    await mapWork(group,5,async height=>{
      const block=await fromProviders(sources.chain,p=>p.block(height),signal);
      blocks.set(height,block);
    });
  }
  const records=result.records.map(record=>{
    const block=blocks.get(record.blockNumber);
    if(block.hash!==record.blockHash)throw Error('Event no longer belongs to the canonical block');
    return {...record,chainId:manager.chainId,manager:manager.address,timestamp:block.timestamp};
  });
  return {chainId:manager.chainId,manager:manager.address,kind:range.kind,fromBlock:range.fromBlock,
    toBlock:range.toBlock,endHash:header.hash,records,source:result.source,digest:artifactDigest(records)};
}

export async function canonicalReceipt(manager,record,{sourceFactory=buildSources,signal}={}) {
  const {chain}=sourceFactory(manager,{signal,timeout:5000});
  const txHash=record.transactionHash??record.txHash;
  return fromProviders(chain,async p=>{
    const receipt=await p.receipt(txHash);
    const header=await p.block(Number(receipt.blockNumber));
    if(header.hash!==record.blockHash || receipt.blockHash?.toLowerCase()!==header.hash ||
       receipt.transactionHash?.toLowerCase()!==txHash || header.number!==record.blockNumber)throw Error('Receipt does not match its canonical event');
    const log=receipt.logs.find(l=>Number(l.logIndex)===record.logIndex);
    if(!log || log.removed || log.address.toLowerCase()!==manager.address.toLowerCase() ||
       (record.rawData && record.rawData!==log.data.toLowerCase()) ||
       (record.rawTopics && record.rawTopics.join()!==log.topics.map(t=>t.toLowerCase()).join()))throw Error('Receipt witness does not match the event');
    return {chainId:manager.chainId,header,source:p.label,receipt};
  },signal);
}
