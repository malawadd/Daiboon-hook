import { readFile } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { artifactDigest,mapWork,writeArtifact } from './archive.mjs';
import { archiveOriginalFile } from './backfill.mjs';
import { contentHash } from './edition-capture.mjs';
import { elysiumRecoveryPlan,proofOfReceipt } from './recover-elysium-receipts.mjs';
import { elysiumAssetMetadata,elysiumBurnCase,elysiumCreditCase,elysiumPublisherSources,elysiumSelfMint,elysiumTypedCreditHooks } from './research-elysium-claims.mjs';
import { parseLog } from '../economics/events.mjs';
import { coreSwap } from './research-cases.mjs';
import { eventTopics } from '../indexer/events.mjs';

const chainId=99901;
const chain=String(chainId);
const manager='0xe2e105d3f7209a9da11f83ccf3e7398a753823f1';
const typedHooks=new Set(elysiumTypedCreditHooks);
const priorityCases=new Set(['0x5f8dd097220ea14626c0ca271ebb3461eee205fd83bd1283a3f58047d1735251',
  '0xa41d558967dcc888cb2d05e7bc1a4b4574c7db98ceb26bf4df60b87101e81043',
  '0x8da71bc85772e166b58e12541331182d9c361d707ab186376b044cc6813dac3f']);
const read=async file=>JSON.parse(await readFile(file,'utf8'));
const ordered=map=>Object.fromEntries([...map].sort(([left],[right])=>left.localeCompare(right)));

function coreWitnesses(saved,entry){
  return saved.receipt.logs.flatMap(raw=>{
    if(raw.address!==manager||raw.topics[0]!==eventTopics.Swap)return [];
    const swap=coreSwap(parseLog(raw));
    if(!swap)return [];
    return [{chainId,manager,event:'Swap',...swap,fee:swap.feePips,blockHash:entry.blockHash,blockNumber:entry.blockNumber,
      transactionHash:entry.txHash,timestamp:saved.header.timestamp,logIndex:Number(raw.logIndex),rawTopics:raw.topics,rawData:raw.data}];
  });
}

async function retainClaims(root,rows){
  const sorted=rows.sort((a,b)=>b.blockNumber-a.blockNumber||b.logIndex-a.logIndex||a.id.localeCompare(b.id));
  const totals=new Map(),chunks=[],days={};
  for(const row of sorted){
    const total=totals.get(row.asset)??{asset:row.asset,currencyId:row.currencyId,unit:row.unit,amountRaw:0n,count:0};
    total.amountRaw+=BigInt(row.amountRaw);total.count++;
    if(row.hookMark?.event==='Montra FeeAccrued'){
      total.creatorPendingRaw=(total.creatorPendingRaw??0n)+BigInt(row.hookMark.decoded.creatorRemainderRaw);
      total.protocolPendingRaw=(total.protocolPendingRaw??0n)+BigInt(row.hookMark.decoded.protocolPartRaw);
    }
    totals.set(row.asset,total);
    const day=new Date(row.timestamp*1000).toISOString().slice(0,10);
    const bin=days[day]??={};bin[row.event]=(bin[row.event]??0)+1;
  }
  for(let start=0;start<sorted.length;start+=50){
    const page=sorted.slice(start,start+50),sha=artifactDigest(page);
    await writeArtifact(join(root,'event-library',sha.slice(0,2),sha+'.json'),page);
    chunks.push({sha,count:page.length,newest:page[0].timestamp,oldest:page.at(-1).timestamp});
  }
  return {history:{count:rows.length,chunks,days},totals:[...totals.values()].map(({creatorPendingRaw,protocolPendingRaw,...value})=>({...value,
    amountRaw:String(value.amountRaw),...(creatorPendingRaw!=null?{creatorPendingRaw:String(creatorPendingRaw),protocolPendingRaw:String(protocolPendingRaw)}:{})}))};
}

