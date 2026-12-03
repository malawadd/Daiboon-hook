import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { contentHash } from './edition-capture.mjs';
import { wrapperResearch } from './research-wrappers.mjs';
import { proxySourceFile } from './research-proxies.mjs';

const fail=(message,status)=>Object.assign(new Error(message),{status});
export function withSourceLibrary(atlas,dataDir,blobStore){
  const root=join(dataDir,'atlas'), cache=new Map();
  async function files(id){
    if(!cache.has(id)){
      const load=async()=>{
        const dir=join(root,'editions',id);
        const [manifest,research]=await Promise.all(['manifest.json','research-input.json'].map(name=>
          readFile(join(dir,name),'utf8').then(JSON.parse)));
        if(manifest.inputs?.research!==contentHash(research))throw fail('The saved research input does not match this edition.',409);
        return research;
      };
      if(cache.size>=2)cache.delete(cache.keys().next().value);
      cache.set(id,load().catch(e=>{cache.delete(id);throw e;}));
    }
    return cache.get(id);
  }
  return {...atlas,async read(params){
    if(params.get('view')!=='source')return atlas.read(params);
    const hash=params.get('sha'),address=params.get('address')?.toLowerCase(),chainId=Number(params.get('chain'));
    if(!/^[0-9a-f]{64}$/.test(hash??'')||!/^0x[0-9a-f]{40}$/.test(address??'')||!Number.isSafeInteger(chainId)||chainId<=0)throw fail('Invalid source file coordinates.',400);
    const lookup=new URLSearchParams(params);lookup.set('view','hook');
    const hook=await atlas.read(lookup),id=hook.edition?.id;
    if(!id||!/^[\da-z-]+$/i.test(id))throw fail('Select a completed edition.',404);
    const deployment=chainId+':'+address;
    const provenance=hook.dossier?.provenance??[];
    const bound=provenance.find(p=>p.sourceSha256===hash&&typeof p.file==='string'&&p.compilationId&&
      provenance.some(library=>library.id==='source-library'&&library.compilationId===p.compilationId));
    // A source span already in the immutable native dossier supplies the exact
    // deployment, compilation, file path and digest. Only the broader file
    // browser and embedded proxy/wrapper sources need the full research index.
    async function resolveFile(){
      if(bound)return {file:{file:bound.file,sha256:hash},compilation:bound.compilationId};
      const research=await files(id);
      const {codeIndex:index={},wrapperEvidence,explorerEvidence,proxyEvidence}=research;
      const compilation=index.byDeployment?.[deployment];
      const wrapper=hook.dossier?.provenance?.some(item=>item.id==='wrapper-runtime-proof')?wrapperResearch(deployment,wrapperEvidence):null;
      const proxy=hook.dossier?.provenance?.some(item=>item.id==='proxy-source')?proxyEvidence?.deployments?.[deployment]:null;
      const proxyFile=proxySourceFile(proxy,hash);
      const inline=wrapper?.source.files.find(item=>item.sha256===hash)??proxyFile;
      if(!inline && compilation && explorerEvidence?.codeIndex?.byDeployment?.[deployment]===compilation
        && !hook.dossier?.provenance?.some(item=>item.id==='source-library'&&item.compilationId===compilation)) {
        throw fail('The source comparison is outside the dossier’s pinned observations.',404);
      }
      const file=inline?{file:inline.file,sha256:inline.sha256}:index.byCompilation?.[compilation]?.sources?.find(item=>item.sha256===hash);
      if(!file)throw fail('This file was not captured for this deployment in this edition.',404);
      return {file,inline,compilation:(proxyFile?proxy.implementation:null)??compilation??wrapper?.source.qualifiedName};
    }
    const {file,inline,compilation}=await resolveFile();
    let bytes=inline?Buffer.from(inline.content):await readFile(join(root,'source-library','blobs',hash.slice(0,2),hash+'.txt'))
      .catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    if((!bytes||createHash('sha256').update(bytes).digest('hex')!==hash)&&blobStore)bytes=await blobStore.bytes(hash);
    if(!bytes)throw fail('The captured source file is missing from local storage.',409);
    if(createHash('sha256').update(bytes).digest('hex')!==hash)throw fail('The local source bytes do not match the recorded compilation.',409);
    const lines=bytes.toString('utf8').split(/\r?\n/);
    const first=Number(params.get('first')??1),last=Number(params.get('last')??Math.min(lines.length,first+159));
    if(!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<1||last<first||first>lines.length||last-first>=500)throw fail('Choose a valid source range of up to 500 lines.',400);
    return {edition:hook.edition,chainId,address,compilation,file,
      first,last:Math.min(lines.length,last),totalLines:lines.length,lines:lines.slice(first-1,last)};
  }};
}
