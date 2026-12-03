import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename,dirname,join } from 'node:path';
import { tmpdir } from 'node:os';
import { collectBoundary, archiveRange, canonicalReceipt } from '../atlas/archive.mjs';
import { recoverArchive } from '../atlas/backfill.mjs';
import { saveReview, loadReview, claimFingerprint, verifyReview } from '../atlas/review.mjs';
import { withSourceLibrary } from '../atlas/source-reader.mjs';
import { contentHash } from '../atlas/edition-capture.mjs';
import { captureReserves,reserveLocation } from '../atlas/reserve-archive.mjs';
import { indexEventHistory,readHistoryPage } from '../atlas/event-history.mjs';
import { writeArtifact,artifactDigest } from '../atlas/archive.mjs';
import { cacheAtlasReads } from '../atlas/reader-cache.mjs';
import { createAtlasService } from '../atlas/edition.mjs';
import { buildDossier } from '../atlas/research.mjs';
import { getFunctionName } from 'convex/server';
import { eventTopics } from '../indexer/events.mjs';

const address='0x'+'3'.repeat(40), pool='0x'+'a'.repeat(64), tx='0x'+'b'.repeat(64);
const manager={address,chainId:1};
const hash=n=>'0x'+n.toString(16).padStart(64,'0');
const block=n=>({number:n,hash:hash(n),parentHash:hash(Math.max(0,n-1)),timestamp:100+n*10});
const blockProvider={label:'fixture',block:async n=>block(n==='finalized'?20:n)};
const options={sourceFactory:()=>({chain:[blockProvider],logs:[{label:'fixture',logs:async()=>[]}]})};
const cohort={...manager,hook:address,manager:address,poolId:pool,blockNumber:12,blockHash:hash(12),transactionHash:tx,logIndex:3};

async function scratch(run){
  const parent=await realpath(tmpdir()),directory=await mkdtemp(join(parent,'atlas-proof-'));
  try{return await run(directory);}
  finally{if(dirname(directory)===parent && basename(directory).startsWith('atlas-proof-'))await rm(directory,{recursive:true,force:true});}
}

test('cutoff pins a finalized header, its successor, and the actual finality gap',async()=>{
  const exact=await collectBoundary(manager,new Date(225000).toISOString(),options);
  assert.equal(exact.number,12);assert.equal(exact.successor.number,13);assert.equal(exact.hash,hash(12));
  const lag=await collectBoundary(manager,new Date(350000).toISOString(),options);
  assert.equal(lag.endsAtFinalizedHead,true);assert.equal(lag.timestamp,300);
  const gap=await collectBoundary(manager,new Date(225000).toISOString(),{sourceFactory:()=>({chain:[]})});
  assert.equal(gap.status,'unavailable');
});

test('raw recovery rejects a replaced block, a missing log, and an unrelated receipt',async()=>{
  const range={fromBlock:12,toBlock:12,count:1,endHash:hash(12),kind:'activity'};
  const edge={status:'finalized',number:15};
  await assert.rejects(archiveRange(manager,{...range,endHash:hash(9)},edge,options),/replaced/);
  await assert.rejects(archiveRange(manager,range,edge,options),/count/);
  const falseLog={address,logIndex:'0x2',topics:[],data:'0x'};
  const receipt={blockNumber:'0xc',transactionHash:tx,blockHash:hash(12),logs:[falseLog]};
  await assert.rejects(canonicalReceipt(manager,cohort,{sourceFactory:()=>({chain:[{...blockProvider,receipt:async()=>receipt}]})}),/witness/);
});

test('bulk headers bind events by height and an incomplete response falls back to individual originals',async()=>{
  const range={fromBlock:11,toBlock:12,count:2,endHash:hash(12),kind:'activity'};
  const logs=[11,12].map(n=>({address,logIndex:1,blockNumber:n,blockHash:hash(n),transactionHash:hash(n+100),
    topics:[eventTopics.Donate,pool,hash(3)],data:'0x'+'0'.repeat(128)}));
  const individual=[];
  const provider={label:'fixture',block:async n=>{individual.push(n);return block(n);},
    blocks:async()=>[block(12),block(11)],logs:async()=>logs};
  const call=()=>archiveRange(manager,range,{status:'finalized',number:12},
    {sourceFactory:()=>({chain:[provider],logs:[provider]})});
  assert.deepEqual((await call()).records.map(row=>row.timestamp),[210,220]);
  assert.deepEqual(individual,[12]);
  individual.length=0;provider.blocks=async()=>[block(12),block(12)];
  assert.deepEqual((await call()).records.map(row=>row.timestamp),[210,220]);
  assert.deepEqual(individual,[12,11,12]);
});

