import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AbiCoder, id as keccak, keccak256 } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { chainSources } from '../indexer/manifest.mjs';
import { fetchData } from '../indexer/sources.mjs';
import { mapWork, writeArtifact } from './archive.mjs';

const slots=Object.fromEntries(['implementation','admin','beacon'].map(key=>
  [key,'0x'+(BigInt(keccak('eip1967.proxy.'+key))-1n).toString(16).padStart(64,'0')]));
const archive={
  1:['https://rpc.mevblocker.io','https://eth-mainnet.g.alchemy.com/public'],
  196:['https://rpc.xlayer.tech'],
  4663:['https://robinhood.rpc.pinax.network','https://robinhood.drpc.org'],
  8453:['https://mainnet.base.org','https://base-mainnet.g.alchemy.com/public'],
};
const explorers={1:'https://eth.blockscout.com',196:'https://xlayer.blockscout.com',4663:'https://robinhoodchain.blockscout.com',8453:'https://base.blockscout.com'};
const hexBytes=/^0x(?:[\da-f]{2})+$/i;
const word=/^0x[\da-f]{64}$/i;
const address=/^0x0{24}[\da-f]{40}$/i;
const sha256=value=>createHash('sha256').update(value).digest('hex');
const codeDigest=value=>sha256(Buffer.from(value.slice(2),'hex'));
const publicUrl=url=>new URL(url).origin+new URL(url).pathname;
const roleTopic=keccak('RoleGranted(bytes32,address,address)');
const roleNames=new Map([['0x'+'0'.repeat(64),'DEFAULT_ADMIN_ROLE'],
  [keccak('CONFIG_MANAGER_ROLE'),'CONFIG_MANAGER_ROLE'],[keccak('POOL_INITIALIZER_ROLE'),'POOL_INITIALIZER_ROLE'],
  [keccak('UPGRADER_ROLE'),'UPGRADER_ROLE'],[keccak('GUARDIAN_ROLE'),'GUARDIAN_ROLE']]);

async function batch(url,requests) {
  if (new URL(url).hostname.endsWith('.drpc.org')&&requests.length>3) {
    const result=[];
    for (let index=0;index<requests.length;index+=3) result.push(...await batch(url,requests.slice(index,index+3)));
    return result;
  }
  const body=requests.map(([method,params],i)=>({jsonrpc:'2.0',method,params,id:i+1}));
  const result=await fetchData(url,{body:body.length===1?body[0]:body,timeout:9500});
  const map=new Map((Array.isArray(result)?result:[result]).map(item=>[item?.id,item?.result]));
  return body.map(row=>map.get(row.id)??null);
}

const toAddress=wordValue=>address.test(wordValue??'')?'0x'+wordValue.slice(-40).toLowerCase():null;
const isLiveAddress=value=>value&&BigInt(value)!==0n;

async function pinProxy(row,url) {
  const tag='0x'+row.pin.blockNumber.toString(16);
  const header=['eth_getBlockByNumber',[tag,false]];
  const [id,start,proxyCode,...slotValues]=await batch(url,[['eth_chainId',[]],header,['eth_getCode',[row.address,tag]],
    ...Object.values(slots).map(slot=>['eth_getStorageAt',[row.address,slot,tag]])]);
  if (Number(id)!==row.chainId||start?.hash?.toLowerCase()!==row.pin.blockHash||
    !hexBytes.test(proxyCode??'')||codeDigest(proxyCode)!==row.pin.bytecodeSha256||
    !word.test(slotValues[0]??''))throw Error('Unable to bind proxy storage to the frozen runtime.');
  const implementation=toAddress(slotValues[0]);
  const implementationLookup=isLiveAddress(implementation)?[['eth_getCode',[implementation,tag]]]:[];
  const confirm=await batch(url,[...implementationLookup,header]);
  if (start.hash!==confirm.at(-1)?.hash)throw Error('Proxy observation block moved.');
  const implementationCode=implementationLookup.length&&hexBytes.test(confirm[0]??'')?confirm[0]:null;
  return {status:implementationCode?'implementation-pinned':!isLiveAddress(implementation)?'implementation-slot-empty':'implementation-code-unavailable',
    blockNumber:row.pin.blockNumber,blockHash:row.pin.blockHash,timestamp:Number(start.timestamp),
    url:publicUrl(url),proxyBytecodeSha256:row.pin.bytecodeSha256,implementation,
    slots:Object.fromEntries(Object.keys(slots).map((key,i)=>[key,{slot:slots[key],raw:slotValues[i],address:toAddress(slotValues[i])}])),
    implementationRuntime:implementationCode?{bytecode:implementationCode,codeSize:(implementationCode.length-2)/2,sha256:codeDigest(implementationCode)}:null};
}

