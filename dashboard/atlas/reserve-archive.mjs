import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { poolReserveLoader } from '../liquidity/index.mjs';
import { mapWork, writeArtifact } from './archive.mjs';

export function reserveLocation(directory,pool,block) {
  if(!Number.isSafeInteger(pool.chainId)||!/^0x[\da-f]{40}$/i.test(pool.manager??'')||!/^0x[\da-f]{64}$/i.test(pool.poolId??'')||!Number.isSafeInteger(block))return null;
  return join(directory,'reserves',String(pool.chainId),pool.manager.toLowerCase(),pool.poolId.toLowerCase(),block+'.json');
}

export async function captureReserves(directory,details,boundaries,{signal,lookup=poolReserveLoader()}={}) {
  const heads=new Map(boundaries.filter(r=>r.status==='finalized').map(r=>[r.chainId,r]));
  const unique=new Map();
  for(const data of Object.values(details)){
    for(const item of data.pools??[]){
      const pool={...item,event:'Initialize'},head=heads.get(pool.chainId);
      if(!head||pool.blockNumber>head.number)continue;
      for(const [block,hash] of [[pool.blockNumber,pool.blockHash],[head.number,head.hash]]){
        const file=reserveLocation(directory,pool,block);
        if(file)unique.set(file,{pool,block,hash});
      }
    }
  }
  const count={requested:unique.size,verified:0,unavailable:0,unsupported:0};
  const groups=Map.groupBy([...unique],entry=>entry[1].pool.chainId);
  await mapWork([...groups.values()],4,async group=>{
    for(const [file,{pool,block,hash}] of group){
      signal?.throwIfAborted();
      let value=await readFile(file,'utf8').then(JSON.parse).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
      if(value?.state!=='verified' && value?.state!=='unsupported'){
        value=await lookup(pool,{blockNumber:block});
        if(value.state==='verified'&&(value.asOf.blockNumber!==block||value.asOf.blockHash.toLowerCase()!==hash.toLowerCase())){
          value={state:'unavailable',reason:'Provider returned a different block hash from the edition.'};
        }
        await writeArtifact(file,value);
      }
      count[value.state]=(count[value.state]??0)+1;
    }
  });
  await writeArtifact(join(directory,'reserve-coverage.json'),count);
  return count;
}