test('recovery reuses frozen chunks and receipts without a second network read',async()=>scratch(async directory=>{
  const range={chainId:1,manager:address,fromBlock:12,toBlock:12,endHash:hash(12),kind:'initialize',count:1};
  const input={directory,managers:[manager],ranges:[range],boundaries:[{chainId:1,status:'finalized',number:13}],
    receiptScopes:['1/'+address],recover:async()=>({...range,records:[cohort],digest:artifactDigest([cohort])}),
    getReceipt:async()=>({chainId:1,header:block(12),receipt:{transactionHash:tx,blockHash:hash(12),logs:[{address,logIndex:'0x3',data:'0x',topics:[]}]}})};
  assert.equal((await recoverArchive(input)).receipts,1);
  const fail=()=>{throw Error('Unexpected network access');};
  const repeat=await recoverArchive({...input,recover:fail,getReceipt:fail});
  assert.equal(repeat.recovered,1);assert.equal(repeat.receipts,1);assert.deepEqual(repeat.rangeGaps,[]);
}));

test('edition coverage inventories recovered originals even before the running worker updates its report',async()=>scratch(async directory=>{
  const range={chainId:1,manager:address,fromBlock:12,toBlock:12,endHash:hash(12),kind:'initialize',count:1};
  const log={...cohort,rawTopics:[hash(5)],rawData:'0x01'};
  const stored={chainId:1,header:block(12),receipt:{transactionHash:tx,blockHash:hash(12),
    logs:[{address,logIndex:'0x3',data:log.rawData,topics:log.rawTopics}]}};
  const key='1/'+hash(12)+'/'+tx;
  const file=join(directory,'receipts',key+'.json');
  const stale={receiptGaps:[{key,reason:'Archive previously timed out'}]};
  const input={directory,managers:[manager],ranges:[range],boundaries:[{chainId:1,status:'finalized',number:13}],
    receiptScopes:['1/'+address],retainedOnly:true,lastReport:stale,recover:assert.fail,getReceipt:assert.fail};
  await writeArtifact(join(directory,'coverage.json'),stale);
  await writeArtifact(join(directory,'spans','1',address,'initialize','12-12.json'),
    {...range,records:[log],digest:artifactDigest([log])});
  assert.deepEqual((await recoverArchive(input)).receiptGaps,stale.receiptGaps);
  await writeArtifact(file,stored);
  const recovered=await recoverArchive(input);
  assert.equal(recovered.events,1);assert.equal(recovered.receipts,1);assert.deepEqual(recovered.receiptGaps,[]);
  assert.equal(recovered.receiptScope.spanTargets,1);
  const outside=await recoverArchive({...input,receiptScopes:[]});
  assert.equal(outside.receipts,0);
  assert.equal(outside.receiptScope.outside.otherHook,1);
  assert.equal(outside.receiptScope.additionalOriginals,1);
  assert.equal(outside.originals.find(entry=>entry.kind==='receipt').scope,'otherHook');
  const unpinned=await recoverArchive({...input,boundaries:[],ranges:[{...range,count:0}]});
  assert.equal(unpinned.knownEmpty,0);assert.match(unpinned.rangeGaps[0].reason,/finalized/);
  const replaced=await recoverArchive({...input,boundaries:[{chainId:1,status:'finalized',number:12,hash:hash(100)}],
    ranges:[{...range,count:0}]});
  assert.equal(replaced.knownEmpty,0);assert.equal(replaced.rangeGaps.length,1);
  assert.deepEqual(JSON.parse(await readFile(join(directory,'coverage.json'),'utf8')),stale);
  stored.receipt.logs[0].data='0x02';
  await writeArtifact(file,stored);
  assert.match((await recoverArchive(input)).receiptGaps[0].reason,/disagrees/);
  assert.match((await recoverArchive({...input,retainedOnly:false})).receiptGaps[0].reason,/disagrees/);
}));

