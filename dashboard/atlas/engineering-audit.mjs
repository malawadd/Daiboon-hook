import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { editionPackets } from './peer-review.mjs';
import { writeArtifact } from './archive.mjs';

const address = /^0x[\da-f]{40}$/;
const hash = /^0x[\da-f]{64}$/;
const digest = /^[\da-f]{64}$/;
const bytes = /^0x(?:[\da-f]{2})*$/i;
const bits = ['beforeInitialize','afterInitialize','beforeAddLiquidity','afterAddLiquidity','beforeRemoveLiquidity',
  'afterRemoveLiquidity','beforeSwap','afterSwap','beforeDonate','afterDonate','beforeSwapReturnDelta',
  'afterSwapReturnDelta','afterAddLiquidityReturnDelta','afterRemoveLiquidityReturnDelta'];
const read = file => readFile(file,'utf8').then(JSON.parse);

function chainPoint(boundary, record, cutoff) {
  if (!record || !Number.isSafeInteger(record.blockNumber) || record.blockNumber<0 || !hash.test(record.blockHash)) return false;
  if (record.timestamp!=null && (!Number.isSafeInteger(record.timestamp)||record.timestamp>cutoff)) return false;
  return !boundary || boundary.status!=='finalized' || record.blockNumber<boundary.number ||
    (record.blockNumber===boundary.number && record.blockHash===boundary.hash);
}

export function auditEngineeringPacket(packet,{cutoff,boundary,sourceExport,codeIndex}={}) {
  const {id,fingerprint,dossier:d,evidence=[]}=packet;
  const {chainId,address:account,swaps=0,liquidityChanges=0}=d.deployment;
  const problems=[];
  const provenance=new Map(d.provenance.map(item=>[item.id,item]));
  const cases=new Map(d.cases.map(item=>[item.id,item]));
  const claimIds=new Set(d.claims.map(item=>item.id));
  if (!Number.isSafeInteger(chainId) || chainId<=0 || !address.test(account) || id!==chainId+':'+account)
    return {id,fingerprint,supported:false,problems:['Deployment identity is invalid.']};

  const mask=Number(BigInt(account)&0x3fffn);
  const callbacks=bits.filter((_,index)=>mask&(1<<(13-index)));
  if (JSON.stringify(callbacks)!==JSON.stringify(d.engineering.permissions) ||
    JSON.stringify(callbacks)!==JSON.stringify(d.dimensions?.callbackFlags) ||
    provenance.get('permissions')?.mask!=='0x'+mask.toString(16)) problems.push('Address flags mismatch.');
  if (!provenance.has('inventory')) problems.push('Frozen deployment record is missing.');
  if (provenance.size!==d.provenance.length || cases.size!==d.cases.length || claimIds.size!==d.claims.length) {
    problems.push('Duplicate evidence identifier.');
  }
  for(const claim of d.claims) {
    if (!claim.provenanceIds?.length || claim.provenanceIds.some(key=>!provenance.has(key)) ||
        claim.caseIds?.some(key=>!cases.has(key))) problems.push('Unlinked claim '+claim.id);
  }
  const runtime=d.state?.runtime;
  if(runtime?.status==='observed'&&(!chainPoint(boundary,runtime,cutoff)||
    !digest.test(runtime.bytecodeSha256)||!(runtime.codeSize>0))) problems.push('Invalid pinned bytecode evidence.');
  if(runtime?.status==='no-code-at-block'&&(!chainPoint(boundary,runtime,cutoff)||runtime.codeSize!==0))
    problems.push('Invalid no-code observation.');
  for(const state of d.state?.reads??[]) {
    if(!chainPoint(boundary,state,cutoff)||!bytes.test(state.calldata)||!bytes.test(state.result)||!provenance.has(state.provenanceId))
      problems.push('Invalid historical read '+state.name);
  }

  const materialSources=d.provenance.filter(p=>p.id.startsWith('mechanism-location-'));
  const source=sourceExport?.positiveMatches?.[id];
  const indexed=codeIndex?.byCompilation?.[codeIndex.byDeployment?.[id]];
  const ids=new Set((indexed?.sources??[]).map(file=>file.sha256));
  for (const item of materialSources) {
    if (!source || source.compilationId!==item.compilationId ||
      !digest.test(item.sourceSha256) || (item.startLine && !ids.has(item.sourceSha256)))
      problems.push('Unbound mechanism source '+item.id);
  }
  let coordinateOnly=0;
  for(const example of d.cases) {
    if(!chainPoint(boundary,example,cutoff)||!hash.test(example.txHash)||example.chainId!==chainId) {
      problems.push('Invalid case block or chain '+example.id);
      continue;
    }
    const seen=new Set();
    for(const log of example.logs??[]) {
      if (!Number.isSafeInteger(log.logIndex)||log.logIndex<0||seen.has(log.logIndex)||!address.test(log.address)) {
        problems.push('Invalid log coordinate '+example.id);
        continue;
      }
      seen.add(log.logIndex);
      if(log.topics===null&&example.kind==='pool') coordinateOnly++;
      else if(!Array.isArray(log.topics)||log.topics.some(v=>!hash.test(v))||!bytes.test(log.data)) {
        problems.push('Invalid log bytes '+example.id);
      }
    }
    for(const flow of example.flows??[]) {
      if(!claimIds.has(flow.claimId)||flow.logIndexes?.some(index=>!seen.has(index)))
        problems.push('Unlinked economic flow '+flow.id);
    }
  }
  const caseCount=d.cases.filter(item=>item.kind!=='pool').length;
  const poolCount=d.cases.length-caseCount;
  const exactSource=d.engineering.sourceStatus;
  const named=d.deployment.name&&d.deployment.name.toLowerCase()!=='hook';
  const sourceAvailable=/runtime-match|explorer-.*verification|runtime-peer/.test(exactSource??'')||Boolean(source);
  const priority=Boolean(sourceAvailable&&(swaps>0||liquidityChanges>0||named)&&!d.review?.required);
  const scope=d.review?.required?'engineering and retained material evidence':'catalog and evidence boundary only';
  const cuts=[
    'Address flags 0x'+mask.toString(16)+' encode '+(callbacks.length?callbacks.join(', '):'no callbacks')+'.',
    runtime?.status==='observed'?'Pinned block '+runtime.blockNumber+' establishes '+runtime.codeSize+' runtime bytes, SHA-256 '+runtime.bytecodeSha256+'.':
      runtime?.status==='no-code-at-block'?'The retained pinned read observed empty runtime at block '+runtime.blockNumber+'.':
      'A pinned runtime observation is unavailable.',
    sourceAvailable?'Source evidence status '+(exactSource??source.status)+(source?.compilationId?' for compilation '+source.compilationId:'')+'.':
      'A deployment-specific source match remains open.',
    'Retained links include '+poolCount+' pool initialization witnesses, '+caseCount+' transaction cases and '+(d.state?.reads?.length??0)+' historical getters.',
    coordinateOnly?coordinateOnly+' pool witnesses retain decoded coordinates and await original log bytes.':'',
    d.review?.required?'The engineering evidence is scoped to the retained deployment, blocks and source paths.':
      'This check addresses the recorded evidence boundary. Full contract semantics, security and realized economic attribution remain outside this review.',
  ].filter(Boolean);
  return {id,fingerprint,supported:problems.length===0,scope,problems,priority,sourceAvailable,swaps,cases:caseCount,poolCount,
    savedEvidence:evidence.length,material:Boolean(d.review?.required),finding:cuts.join(' ')};
}

