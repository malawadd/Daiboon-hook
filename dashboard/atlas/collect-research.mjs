import { spawn } from 'node:child_process';
import { mkdir,readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { harvest } from './research-collect.mjs';
import { saveRuntimeOriginal } from './runtime-originals.mjs';
import {collectSecondarySource} from './secondary-source.mjs';

const script=name=>fileURLToPath(new URL(name,import.meta.url));
const read=file=>readFile(file,'utf8').then(JSON.parse).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
function runPython(args,signal){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.env.DAIBOON_ATLAS_PYTHON||'python',args,{signal,windowsHide:true,stdio:'inherit'});
    child.once('error',reject);
    child.once('close',code=>code===0?resolve():reject(Error('Source collector exited with code '+code)));
  });
}

// This path runs only on an explicit new-cohort build. Shared blobs are
// content-addressed. State observations and export joins belong to one cutoff.
export async function collectResearch({root,catalog,cutoff,directory,boundaries,signal}){
  const work=join(root,'archives',catalog.inventoryHash,String(Math.floor(Date.parse(cutoff)/1000)),'research');
  await mkdir(work,{recursive:true});
  const observed=join(work,'observations.json'),matches=join(work,'source-export.json'),index=join(work,'research-code-index.json');
  const pins=Object.fromEntries(boundaries.filter(b=>b.status==='finalized').map(b=>[b.chainId,{blockNumber:b.number,blockHash:b.hash,timestamp:b.timestamp}]));
  await harvest({...catalog,cutoffAt:cutoff},observed,{chainCheckpoints:pins,signal,
    saveOriginal:(...args)=>saveRuntimeOriginal(root,...args)});
  signal?.throwIfAborted();
  const gaps=[];
  try {
    if(!await read(matches))await runPython([script('./research-source-export.py'),join(directory,'catalog.json'),join(work,'source-export.db'),matches],signal);
    if(Object.keys((await read(matches))?.positiveMatches??{}).length){
      const library=join(root,'source-library');
      await runPython([script('./source_library.py'),work,'--library-root',library],signal);
      await runPython([script('./targeted_roots.py'),work,'--library-root',library],signal);
      const {indexRootPaths}=await import('./contract-paths.mjs');
      await indexRootPaths(work,library);
    }
  } catch(error){
    signal?.throwIfAborted();
    gaps.push('Public verified-source collection was incomplete: '+error.message);
  }
  const observations=await read(observed),sourceExport=await read(matches);
  let explorerInput;
  try{
    explorerInput=await collectSecondarySource({root,work,states:observations,sourceExport,signal});
  }catch(error){
    signal?.throwIfAborted();gaps.push('Secondary source lookup was incomplete: '+error.message);
  }
  return {observations,sourceExport,codeIndex:await read(index),explorerInput,gaps};
}
