import {copyFile,readFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {contentHash,writeArtifact} from './edition-capture.mjs';
import {claimFingerprint,verifyReview,loadReview} from './review.mjs';
import {summarizeCatalog} from './edition-model.mjs';
import {createCitationAudit} from './citation-audit.mjs';
import {freezeRuntimeLedger} from './runtime-originals.mjs';
import {assertReportedQueue,reportedQueueName} from './reported-queue.mjs';

const read=path=>readFile(path,'utf8').then(JSON.parse);
export async function assessedReview(root,dossier){
  const fingerprint=claimFingerprint(dossier),roles={};
  let judge;
  for(const role of ['engineering','economics','reviewer']){
    const entry=await read(join(root,'assessments',fingerprint,role+'.json')).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
    if(!entry||entry.fingerprint!==fingerprint||entry.role!==role||entry.id!==dossier.id||entry.model!=='gpt-6.2-sol'||
       entry.effort!=='high'||!entry.agent?.trim()||!entry.finding?.trim())continue;
    roles[role]={agent:entry.agent,model:entry.model,effort:entry.effort,finding:entry.finding,
      ...(entry.economicConclusion?{economicConclusion:entry.economicConclusion}:{})};
    if(role==='reviewer')judge=entry;
  }
  if(Object.keys(roles).length===3){
    try{return verifyReview(dossier,{id:dossier.id,fingerprint,roles,decisions:judge.decisions,limit:judge.limit,coverage:judge.coverage,reviewedAt:judge.reviewedAt});}
    catch(error){return {status:'revision required',fingerprint,roles,issues:[error.message]};}
  }
  const existing=await loadReview(join(root,'reviews'),dossier);
  if(existing?.fingerprint===fingerprint)return existing;
  if(dossier.review?.fingerprint===fingerprint&&dossier.review?.coverage){
    try{return verifyReview(dossier,{...dossier.review,id:dossier.id});}catch{/* Older annotations can lack complete role records. */}
  }
  return {status:'pending-independent-review',roles,fingerprint,issues:[]};
}

export async function freezeReviewRevision({root,seed,directory,cutoff,signal,loadReportedQueue}){
  const source=join(root,'editions',seed);
  await mkdir(directory,{recursive:true});
  const prior=await read(join(source,'manifest.json'));
  const {hash,...signed}=prior;
  if(contentHash(signed)!==hash||prior.cutoff!==cutoff)throw Error('Original edition failed its digest or cutoff check');
  for(const file of ['catalog.json','research-input.json','detail-source.json','context.json','archive.json','relationships.json','event-index.json']){
    try{await copyFile(join(source,file),join(directory,file));}
    catch(error){if(error.code!=='ENOENT'||!['event-index.json','relationships.json'].includes(file))throw error;}
  }
  const catalog=await read(join(directory,'catalog.json')),rows=[],batchHashes=[];
  if(prior.inputs.reportedQueue){
    const name=reportedQueueName+'.json';
    const queue=loadReportedQueue?await loadReportedQueue(prior.inputs.reportedQueue):await read(join(source,name));
    assertReportedQueue(queue,cutoff,catalog,prior.inputs.reportedQueue);
    await writeArtifact(join(directory,name),queue);
  }
  let packet=[],bytes=0;
  const citations=createCitationAudit(),runtimeObservations=new Map();
  async function write(){
    if(!packet.length)return;
    await writeArtifact(join(directory,'part-'+batchHashes.length+'.json'),packet);
    batchHashes.push(contentHash(packet));packet=[];bytes=0;
  }
  for(const [sequence,digest] of prior.batchHashes.entries()){
    signal?.throwIfAborted();
    const items=await read(join(source,'part-'+sequence+'.json'));
    if(contentHash(items)!==digest)throw Error('Original dossier batch failed its digest');
    for(const item of items){
      const dossier=item.detail.dossier;
      citations.check(dossier);
      runtimeObservations.set(dossier.id,dossier.state?.runtime);
      const review=await assessedReview(root,dossier);
      dossier.review={required:Boolean(dossier.review?.required),...review};
      if(review.coverage)item.summary.reviewCoverage=review.coverage.verdict;
      else delete item.summary.reviewCoverage;
      if(dossier.dimensions)dossier.dimensions.reviewStatus=review.status;
      for(const row of [item.summary,item.summary.deployment,item.detail.hook,item.detail.hook?.deployment].filter(Boolean)){
        row.classificationStatus=review.status;
        if(row.dimensions)row.dimensions.reviewStatus=review.status;
      }
      const length=Buffer.byteLength(JSON.stringify(item));
      if(length>800_000)throw Error('Reviewed dossier exceeds the native storage limit: '+dossier.id);
      if(packet.length&&(packet.length>=40||bytes+length>720_000))await write();
      bytes+=length;packet.push(item);rows.push(item.summary);
    }
  }
  await write();
  const {counts}=summarizeCatalog(catalog,rows);
  const missing=rows.filter(r=>r.classificationStatus!=='reviewed');
  const report=citations.result();
  await writeArtifact(join(directory,'citation-audit.json'),report);
  const publication={eligible:rows.length>0&&!missing.length&&!report.failed,ready:counts.reviewed,required:rows.length,
    citations:{digest:contentHash(report),failed:report.failed,claims:report.claims,claimLinks:report.claimLinks,receiptLogLinks:report.receiptLogLinks},
    missing:missing.length,examples:missing.slice(0,12).map(r=>r.id)};
  await writeArtifact(join(directory,'search-index.json'),rows);
  const runtime=await freezeRuntimeLedger(root,directory,runtimeObservations,signal);
  const manifest={...signed,counts,batchHashes,batches:batchHashes.length,publication,runtimeOriginals:runtime.ledger.coverage,
    inputs:{...prior.inputs,reviewBase:prior.hash,search:contentHash(rows),runtimeOriginals:runtime.digest}};
  manifest.hash=contentHash(manifest);
  await writeArtifact(join(directory,'manifest.json'),manifest);
}