function contributingLog(item,checked,hook,assetMetadata){
  const {receipt,pool,witness}=item;
  const {asset,amountRaw,assetSymbol}=checked.flows[0];
  const original=checked.logs.find(log=>log.event==='PoolManager ERC-6909 mint');
  const anchor=checked.logs.find(log=>log.event==='PoolManager.Swap');
  const hookMark=checked.logs.find(log=>log.address===hook&&log.decoded?.amountMatchingMint===amountRaw)??null;
  return {id:`elysium-claim:${checked.txHash}:${original.logIndex}`,chainId,manager,hook,event:'ERC-6909 credit',
    transactionHash:checked.txHash,blockHash:checked.blockHash,blockNumber:checked.blockNumber,timestamp:checked.timestamp,
    logIndex:original.logIndex,rawTopics:original.topics,rawData:original.data,poolId:pool.poolId,
    receiptHash:artifactDigest(receipt),asset,currencyId:String(BigInt(asset)),
    unit:assetMetadata.has(asset)?`raw ${assetMetadata.get(asset).symbol} units`:assetSymbol?`raw ${assetSymbol} units`:'raw token units',
    amountRaw,coreFeePips:witness.fee,anchor,hookMark,pool:{blockNumber:pool.blockNumber,blockHash:pool.blockHash,
      transactionHash:pool.transactionHash,logIndex:pool.logIndex,rawTopics:pool.rawTopics,rawData:pool.rawData,currency0:pool.currency0,currency1:pool.currency1}};
}

