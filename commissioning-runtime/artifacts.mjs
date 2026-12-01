import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {Interface} from './vendor/ethers-6.16.0.mjs';
export const MIN_SQRT=4295128740n, MAX_SQRT=1461446703485210103287273052203988822378723970341n;
const root=new URL('./artifacts/',import.meta.url);
const hashes=JSON.parse(fs.readFileSync(new URL('manifest.json',root),'utf8'));
const cache=new Map();
export function artifact(name){
  if(!hashes.artifacts[name]) throw new Error('Unknown contract artifact '+name);
  if(!cache.has(name)){
    const bytes=fs.readFileSync(new URL(name+'.json',root));
    if(createHash('sha256').update(bytes).digest('hex')!==hashes.artifacts[name])throw new Error('Artifact digest mismatch: '+name);
    cache.set(name,JSON.parse(bytes));
  }
  return cache.get(name);
}
export function sourceHashes(){
  for(const [name,expected] of Object.entries(hashes.sources)){
    // The frozen V14 vault artifact predates the opt-in subclass extension points.
    // A materialized V14 release already has the original at contracts/src.
    const frozenVault=new URL('v14-source/IssuerVault.sol',root);
    const file=name==='src/IssuerVault.sol' && fs.existsSync(frozenVault)
      ? frozenVault : new URL('../contracts/'+name,import.meta.url);
    const bytes=fs.readFileSync(file);
    if(createHash('sha256').update(bytes).digest('hex')!==expected)throw new Error('Contract source changed: '+name);
  }
  return hashes.sources;
}
export function json(value){return JSON.stringify(value,(_,v)=>typeof v==='bigint'?v.toString():v);}
export function writeJSON(file,value){fs.writeFileSync(file+'.tmp',json(value),{mode:0o600});fs.renameSync(file+'.tmp',file);}
export function describeError(error){
  let data=error?.data||error?.info?.error?.data;
  if(data&&typeof data==='object')data=data.data||data.result;
  const wrapped=new Interface(['error WrappedError(address target,bytes4 selector,bytes reason,bytes details)']);
  for(let i=0;i<4 && typeof data==='string' && data.startsWith('0x');i++){
    let outer;try{outer=wrapped.parseError(data);}catch{}
    if(outer){data=outer.args.reason;continue;}
    for(const n of ['MandateHook','IssuerVault','ServiceEscrow','DemoSwapRouter']){
      try{const found=new Interface(artifact(n).abi).parseError(data);if(found)return found.name+'('+Array.from(found.args).map(String).join(', ')+')';}catch{}
    }
    break;
  }
  return (error.shortMessage||error.message||String(error)).slice(0,1200);
}
