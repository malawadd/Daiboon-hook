import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { artifactDigest, writeArtifact } from './archive.mjs';

const decisions=new Set(['accepted','narrowed','rejected']);
const roleNames=['engineering','economics','reviewer'];

function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(value && typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  return value;
}

export function claimFingerprint(dossier){
  const {deployment,engineering,economics,provenance,claims,cases}=dossier;
  // Review is over this deployment's evidence and conclusions. UI-only fields
  // and reviewer annotations do not invalidate an otherwise identical packet.
  return artifactDigest(canonical({deployment,engineering,economics,provenance,claims,cases}));
}

function reviewPath(directory,deployment){
  const {address,chainId}=deployment;
  if(!Number.isSafeInteger(chainId)||chainId<=0||!/^0x[0-9a-f]{40}$/i.test(address))throw Error('Invalid review deployment');
  return resolve(directory,String(chainId),address.toLowerCase()+'.json');
}

export function verifyReview(dossier,record){
  if(record.fingerprint!==claimFingerprint(dossier))throw Error('Evidence changed since this deployment was reviewed');
  if(record.id!==dossier.id)throw Error('Wrong deployment for review');
  const roles=roleNames.map(role=>record.roles?.[role]);
  if(roles.some(r=>!r || r.model!=='gpt-6.2-sol' || r.effort!=='high' || !r.agent?.trim() || !r.finding?.trim()) ||
     new Set(roles.map(r=>r.agent)).size!==roles.length)throw Error('Supply three distinct Sol 6.2 high agent assessments');
  const claims=new Map((dossier.claims??[]).map(c=>[c.id,c]));
  if(!claims.size || claims.size!==dossier.claims.length)throw Error('A reviewed dossier needs individually identified claims');
  const verdicts=new Map();
  for(const check of record.decisions??[]){
    if(!claims.has(check.claimId)||verdicts.has(check.claimId)||!decisions.has(check.verdict)||
       !check.challenge?.trim()||!check.reason?.trim())throw Error('Incomplete or repeated claim decision');
    if(check.verdict!=='rejected'&&(!(check.proofIds?.length)||check.proofIds.some(id=>
      !(dossier.provenance??[]).some(p=>p.id===id)&&!(dossier.cases??[]).some(p=>p.id===id))))throw Error('Review cites unavailable evidence');
    const claim=claims.get(check.claimId);
    const attributed=new Set([...(claim.provenanceIds??[]),...(claim.caseIds??[])]);
    if(check.verdict==='accepted' && !check.proofIds.some(id=>attributed.has(id)))throw Error('Acceptance must cite evidence attributed to this claim');
    verdicts.set(check.claimId,check);
  }
  if(claims.size!==verdicts.size || !record.limit?.trim())throw Error('Record the outstanding uncertainty and assess every claim');
  const coverage=record.coverage;
  if(coverage && (!['sufficient','bounded-gap','revision-required'].includes(coverage.verdict)||!coverage.reason?.trim()))throw Error('Invalid independent dossier coverage verdict');
  const issues=[...verdicts.values()].filter(v=>v.verdict!=='accepted').map(v=>v.reason);
  if(!coverage)issues.push('Independent coverage verdict is pending for the engineering and economic findings.');
  else if(coverage.verdict==='revision-required')issues.push(coverage.reason);
  return {status:issues.length?'revision required':'reviewed',issues,coverage:coverage??null,
    fingerprint:record.fingerprint,roles:record.roles,decisions:record.decisions,limit:record.limit,reviewedAt:record.reviewedAt};
}

export async function loadReview(directory,dossier){
  let record;
  try{record=JSON.parse(await readFile(reviewPath(directory,dossier.deployment),'utf8'));}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
  if(record.id===dossier.id&&record.fingerprint!==claimFingerprint(dossier)){
    return {status:'pending-independent-review',issues:['An earlier assessment refers to different findings or evidence.']};
  }
  try{return verifyReview(dossier,record);}
  catch(error){return {status:'revision required',issues:[error.message]};}
}

export async function saveReview(directory,dossier,record){
  const result=verifyReview(dossier,record);
  const file=reviewPath(directory,dossier.deployment);
  await writeArtifact(file.replace(/\.json$/,'.'+artifactDigest(canonical(record))+'.record.json'),record);
  await writeArtifact(file,record);
  return result;
}