export async function collectElysiumClaims(root,edition,{samples,burnSamples}={}){
  const plan=await elysiumRecoveryPlan(root,edition,{includeRetained:true});
  const input=await read(join(root,'editions',edition,'research-input.json'));
  const working=await read(join(root,'editions',edition,'manifest.json'));
  const publisher=Object.fromEntries(await Promise.all(Object.entries(elysiumPublisherSources).map(async ([label,source])=>
    [label,{...source,text:await readFile(join(root,'independent-review',source.file),'utf8')}])));
  const stateProof=await read(join(root,'independent-review','elysium-montra-pinned-pool-state-'+edition+'.json'))
    .catch(error=>error.code==='ENOENT'?null:Promise.reject(error));
  const ascendProof=await read(join(root,'independent-review','elysium-verified-publisher-state.json'))
    .catch(error=>error.code==='ENOENT'?null:Promise.reject(error));
  const tokenCaptures=await Promise.all(['elysium-token-denominations.json','elysium-9a98-denomination-496545.json','elysium-additional-denominations.json'].map(file=>
    read(join(root,'independent-review',file)).catch(error=>error.code==='ENOENT'?null:Promise.reject(error))));
  const endpoint='https://rpc.elysium.kinetiq.xyz';
  const denominationCalls=new Map();
  for(const call of tokenCaptures.filter(part=>part?.endpoint===endpoint).flatMap(part=>part.calls??[])){
    const key=[call.coin,call.blockHash,call.name].join('/');
    const first=denominationCalls.get(key);
    if(first?.answer?.result&&call.answer?.result&&first.answer.result!==call.answer.result)throw Error('Conflicting historical token denomination at '+key);
    if(!first?.answer?.result)denominationCalls.set(key,call);
  }
  const denominations={endpoint,calls:[...denominationCalls.values()]};
  const assetMetadata=elysiumAssetMetadata(denominations);
  if(contentHash(input)!==working.inputs.research)throw Error('Frozen runtime context failed its digest check');
  const all=plan.blocks.flatMap(block=>block.rows);
  const sampleRows=new Map((samples?.captured??[]).map(row=>[chain+'/'+row.witness.blockHash+'/'+row.witness.transactionHash,row]));
  const eligible=Object.entries(input.observations.deployments).filter(([id,{runtime}])=>id.startsWith(chain+':')&&runtime?.status==='observed');
  const notes=new Map(eligible.map(([id])=>[id.split(':')[1],{checked:0,unavailable:0,matched:0,restored:0,receiptDiscovered:0,forms:new Map(),exclusions:new Map(),
    matchKinds:{publisherEvent:0,samePoolLog:0,singleSwapOnly:0,ambiguousMarker:0},cases:[],contributions:[]}]));
  const withheld=[],discoveries=[],errorCounts=new Map();
  let available=0, recovered=0;
  await mapWork(all,12,async entry=>{
    const file=archiveOriginalFile(plan.directory,{kind:'receipt',key:entry.key});
    let saved=await read(file).catch(error=>error.code==='ENOENT'?null:Promise.reject(error));
    const marked=sampleRows.get(entry.key);
    if(!saved&&marked){
      const {receipt,header}=marked;
      const canonical={number:Number(header?.number),hash:header?.hash,parentHash:header?.parentHash,
        timestamp:Number(header?.timestamp),transactions:header?.transactions};
      if(canonical.transactions?.includes(entry.txHash)&&proofOfReceipt(receipt,canonical,entry)){
        saved={chainId,header:canonical,source:'RPC rpc.elysium.kinetiq.xyz',receipt};
        await writeArtifact(file,saved);
      }
    }
    const have=saved?.chainId===chainId&&proofOfReceipt(saved.receipt,saved.header,entry)
      &&(!entry.originalSha||artifactDigest(saved)===entry.originalSha);
    const involved=new Set(entry.events.map(event=>plan.pools.get(event.poolId)?.hook));
    if(!have){
      for(const address of involved)if(notes.has(address))notes.get(address).unavailable++;
      return;
    }
    available++;
    if(!entry.originalSha)recovered++;
    const candidateMints=Map.groupBy(saved.receipt.logs.map(elysiumSelfMint).filter(Boolean),mint=>mint.recipient);
    const swaps=coreWitnesses(saved,entry);
    for(const swap of swaps){
      const address=plan.pools.get(swap.poolId)?.hook;
      if(notes.has(address)&&!involved.has(address)){
        notes.get(address).receiptDiscovered++;
        discoveries.push({address,key:entry.key,poolId:swap.poolId,logIndex:swap.logIndex,receiptSha256:artifactDigest(saved)});
      }
      involved.add(address);
    }
    for(const address of involved)if(notes.has(address))notes.get(address).checked++;
    const receiptSha256=contentHash(saved);
    for(const [address,claims] of candidateMints){
      const note=notes.get(address);
      const sameHook=swaps.filter(swap=>plan.pools.get(swap.poolId)?.hook===address);
      const candidates=sameHook.filter(swap=>{
        const pool=plan.pools.get(swap.poolId);
        return claims.some(mint=>mint.asset===pool.currency0||mint.asset===pool.currency1);
      });
      const reason=!note?'Address lacks a pinned observed deployment in this edition':!swaps.length?'Receipt has no PoolManager Swap':
        !sameHook.length?'No frozen pool initialization binds a receipt swap to this hook':
          !candidates.length?'Mint currency differs from the verified pool currencies':claims.length!==1?'Multiple self mints leave the swap contribution ambiguous':
            !typedHooks.has(address)&&swaps.length!==1?'Multiple PoolManager swaps leave this mint attribution open':null;
      const reject=why=>{
        errorCounts.set(why,(errorCounts.get(why)??0)+1);
        if(note)note.exclusions.set(why,(note.exclusions.get(why)??0)+1);
        withheld.push({address,key:entry.key,blockNumber:entry.blockNumber,receiptSha256:artifactDigest(saved),reason:why,claims,
          coreSwaps:swaps.map(row=>({poolId:row.poolId,logIndex:row.logIndex}))});
      };
      if(reason){
        reject(reason);
        continue;
      }
      const compatible=candidates.flatMap(witness=>{
        const pool=plan.pools.get(witness.poolId);
        const item={receipt:saved,receiptSha256,pool,witness};
        const detail=elysiumCreditCase(chain+':'+address,item);
        return detail?[{item,detail}]:[];
      });
      if(compatible.length!==1){
        reject(compatible.length>1?'More than one swap meets the mint controls':typedHooks.has(address)?'Publisher event or execution proof is incomplete':'Pool key or receipt proof could not be reproduced');
        continue;
      }
      const [{item,detail}]=compatible;
      note.matched++;
      if(!entry.originalSha)note.restored++;
      const mint=detail.flows[0];
      const form=[mint.asset,item.witness.fee,BigInt(item.witness.amount0)<0n?'negative-0':'positive-0',mint.rateValue??'unknown'].join('/');
      note.forms.set(form,(note.forms.get(form)??0)+1);
      note.cases.push({item,seed:marked||priorityCases.has(entry.txHash)?1:0,form});
      const row=contributingLog(item,detail,address,assetMetadata);
      note.contributions.push(row);
      note.matchKinds[typedHooks.has(address)?'publisherEvent':row.hookMark?'samePoolLog':'singleSwapOnly']++;
      if(detail.ambiguousMarkers)note.matchKinds.ambiguousMarker++;
    }
  });
  const deployments={};
  for(const [address,data] of [...notes].sort(([first],[second])=>first.localeCompare(second))){
    const id=chain+':'+address,runtime=input.observations.deployments[id]?.runtime;
    if(!runtime||!data.matched)continue;
    const order=(a,b)=>b.seed-a.seed||b.item.witness.blockNumber-a.item.witness.blockNumber||a.item.witness.transactionHash.localeCompare(b.item.witness.transactionHash);
    const sorted=data.cases.sort(order),selected=[],seen=new Set();
    for(const row of sorted){
      if(!row.seed&&seen.has(row.form))continue;
      selected.push(row.item);seen.add(row.form);
      if(selected.length===6)break;
    }
    const redemptions=(burnSamples?.scans??[]).filter(item=>item.claim.from===address).map(item=>({
      provider:burnSamples.provider,receipt:item.receipt,header:item.header,transaction:item.transaction,log:item.claim.log,
    }));
    if(redemptions.some(item=>!elysiumBurnCase(id,item)))throw Error('Historical redemption receipt failed independent archive validation for '+id);
    deployments[id]={blockNumber:runtime.blockNumber,blockHash:runtime.blockHash,runtimeSha256:runtime.bytecodeSha256,
      coverage:{checked:data.checked,unavailable:data.unavailable,matched:data.matched,restored:data.restored,receiptDiscovered:data.receiptDiscovered,forms:ordered(data.forms),
        matchKinds:data.matchKinds,attributionExclusions:ordered(data.exclusions)},
      cases:selected,redemptions,...await retainClaims(root,data.contributions)};
  }
  const compare=(left,right)=>left.key.localeCompare(right.key)||left.address.localeCompare(right.address);
  const exclusions={edition,receiptArchive:plan.archive.receiptArchive,proof:plan.proof,errors:ordered(errorCounts),
    rows:withheld.sort(compare),discoveries:discoveries.sort(compare)};
  const exclusionDigest=artifactDigest(exclusions);
  await writeArtifact(join(plan.directory,'reports',exclusionDigest+'.json'),exclusions);
  await writeArtifact(join(root,'independent-review','elysium-claim-attribution-'+edition+'.json'),exclusions);
  return {seed:edition,proof:plan.proof,receiptArchive:plan.archive.receiptArchive,inventoryCapturedAt:input.observations.inventoryCapturedAt,
    cutoff:working.cutoff,publisher,stateProof,ascendProof,denominations,
    collection:{total:all.length,available,recovered,unbound:plan.unbound.length,withheld:withheld.length,attributionExclusions:exclusions.errors,
      exclusionDigest},deployments};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [edition,sampleFile,burnFile]=process.argv.slice(2);
  const root=resolve(process.env.DAIBOON_DASHBOARD_DATA_DIR??'.daiboon/dashboard','atlas');
  if(!edition)throw Error('Use node dashboard/atlas/collect-elysium-claims.mjs SEALED_EDITION [CANONICAL_SAMPLE_FILE] [BURN_SAMPLE_FILE]');
  const samples=sampleFile?await read(sampleFile):null;
  const burnSamples=burnFile?await read(burnFile):null;
  const report=await collectElysiumClaims(root,edition,{samples,burnSamples});
  await writeArtifact(join(root,'research-elysium-claims.json'),report);
  console.log(JSON.stringify({seed:report.seed,collection:report.collection,deployments:Object.fromEntries(Object.entries(report.deployments)
    .map(([id,row])=>[id,{...row.coverage,cases:row.cases.map(item=>item.witness.transactionHash)}]))},null,2));
}
