import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {makeFunctionReference} from 'convex/server';
import {mapWork} from './archive.mjs';
import {receiptFile} from './event-history.mjs';
import {creatorReceiptFile} from './research-creator-history.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {retryDashboardRead} from '../storage/client.mjs';
import {packBytes,packMemberBytes,packMemberLimit} from './blob-pack.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const isSha=value=>/^[0-9a-f]{64}$/.test(value??'');
const temporaryStorageError=error=>[408,429,500,502,503,504].includes(error?.status) ||
  /timed out|transient|overloaded|InternalServerError|fetch failed|ECONNRESET/i.test(error?.message??'');
export function nativeEvidenceStore(client,key,{pack=true}={}){
  const query=(name,args)=>retryDashboardRead(()=>client.query(makeFunctionReference('atlasFiles:'+name),{key,...args}));
  async function mutation(name,args){
    for(let attempt=0;;attempt++){
      try{return await client.mutation(makeFunctionReference('atlasFiles:'+name),{key,...args});}
      catch(error){
        if(attempt>=3||!temporaryStorageError(error))throw error;
        await delay(250*2**attempt);
      }
    }
  }
  function localUrl(value){
    const u=new URL(value);
    if(u.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(u.hostname))throw Error('Expected dedicated local Convex file storage');
    return u;
  }
  async function verifiedSource(files,hash){
    const source=files.get(hash);
    const raw=source.bytes??await readFile(source.path);
    const bytes=source.json?Buffer.from(JSON.stringify(JSON.parse(raw))):raw;
    if(sha(bytes)!==hash)throw Error('Local evidence file differs from its edition digest '+hash);
    return bytes;
  }
  async function standalone(hashes,getBytes,signal){
    const jobs=await mutation('prepare',{hashes});
    const uploaded=await mapWork(jobs,5,async({sha:hash,url})=>{
      const bytes=await getBytes(hash);
      for(let attempt=0;;attempt++){
        try{
          const res=await fetch(localUrl(url),{method:'POST',body:bytes,redirect:'error',signal,headers:{'content-type':'application/octet-stream'}});
          if(!res.ok)throw Object.assign(Error('Native evidence upload failed with HTTP '+res.status),{status:res.status});
          const {storageId}=await res.json();
          return {sha:hash,storage:storageId};
        }catch(error){
          signal?.throwIfAborted();
          if(attempt>=3||!temporaryStorageError(error))throw error;
          await delay(250*2**attempt,undefined,{signal});
          const [retry]=await mutation('prepare',{hashes:[hash]});
          if(!retry)return null; // Another writer confirmed this exact original.
          url=retry.url;
        }
      }
    });
    const files=uploaded.filter(Boolean);
    if(files.length)await mutation('confirm',{files});
  }
  return {
    async bytes(hash){
      if(!isSha(hash))return null;
      const location=await query('locateOriginal',{sha:hash});
      if(!location)return null;
      const {url,offset,bytes:length}=location;
      if(!Number.isSafeInteger(length)||length<0||offset!==undefined&&(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(offset+length)))
        throw Error('Local Convex returned an invalid evidence location');
      const range=offset!==undefined&&length>0 ? 'bytes='+offset+'-'+(offset+length-1) : null;
      const res=await fetch(localUrl(url),{redirect:'error',headers:range?{Range:range}:{}});
      if(!res.ok)throw Error('Local Convex could not read this evidence file');
      const data=Buffer.from(await res.arrayBuffer());
      const partial=res.status===206;
      const expectedRange='bytes '+offset+'-'+(offset+length-1);
      if(partial&&(!range||res.headers.get('content-range')?.split('/')[0]!==expectedRange) ||
        (partial||offset===undefined?data.length!==length:offset+length>data.length))
        throw Error('Local Convex returned an invalid evidence location');
      const bytes=partial||offset===undefined?data:data.subarray(offset,offset+length);
      if(sha(bytes)!==hash)throw Error('Local Convex returned a different evidence digest');
      return offset===undefined?bytes:Buffer.from(bytes);
    },
    async save(files,signal,onProgress){
      const pending=new Set(files.keys()),total=pending.size;
      for(const hash of pending)if(!isSha(hash))throw Error('Invalid evidence digest');
      let inventoried=false;
      if(pending.size>256){
        let after=null;
        do{
          signal?.throwIfAborted();
          let page;
          try{
            page=await query('inventory',{after});
          }catch(error){
            // Both storage paths recheck digests during the write even if
            // the inventory could only supply some of the saved hashes.
            if(error.status===503)break;
            throw error;
          }
          for(const sha of page.hashes)pending.delete(sha);
          if(page.next!==null&&page.next===after)throw Error('Native evidence cursor did not advance');
          after=page.next;
          inventoried=after===null||!pending.size;
        }while(after!==null&&pending.size);
      }
      if(pack&&!inventoried){
        const hashes=[...pending].sort();
        for(let first=0;first<hashes.length;first+=packMemberLimit){
          signal?.throwIfAborted();
          const batch=hashes.slice(first,first+packMemberLimit);
          try{
            const missing=new Set(await query('missing',{hashes:batch}));
            for(const hash of batch)if(!missing.has(hash))pending.delete(hash);
          }catch(error){
            if(error.status===503)break;
            throw error;
          }
        }
      }
      const hashes=[...pending].sort();
      let completed=total-hashes.length,lastProgress=completed;
      if(onProgress)await onProgress(completed,total);
      async function progress(count){
        completed+=count;
        if(onProgress&&(completed-lastProgress>=480||completed===total)){
          await onProgress(completed,total);
          lastProgress=completed;
        }
      }
      let members=[],length=0;
      async function savePack(){
        if(!members.length)return;
        signal?.throwIfAborted();
        const data=new Uint8Array(length);
        let offset=0;
        const manifest=members.map(({hash,bytes})=>{
          data.set(bytes,offset);
          offset+=bytes.byteLength;
          return {sha:hash,bytes:bytes.byteLength};
        });
        await mutation('savePack',{data:data.buffer,members:manifest});
        await progress(members.length);
        members=[];
        length=0;
      }
      const limit=12;
      for(let first=0;first<hashes.length;first+=limit){
        signal?.throwIfAborted();
        const batch=hashes.slice(first,first+limit);
        if(!pack){
          await standalone(batch,hash=>verifiedSource(files,hash),signal);
          await progress(batch.length);
          continue;
        }
        const sources=await mapWork(batch,5,async hash=>({hash,bytes:await verifiedSource(files,hash)}));
        const large=new Map();
        for(const {hash,bytes} of sources){
          if(bytes.byteLength>packMemberBytes){
            large.set(hash,bytes);
            continue;
          }
          if(members.length===packMemberLimit||length+bytes.byteLength>packBytes)await savePack();
          members.push({hash,bytes});
          length+=bytes.byteLength;
        }
        if(large.size){
          await standalone([...large.keys()],hash=>large.get(hash),signal);
          await progress(large.size);
        }
      }
      await savePack();
      return total;
    },
  };
}