const functionFields='compilation.name,compilation.fullyQualifiedName,compilation.compilerVersion,abi,sources,runtimeBytecode.onchainBytecode';
async function implementationSource(chainId,state) {
  const target=state.implementation;
  const url='https://sourcify.dev/server/v2/contract/'+chainId+'/'+target+'?fields='+functionFields;
  try {
    const v=await fetchData(url,{timeout:15000});
    if(v.address?.toLowerCase()===target&&Number(v.chainId)===chainId&&v.runtimeMatch&&
        hexBytes.test(v.runtimeBytecode?.onchainBytecode??'')&&codeDigest(v.runtimeBytecode.onchainBytecode)===state.implementationRuntime.sha256) {
      return {status:v.runtimeMatch==='exact_match'?'sourcify-exact-runtime-match':'sourcify-runtime-match',
        url,name:v.compilation?.name,qualifiedName:v.compilation?.fullyQualifiedName,compiler:v.compilation?.compilerVersion,
        abi:v.abi??[],sources:v.sources??{}};
    }
  } catch { /* Check an independent exact-address source service. */ }
  const explorer=explorers[chainId];
  if (explorer) {
    const targetUrl=explorer+'/api/v2/smart-contracts/'+target;
    try {
      const v=await fetchData(targetUrl,{timeout:12000});
      if (v.is_verified&&v.source_code&&hexBytes.test(v.deployed_bytecode??'')&&codeDigest(v.deployed_bytecode)===state.implementationRuntime.sha256) {
        return {status:v.is_fully_verified?'explorer-full-runtime-match':'explorer-partial-runtime-match',url:targetUrl,
          name:v.name,qualifiedName:v.file_path+':'+v.name,compiler:v.compiler_version,abi:v.abi??[],
          sources:Object.fromEntries([[v.file_path,v.source_code],...(v.additional_sources??[]).map(file=>[file.file_path,file.source_code])]
            .map(([file,content])=>[file,{content}]))};
      }
    } catch { /* Runtime and source availability remain separately identified. */ }
  }
  return {status:'implementation-source-unavailable',url,abi:[],sources:{}};
}

const types=new Set(['address','bool','uint8','uint16','uint24','uint32','uint64','uint128','uint160','uint256','bytes32']);
const interesting=/owner|admin|controller|authority|manager|fee|paused|tickDecay|reinvest|protocol|recipient/i;
const blindReads=[
  {name:'owner',type:'function',inputs:[],outputs:[{type:'address'}],stateMutability:'view'},
  {name:'poolManager',type:'function',inputs:[],outputs:[{type:'address'}],stateMutability:'view'},
  {name:'paused',type:'function',inputs:[],outputs:[{type:'bool'}],stateMutability:'view'},
];
function requestsFor(abi) {
  const known=abi.filter(item=>item.type==='function'&&item.inputs?.length===0&&item.outputs?.length===1&&
    types.has(item.outputs[0].type)&&['view','pure'].includes(item.stateMutability)&&item.name.match(interesting));
  const eligible=[...new Map((known.length?known:blindReads).map(item=>[item.name,item])).values()].slice(0,18);
  return eligible.map(item=>({name:item.name+'()',calldata:keccak(item.name+'()').slice(0,10),type:item.outputs[0].type,
    semantics:known.length?'implementation ABI':'standard getter selector probe'}));
}
async function implementationReads(row,entry,abi,url) {
  const tag='0x'+entry.blockNumber.toString(16);
  const getters=requestsFor(abi);
  const header=['eth_getBlockByNumber',[tag,false]];
  const results=await batch(url,[header,...getters.map(getter=>['eth_call',[{to:row.address,data:getter.calldata},tag]]),header]);
  if(results[0]?.hash!==entry.blockHash||results.at(-1)?.hash!==entry.blockHash) return [];
  return getters.flatMap((getter,i)=>{
    const raw=results[i+1];
    if(!word.test(raw??''))return [];
    const value=getter.type==='address'?toAddress(raw):getter.type==='bool'?(BigInt(raw)<=1n?Boolean(BigInt(raw)):null):
      getter.type==='bytes32'?raw:BigInt(raw).toString();
    return value===null?[]:[{...getter,value,result:raw,status:'observed',blockHash:entry.blockHash,blockNumber:entry.blockNumber,url:publicUrl(url)}];
  });
}

