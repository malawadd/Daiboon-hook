import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { makeFunctionReference } from 'convex/server';
import { archiveRange, artifactDigest, canonicalReceipt, mapWork, saveBoundaries, writeArtifact } from './archive.mjs';
import { receiptWitness } from './event-history.mjs';
import { buildSources } from '../indexer/sources.mjs';
import { captureReserves } from './reserve-archive.mjs';

const readSaved=file=>readFile(file,'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return null;throw error;});

export async function freezeRanges(directory,managers,cutoff,query){
  const file=join(directory,'ranges.json'),saved=await readSaved(file);
  if(saved){
    if(saved.cutoff!==cutoff)throw Error('This archive belongs to another cutoff');
    return saved.ranges;
  }
  const scopes=managers.flatMap(m=>['activity','initialize'].map(kind=>({chainId:m.chainId,manager:m.address.toLowerCase(),kind})));
  const ranges=(await mapWork(scopes,4,async scope=>{
    const results=[];
    let after=-1;
    do{
      const rows=await query(makeFunctionReference('census:ranges'),{scope:[scope.chainId,scope.manager,scope.kind].join('/'),after});
      for(const row of rows){
        if(row.meta.endTimestamp>Date.parse(cutoff)/1000)continue;
        results.push({...scope,fromBlock:row.fromBlock,toBlock:row.toBlock,endHash:row.endHash,count:row.meta.count,source:row.meta.source});
      }
      if(rows.length<500)break;
      if(rows.at(-1).fromBlock<=after)throw Error('Saved range cursor did not advance');
      after=rows.at(-1).fromBlock;
    }while(true);
    return results;
  })).flat();
  await writeArtifact(file,{cutoff,ranges});
  return ranges;
}

export function archiveDirectory(dataDir,catalog){
  const id=catalog.inventoryHash;
  if(!/^[0-9a-f]{64}$/.test(id))throw Error('Invalid cohort digest');
  const cutoff=catalog.projectionAsOf;
  if(!Number.isSafeInteger(cutoff))throw Error('Invalid archive cutoff');
  return join(dataDir,'atlas','archives',id,String(cutoff));
}

export function archiveOriginalFile(directory,row){
  const span=/^\d+\/0x[a-f0-9]{40}\/(initialize|activity)\/\d+-\d+$/;
  const receipt=/^\d+\/0x[a-f0-9]{64}\/0x[a-f0-9]{64}$/;
  if(row.kind==='span'&&span.test(row.key))return join(directory,'spans',row.key+'.json');
  if(row.kind==='receipt'&&receipt.test(row.key))return join(directory,'receipts',row.key+'.json');
  throw Error('Invalid original archive coordinates');
}

async function recoverManagerRange(manager,range,boundary,options,directory){
  try{
    return await archiveRange(manager,range,boundary,options);
  }catch(logError){
    options.signal?.throwIfAborted();
    if(manager.chainId!==56)throw logError;
    // The BNB public RPC also exposes complete receipts by block. Bind their
    // tries to the saved headers before using them to replace a missing range.
    const {collectBscReceiptRange,retainBscReceiptRange}=await import('./recover-bsc-receipts.mjs');
    try{
      const checked=await collectBscReceiptRange({range,boundary,signal:options.signal});
      await retainBscReceiptRange(directory,checked);
      return checked.span;
    }catch(receiptError){
      options.signal?.throwIfAborted();
      throw Error(logError.message+' / Canonical block receipts: '+receiptError.message);
    }
  }
}

export async function recoverArchive({directory,managers,ranges,boundaries,detail={},signal,retainedOnly=false,lastReport,
  receiptScopes=[],onProgress=()=>{},recover=recoverManagerRange,getReceipt=canonicalReceipt,parallelism=4}) {
  if(!retainedOnly)await mkdir(directory,{recursive:true});
  const rangeErrors=new Map(lastReport?.rangeGaps?.map(gap=>[gap.range,gap.reason]));
  const receiptErrors=new Map(lastReport?.receiptGaps?.map(gap=>[gap.key,gap.reason]));
  const network=new Map(boundaries.map(item=>[item.chainId,item]));
  const managerById=new Map(managers.map(item=>[item.chainId+'/'+item.address.toLowerCase(),item]));
  const sourceCache=new Map(),pools=new Set();
  function sourceFactory(manager,options){
    if(!sourceCache.has(manager.chainId)){
      const family=buildSources(manager,{...options,minimumRequestInterval:150});
      for(const provider of family.chain){
        const read=provider.block,headers=new Map();
        provider.block=async number=>{
          if(typeof number!=='number')return read(number);
          if(!headers.has(number)){
            if(headers.size>=8192)headers.delete(headers.keys().next().value);
            headers.set(number,read(number).catch(e=>{headers.delete(number);throw e;}));
          }
          return headers.get(number);
        };
      }
      sourceCache.set(manager.chainId,family);
    }
    return sourceCache.get(manager.chainId);
  }
  async function byChain(items,id,run){
    const groups=Map.groupBy(items,id);
    return mapWork([...groups.values()],parallelism,async group=>{for(const item of group)await run(item);});
  }
  for(const [id,row] of Object.entries(detail))for(const p of row.pools??[]){
    if(p.poolId && p.manager)pools.add(id.split('/')[0]+'/'+p.manager.toLowerCase()+'/'+p.poolId.toLowerCase());
  }
  const cohort=new Set(receiptScopes);
  const ledger={ranges:ranges.length,recovered:0,knownEmpty:0,events:0,receipts:0,rangeGaps:[],receiptGaps:[],originals:[]};
  const rawTx=new Map(), spanTransactions=new Map(), declaredHooks=new Map();
  // Process declarations first so every recovered attachment can identify later activity.
  for(const kind of ['initialize','activity']){
    const part=ranges.filter(r=>r.kind===kind);
    await byChain(part,range=>range.chainId,async range=>{
      signal?.throwIfAborted();
      const key=range.chainId+'/'+range.manager;
      const manager=managerById.get(key);
      const item=key+'/'+kind+'/'+range.fromBlock+'-'+range.toBlock;
      const boundary=network.get(range.chainId);
      if(boundary?.status!=='finalized'||range.toBlock>boundary.number||!/^0x[a-f0-9]{64}$/i.test(range.endHash??'')||
        range.toBlock===boundary.number&&boundary.hash&&boundary.hash.toLowerCase()!==range.endHash.toLowerCase()){
        ledger.rangeGaps.push({range:item,reason:'The saved range has no matching finalized edition boundary or endpoint hash'});
        return;
      }
      // Empty retained spans have an existing count and hash, with no discarded logs to recover.
      if(range.count===0){ledger.knownEmpty++;return;}
      const file=join(directory,'spans',item+'.json');
      try {
        const stored=await readSaved(file);
        if(stored && stored.endHash!==range.endHash)throw Error('Archived range has a different block hash');
        if(retainedOnly&&!stored)throw Error(rangeErrors.get(item)??'Original log range was unavailable when the edition was prepared');
        const span=stored??await recover(manager,range,boundary,{signal,sourceFactory},directory);
        if(span.records?.length!==range.count||artifactDigest(span.records)!==span.digest)throw Error('Archived records differ from their frozen count or checksum');
        if(!stored)await writeArtifact(file,span);
        ledger.originals.push({kind:'span',key:item,sha:artifactDigest(span),count:span.records.length});
        ledger.recovered++;ledger.events+=span.records.length;
        for(const log of span.records){
          const pool=key+'/'+log.poolId;
          if(kind==='initialize'){
            declaredHooks.set(pool,log.hook);
            if(cohort.has(range.chainId+'/'+log.hook))pools.add(pool);
          }
          const transaction=range.chainId+'/'+log.blockHash+'/'+log.transactionHash;
          if(pools.has(pool))rawTx.set(transaction,{manager,log});
          // A single transaction can touch several pools. Keep the least
          // certain outside-cohort link when none of its legs is in scope.
          const hook=declaredHooks.get(pool);
          const scope=hook==null?2:/^0x0{40}$/i.test(hook)?0:1;
          const previous=spanTransactions.get(transaction);
          if(!previous||scope>previous.scope)spanTransactions.set(transaction,{scope,log,manager});
        }
      }catch(error){
        signal?.throwIfAborted();
        ledger.rangeGaps.push({range:item,reason:error.message});
      }
      if((ledger.recovered+ledger.rangeGaps.length)%25===0)onProgress({...ledger,rangeGaps:ledger.rangeGaps.length,receiptGaps:ledger.receiptGaps.length});
    });
  }
  for(const row of Object.values(detail))for(const log of [...(row.recent??[]),...(row.pools??[])]){
    const txHash=log.transactionHash??log.txHash,chainId=log.chainId??row.hook.chainId;
    const manager=managerById.get(chainId+'/'+log.manager?.toLowerCase());
    const boundary=network.get(chainId);
    if(manager && boundary?.status==='finalized' && log.blockNumber<=boundary.number && txHash && log.blockHash)
      if(!rawTx.has(chainId+'/'+log.blockHash+'/'+txHash))rawTx.set(chainId+'/'+log.blockHash+'/'+txHash,{manager,log});
  }
  await byChain([...rawTx.entries()],entry=>entry[1].manager.chainId,async ([key,{manager,log}])=>{
    signal?.throwIfAborted();
    const file=join(directory,'receipts',key+'.json');
    try{
      let saved=await readSaved(file);
      const found=Boolean(saved);
      if(!found&&retainedOnly)throw Error(receiptErrors.get(key)??'Original receipt was unavailable when the edition was prepared');
      if(!found)saved=await getReceipt(manager,log,{signal,sourceFactory});
      const original=saved.receipt?.logs?.find(entry=>Number(entry.logIndex)===log.logIndex);
      // Older census rows retain coordinates and an emitter; raw spans also bind topics and data.
      if(!original||!receiptWitness({...log,chainId:manager.chainId,manager:manager.address,
        transactionHash:log.transactionHash??log.txHash,rawTopics:log.rawTopics??original.topics,
        rawData:log.rawData??original.data},saved))throw Error('Original receipt disagrees with the retained event');
      if(!found)await writeArtifact(file,saved);
      ledger.originals.push({kind:'receipt',key,sha:artifactDigest(saved)});
      ledger.receipts++;
    }catch(error){
      signal?.throwIfAborted();ledger.receiptGaps.push({key,reason:error.message});
    }
  });
  const labels=['hookless','otherHook','unresolvedPool'];
  const receiptScope={spanTransactions:spanTransactions.size,targets:rawTx.size,spanTargets:0,
    outside:{hookless:0,otherHook:0,unresolvedPool:0},additionalOriginals:0};
  const outside=[];
  for(const [key,item] of spanTransactions){
    if(rawTx.has(key)){receiptScope.spanTargets++;continue;}
    receiptScope.outside[labels[item.scope]]++;
    outside.push([key,item]);
  }
  const directories=new Map();
  await byChain(outside,entry=>entry[1].manager.chainId,async ([key,{manager,log,scope}])=>{
    let blocks=directories.get(manager.chainId);
    if(!blocks){
      const names=await readdir(join(directory,'receipts',String(manager.chainId))).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
      directories.set(manager.chainId,blocks=new Set(names));
    }
    if(!blocks.has(log.blockHash))return;
    const saved=await readSaved(join(directory,'receipts',key+'.json'));
    if(saved&&receiptWitness({...log,chainId:manager.chainId,manager:manager.address},saved)){
      ledger.originals.push({kind:'receipt',key,sha:artifactDigest(saved),scope:labels[scope]});
      receiptScope.additionalOriginals++;
    }
  });
  ledger.receiptScope=receiptScope;
  ledger.originals.sort((a,b)=>a.kind.localeCompare(b.kind)||a.key.localeCompare(b.key));
  if(!retainedOnly)await writeArtifact(join(directory,'coverage.json'),ledger);
  return ledger;
}

export function buildArchive({dataDir,query,recover=true}) {
  const active=new Map();
  const build=async ({catalog,context,detailSource,signal,waitForRecovery=false,directory=archiveDirectory(dataDir,catalog)})=>{
    const managers=context.coverage.managers;
    const cutoff=catalog.cutoffAt??new Date(catalog.projectionAsOf*1000).toISOString();
    const existing=await readSaved(join(directory,'..','boundaries.json'));
    const reuse=existing?.length===new Set(managers.map(m=>m.chainId)).size && existing.every(row=>row.cutoff===cutoff);
    const [boundaries,ranges]=await Promise.all([reuse?existing:saveBoundaries(directory,managers,cutoff,{signal}),freezeRanges(directory,managers,cutoff,query)]);
    if(reuse)await writeArtifact(join(directory,'boundaries.json'),boundaries);
    const held=await readSaved(join(dataDir,'atlas','baseline-catalog.json'));
    const isBaseline=held?.inventoryHash===catalog.inventoryHash && held?.projectionAsOf===catalog.projectionAsOf;
    const detail=detailSource?.details??(isBaseline?(await readSaved(join(dataDir,'atlas','baseline-details-all.json')))?.details??{}:{});
    const coverage=await readSaved(join(directory,'coverage.json'))??{status:'recovering',ranges:ranges.length,events:0,receipts:0};
    // Only this explicitly invoked build starts a worker. The edition keeps the
    // captured coverage; a later manual revision can incorporate newly recovered logs.
    if(recover && !active.has(directory) && (coverage.status==='recovering'||coverage.rangeGaps?.length||coverage.receiptGaps?.length)){
      const job=recoverArchive({directory,managers,boundaries,ranges,detail,signal,
        receiptScopes:catalog.hooks.map(h=>h.chainId+'/'+h.address.toLowerCase()),
        onProgress:state=>console.info('Atlas evidence recovery',state.recovered,'ranges,',state.events,'events')})
        .catch(error=>{if(!signal?.aborted)console.error('Atlas evidence recovery stopped:',error.message);}).finally(()=>active.delete(directory));
      active.set(directory,job);
    }
    const reserveJob=directory+'/reserves';
    if(recover&&!active.has(reserveJob)){
      active.set(reserveJob,captureReserves(directory,detail,boundaries,{signal}).catch(error=>{
        if(!signal?.aborted)console.error('Atlas reserve capture stopped:',error.message);
      }).finally(()=>active.delete(reserveJob)));
    }
    if(waitForRecovery){
      await Promise.all([active.get(directory),active.get(reserveJob)]);
      signal?.throwIfAborted();
      return {directory,boundaries,coverage:await readSaved(join(directory,'coverage.json'))??coverage};
    }
    const retained=await recoverArchive({directory,managers,boundaries,ranges,detail,signal,retainedOnly:true,
      lastReport:coverage,receiptScopes:catalog.hooks.map(h=>h.chainId+'/'+h.address.toLowerCase())});
    return {directory,boundaries,coverage:retained};
  };
  build.drain=()=>Promise.allSettled(active.values());
  return build;
}
