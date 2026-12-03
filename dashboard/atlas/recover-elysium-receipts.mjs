import { appendFile,readFile } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { artifactDigest,mapWork,writeArtifact } from './archive.mjs';
import { archiveOriginalFile } from './backfill.mjs';
import { contentHash } from './edition-capture.mjs';
import { receiptWitness } from './event-history.mjs';

const chainId=99901;
const providers={kinetiq:'https://rpc.elysium.kinetiq.xyz',elyscan:'https://rpc.elyscan.live'};
const manager='0xe2e105d3f7209a9da11f83ccf3e7398a753823f1';
const hash=/^0x[a-f0-9]{64}$/;
const read=async path=>JSON.parse(await readFile(path,'utf8'));
const blockTag=number=>'0x'+number.toString(16);
const requiredBytes=log=>Array.isArray(log.rawTopics)&&log.rawTopics.length>0&&typeof log.rawData==='string';
const receiptKey=event=>chainId+'/'+event.blockHash+'/'+event.transactionHash;

export function proofOfReceipt(receipt,header,entry){
  if(!receipt||!header||Number(receipt.status)!==1||Number(receipt.blockNumber)!==header.number
    ||receipt.transactionHash!==entry.txHash||receipt.blockHash!==header.hash
    ||header.number!==entry.blockNumber||header.hash!==entry.blockHash||!Array.isArray(receipt.logs))return false;
  if(receipt.logs.some(log=>log.removed||log.blockHash!==header.hash||log.transactionHash!==entry.txHash||Number(log.blockNumber)!==header.number
    ||!Number.isSafeInteger(Number(log.logIndex)))||new Set(receipt.logs.map(log=>Number(log.logIndex))).size!==receipt.logs.length)return false;
  return entry.events.length>0&&entry.events.every(event=>receiptWitness(event,{chainId,receipt,header}));
}

export async function elysiumRecoveryPlan(root,edition,{includeRetained=false}={}){
  if(!/^[a-z0-9-]+$/.test(edition))throw Error('Choose a sealed edition ID');
  const folder=join(root,'editions',edition);
  const [manifest,archive,detail]=await Promise.all(['manifest.json','archive.json','detail-source.json'].map(name=>read(join(folder,name))));
  if(!hash.test('0x'+manifest.hash)||!/^[a-f0-9]{64}\/\d+$/.test(archive.receiptArchive??'')
    ||!archive.receiptArchive.startsWith(manifest.inventoryHash+'/')
    ||!/^[a-f0-9]{64}$/.test(archive.coverage?.proof??'')
    ||(manifest.inputs.archive&&contentHash(archive)!==manifest.inputs.archive)
    ||(manifest.inputs.details&&contentHash(detail)!==manifest.inputs.details))throw Error('The original coverage inputs are incomplete or modified');
  const directory=join(root,'archives',archive.receiptArchive);
  const report=await read(join(directory,'reports',archive.coverage.proof+'.json'));
  if(artifactDigest(report)!==archive.coverage.proof)throw Error('The sealed receipt gap report no longer matches');
  const boundary=archive.boundaries.find(row=>row.chainId===chainId&&row.status==='finalized');
  if(!boundary||!hash.test(boundary.hash))throw Error('The edition lacks a finalized Elysium boundary');
  const gaps=report.receiptGaps.filter(row=>row.key.startsWith(chainId+'/'));
  const originals=includeRetained?report.originals.filter(row=>row.kind==='receipt'&&row.key.startsWith(chainId+'/')):[];
  const targets=new Map([...gaps,...originals].map(({key,sha})=>{
    const [,blockHash,txHash]=key.split('/');
    if(!hash.test(blockHash)||!hash.test(txHash))throw Error('Invalid frozen receipt ID '+key);
    return [key,{key,blockHash,txHash,originalSha:sha??null,events:new Map()}];
  }));
  const pools=new Map();
  function include(log){
    if(!requiredBytes(log))return;
    const index=Number(log.logIndex),blockNumber=Number(log.blockNumber);
    if(!Number.isSafeInteger(index)||!Number.isSafeInteger(blockNumber))return;
    const target=targets.get(receiptKey(log));
    if(!target)return;
    if(blockNumber>boundary.number||(blockNumber===boundary.number&&log.blockHash!==boundary.hash))throw Error('Frozen receipt outside the edition boundary');
    const prior=target.events.get(index);
    if(prior&&(prior.rawData!==log.rawData||prior.rawTopics.join()!==log.rawTopics.join()))throw Error('Conflicting frozen receipt witness '+target.key);
    if(target.blockNumber!=null&&target.blockNumber!==blockNumber)throw Error('Conflicting frozen block height '+target.key);
    target.blockNumber=blockNumber;
    target.events.set(index,log);
  }
  for(const [id,profile] of Object.entries(detail.details)){
    if(!id.startsWith(chainId+'/'))continue;
    for(const pool of profile.pools??[]){
      if(pool.manager!==manager)continue;
      pools.set(pool.poolId,pool);
      include({...pool,event:'Initialize'});
    }
    for(const event of profile.recent??[])include({...event,manager:event.manager??manager});
  }
  for(const span of report.originals.filter(row=>row.kind==='span'&&row.key.startsWith(chainId+'/'+manager+'/'))){
    const original=await read(archiveOriginalFile(directory,span));
    if(original.records.length!==span.count||artifactDigest(original)!==span.sha)throw Error('Frozen span digest differs in '+span.key);
    for(const event of original.records){
      if(original.kind==='initialize')pools.set(event.poolId,event);
      include({...event,event:original.kind==='initialize'?'Initialize':event.event});
    }
  }
  const entries=[...targets.values()].map(target=>({...target,events:[...target.events.values()]}));
  const unbound=entries.filter(row=>!row.events.length).map(row=>row.key);
  const blocks=[...Map.groupBy(entries.filter(row=>row.events.length),row=>row.blockNumber).entries()]
    .sort((a,b)=>b[0]-a[0]).map(([number,rows])=>{
      const hash=rows[0].blockHash;
      if(rows.some(row=>row.blockHash!==hash))throw Error('Multiple hashes at frozen block '+number);
      return {number,hash,rows};
    });
  return {archive,directory,boundary,proof:archive.coverage.proof,gaps:gaps.length,blocks,unbound,pools};
}

