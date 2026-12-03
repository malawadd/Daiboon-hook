import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { encodeRlp,getBytes,keccak256,toBeHex } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { archiveRange,artifactDigest,canonicalReceipt,writeArtifact } from './archive.mjs';
import { archiveOriginalFile } from './backfill.mjs';
import { receiptWitness } from './event-history.mjs';
import { topicsFor } from '../indexer/events.mjs';

export const bscPublicBlockReceipts='https://bsc-dataseed-public.bnbchain.org';
const chainId=56;
const hash=/^0x[0-9a-f]{64}$/i;
const quantity=value=>BigInt(value)===0n?'0x':toBeHex(BigInt(value));
const tag=number=>'0x'+number.toString(16);

function receiptEncoding(receipt){
  const body=encodeRlp([receipt.root??quantity(receipt.status),quantity(receipt.cumulativeGasUsed),receipt.logsBloom,
    receipt.logs.map(log=>[log.address,log.topics,log.data])]);
  const type=Number(receipt.type??0);
  if(!Number.isSafeInteger(type)||type<0||type>=128)throw Error('Invalid typed receipt');
  return type?toBeHex(type,1)+body.slice(2):body;
}

function compact(path,leaf){
  const odd=path.length%2;
  return '0x'+((leaf?2:0)+odd)+(odd?'':'0')+path;
}

function childReference(node){
  const encoded=encodeRlp(node);
  return encoded.length<66?node:keccak256(encoded);
}

function trieNode(entries){
  const first=entries[0];
  if(entries.length===1)return [compact(first.path,true),first.value];
  const common=[...first.path].findIndex((nibble,index)=>entries.some(entry=>entry.path[index]!==nibble));
  if(common>0)return [compact(first.path.slice(0,common),false),childReference(trieNode(entries.map(entry=>({...entry,path:entry.path.slice(common)}))))];
  const children=Array(17).fill('0x');
  for(const [nibble,group] of Map.groupBy(entries,entry=>entry.path[0])){
    if(nibble===undefined)children[16]=group[0].value;
    else children[Number.parseInt(nibble,16)]=childReference(trieNode(group.map(entry=>({...entry,path:entry.path.slice(1)}))));
  }
  return children;
}

export function bscReceiptsRoot(receipts){
  const entries=receipts.map((row,index)=>({path:encodeRlp(quantity(index)).slice(2),value:receiptEncoding(row)}));
  return keccak256(encodeRlp(entries.length?trieNode(entries):'0x'));
}

export function verifiedBscBlockReceipts(header,originals){
  if(!Array.isArray(originals)||!Array.isArray(header?.transactions)||originals.length!==header.transactions.length)
    throw Error('Incomplete canonical block receipt set');
  const receipts=[...originals].sort((a,b)=>Number(a.transactionIndex)-Number(b.transactionIndex));
  let nextLog=0;
  for(const [index,receipt] of receipts.entries()){
    if(Number(receipt.transactionIndex)!==index||receipt.transactionHash!==header.transactions[index]
      ||receipt.blockHash!==header.hash||Number(receipt.blockNumber)!==Number(header.number)||!Array.isArray(receipt.logs))
      throw Error('Receipt does not match the canonical transaction list');
    for(const log of receipt.logs){
      if(Number(log.logIndex)!==nextLog++||log.removed||log.blockHash!==header.hash||Number(log.blockNumber)!==Number(header.number)
        ||log.transactionHash!==receipt.transactionHash||Number(log.transactionIndex)!==index)
        throw Error('Invalid receipt log coordinates');
    }
  }
  if(bscReceiptsRoot(receipts)!==header.receiptsRoot)throw Error('Original receipt bytes disagree with the canonical receipts root');
  return receipts;
}

function bloomBits(value){
  const digest=getBytes(keccak256(value));
  return [0,2,4].map(index=>((digest[index]<<8)|digest[index+1])&2047);
}

function candidateBlock(header,addressBits,topicBits){
  const bloom=getBytes(header.logsBloom);
  if(bloom.length!==256)throw Error('Malformed canonical log bloom');
  const contains=bits=>bits.every(bit=>bloom[255-(bit>>3)]&(1<<(bit&7)));
  return contains(addressBits)&&topicBits.some(contains);
}