export async function auditEdition(root,edition) {
  const area=join(root,'editions',edition);
  const [manifest,archive,research]=await Promise.all([
    read(join(area,'manifest.json')),read(join(area,'archive.json')),read(join(area,'research-input.json')),
  ]);
  const cutoff=Math.floor(Date.parse(manifest.cutoff)/1000);
  if(!Number.isSafeInteger(cutoff))throw Error('Edition cutoff is not valid.');
  const chains=new Map((archive.boundaries??[]).map(row=>[row.chainId,row]));
  const records=[];
  for await (const packet of editionPackets(root,edition)) {
    records.push(auditEngineeringPacket(packet,{cutoff,boundary:chains.get(packet.dossier.deployment.chainId),
      codeIndex:research.codeIndex,sourceExport:research.sourceExport}));
  }
  if (records.length!==manifest.counts.hooks)throw Error('Edition inventory count differs from audit records.');
  return {edition,cutoff:manifest.cutoff,records};
}

if (process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const root=process.argv[3]??'.daiboon/dashboard/atlas';
  const edition=process.argv[2];
  if(!edition||!/^\d{4}-\d{2}-\d{2}-[\da-f]{8}$/.test(edition))throw Error('Pass a completed Atlas edition ID.');
  const audit=await auditEdition(root,edition);
  await writeArtifact(join(root,'engineering-audit-'+edition+'.json'),audit);
  console.log(JSON.stringify({total:audit.records.length,supported:audit.records.filter(row=>row.supported).length,
    semanticQueue:audit.records.filter(row=>row.priority).length,
    exceptions:audit.records.filter(row=>!row.supported).slice(0,20).map(({id,problems})=>({id,problems}))},null,2));
}