function client(endpoint,signal,spacing){
  const baseSpacing=spacing;
  let id=0,next=0;
  let successful=0;
  const request=(method,params)=>({jsonrpc:'2.0',id:++id,method,params});
  const throttled=row=>row?.error?.code===429||row?.error?.code===-32005||/rate limit|too many requests/i.test(row?.error?.message??'');
  function coolDown(retry){
    spacing=Math.min(8000,Math.round(spacing*1.5));successful=0;
    next=Math.max(next,Date.now()+Math.max(retry,spacing));
  }
  async function send(batch,depth=0){
    let failure;
    for(let attempt=0;attempt<3;attempt++){
      signal.throwIfAborted();
      await delay(Math.max(0,next-Date.now()),undefined,{signal});
      next=Date.now()+spacing;
      try {
        const response=await fetch(endpoint,{method:'POST',body:JSON.stringify(batch),
          headers:{'content-type':'application/json'},signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])});
        if(response.status===429||response.status===503){
          const header=response.headers.get('retry-after'),seconds=Number(header),time=Date.parse(header??'');
          coolDown(seconds>0?1000*seconds:Number.isFinite(time)?time-Date.now():15000*(attempt+1));
        }
        if(!response.ok)throw Error('RPC HTTP '+response.status);
        const body=await response.json();
        const rows=new Map((Array.isArray(body)?body:[body]).map(row=>[row.id,row]));
        const delayed=batch.filter(query=>throttled(rows.get(query.id))||!rows.has(query.id)&&throttled(body));
        if(delayed.length&&depth<2){
          const retry=Math.max(...delayed.map(query=>Number(rows.get(query.id)?.error?.data?.retryAfter)||0));
          coolDown(Math.max(15000*(depth+1),retry*1000));
          const retried=await send(delayed,depth+1);
          for(const [index,query] of delayed.entries())rows.set(query.id,retried[index]);
        }
        if(!delayed.length&&depth===0&&++successful===25){
          spacing=Math.max(baseSpacing,Math.round(spacing*0.9));successful=0;
        }
        return batch.map(query=>rows.get(query.id)??{error:body.error??{message:'RPC batch omitted the response'}});
      }catch(error){
        signal.throwIfAborted();
        failure=error;
        next=Math.max(next,Date.now()+800*(attempt+1));
      }
    }
    throw failure;
  }
  return {request,send};
}

function readHeader(value,planned,boundary){
  if(!value||Number(value.number)!==planned.number||value.hash!==planned.hash||!hash.test(value.parentHash??'')
    ||!Array.isArray(value.transactions)||value.transactions.some(tx=>!hash.test(tx))
    ||!Number.isSafeInteger(Number(value.timestamp))||Number(value.timestamp)>boundary.timestamp)return null;
  return {number:Number(value.number),hash:value.hash,parentHash:value.parentHash,timestamp:Number(value.timestamp),transactions:value.transactions};
}

async function writeProgress(log,rows,firstBlock,signal){
  const lines=rows.map(row=>JSON.stringify(row)).join('\n')+'\n';
  for(let attempt=0;attempt<4;attempt++){
    try {
      await appendFile(log,lines);
      return;
    }catch(error){
      if(!['EBUSY','EPERM','EACCES'].includes(error.code))throw error;
      await delay(150*(attempt+1),undefined,{signal});
    }
  }
  // Receipt files are already durable. Keep progress even if a Windows reader holds the main journal.
  await writeArtifact(log+'.'+firstBlock+'.json',rows);
}

