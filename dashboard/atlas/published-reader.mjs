import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {getFunctionName} from 'convex/server';
import {contentHash,writeArtifact} from './edition-capture.mjs';

const read=path=>readFile(path,'utf8').then(JSON.parse);
const publicationFile='last-publication.json';
const readIndexFile='publication-read-index.json';
const idPattern=/^\d{4}-\d{2}-\d{2}-[a-f0-9]{8}$/;

export function registerEvidence(originals,entry){
  if(typeof entry?.id!=='string'||!entry.id)throw Error('A local evidence record has no citation identifier.');
  const sha=contentHash(entry);
  const previous=originals.get(entry.id);
  if(previous===sha)return false;
  if(previous!==undefined)throw Error('Conflicting evidence for the same local citation: '+entry.id);
  originals.set(entry.id,sha);
  return true;
}

async function checkedFile(file,hash){
  const value=await read(file);
  if(contentHash(value)!==hash)throw Error('Published file failed its edition digest check.');
  return value;
}

// This index locates an item. Each chosen packet is still verified against the
// native edition's manifest on read. Only a successful publish moves the pointer.
export async function preparePublishedReader(root,row){
  const dir=join(root,'editions',row.id),{manifest}=row;
  const confirmed=await read(join(root,publicationFile)).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  const prior=confirmed?.editions?.[row.id];
  if(prior?.hash===manifest.hash&&prior.indexHash){
    const cached=await read(join(dir,readIndexFile)).catch(()=>null);
    if(cached&&contentHash(cached)===prior.indexHash)return prior.indexHash;
  }
  const dossiers={},buckets={},originals=new Map();
  for(const [part,hash] of manifest.batchHashes.entries()){
    const items=await checkedFile(join(dir,'part-'+part+'.json'),hash);
    for(const item of items){
      dossiers[item.summary.id]=part;
      for(const entry of item.evidence??[])registerEvidence(originals,entry);
    }
  }
  const evidence=await read(join(dir,'evidence-index.json'));
  if(evidence.source!==manifest.hash)throw Error('The publication evidence index belongs to another edition.');
  for(const [part,hash] of evidence.hashes.entries()){
    const value=await checkedFile(join(dir,'evidence-'+part+'.json'),hash);
    for(const entry of value.records){
      if(contentHash(entry.id).slice(0,2)!==value.bucket||originals.get(entry.id)!==contentHash(entry))
        throw Error('A published proof differs from its reviewed dossier evidence.');
      originals.delete(entry.id);
    }
    (buckets[value.bucket]??=[]).push({part,hash});
  }
  if(originals.size)throw Error('The publication is missing reviewed dossier evidence.');
  const index={manifest:manifest.hash,dossiers,buckets};
  await writeArtifact(join(dir,readIndexFile),index);
  return contentHash(index);
}

export async function rememberPublication(root,row,indexHash){
  if(row.status!=='published'||!row.manifest?.publication?.eligible)throw Error('Expected a confirmed native publication.');
  const {id,createdAt,cutoff,completedAt,publishedAt,seed,progress}=row;
  const file=join(root,publicationFile);
  const prior=await read(file).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
  await writeArtifact(file,{current:id,editions:{...prior?.editions,[id]:{id,createdAt,cutoff,completedAt,publishedAt,seed,progress,
    status:'published',hash:row.manifest.hash,indexHash}}});
}

export async function publishedReadClient(root){
  const pointer=await read(join(root,publicationFile)).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
  if(!pointer||!idPattern.test(pointer.current)||!pointer.editions?.[pointer.current])return null;
  const loaded=new Map();
  async function publication(id){
    if(!idPattern.test(id)||!Object.hasOwn(pointer.editions,id))return null;
    if(!loaded.has(id)){
      const promise=(async()=>{
        const dir=join(root,'editions',id),metadata=pointer.editions[id];
        const [manifest,index]=await Promise.all([read(join(dir,'manifest.json')),read(join(dir,readIndexFile))]);
        const {hash,...contents}=manifest;
        if(!manifest.publication?.eligible||hash!==metadata.hash||hash!==index.manifest||contentHash(contents)!==hash||
          metadata.indexHash&&contentHash(index)!==metadata.indexHash)
          throw Error('The saved publication does not match its confirmed edition.');
        return {dir,row:{...metadata,manifest},index};
      })();
      loaded.set(id,promise);
    }
    return loaded.get(id);
  }
  await publication(pointer.current);
  return {query:async(ref,args)=>{
    const name=getFunctionName(ref);
    if(name==='atlas:inventory'){
      const records=await Promise.all(Object.keys(pointer.editions).map(publication));
      return {editions:records.map(p=>p.row).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)),
        published:(await publication(pointer.current)).row};
    }
    const p=await publication(args.id);
    if(!p)return null;
    if(name==='atlas:get')return p.row;
    const manifest=p.row.manifest;
    if(name==='atlas:context'){
      const [context,archive]=await Promise.all([checkedFile(join(p.dir,'context.json'),manifest.inputs.context),
        checkedFile(join(p.dir,'archive.json'),manifest.inputs.archive)]);
      return {...context,archive,boundaries:archive.boundaries};
    }
    if(name==='atlas:item'&&args.kind==='evidence'){
      for(const {part,hash} of p.index.buckets[args.bucket]??[]){
        const packet=await checkedFile(join(p.dir,'evidence-'+part+'.json'),hash);
        const record=packet.records.find(row=>row.id===args.item);
        if(record)return record;
      }
      return null;
    }
    if(name==='atlas:item'){
      const part=p.index.dossiers[args.item];
      if(!Number.isSafeInteger(part))return null;
      const items=await checkedFile(join(p.dir,'part-'+part+'.json'),manifest.batchHashes[part]);
      const item=items.find(row=>row.summary.id===args.item);
      return item?{detail:item.detail,peers:[]}:null;
    }
    throw Error('This operation requires the native edition store.');
  }};
}
