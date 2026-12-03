import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chainSources, staticManagers } from '../indexer/manifest.mjs';
import { fetchData } from '../indexer/sources.mjs';

const hash = /^0x[\da-f]{64}$/i;
const isCode = value => typeof value==='string' && value.length%2===0 && /^0x[\da-f]*$/i.test(value);
const cloneCode = /^0x363d3d373d3d3d363d73([\da-f]{40})5af43d82803e903d91602b57fd5bf3$/i;
const quantity = n => '0x' + n.toString(16);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const contexts = new Map(staticManagers.map(row => [row.chainId, row]));
export const deploymentId = ({chainId,address}) => chainId + ':' + address.toLowerCase();

function safeEndpoint(endpoint) {
  const url = new URL(endpoint);
  return url.origin + url.pathname;
}

async function rpc(endpoint, calls, request = fetchData) {
  const body = calls.map(([method,params], index) => ({jsonrpc:'2.0',id:index+1,method,params}));
  const response = await request(endpoint, {timeout:9000,body:body.length===1?body[0]:body});
  const replies = Array.isArray(response) ? response : [response];
  const byId = new Map(replies.map(row => [row?.id,row]));
  return body.map(({id}) => byId.get(id)?.result ?? null);
}

export async function checkpoint(endpoint,chainId,cutoff,request=fetchData) {
  const single = async (method,params) => (await rpc(endpoint,[[method,params]],request))[0];
  const actualChain = await single('eth_chainId',[]);
  if (Number(actualChain)!==chainId) throw Error('RPC chain ID mismatch');
  const block = async tag => {
    const candidate = await single('eth_getBlockByNumber',[tag,false]);
    if (!hash.test(candidate?.hash) || !Number.isSafeInteger(Number(candidate?.number))
      || !Number.isSafeInteger(Number(candidate?.timestamp))) throw Error('Invalid RPC block header');
    return {blockNumber:Number(candidate.number),blockHash:candidate.hash.toLowerCase(),timestamp:Number(candidate.timestamp)};
  };
  const final = await block('finalized');
  if (final.timestamp<=cutoff) return final;
  let lower=0, upper=final.blockNumber;
  while (lower+1<upper) {
    const middle=Math.floor((lower+upper)/2);
    if ((await block(quantity(middle))).timestamp<=cutoff) lower=middle;
    else upper=middle;
  }
  return block(quantity(lower));
}

function runtimeFact(code,block,endpoint) {
  if (!isCode(code)) return null;
  const bytes = Buffer.from(code.slice(2),'hex');
  if (!bytes.length) return {status:'no-code-at-block',...block,url:safeEndpoint(endpoint),codeSize:0};
  const clone = cloneCode.exec(code);
  return {status:'observed',...block,url:safeEndpoint(endpoint),codeSize:bytes.length,
    bytecodeSha256:sha256(bytes),...(clone?{minimalProxyTarget:'0x'+clone[1].toLowerCase()}:{}),
  };
}

async function parallel(items,workers,action) {
  let index=0;
  await Promise.all(Array.from({length:Math.min(items.length,workers)},async()=>{
    while(index<items.length) await action(items[index++]);
  }));
}