export function collectBlobFiles(root,research){
  const files=new Map();
  const elysium=research?.elysiumClaims,exclusions=elysium?.collection?.exclusionDigest;
  if(isSha(exclusions)&&/^[a-f0-9]{64}\/\d+$/.test(elysium.receiptArchive??''))
    files.set(exclusions,{path:join(root,'archives',elysium.receiptArchive,'reports',exclusions+'.json'),json:true});
  for(const c of Object.values(research?.codeIndex?.byCompilation??{})){
    for(const f of c.sources??[])if(isSha(f.sha256))files.set(f.sha256,{path:join(root,'source-library','blobs',f.sha256.slice(0,2),f.sha256+'.txt')});
  }
  const embedded=[...(research?.wrapperEvidence?.reference?.files??[])];
  for(const proxy of Object.values(research?.proxyEvidence?.deployments??{})){
    if(Array.isArray(proxy.source?.files))embedded.push(...proxy.source.files);
  }
  for(const source of embedded){
    if(!isSha(source.sha256)||typeof source.content!=='string')continue;
    const bytes=Buffer.from(source.content);
    if(sha(bytes)!==source.sha256)throw Error('Embedded implementation source failed its checksum');
    if(!files.has(source.sha256))files.set(source.sha256,{bytes});
  }
  return files;
}
export async function addPacketFiles(files,root,archive,items){
  for(const {detail,evidence} of items){
    for(const history of [detail.creatorFeeArchive?.history,detail.creatorFeeArchive?.receipts]){
      for(const {sha:hash} of history?.chunks??[])if(isSha(hash)&&!files.has(hash)){
        const path=join(root,'event-library',hash.slice(0,2),hash+'.json');
        files.set(hash,{path,json:true});
        if(history===detail.creatorFeeArchive?.receipts)for(const row of JSON.parse(await readFile(path))){
          const original=creatorReceiptFile(root,row.receiptHash);
          if(original)files.set(row.receiptHash,{path:original,json:true});
        }
      }
    }
    for(const {sha:hash} of [...(detail.history?.chunks??[]),...(detail.elysiumClaimArchive?.history?.chunks??[])])if(isSha(hash)&&!files.has(hash)){
      const path=join(root,'event-library',hash.slice(0,2),hash+'.json');
      files.set(hash,{path,json:true});
      if(/^[0-9a-f]{64}\/\d+$/.test(archive??''))for(const event of JSON.parse(await readFile(path))){
        if(!isSha(event.receiptHash))continue;
        const original=receiptFile(join(root,'archives',archive),event);
        if(original)files.set(event.receiptHash,{path:original,json:true});
      }
    }
    if(!/^[0-9a-f]{64}\/\d+$/.test(archive??''))continue;
    for(const e of evidence){
      const tx=e.txHash??e.transactionHash;
      if(isSha(e.receiptHash)&&Number.isSafeInteger(e.chainId)&&/^0x[\da-f]{64}$/i.test(e.blockHash??'')&&/^0x[\da-f]{64}$/i.test(tx??''))
        files.set(e.receiptHash,{path:join(root,'archives',archive,'receipts',String(e.chainId),e.blockHash.toLowerCase(),tx.toLowerCase()+'.json'),json:true});
    }
  }
}