test('original range and receipt links are checked against their own edition with a local native backup',async()=>scratch(async dataDir=>{
  const id='2026-12-02-deadbeef',cutoff='2026-12-02T12:00:00.000Z',archive='a'.repeat(64)+'/1796231345';
  const root=join(dataDir,'atlas','archives',archive);
  const raw={chainId:1,records:[cohort]},sha=contentHash(raw);
  const original={kind:'span',key:'1/'+address+'/initialize/12-12',count:1,sha};
  const report={recovered:1,knownEmpty:0,events:1,receipts:0,originals:[original],rangeGaps:[],receiptGaps:[]};
  const proof=contentHash(report),range={from:1,to:100};
  const context={archive:{receiptArchive:archive,coverage:{proof}},coverage:{managers:[]},boundaries:[]};
  const client={query:async(ref)=>getFunctionName(ref)==='atlas:context'?context:{id,cutoff,status:'published',manifest:{range}}};
  const backup=new Map([[sha,Buffer.from(JSON.stringify(raw))],[proof,Buffer.from(JSON.stringify(report))]]);
  const api=createAtlasService({client,dataDir,blobStore:{bytes:async key=>backup.get(key)}});
  const get=args=>api.read(new URLSearchParams({snapshot:id,view:'archive-originals',...args}));
  assert.deepEqual((await get({kind:'span'})).originals,[original]);
  assert.equal((await get({chain:'10'})).total,0);
  assert.deepEqual((await get({sha})).packet,raw);
  await assert.rejects(get({sha:'c'.repeat(64)}),{status:404});
  await writeArtifact(join(root,'spans',original.key+'.json'),{changed:true});
  assert.deepEqual((await get({sha})).packet,raw);
  backup.delete(sha);
  await assert.rejects(get({sha}),{status:409});
}));

test('publication reviews bind three independent assessments to every claim and its exact evidence',async()=>scratch(async directory=>{
  const dossier={id:'1:'+address,deployment:manager,claims:[{id:'fee',statement:'Receipt logged zero',provenanceIds:['log-2']}],provenance:[{id:'log-2'},{id:'other-log'}]};
  const roles=Object.fromEntries(['engineering','economics','reviewer'].map(agent=>[agent,{agent,model:'gpt-6.2-sol',effort:'high',finding:'Checked '+agent+' evidence.'}]));
  const record={id:dossier.id,roles,fingerprint:claimFingerprint(dossier),limit:'Other intervals have incomplete coverage.',coverage:{verdict:'bounded-gap',reason:'One zero fee event with an explicit interval.'},
    decisions:[{claimId:'fee',verdict:'accepted',challenge:'Was a transfer executed?',reason:'The fee event records zero.',proofIds:['log-2']}]};
  assert.throws(()=>verifyReview(dossier,{...record,decisions:[]}),/every claim/);
  assert.equal(verifyReview(dossier,{...record,coverage:{verdict:'revision-required',reason:'An available withdrawal receipt was omitted.'}}).status,'revision required');
  assert.throws(()=>verifyReview(dossier,{...record,decisions:[{...record.decisions[0],proofIds:['other-log']}]}),/this claim/);
  assert.throws(()=>verifyReview(dossier,{...record,roles:{...roles,reviewer:roles.economics}}),/distinct/);
  assert.equal((await saveReview(directory,dossier,record)).status,'reviewed');
  dossier.claims[0].statement='The recipient was paid.';
  assert.equal((await loadReview(directory,dossier)).status,'pending-independent-review');
}));

test('callback source labels describe archived files without claiming inheritance or dispatch',()=>{
  const id='1:'+address, compilationId='compilation', sha256='a'.repeat(64);
  const rootFile='provider/FlatHook.sol';
  const files=['lib/hooks/BaseHook.sol','lib/v4/src/libraries/Hooks.sol','project/InvestmentHook.sol',rootFile];
  const codeIndex={byDeployment:{[id]:compilationId},byCompilation:{[compilationId]:{
    sources:files.map(file=>({file,sha256,bytes:25})),
    callbacks:files.map(file=>({file,sha256,function:'beforeSwap',start:2,end:3})),
  }}};
  const sourceExport={positiveMatches:{[id]:{status:'exact-runtime-match',qualifiedName:rootFile+':FlatHook'}}};
  const dossier=buildDossier({...manager},undefined,{codeIndex,sourceExport});
  const labels=new Map(dossier.provenance.filter(point=>point.id.startsWith('source-location-')).map(point=>[point.file,point.sourceRole]));
  assert.deepEqual(files.map(file=>labels.get(file)),['Base hook source file','Hook library source file','Project source file','Root source file']);
  assert.ok(dossier.claims.filter(claim=>claim.id.startsWith('source-location-')).every(claim=>claim.status==='source-declaration'));
});

