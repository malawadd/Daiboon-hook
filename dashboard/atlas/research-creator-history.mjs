import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { keccak256, id as signature } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { addressWord, decodeWords } from '../economics/events.mjs';
import { eventTopics } from '../indexer/events.mjs';
import { artifactDigest, writeArtifact } from './archive.mjs';
import { readHistoryPage, receiptWitness } from './event-history.mjs';
import { adjusted, coreSwap, eventCase, validateReceipt } from './research-cases.mjs';

const targets = new Map([
  ['841e','0x841e27ca3bc090ecf297cefa6dfbdf57e010a145'],
  ['172f','0x172f50d3b1c19a17010be86dc3d69cd9754ee145'],
]);
const creatorFee = signature('CreatorFeeTaken(address,uint256)');
const creatorChange = signature('CreatorChanged(address,address)');
const zero='0x'+'0'.repeat(40);
const sourceFile='src/Hook.sol';
const sourceSha='1318124d71f0faa3720006a3274bd69376bad59f22175cad0da9564202c464df';
const isHash=value=>/^0x[a-f\d]{64}$/i.test(value??'');
const digest=value=>createHash('sha256').update(value).digest('hex');
const read=(path)=>readFile(path,'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
const format=value=>value.toLocaleString('en-US');

export function creatorReceiptFile(root,sha) {
  return /^[a-f\d]{64}$/.test(sha??'') ? join(root,'creator-receipt-library',sha.slice(0,2),sha+'.json') : null;
}

function rawFee(log, address) {
  if (log?.removed||log?.address?.toLowerCase()!==address||log?.topics?.length!==2||log.topics[0]!==creatorFee) return null;
  const creator=addressWord(log.topics[1]);
  const amount=decodeWords(log.data,1)?.[0];
  return creator&&amount ? {creator,amountRaw:BigInt(amount).toString()} : null;
}

export function creatorScanCoverage(first,last,successful) {
  if (!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<0||last<first) return null;
  const spans=[...successful].sort((a,b)=>a.first-b.first);
  const gaps=[];
  let cursor=first,covered=0;
  for (const span of spans) {
    if (!Number.isSafeInteger(span.first)||!Number.isSafeInteger(span.last)||span.first<cursor||span.last<span.first||span.last>last) return null;
    if (span.first>cursor) gaps.push({first:cursor,last:span.first-1});
    covered+=span.last-span.first+1;
    cursor=span.last+1;
  }
  if (cursor<=last) gaps.push({first:cursor,last});
  return {first,last,covered,blocks:last-first+1,spans,gaps};
}

function verifiedScan(scan, address, topics, recovered=[]) {
  const filter=scan?.filter;
  if (filter?.address!==address||filter.topics?.join()!==topics.join()
    || ![scan.success,scan.errors,scan.logs].every(Array.isArray)) return null;
  const verified=scan.success.map(s=>({first:Number(s.span?.fromBlock??filter.fromBlock),last:Number(s.span?.toBlock??filter.toBlock),
    count:s.count,source:s.endpoint}));
  const rescans=recovered.filter(s=>Array.isArray(s.result));
  const newSpans=rescans.map(s=>({first:Number(s.fromBlock),last:Number(s.toBlock),count:s.result.length,source:s.url}));
  const coverage=creatorScanCoverage(Number(filter.fromBlock),Number(filter.toBlock),[...verified,...newSpans]);
  if (!coverage) return null;
  const logs=[...scan.logs,...rescans.flatMap(s=>s.result)];
  const observations=new Map(coverage.spans.map(span=>[span,0]));
  for (const row of logs) {
    const block=Number(row.blockNumber),span=coverage.spans.find(s=>block>=s.first&&block<=s.last);
    if (!span || row.removed || row.address!==address || !topics.every((wanted,i)=>row.topics?.[i]===wanted)
      || !isHash(row.blockHash)||!isHash(row.transactionHash)||!Number.isSafeInteger(Number(row.logIndex))) return null;
    observations.set(span,observations.get(span)+1);
  }
  if ([...observations].some(([span,count])=>span.count!==count)) return null;
  const origins=[...new Set(coverage.spans.map(s=>s.source))];
  return {coverage:{...coverage,total:logs.length,sources:origins,
    attempts:scan.errors.map(failure=>({source:failure.endpoint,first:Number(failure.span?.fromBlock??filter.fromBlock),
      last:Number(failure.span?.toBlock??filter.toBlock),reason:failure.error?.message??failure.error}))},logs};
}

async function retainHistory(root,records) {
  const rows=[...records].sort((a,b)=>b.blockNumber-a.blockNumber||b.logIndex-a.logIndex);
  const chunks=[],days={};
  for (const row of rows) {
    const day=new Date(row.timestamp*1000).toISOString().slice(0,10);
    const bin=days[day]??={};bin[row.event]=(bin[row.event]??0)+1;
  }
  for (let start=0;start<rows.length;start+=100) {
    const page=rows.slice(start,start+100),sha=artifactDigest(page);
    await writeArtifact(join(root,'event-library',sha.slice(0,2),sha+'.json'),page);
    chunks.push({sha,count:page.length,newest:page[0].timestamp,oldest:page.at(-1).timestamp});
  }
  return {count:rows.length,days,chunks};
}

function timeAllowed(block,hash,timestamp,boundary,cutoff) {
  return Number.isSafeInteger(block)&&Number.isSafeInteger(timestamp)&&timestamp<=cutoff
    &&(block<boundary.number||block===boundary.number&&hash===boundary.hash);
}

function sampleResult(sample, study, runtimePins, runtime, boundary, cutoff, liquidityLogs) {
  if (!sample?.header||!sample.receipt||!sample.anchor) return null;
  const [ , address]=study.deployment.split(':');
  const header={...sample.header,number:Number(sample.header.number),timestamp:Number(sample.header.timestamp)};
  const tx=sample.receipt.transactionHash;
  const received={chainId:1,header,receipt:sample.receipt,source:'Independent Ethereum receipt capture',explorerUrl:'https://etherscan.io/tx/'+tx};
  const checked=validateReceipt(received,1),anchor=sample.anchor;
  if (!checked||!timeAllowed(checked.blockNumber,checked.blockHash,checked.timestamp,boundary,cutoff)
    || anchor.blockHash!==checked.blockHash || anchor.blockNumber!==checked.blockNumber || anchor.poolId!==study.pool
    || sample.legIndex!==anchor.logIndex) return null;
  if (anchor.transactionHash ? anchor.transactionHash!==tx : !liquidityLogs.some(log=>log.transactionHash===tx
    && log.blockHash===anchor.blockHash&&Number(log.logIndex)===anchor.logIndex&&log.data===anchor.rawData)) return null;
  const pin=runtimePins?.find(p=>p.deployment===study.deployment&&p.blockHash===checked.blockHash&&p.blockNumber===checked.blockNumber);
  if (!pin||pin.block.hash!==checked.blockHash||Number(pin.block.number)!==checked.blockNumber
    ||Number(pin.block.timestamp)!==checked.timestamp||!/^0x(?:[a-f\d]{2})+$/i.test(pin.code??'')
    ||digest(Buffer.from(pin.code.slice(2),'hex'))!==runtime.bytecodeSha256) return null;
  const managerLegs=checked.logs.filter(l=>l.address===study.manager&&[eventTopics.Swap,eventTopics.ModifyLiquidity].includes(l.signature));
  const leg=managerLegs[0];
  if (managerLegs.length!==1 || leg.topics[1]!==study.pool || leg.index!==anchor.logIndex || leg.data!==anchor.rawData
    || leg.topics.join()!==anchor.rawTopics?.join() || leg.signature!==eventTopics[anchor.event]) return null;
  const config=decodeWords(sample.reads?.rateBps?.result,1)?.[0];
  const creator=addressWord(sample.reads?.creator?.result),prior=addressWord(sample.reads?.creatorPrior?.result);
  if (!config||BigInt(config)!==0n||!creator||creator!==prior||checked.logs.some(log=>log.address===address&&log.signature===creatorChange)) return null;
  const feeLogs=sample.receipt.logs.filter(log=>log.address===address&&log.topics?.[0]===creatorFee);
  const fees=feeLogs.map(log=>rawFee(log,address));
  if (fees.some(fee=>!fee||fee.creator!==creator||fee.amountRaw!=='0')) return null;
  const swap=coreSwap(leg);
  const liquidity=anchor.event==='ModifyLiquidity' ? decodeWords(leg.data,4)?.[2] : null;
  const delta=liquidity?BigInt.asIntN(256,BigInt(liquidity)):null;
  const sell=swap&&BigInt(swap.amount0)>0n&&BigInt(swap.amount1)<0n;
  const buy=swap&&BigInt(swap.amount0)<0n&&BigInt(swap.amount1)>0n;
  if (!(sell||buy||delta) || (sell?fees.length!==1||Number(feeLogs[0].logIndex)<=leg.index:fees.length!==0)) return null;
  const record={caseId:checked.id,blockNumber:checked.blockNumber,blockHash:checked.blockHash,timestamp:checked.timestamp,
    txHash:tx,poolId:study.pool,legIndex:leg.index,kind:sell?'sell':buy?'buy':delta<0n?'removal':'addition',
    feeAmountRaw:sell?'0':null,creator,rateBps:'0',configuredRateRead:sample.reads.rateBps,
    creatorReads:{prior:sample.reads.creatorPrior,end:sample.reads.creator},runtimePin:{url:pin.url,blockHash:pin.block.hash,
      bytecodeSha256:runtime.bytecodeSha256},header,swap,liquidityDelta:delta?.toString(),receipt:received,feeLogs};
  return record;
}

export async function prepareCreatorFeeArchive({root,catalog,details,observations,codeIndex,boundaries,cutoff}) {
  const boundary=boundaries.find(row=>row.chainId===1&&row.status==='finalized');
  if (!boundary) return null;
  const end=Math.floor(Date.parse(cutoff)/1000);
  const directory=join(root,'independent-review');
  const [runtimePins,liquidityRetries,sourceBytes]=await Promise.all([read(join(directory,'eth-creator-sampled-runtime.json')),
    read(join(directory,'eth-creator-841e-liquidity-coverage.json')),
    readFile(join(root,'source-library','blobs',sourceSha.slice(0,2),sourceSha+'.txt')).catch(error=>{if(error.code!=='ENOENT')throw error;return null;})]);
  if (!runtimePins?.rows?.length||!sourceBytes||digest(sourceBytes)!==sourceSha) return null;
  const catalogIds=new Set(catalog.hooks.map(h=>h.chainId+':'+h.address.toLowerCase()));
  const deployments={};
  for (const [suffix,address] of targets) {
    const deployment='1:'+address;
    if (!catalogIds.has(deployment)) continue;
    const study=await read(join(directory,'eth-creator-'+suffix+'-raw-evidence.json'));
    const runtime=observations?.deployments?.[deployment]?.runtime;
    const compilationId=codeIndex?.byDeployment?.[deployment];
    const sourceMember=codeIndex?.byCompilation?.[compilationId]?.sources?.some(file=>file.file===sourceFile&&file.sha256===sourceSha);
    if (study?.deployment!==deployment||study.sourceHash!==sourceSha||!sourceMember||runtime?.status!=='observed'
      || !timeAllowed(runtime.blockNumber,runtime.blockHash,runtime.timestamp,boundary,end)) continue;
    const pool=details.details?.[deployment.replace(':','/')]?.pools?.find(row=>row.poolId===study.pool&&row.manager===study.manager);
    const {topics,data}=study.init??{};
    if (!pool||pool.hook!==address||pool.currency0!==zero||pool.rawData!==data||pool.rawTopics?.join()!==topics?.join()
      || keccak256(topics[2]+topics[3].slice(2)+data.slice(2,194))!==pool.poolId) continue;
    const feeScan=verifiedScan(study.scans.fees,address,[creatorFee]);
    const liquidity=verifiedScan(study.scans.liquidity,study.manager,[eventTopics.ModifyLiquidity,study.pool],
      suffix==='841e'?liquidityRetries?.attempts:[]);
    if (!feeScan||!liquidity||feeScan.coverage.first!==pool.blockNumber||feeScan.coverage.last>runtime.blockNumber
      || liquidity.coverage.first!==pool.blockNumber||liquidity.coverage.last>runtime.blockNumber) continue;
    const feeRows=feeScan.logs.map(log=>{
      const decoded=rawFee(log,address),blockNumber=Number(log.blockNumber),timestamp=Number(log.blockTimestamp);
      if (!decoded||!timeAllowed(blockNumber,log.blockHash,timestamp,boundary,end)) return null;
      return {id:`log:1:${log.transactionHash}:${Number(log.logIndex)}`,event:'CreatorFeeTaken',chainId:1,
        transactionHash:log.transactionHash,blockNumber,blockHash:log.blockHash,timestamp,logIndex:Number(log.logIndex),
        address,rawTopics:log.topics,rawData:log.data,...decoded,original:log};
    });
    if (feeRows.some(row=>!row)||new Set(feeRows.map(row=>row.id)).size!==feeRows.length) continue;
    const liquidityDeltas=liquidity.logs.map(row=>decodeWords(row.data,4)?.[2]);
    if (liquidityDeltas.some(delta=>!delta)||!Array.isArray(study.samples)) continue;
    const samples=study.samples.map(sample=>sampleResult(sample,study,runtimePins.rows,runtime,boundary,end,liquidity.logs));
    if (samples.some(row=>!row)||new Set(samples.map(row=>row.txHash)).size!==samples.length) continue;
    const zeroClaims=feeRows.filter(record=>record.amountRaw==='0').length;
    const recipients=[...new Set(feeRows.map(record=>record.creator))];
    const totals={sells:0,buys:0,removals:0,additions:0};
    const sampleRows=[];
    for (const sample of samples) {
      totals[sample.kind+'s']++;
      const original=sample.receipt.receipt.logs.find(log=>Number(log.logIndex)===sample.legIndex);
      const sha=artifactDigest(sample.receipt);
      await writeArtifact(creatorReceiptFile(root,sha),sample.receipt);
      sampleRows.push({id:`log:1:${sample.txHash}:${sample.legIndex}`,event:sample.swap?'Swap':'ModifyLiquidity',chainId:1,
        manager:study.manager,poolId:sample.poolId,transactionHash:sample.txHash,blockNumber:sample.blockNumber,blockHash:sample.blockHash,
        timestamp:sample.timestamp,logIndex:sample.legIndex,rawTopics:original.topics,rawData:original.data,original,
        receiptHash:sha,caseId:sample.caseId,kind:sample.kind,rateBps:sample.rateBps,amountRaw:sample.feeAmountRaw,
        creator:sample.creator,liquidityDelta:sample.liquidityDelta,amount0:sample.swap?.amount0,amount1:sample.swap?.amount1});
    }
    const removalCount=liquidityDeltas.filter(delta=>BigInt.asIntN(256,BigInt(delta))<0n).length;
    const [history,receipts]=await Promise.all([retainHistory(root,feeRows),retainHistory(root,sampleRows)]);
    deployments[deployment]={runtime,source:{compilationId,file:sourceFile,sha256:sourceSha},pool,
      history,receipts,samples,feeCoverage:feeScan.coverage,liquidityCoverage:{...liquidity.coverage,removalCount},zeroClaims,recipients,totals,
      rawEvidenceDigest:artifactDigest(study),liquidityRetryDigest:suffix==='841e'&&liquidityRetries?artifactDigest(liquidityRetries):null};
  }
  return Object.keys(deployments).length?{inventoryCapturedAt:catalog.capturedAt,deployments}:null;
}

export function creatorFeeDossier(deployment) {
  if (!deployment) return null;
  const {feeCoverage,liquidityCoverage,source,samples,history,receipts,zeroClaims,totals,pool}=deployment;
  const scan=history.count?`${format(zeroClaims)} of ${format(history.count)} CreatorFeeTaken events emitted a zero wei amount in the ${format(feeCoverage.blocks)}-block request.`:
    `The scoped range requests did not return an accepted event scan. The ${samples.length} separately captured receipts establish the sample results.`;
  const scope=`CreatorFeeTaken event filter for this exact Ethereum hook address over blocks ${format(feeCoverage.first)} through ${format(feeCoverage.last)}, inclusive.`;
  const summary=`${scan} Each sampled receipt’s block returned a configured creator rate of 0 bps. The result applies to this creator fee. Protocol fees, LP fees and earnings require separate evidence.`;
  const sourceRef={id:'creator-fee-math-source',kind:'local-source',status:'source-derived',label:'Creator fee arithmetic and conditions',
    details:'The matched runtime source defines the configured creator rate as immutable. Eligible swaps and removals use the positive native output with basis-point rounding.',
    file:source.file,sourceSha256:source.sha256,compilationId:source.compilationId,startLine:19,endLine:92,
    chainId:1,address:pool.hook};
  const eventRef={id:'creator-fee-scan',kind:'chain-event-scan',status:history.count?'observed':'unavailable',label:'CreatorFeeTaken range scan',
    details:scope,url:feeCoverage.sources[0]??null,coverage:feeCoverage,total:history.count,zeroClaims,recipients:deployment.recipients,
    inputDigest:deployment.rawEvidenceDigest,collection:'creator-fees',chunkDigests:history.chunks.map(chunk=>chunk.sha)};
  const liquidityRef={id:'creator-liquidity-scan',kind:'chain-event-scan',status:liquidityCoverage.gaps.length?'partial':'observed',
    label:'PoolManager liquidity event scan',details:'One exact pool queried by ID. The return reports position liquidity changes, with native asset deltas requiring separate evidence.',
    coverage:liquidityCoverage,poolId:pool.poolId,url:liquidityCoverage.sources[0]??null,repeatDigest:deployment.liquidityRetryDigest};
  const provenance=[sourceRef,eventRef,liquidityRef];
  const cases=samples.map(sample=>{
    const checked=validateReceipt(sample.receipt,1),leg=checked.logs.find(log=>log.index===sample.legIndex);
    const configId='creator-config-'+sample.txHash;
    provenance.push({id:configId,kind:'rpc-state',status:'observed',label:'Creator rate at the sampled block',details:'The block-pinned getter returned 0 bps. The configured creator address and the runtime were checked separately.',
      blockNumber:sample.blockNumber,blockHash:sample.blockHash,timestamp:sample.timestamp,url:sample.configuredRateRead.endpoint,
      result:sample.configuredRateRead.result,creator:sample.creator,creatorReads:sample.creatorReads,runtime:sample.runtimePin});
    const proof=[adjusted(leg,sample.swap?'PoolManager.Swap':'PoolManager.ModifyLiquidity',sample.swap??{poolId:pool.poolId,liquidityDelta:sample.liquidityDelta})];
    const sell=sample.kind==='sell';
    const description=sell?`The core leg records ${sample.swap.amount0} wei of positive native ETH output. The configured 0 bps yields floor(${sample.swap.amount0} × 0 / 10,000) = 0 wei and the hook emits that amount.`:
      sample.kind==='buy'?'The core leg uses native ETH as input. The full receipt contains no CreatorFeeTaken event from this hook.':
        `The pool receipt records a liquidity ${sample.kind} and contains no CreatorFeeTaken event from this hook. Native-token principal requires separate settlement evidence.`;
    if (sell) for (const fee of sample.feeLogs) {
      proof.push(adjusted(checked.logs.find(log=>log.index===Number(fee.logIndex)),'CreatorFeeTaken',{creator:sample.creator,amountRaw:'0'}));
    }
    const titles={sell:'Native ETH output with zero creator charge',buy:'Native ETH input without a creator-fee event',
      removal:'Liquidity removal without a creator-fee event',addition:'Liquidity addition without a creator-fee event'};
    return {...eventCase(checked,{title:titles[sample.kind],summary:description,proof,sourceReferents:['source',sourceRef.id,configId],
      flows:sell?[{stage:'zero',role:'Zero creator charge',asset:zero,assetSymbol:'ETH',amountRaw:'0',amount:'0',recipient:sample.creator,
        economicPayer:'Swap taker on this ETH-output leg',scope:'Creator fee on the selected swap leg',poolId:pool.poolId,
        logIndexes:proof.map(log=>log.logIndex),formula:`floor(${sample.swap.amount0} × 0 / 10,000) = 0 wei.`,proofStatus:'receipt-reconciled'}]:[]}),
      poolId:pool.poolId};
  });
  const claim={id:'creator-fee-scan-finding',title:'Scope of the creator fee evidence',statement:summary,
    status:history.count?'range-observed':'receipt-observed',scope,provenanceIds:[eventRef.id,sourceRef.id],caseIds:cases.map(item=>item.id)};
  const gaps=[...(!history.count?['A provider-limited scan leaves this deployment’s whole-range CreatorFeeTaken history unverified.']:[]),
    'The sampled receipts establish their exact swap and liquidity activity. Position principal, other fees, and lifetime earnings need their own evidence.'];
  return {summary,provenance,claim,cases,gaps,history,receipts,feeCoverage,liquidityCoverage,zeroClaims,totals,recipients:deployment.recipients};
}

export async function readCreatorHistory(root,archive,collection,index,day,selected,blobStore) {
  const history=collection==='creator-fees'?archive?.history:collection==='creator-receipts'?archive?.receipts:null;
  if (!history) throw Object.assign(Error('No creator fee evidence is available for this deployment.'),{status:404});
  const page=await readHistoryPage(root,history,index,day,blobStore);
  let original=null;
  if (selected) {
    const event=page.events.find(row=>row.id===selected);
    if (!event) throw Object.assign(Error('Choose a creator evidence entry on this page.'),{status:404});
    const path=creatorReceiptFile(root,event.receiptHash);
    original={id:selected,status:'event-only',reason:'This row retains the original creator fee log.'};
    if (path) {
      let packet=await read(path).catch(error=>{if(blobStore&&error instanceof SyntaxError)return null;throw error;});
      if ((!packet||artifactDigest(packet)!==event.receiptHash)&&blobStore) {
        const bytes=await blobStore.bytes(event.receiptHash); if (bytes) packet=JSON.parse(bytes);
      }
      if (!packet||artifactDigest(packet)!==event.receiptHash||!receiptWitness(event,packet)) {
        throw Object.assign(Error('Creator receipt does not match its retained event and digest.'),{status:409});
      }
      original={id:selected,status:'verified',source:packet.source,receipt:packet.receipt,logIndex:event.logIndex};
    }
  }
  return {...page,original,days:history.days};
}
