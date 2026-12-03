import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {mapWork,writeArtifact} from './archive.mjs';
import {explorerPaths,retainExplorerSource} from './research-explorer-input.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const registryUrl='https://chains.blockscout.com/api/chains';
const read=file=>readFile(file,'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return null;throw error;});

// A new cohort uses the runtime at its own cutoff. A retry can reuse a verifier
// response only for the same deployment and block.
export async function collectSecondarySource({root,work,states,sourceExport,signal=new AbortController().signal,request=fetch}){
  const registryFile=join(work,'explorer-registry.json');
  let registry=await read(registryFile);
  if(!registry){
    const res=await request(registryUrl,{signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
    if(!res.ok)throw Error('Public explorer registry returned HTTP '+res.status);
    registry=await res.json();await writeArtifact(registryFile,registry);
  }
  const folder=join(work,'secondary-sources');await mkdir(folder,{recursive:true});
  const observations={},exactMatches={},byCompilation={},byDeployment={};
  const candidates=Object.entries(states.deployments).filter(([id,state])=>!sourceExport?.positiveMatches?.[id]&&
    /^\d+:0x[\da-f]{40}$/.test(id)&&state.runtime?.status==='observed');
  const networks=Map.groupBy(candidates,([id])=>id.split(':')[0]);
  await mapWork([...networks],4,async ([chain,rows])=>{
    const listed=registry[chain]?.explorers?.find(site=>site.hostedBy==='blockscout'&&/^https:\/\//.test(site.url));
    for(const [id,{runtime}] of rows){
      signal.throwIfAborted();
      const sourcify={datasetUrl:sourceExport?.source,inventoryCapturedAt:states.inventoryCapturedAt};
      if(!listed){
        observations[id]={status:'no-supported-secondary-provider',source:registryUrl,sourcify};continue;
      }
      const [network,address]=id.split(':');
      const url=new URL('/api/v2/smart-contracts/'+address,listed.url).href;
      const stem=join(folder,network+'-'+address+'-'+runtime.blockHash);
      let result=await read(stem+'.lookup.json');
      if(!result||result.status==='source-query-unavailable'){
        try{
          const res=await request(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});
          result={source:url,status:res.status===404?'no-explorer-record':'source-query-unavailable',httpStatus:res.status};
          if(res.ok){
            const raw=await res.text(),body=JSON.parse(raw);
            result.status=body.is_verified&&body.source_code?'verified-source-reported':'no-verified-explorer-source';
            if(result.status==='verified-source-reported'){
              result.sourceSha256=hash(body.source_code);result.responseSha256=hash(raw);
              await writeFile(stem+'.response',raw);
            }
          }
        }catch(error){
          signal.throwIfAborted();result={source:url,status:'source-query-unavailable',reason:error.message};
        }
        await writeArtifact(stem+'.lookup.json',result);
        await delay(350,undefined,{signal});
      }
      observations[id]={...result,id,sourcify};
      if(result.status!=='verified-source-reported')continue;
      const raw=await readFile(stem+'.response','utf8');
      const entry=await retainExplorerSource(root,{...result,id},runtime,raw);
      if(!entry){observations[id].status='reported-source-differs-from-pinned-runtime';continue;}
      observations[id].status=entry.match.status;
      exactMatches[id]=entry.match;byDeployment[id]=entry.match.compilationId;
      byCompilation[entry.match.compilationId]=entry.compilation;
    }
  });
  const contractPaths=await explorerPaths(root,Object.values(exactMatches),byCompilation,states.inventoryCapturedAt);
  return {version:1,inventoryCapturedAt:states.inventoryCapturedAt,observations,exactMatches,codeIndex:{byCompilation,byDeployment},contractPaths};
}