export async function recoverElysiumReceipts(root,edition,{maxBlocks=Infinity,batchBlocks=5,pauseMs=1500,provider='kinetiq',signal=new AbortController().signal}={}){
  const endpoint=Object.hasOwn(providers,provider)&&providers[provider];
  if(!endpoint)throw Error('Use the kinetiq or elyscan public RPC');
  const plan=await elysiumRecoveryPlan(root,edition);
  const log=join(plan.directory,'elysium-receipt-recovery-'+plan.proof+'.ndjson');
  const totals={edition,provider,proof:plan.proof,originallyMissing:plan.gaps,unbound:plan.unbound.length,
    blocks:plan.blocks.length,reused:0,recovered:0,unavailable:0,workedBlocks:0};
  const fileFor=entry=>archiveOriginalFile(plan.directory,{kind:'receipt',key:entry.key});
  const pending=[];
  for(const block of plan.blocks){
    signal.throwIfAborted();
    const holds=await mapWork(block.rows,8,async entry=>{
      const saved=await read(fileFor(entry)).catch(error=>error.code==='ENOENT'?null:Promise.reject(error));
      return saved?.chainId===chainId&&proofOfReceipt(saved.receipt,saved.header,entry);
    });
    totals.reused+=holds.filter(Boolean).length;
    const rows=block.rows.filter((unused,index)=>!holds[index]);
    if(rows.length)pending.push({...block,rows});
  }
  console.log('Elysium recovery plan',JSON.stringify({...totals,remainingBlocks:pending.length}));
  if(!pending.length||maxBlocks===0)return totals;
  const rpc=client(endpoint,signal,pauseMs);
  const [network]=await rpc.send([rpc.request('eth_chainId',[])]);
  if(Number(network?.result)!==chainId)throw Error('Provider chain ID differs from the frozen Elysium deployment');
  for(let start=0;start<Math.min(maxBlocks,pending.length);start+=batchBlocks){
    signal.throwIfAborted();
    const blocks=pending.slice(start,Math.min(start+batchBlocks,maxBlocks));
    const calls=blocks.flatMap(block=>[rpc.request('eth_getBlockByNumber',[blockTag(block.number),false]),
      block.rows.length===1 ? rpc.request('eth_getTransactionReceipt',[block.rows[0].txHash]):rpc.request('eth_getBlockReceipts',[blockTag(block.number)])]);
    const responses=await rpc.send(calls);
    const progress=[];
    for(const [index,block] of blocks.entries()){
      const [rawHeader,rawReceipts]=responses.slice(index*2,index*2+2);
      const header=readHeader(rawHeader?.result,block,plan.boundary);
      let receipts=Array.isArray(rawReceipts?.result)?rawReceipts.result:rawReceipts?.result?[rawReceipts.result]:[];
      if(header&&block.rows.length>1&&receipts.length===0){
        for(let offset=0;offset<block.rows.length;offset+=batchBlocks*2){
          const selected=block.rows.slice(offset,offset+batchBlocks*2);
          const results=await rpc.send(selected.map(row=>rpc.request('eth_getTransactionReceipt',[row.txHash])));
          receipts.push(...results.map(row=>row.result).filter(Boolean));
        }
      }
      const byHash=new Map(receipts.map(receipt=>[receipt.transactionHash,receipt]));
      for(const entry of block.rows){
        const receipt=byHash.get(entry.txHash);
        if(!header?.transactions.includes(entry.txHash)||!proofOfReceipt(receipt,header,entry)){
          totals.unavailable++;
          progress.push({key:entry.key,status:'unavailable',reason:rawHeader?.error?.message??rawReceipts?.error?.message??'The original RPC response does not match every frozen coordinate'});
          continue;
        }
        const saved={chainId,header,source:'RPC '+new URL(endpoint).host,receipt};
        await writeArtifact(fileFor(entry),saved);
        totals.recovered++;
        progress.push({key:entry.key,status:'recovered',sha:artifactDigest(saved)});
      }
      totals.workedBlocks++;
    }
    await writeProgress(log,progress,blocks[0].number,signal);
    if(start===0||totals.workedBlocks%100===0)console.log('Elysium recovery progress',JSON.stringify(totals));
  }
  return totals;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [edition,limit,provider]=process.argv.slice(2);
  const maxBlocks=limit==null?Infinity:Number(limit);
  if(!edition||maxBlocks!==Infinity&&(!Number.isSafeInteger(maxBlocks)||maxBlocks<0))throw Error('Use node dashboard/atlas/recover-elysium-receipts.mjs SEALED_EDITION [MAX_BLOCKS] [kinetiq|elyscan]');
  const root=resolve(process.env.DAIBOON_DASHBOARD_DATA_DIR??'.daiboon/dashboard','atlas');
  const controller=new AbortController();
  process.once('SIGINT',()=>controller.abort());
  try{console.log(JSON.stringify(await recoverElysiumReceipts(root,edition,{maxBlocks,provider,signal:controller.signal})));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