test('offline source viewer binds original bytes to the deployment and published research input',async()=>scratch(async directory=>{
  const source='contract Hook {\n  uint256 public fee;\n}\n';
  const sha=createHash('sha256').update(source).digest('hex');
  const dir=join(directory,'atlas','editions','date-1');
  await mkdir(dir,{recursive:true});
  const folder=join(directory,'atlas','source-library','blobs',sha.slice(0,2));
  await mkdir(folder,{recursive:true});await writeFile(join(folder,sha+'.txt'),source);
  const input={codeIndex:{byDeployment:{['1:'+address]:'comp'},byCompilation:{comp:{sources:[{file:'Hook.sol',sha256:sha}]}}}};
  await writeFile(join(dir,'research-input.json'),JSON.stringify(input));
  await writeFile(join(dir,'manifest.json'),JSON.stringify({inputs:{research:contentHash(input)}}));
  const reader=withSourceLibrary({read:async()=>({edition:{id:'date-1'}})},directory);
  const params=new URLSearchParams({view:'source',chain:1,address,sha,first:2,last:2});
  assert.deepEqual((await reader.read(params)).lines,['  uint256 public fee;']);
  params.set('address','0x'+'f'.repeat(40));await assert.rejects(reader.read(params),/not captured/);
  params.set('address',address);await writeFile(join(folder,sha+'.txt'),'changed');
  await assert.rejects(reader.read(params),/do not match/);
}));

test('reserves bind the pool to the saved block hash and retry failed observations',async()=>scratch(async directory=>{
  const input={market:{pools:[cohort]}}, bound=[{chainId:1,status:'finalized',number:14,hash:hash(14)}];
  const lookup=async(_pool,{blockNumber})=>({state:'verified',asOf:{blockNumber,blockHash:hash(blockNumber===12?10:blockNumber)}});
  const first=await captureReserves(directory,input,bound,{lookup});
  assert.equal(first.verified,1);assert.equal(first.unavailable,1);
  const blocks=[];
  const next=await captureReserves(directory,input,bound,{lookup:async(_p,{blockNumber})=>{blocks.push(blockNumber);return {state:'verified',asOf:{blockNumber,blockHash:hash(blockNumber)}};}});
  assert.deepEqual(blocks,[12]);assert.equal(next.verified,2);
  assert.equal(reserveLocation(directory,{...cohort,manager:'..'},12),null);
}));

test('edition history serves day-pinned deduplicated raw events from local verified chunks',async()=>scratch(async root=>{
  const archiveKey='b'.repeat(64)+'/1796231345',dir=join(root,'archives',archiveKey);
  const range={chainId:1,manager:address,kind:'initialize',fromBlock:12,toBlock:12,count:1,endHash:hash(12)};
  const row={...cohort,timestamp:500,event:'Initialize'};
  await writeArtifact(join(dir,'ranges.json'),{ranges:[range]});
  await writeArtifact(join(dir,'spans','1',address,'initialize','12-12.json'),{endHash:range.endHash,records:[row],digest:artifactDigest([row])});
  const histories=await indexEventHistory({root,archiveKey,catalog:{hooks:[manager],range:{from:0,to:700}},details:{details:{}},cutoff:new Date(700000).toISOString()});
  const history=histories['1:'+address];
  assert.equal(history.count,1);
  assert.equal((await readHistoryPage(root,history,0,'1970-01-01')).events[0].transactionHash,tx);
  assert.equal((await readHistoryPage(root,history,0,'1970-01-02')).count,0);
  await assert.rejects(readHistoryPage(root,history,0,'2026-02-31'),/Invalid UTC/);
}));

test('immutable read cache preserves edition identity and clears prior status after publication',async()=>{
  let calls=0,status='draft';
  const service=cacheAtlasReads({read:async()=>({edition:{status},calls:++calls}),command:async()=>{status='published';}});
  const params=new URLSearchParams({snapshot:'first',view:'hook'});
  await service.read(params);await service.read(params);assert.equal(calls,1);
  params.set('snapshot','second');await service.read(params);assert.equal(calls,2);
  await service.command({action:'publish'});assert.equal((await service.read(params)).edition.status,'published');
  params.delete('snapshot');await service.read(params);await service.read(params);assert.equal(calls,5);
});

test('overlapping edition menus share a read and a command refreshes the menu',async()=>{
  const calls=[];
  let published=null;
  const service=cacheAtlasReads({
    read:async params=>{calls.push(params.get('view'));return {published};},
    command:async()=>{published='new-edition';},
  });
  const menu=new URLSearchParams({view:'editions',atlas:'1'});
  const live=new URLSearchParams({view:'operations',atlas:'1'});
  assert.deepEqual(await Promise.all([service.read(menu),service.read(menu)]),[{published:null},{published:null}]);
  assert.deepEqual(calls,['editions']);
  await Promise.all([service.read(live),service.read(live)]);
  assert.deepEqual(calls,['editions','operations','operations']);
  await service.command({action:'publish'});
  assert.equal((await service.read(menu)).published,'new-edition');
  assert.deepEqual(calls,['editions','operations','operations','editions']);
});