async function poolReads(row,entry,pools) {
  const supported=new Set(['StablePairHook','VolatilePairHook']);
  if (!supported.has(entry.source?.name)) return [];
  const records=[];
  const types=['address','address','uint24','int24','address'];
  const selector=keccak('getFee(('+types.join(',')+'))').slice(0,10);
  const block='0x'+entry.blockNumber.toString(16);
  const header=['eth_getBlockByNumber',[block,false]];
  for(const pool of pools.slice(0,4)){
    if (pool.hook!==row.address || pool.blockNumber>entry.blockNumber) continue;
    const encoded=AbiCoder.defaultAbiCoder().encode(types,[pool.currency0,pool.currency1,pool.fee,pool.tickSpacing,pool.hook]);
    if (keccak256(encoded)!==pool.poolId) continue;
    const calldata=selector+encoded.slice(2);
    for(const url of new Set([entry.url,...(archive[row.chainId]??[])])){
      try {
        const [start,result,end]=await batch(url,[header,['eth_call',[{to:row.address,data:calldata},block]],header]);
        if(start?.hash!==entry.blockHash||end?.hash!==entry.blockHash||!/^0x[\da-f]{128}$/i.test(result??''))continue;
        const [zeroForOne,oneForZero]=result.slice(2).match(/.{64}/g).map(word=>Number(BigInt('0x'+word)));
        if(Math.max(zeroForOne,oneForZero)>1_000_000)continue;
        records.push({poolId:pool.poolId,blockNumber:entry.blockNumber,blockHash:entry.blockHash,
          zeroForOne,oneForZero,calldata,result,url:publicUrl(url)});
        break;
      } catch { /* Try the next provider serving the exact block. */ }
    }
  }
  return records;
}

async function roleReads(row,entry,deployment) {
  if(!deployment?.transactionHash||!entry.source.functions?.some(item=>item.name==='hasRole'))return [];
  const tag='0x'+entry.blockNumber.toString(16);
  const current=['eth_getBlockByNumber',[tag,false]];
  const selector=keccak('hasRole(bytes32,address)').slice(0,10);
  for(const url of new Set([entry.url,...(archive[row.chainId]??[])])) {
    try {
      const [receipt]=await batch(url,[['eth_getTransactionReceipt',[deployment.transactionHash]]]);
      if(!receipt||Number(receipt.status)!==1||Number(receipt.blockNumber)>entry.blockNumber)continue;
      const grants=receipt.logs.filter(log=>log.address===row.address&&log.topics[0]===roleTopic&&
        roleNames.has(log.topics[1])&&isLiveAddress(toAddress(log.topics[2])));
      const put=new Map(grants.map(log=>[log.topics[1]+':'+log.topics[2],log]));
      if(!put.size)continue;
      const [birth,before]=await batch(url,[['eth_getBlockByNumber',[receipt.blockNumber,false]],current]);
      if(birth?.hash!==receipt.blockHash||before?.hash!==entry.blockHash)continue;
      const records=[];
      for(const log of put.values()){
        const [,role,account]=log.topics;
        const calldata=selector+role.slice(2)+account.slice(2);
        const [result]=await batch(url,[['eth_call',[{to:row.address,data:calldata},tag]]]);
        if(!word.test(result??'')||BigInt(result)>1n)continue;
        records.push({name:roleNames.get(role),role,account:toAddress(account),grantedAt:{blockNumber:Number(receipt.blockNumber),
          blockHash:birth.hash,txHash:receipt.transactionHash,logIndex:Number(log.logIndex),address:log.address,topics:log.topics,data:log.data},
          calldata,result,value:Boolean(BigInt(result)),blockNumber:entry.blockNumber,blockHash:entry.blockHash,url:publicUrl(url)});
      }
      const [after]=await batch(url,[current]);
      if(after?.hash!==entry.blockHash)continue;
      return records;
    } catch { /* Avoid inferring role ownership from an incomplete evidence source. */ }
  }
  return [];
}