function validRange(range,boundary){
  if(range?.chainId!==chainId||boundary?.chainId!==chainId||boundary.status!=='finalized'||!Number.isSafeInteger(boundary.number)
    ||!topicsFor[range.kind]||!/^0x[0-9a-f]{40}$/.test(range.manager)||!hash.test(range.endHash)||!Number.isSafeInteger(range.count)||range.count<0
    ||!Number.isSafeInteger(range.fromBlock)||!Number.isSafeInteger(range.toBlock)||range.fromBlock<0
    ||range.toBlock<range.fromBlock||range.toBlock>boundary.number||range.toBlock===boundary.number&&range.endHash!==boundary.hash)
    throw Error('Expected a BSC PoolManager range inside the verified cutoff');
}

function verifyHeaders(headers,range){
  if(headers.length!==range.toBlock-range.fromBlock+1||headers.at(-1)?.hash!==range.endHash)throw Error('Canonical BSC range end differs from the saved hash');
  for(const [offset,header] of headers.entries()){
    if(Number(header.number)!==range.fromBlock+offset||!hash.test(header.hash)||!hash.test(header.receiptsRoot)
      ||(offset>0&&header.parentHash!==headers[offset-1].hash))throw Error('Missing or noncontiguous canonical BSC headers');
  }
}

function sameHeader(full,thin){
  if(!full||['hash','parentHash','receiptsRoot','logsBloom'].some(key=>full[key]!==thin[key])||Number(full.number)!==Number(thin.number)
    ||Number(full.timestamp)!==Number(thin.timestamp))throw Error('BSC receipts use a different block header');
}

function originalReceiptHeader(row){
  const {hash: blockHash,parentHash,receiptsRoot}=row;
  return {number:Number(row.number),hash:blockHash,parentHash,timestamp:Number(row.timestamp),receiptsRoot};
}

async function blockSource(provider,signal){
  if(new URL(provider).protocol!=='https:')throw Error('BSC public receipt recovery requires an HTTPS endpoint');
  let next=0,id=0;
  async function call(queries){
    signal?.throwIfAborted();
    await delay(Math.max(0,next-Date.now()),undefined,{signal});
    next=Date.now()+800;
    const requests=queries.map(([method,params])=>({jsonrpc:'2.0',id:++id,method,params}));
    const timeout=AbortSignal.timeout(15000);
    const response=await fetch(provider,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify(requests.length===1?requests[0]:requests),signal:signal?AbortSignal.any([signal,timeout]):timeout});
    if(!response.ok){
      const retry=response.headers.get('retry-after');
      throw Object.assign(Error(`BSC RPC HTTP ${response.status}${retry?'. Retry-After '+retry:''}`),{status:response.status,retryAfter:retry});
    }
    const result=await response.json();
    const answers=new Map((Array.isArray(result)?result:[result]).map(row=>[row.id,row]));
    return requests.map(request=>{
      const answer=answers.get(request.id);
      if(answer?.error||result.error)throw Error((answer?.error??result.error).message);
      if(answer?.result==null)throw Error('BSC RPC omitted '+request.method);
      return answer.result;
    });
  }
  if(Number((await call([['eth_chainId',[]]]))[0])!==chainId)throw Error('Unexpected BSC RPC chain ID');
  return call;
}

