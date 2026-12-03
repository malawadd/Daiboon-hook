import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {contentHash,writeArtifact} from './edition-capture.mjs';

// Run against the published shapes, independent of the code producing claims.
// The local dossier stores the cited records, which can also carry coordinates
// for original source bytes, traces, and full archived receipts.
export function createCitationAudit(){
  const errors=new Map(),counts={deployments:0,claims:0,claimLinks:0,receiptLogLinks:0};
  function check(dossier){
    counts.deployments++;
    const reasons=[];
    const sources=new Set((dossier.provenance??[]).map(x=>x.id));
    const cases=new Map((dossier.cases??[]).map(x=>[x.id,x]));
    if(sources.size!==(dossier.provenance??[]).length)reasons.push('Duplicate local provenance identifier.');
    if(cases.size!==(dossier.cases??[]).length)reasons.push('Duplicate local receipt identifier.');
    if(new Set(dossier.claims?.map(x=>x.id)).size!==(dossier.claims??[]).length)reasons.push('Duplicate local finding identifier.');
    for(const claim of dossier.claims??[]){
      counts.claims++;
      const provenance=claim.provenanceIds??[],receipts=claim.caseIds??[];
      if(!provenance.length&&!receipts.length)reasons.push(claim.id+' has no local citation.');
      for(const [links,records] of [[provenance,sources],[receipts,cases]]){
        counts.claimLinks+=links.length;
        for(const link of links)if(!records.has(link))reasons.push(claim.id+' cites a missing record '+link+'.');
      }
    }
    for(const receipt of cases.values()){
      for(const flow of receipt.flows??[]){
        const record=flow.caseId?cases.get(flow.caseId):receipt;
        if(!record){reasons.push(receipt.id+' links a movement to a missing receipt.');continue;}
        const indices=new Set(record.logs?.map(log=>log.logIndex));
        for(const index of flow.logIndexes??flow.logIndices??[]){
          counts.receiptLogLinks++;
          if(!indices.has(index))reasons.push(record.id+' omits cited log '+index+'.');
        }
      }
    }
    if(reasons.length)errors.set(dossier.id,[...new Set(reasons)]);
  }
  return {check,result:()=>({...counts,failed:errors.size,issues:Object.fromEntries(errors)})};
}

export async function auditSavedEdition(directory){
  const manifest=JSON.parse(await readFile(join(directory,'manifest.json')));
  const audit=createCitationAudit();
  for(const [n,digest] of manifest.batchHashes.entries()){
    const records=JSON.parse(await readFile(join(directory,'part-'+n+'.json')));
    if(contentHash(records)!==digest)throw Error('Dossier batch '+n+' failed its checksum.');
    for(const row of records)audit.check(row.detail.dossier);
  }
  return audit.result();
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [directory,output]=process.argv.slice(2);
  const report=await auditSavedEdition(directory);
  if(output)await writeArtifact(output,report);
  console.log(JSON.stringify({...report,issues:Object.entries(report.issues).slice(0,3)}));
  if(report.failed)process.exitCode=1;
}