export async function collectRuntime(rows,cutoff,output,{request=fetchData,workers=8,chainCheckpoints={},additionalRpc={},signal,saveOriginal}={}) {
  const groups=new Map();
  for (const row of rows) {
    const list=groups.get(row.chainId)??[];
    list.push(row);
    groups.set(row.chainId,list);
  }
  await parallel([...groups],workers,async ([chainId,group])=>{
    const expected=chainCheckpoints[chainId];
    for(const row of group){
      const entry=output[deploymentId(row)];
      const old=entry?.runtime;
      if(old && (old.timestamp>cutoff || expected && (old.blockNumber>expected.blockNumber ||
        old.blockNumber===expected.blockNumber && old.blockHash!==expected.blockHash)))delete entry.runtime;
    }
    const endpoints=[...new Set([...(additionalRpc[chainId]??[]),...chainSources(chainId,{}).rpc.slice(0,4)])];
    for (const endpoint of endpoints) {
      signal?.throwIfAborted();
      const remaining=group.filter(row=>![ 'observed', 'no-code-at-block' ].includes(output[deploymentId(row)]?.runtime?.status));
      if (!remaining.length) break;
      let block;
      try {
        block=expected??await checkpoint(endpoint,chainId,cutoff,request);
        const [id,header]=await Promise.all([['eth_chainId',[]],['eth_getBlockByNumber',[quantity(block.blockNumber),false]]].map(call=>rpc(endpoint,[call],request).then(values=>values[0])));
        if (Number(id)!==chainId || header?.hash?.toLowerCase()!==block.blockHash) continue;
      } catch { signal?.throwIfAborted(); continue; }
      let terminalMisses=0;
      const batchSize=chainId===42161?1:20;
      for (let start=0;start<remaining.length&&terminalMisses<2;start+=batchSize) {
        signal?.throwIfAborted();
        const entries=remaining.slice(start,start+batchSize);
        const calls=entries.map(row=>['eth_getCode',[row.address,quantity(block.blockNumber)]]);
        let results=await rpc(endpoint,calls,request).catch(()=>[]);
        if (!results.some(isCode)) {
          results=await Promise.all(calls.slice(0,2).map(call=>rpc(endpoint,[call],request).then(values=>values[0]).catch(()=>null)));
          if (results.some(isCode)) {
            await parallel(calls.slice(2).map((call,index)=>[call,index+2]),5,async ([call,index])=>{
              results[index]=await rpc(endpoint,[call],request).then(values=>values[0]).catch(()=>null);
            });
          }
        }
        terminalMisses=results.some(isCode)?0:terminalMisses+1;
        const originals=[];
        results.forEach((code,i)=>{
          const record=runtimeFact(code,block,endpoint);
          const key=deploymentId(entries[i]);
          if (record) (output[key]??={}).runtime=record;
          if (saveOriginal && record?.status==='observed') originals.push([key,record,Buffer.from(code.slice(2),'hex')]);
        });
        if (originals.length) {
          const [header]=await rpc(endpoint,[['eth_getBlockByNumber',[quantity(block.blockNumber),false]]],request).catch(()=>[]);
          if(header?.hash?.toLowerCase()===block.blockHash && Number(header.number)===block.blockNumber) {
            await Promise.all(originals.map(args=>saveOriginal(...args,{method:'pinned-block',endpoint:safeEndpoint(endpoint),
              retrievedBlockNumber:block.blockNumber,retrievedBlockHash:block.blockHash})));
          }
        }
      }
    }
    for (const row of group) {
      const record=output[deploymentId(row)]??={};
      record.runtime??={status:'runtime-query-unavailable',url:contexts.get(chainId)?.explorerUrl?.split('/address/')[0]??null};
    }
    console.log('Runtime',chainId,group.length,group.filter(row=>output[deploymentId(row)]?.runtime.status!=='runtime-query-unavailable').length);
  });
}

export async function harvest(catalog,outputPath,{limit,chainCheckpoints,additionalRpc,signal,saveOriginal}={}) {
  const previous=await readFile(outputPath,'utf8').then(JSON.parse).catch(()=>({}));
  const cutoffAt=catalog.cutoffAt??catalog.capturedAt;
  const sameInventory=previous.inventoryCapturedAt===catalog.capturedAt && (previous.cutoffAt??previous.inventoryCapturedAt)===cutoffAt;
  const output=sameInventory?(previous.deployments??{}):{};
  const rows=catalog.hooks.filter(row=>contexts.has(row.chainId)).sort((a,b)=>Number(b.attached)-Number(a.attached)
    || (b.swaps??0)-(a.swaps??0) || deploymentId(a).localeCompare(deploymentId(b))).slice(0,limit);
  await mkdir(dirname(outputPath),{recursive:true});
  const cutoff = Date.parse(cutoffAt)/1000;
  if (!Number.isFinite(cutoff)) throw Error('Frozen catalog is missing its capture time');
  await collectRuntime(rows,cutoff,output,{chainCheckpoints,additionalRpc,signal,saveOriginal});
  const temporary=outputPath+'.tmp';
  await writeFile(temporary,JSON.stringify({version:1,cutoff:catalog.cutoff,cutoffAt,inventoryCapturedAt:catalog.capturedAt,deployments:output},null,2));
  await rename(temporary,outputPath);
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const root='.daiboon/dashboard/atlas/';
  const [, , catalogPath=root+'baseline-catalog.json',output=root+'research-observations.json',limit] = process.argv;
  await harvest(JSON.parse(await readFile(catalogPath,'utf8')),resolve(output),{limit:limit?Number(limit):undefined});
}