function keepSource(source) {
  const {sources,abi,...metadata}=source;
  const main=source.qualifiedName?.slice(0,source.qualifiedName.lastIndexOf(':'));
  const wanted=Object.entries(sources).filter(([file])=>file===main||file.startsWith('src/')&&/Fee|StablePair|VolatilePair|Permission|Hook/i.test(file))
    .sort(([a],[b])=>Number(b===main)-Number(a===main)).slice(0,10);
  return {...metadata,functions:abi.filter(row=>row.type==='function'&&/fee|liquidity|owner|role|upgrade|before|after/i.test(row.name))
    .map(row=>({name:row.name,mutability:row.stateMutability})),files:wanted.map(([file,{content}])=>({file,sha256:sha256(content),content}))};
}

export async function collectProxyEvidence(root) {
  const rows=JSON.parse(await readFile(join(root,'engineering-proxy-cohort.json'),'utf8')).sort((a,b)=>b.volume-a.volume);
  const observations=await readFile(join(root,'research-observations.json'),'utf8').then(JSON.parse);
  const verifiedShells=await readFile(join(root,'research-source-export.json'),'utf8').then(JSON.parse).then(value=>value.positiveMatches).catch(()=>({}));
  const prior=await readFile(join(root,'research-proxies.json'),'utf8').then(JSON.parse).catch(()=>({}));
  const profiles=await readFile(join(root,'baseline-details-all.json'),'utf8').then(JSON.parse).then(value=>value.details).catch(()=>({}));
  const pinned=await mapWork(rows,3,async row=>{
    const old=prior.deployments?.[row.id];
    if (old?.status==='implementation-pinned'&&old.blockHash===row.pin?.blockHash&&old.proxyBytecodeSha256===row.pin?.bytecodeSha256) return old;
    for(const url of new Set([...(archive[row.chainId]??[]),row.pin?.url,...chainSources(row.chainId,{}).rpc])) {
      if(!url||row.pin?.status!=='observed')continue;
      try {return await pinProxy(row,url);}catch { /* Use a provider serving the same block. */ }
    }
    return {status:'proxy-state-unavailable'};
  });
  const sourceByRuntime=new Map();
  const pairs=await mapWork(rows,4,async(row,index)=>{
    const state=pinned[index];
    if(state.status!=='implementation-pinned') return [row.id,state];
    const key=row.chainId+':'+state.implementation;
    if(!sourceByRuntime.has(key))sourceByRuntime.set(key,state.source??implementationSource(row.chainId,state));
    const source=await sourceByRuntime.get(key);
    const abi=source.abi??source.getters??[];
    let reads=state.reads??[];
    for (const url of new Set([state.url,...(archive[row.chainId]??[])])) {
      if (reads.length)break;
      reads=await implementationReads(row,state,abi,url).catch(()=>[]);
    }
    const retained={...state,reads,source:source.files?source:{...keepSource(source),getters:abi
      .filter(item=>item.type==='function'&&item.inputs?.length===0&&item.outputs?.length===1&&types.has(item.outputs[0].type))}};
    retained.poolFeeReads=await poolReads(row,retained,profiles[row.id.replace(':','/')]?.pools??[]);
    retained.roleReads=await roleReads(row,retained,verifiedShells[row.id]?.deployment);
    return [row.id,retained];
  });
  const evidence={version:1,inventoryCapturedAt:observations.inventoryCapturedAt,deployments:Object.fromEntries(pairs)};
  await writeArtifact(join(root,'research-proxies.json'),evidence);
  return evidence;
}

if (process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const result=await collectProxyEvidence(process.argv[2]??'.daiboon/dashboard/atlas');
  for(const [id,p] of Object.entries(result.deployments))
    console.log(id,p.status,p.implementation,p.source?.status,p.source?.name,p.reads?.map(r=>r.name+'='+r.value).join(','));
}