async function reconcile(range,boundary,source,headers,getOriginal,{onProgress,signal}){
  verifyHeaders(headers,range);
  const addressBits=bloomBits(range.manager),topicBits=topicsFor[range.kind].map(bloomBits);
  const selectedTopics=new Set(topicsFor[range.kind]);
  const blocks=new Map(headers.map(row=>[Number(row.number),originalReceiptHeader(row)]));
  const rawLogs=[],receipts=new Map(),verifiedBlocks=[];
  const candidates=headers.filter(header=>candidateBlock(header,addressBits,topicBits));
  onProgress?.({headers:headers.length,candidates:candidates.length,verified:0});
  for(const header of candidates){
    signal?.throwIfAborted();
    const {full,original}=await getOriginal(header);
    sameHeader(full,header);
    const all=verifiedBscBlockReceipts(full,original);
    const before=rawLogs.length;
    for(const receipt of all){
      const matched=receipt.logs.filter(log=>log.address===range.manager&&selectedTopics.has(log.topics[0]));
      if(!matched.length)continue;
      rawLogs.push(...matched);
      receipts.set(receipt.transactionHash,receipt);
    }
    verifiedBlocks.push({number:Number(header.number),hash:header.hash,receiptsRoot:header.receiptsRoot,transactions:all.length,events:rawLogs.length-before});
    if(verifiedBlocks.length%25===0)onProgress?.({headers:headers.length,candidates:candidates.length,verified:verifiedBlocks.length});
  }
  if(rawLogs.length!==range.count)throw Object.assign(Error(`Consensus receipts returned ${rawLogs.length} events, saved range requires ${range.count}`),
    {found:rawLogs.length,expected:range.count,verifiedBlocks});
  const manager={chainId,address:range.manager};
  const provider={label:source,block:async number=>blocks.get(number),logs:async()=>rawLogs,receipt:async txHash=>receipts.get(txHash)};
  const sourceFactory=()=>({chain:[provider],logs:[provider]});
  const span=await archiveRange(manager,range,boundary,{sourceFactory,signal});
  const originals=new Map();
  for(const record of span.records){
    if(originals.has(record.transactionHash))continue;
    const original=await canonicalReceipt(manager,record,{sourceFactory,signal});
    originals.set(record.transactionHash,original);
  }
  for(const event of span.records){
    if(!receiptWitness(event,originals.get(event.transactionHash)))throw Error('Original BSC receipt fails retained event validation');
  }
  return {span,originals,proof:{verifiedBlocks,bloomNegativeBlocks:headers.length-candidates.length}};
}

export async function collectBscReceiptRange({range,boundary,provider=bscPublicBlockReceipts,signal,onProgress}){
  validRange(range,boundary);
  const request=await blockSource(provider,signal);
  const headers=[];
  for(let first=range.fromBlock;first<=range.toBlock;first+=20){
    const batch=Array.from({length:Math.min(20,range.toBlock-first+1)},(_,i)=>['eth_getHeaderByNumber',[tag(first+i)]]);
    headers.push(...await request(batch));
  }
  return reconcile(range,boundary,provider,headers,async header=>{
    const [full,original]=await request([['eth_getBlockByNumber',[header.number,false]],['eth_getBlockReceipts',[header.number]]]);
    return {full,original};
  },{signal,onProgress});
}

export async function reconcileRetainedBscReceiptRange({range,boundary,headers,originals,source=bscPublicBlockReceipts,signal}){
  validRange(range,boundary);
  return reconcile(range,boundary,source,headers,async header=>({full:header,original:originals.get(Number(header.number))}),{signal});
}

async function storeOriginal(file,value,check){
  const present=await readFile(file,'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  if(!present)await writeArtifact(file,value);
  else if(!check(present))throw Error('Existing original disagrees with verified BSC recovery: '+file);
  return !present;
}

export async function retainBscReceiptRange(directory,reviewed){
  const {span,originals}=reviewed;
  const byTransaction=Map.groupBy(span.records,row=>row.transactionHash);
  let receipts=0;
  for(const [tx,events] of byTransaction){
    const value=originals.get(tx);
    const key=[span.chainId,value.header.hash,tx].join('/');
    const file=archiveOriginalFile(directory,{kind:'receipt',key});
    if(await storeOriginal(file,value,present=>events.every(event=>receiptWitness(event,present))))receipts++;
  }
  const key=[span.chainId,span.manager,span.kind,`${span.fromBlock}-${span.toBlock}`].join('/');
  const file=archiveOriginalFile(directory,{kind:'span',key});
  const saved=await storeOriginal(file,span,present=>present.endHash===span.endHash&&present.digest===span.digest
    &&artifactDigest(present.records)===span.digest);
  return {key,span:saved,receipts};
}
