import { readFile, readdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { claimFingerprint, saveReview } from './review.mjs';
import { writeArtifact } from './archive.mjs';
import { contentHash } from './edition-capture.mjs';
import { assessedReview } from './review-revision.mjs';
import { createCitationAudit } from './citation-audit.mjs';

const repo=fileURLToPath(new URL('../../',import.meta.url));
const read=file=>readFile(file,'utf8').then(JSON.parse);
const roles=new Set(['engineering','economics','reviewer']);

export async function* editionPackets(root,edition) {
  if(!/^[a-z0-9-]+$/i.test(edition))throw Error('Invalid edition ID');
  const dir=join(root,'editions',edition);
  const manifest=await read(join(dir,'manifest.json'));
  const {hash,...signed}=manifest;
  if(contentHash(signed)!==hash)throw Error('Edition manifest failed its digest check');
  const parts=(await readdir(dir)).filter(name=>/^part-\d+\.json$/.test(name)).sort((a,b)=>Number(a.slice(5,-5))-Number(b.slice(5,-5)));
  if(Number(manifest.batches)!==parts.length||manifest.batchHashes.length!==parts.length)throw Error('Edition packets are incomplete');
  const seen=new Set();
  for(const [i,file] of parts.entries()){
    const packet=await read(join(dir,file));
    if(file!=='part-'+i+'.json'||contentHash(packet)!==manifest.batchHashes[i])throw Error('Edition part failed its digest check');
    for(const item of packet){
      const dossier=item.detail.dossier;
      if(seen.has(dossier.id))throw Error('Repeated deployment in edition');
      seen.add(dossier.id);
      yield {id:dossier.id,edition,fingerprint:claimFingerprint(dossier),dossier,evidence:item.evidence};
    }
  }
  if(seen.size!==manifest.counts.hooks)throw Error('Edition deployment count disagrees with its manifest');
}

async function reviewCommand([action,edition,argument],root){
  if(action==='readiness'){
    const counts={deployments:0,sufficient:0,bounded:0,revisionRequired:0,pending:0};
    const examples=[],audit=createCitationAudit();
    for await(const {id,dossier} of editionPackets(root,edition)){
      const verdict=await assessedReview(root,dossier);
      counts.deployments++;audit.check(dossier);
      if(verdict.status==='reviewed')counts[verdict.coverage.verdict==='sufficient'?'sufficient':'bounded']++;
      else{
        counts[verdict.status==='revision required'?'revisionRequired':'pending']++;
        if(examples.length<10)examples.push({id,status:verdict.status,issues:verdict.issues});
      }
    }
    const citations=audit.result();
    return {edition,eligible:counts.deployments>0&&!counts.pending&&!counts.revisionRequired&&!citations.failed,...counts,citations,examples};
  }
  if(action==='queue'){
    let count=0;const byChain={},byFamily={};
    for await(const {dossier} of editionPackets(root,edition)){
      count++;
      const {family,chainId}=dossier.deployment;
      byChain[chainId]=(byChain[chainId]??0)+1;
      if(family)byFamily[family]=(byFamily[family]??0)+1;
    }
    return {edition,count,byChain,byFamily};
  }
  if(!['packet','assess'].includes(action))throw Error('Use queue EDITION, readiness EDITION, packet EDITION chain:address, or assess EDITION assessment.json');
  const record=action==='assess'?await read(resolve(argument)):null;
  const id=record?.id??argument;
  for await(const packet of editionPackets(root,edition)){
    if(packet.id!==id)continue;
    if(action==='packet')return packet;
    if(!roles.has(record.role)||record.fingerprint!==packet.fingerprint||!record.agent?.trim()||
       record.model!=='gpt-6.2-sol'||record.effort!=='high'||!record.finding?.trim())throw Error('Invalid role, deployment or evidence fingerprint in assessment');
    const work=join(root,'assessments',packet.fingerprint);
    await writeArtifact(join(work,record.role+'.json'),record);
    const entries={};
    for(const role of roles){
      try{entries[role]=await read(join(work,role+'.json'));}
      catch(error){if(error.code!=='ENOENT')throw error;}
    }
    if(Object.keys(entries).length<3)return {id,status:'awaiting peers',received:Object.keys(entries)};
    const judge=entries.reviewer;
    const shared={id,roles:Object.fromEntries(Object.entries(entries).map(([role,assessment])=>[role,{
      agent:assessment.agent,model:assessment.model,effort:assessment.effort,finding:assessment.finding,
      ...(assessment.economicConclusion?{economicConclusion:assessment.economicConclusion}:{})}])),
      fingerprint:packet.fingerprint,decisions:judge.decisions,limit:judge.limit,coverage:judge.coverage,reviewedAt:new Date().toISOString()};
    const result=await saveReview(join(root,'reviews'),packet.dossier,shared);
    return {id,status:result.status,issues:result.issues};
  }
  throw Error('This deployment is outside the selected edition');
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const data=resolve(repo,process.env.DAIBOON_DASHBOARD_DATA_DIR??'.daiboon/dashboard','atlas');
  reviewCommand(process.argv.slice(2),data).then(value=>console.log(JSON.stringify(value,null,2)))
    .catch(error=>{console.error(basename(process.argv[1])+': '+error.message);process.exitCode=1;});
}
