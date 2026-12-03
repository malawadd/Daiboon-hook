import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fetchData } from '../indexer/sources.mjs';
import { AEGIS } from './research-case-collect.mjs';

const rpc='https://rpc-gel.inkonchain.com';
const explorer='https://explorer.inkonchain.com';
const block=62720201;
const txHash='0x2caf59bb2bdc5aea2b3567b0d3ddeb389580f6ac5ad986c26ae8864c96a0038a';
const blockHash='0x8720a0e97d18f617b9adcde44275ecfc5cd57a1698837eec583af2247baab5b3';
const manager='0x360e68faccca8ca495c1b759fd9eee466db9fb32';
const slots={
  implementation:'0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
  beacon:'0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50',
};
const dependencies=[
  ['Dynamic fee manager','0xc307e55749941e6b0fc0d7b487ff01198ca48be1','DYNAMIC_FEE_MANAGER()'],
  ['Aegis engine','0x1a22457422b9308ab0c0dc6cef8629e061716009','AEGIS_ENGINE()'],
  ['Limit-order manager','0xfa5062a51a30d29aab423123e9449e95bc8db3a1','LIMIT_ORDER_MANAGER()'],
  ['Oracle manager','0x6e9b305b99d2ac39158e5d4bb5d42012d631f9e4','ORACLE_MANAGER()'],
];

async function chainState(label,address,getter) {
  const tag='0x'+block.toString(16);
  const methods=[
    ['eth_chainId',[]],['eth_getBlockByNumber',[tag,false]],['eth_getCode',[address,tag]],
    ...Object.values(slots).map(key=>['eth_getStorageAt',[address,key,tag]]),
    ['eth_call',[{to:address,data:'0x8da5cb5b'},tag]],
  ];
  const reply=await fetchData(rpc,{timeout:12000,body:methods.map(([method,params],i)=>({jsonrpc:'2.0',id:i+1,method,params}))});
  const m=new Map(reply.map(row=>[row.id,row.result]));
  const code=m.get(3);
  if (Number(m.get(1))!==57073||m.get(2)?.hash!==blockHash||!/^0x(?:[a-f\d]{2})+$/i.test(code??'')) throw Error('Unconfirmed '+label);
  const out={address,label,getter,chainId:57073,blockNumber:block,blockHash,url:rpc,codeSize:(code.length-2)/2,
    bytecodeSha256:createHash('sha256').update(Buffer.from(code.slice(2),'hex')).digest('hex'),
    slots:{implementation:{key:slots.implementation,result:m.get(4)??null},beacon:{key:slots.beacon,result:m.get(5)??null}},
  };
  if (/^0x0{24}[\da-f]{40}$/i.test(m.get(6)??'')) out.owner={selector:'0x8da5cb5b',result:m.get(6),address:'0x'+m.get(6).slice(-40)};
  return out;
}

async function source(address) {
  const url='https://sourcify.dev/server/v2/contract/57073/'+address+'?fields=compilation.name,compilation.fullyQualifiedName,compilation.compilerVersion,proxyResolution,deployment';
  const bUrl=explorer+'/api/v2/smart-contracts/'+address;
  const results=await Promise.allSettled([fetchData(url,{timeout:9000}),fetchData(bUrl,{timeout:9000})]);
  const sourcify=results[0].value;
  const blockscout=results[1].value;
  const reported=Boolean(sourcify?.runtimeMatch||blockscout?.is_verified);
  return {status:reported?'runtime-match-reported':results.every(value=>value.status==='fulfilled'||value.reason?.status===404)?
    'source-match-not-found':'source-query-unavailable',
    url:sourcify?.runtimeMatch?url:bUrl,
    contractName:sourcify?.compilation?.name??blockscout?.name??null,
    qualifiedName:sourcify?.compilation?.fullyQualifiedName??blockscout?.file_path??null,
    compiler:sourcify?.compilation?.compilerVersion??blockscout?.compiler_version??null,
    proxy:sourcify?.proxyResolution??(blockscout?.proxy_type?{proxyType:blockscout.proxy_type,implementations:blockscout.implementations}:null),
    ...(blockscout?.deployed_bytecode?{explorerSha256:createHash('sha256').update(Buffer.from(blockscout.deployed_bytecode.slice(2),'hex')).digest('hex')}:{}),
  };
}

async function trace() {
  const url=explorer+'/api/v2/transactions/'+txHash+'/internal-transactions';
  const result=await fetchData(url,{timeout:12000});
  return {url,hasMore:Boolean(result.next_page_params),items:(result.items??[])
    .filter(row=>!row.error&&Number(row.block_number)===block&&
      (row.from?.hash?.toLowerCase()===AEGIS||row.to?.hash?.toLowerCase()===AEGIS)&&
      [manager,...dependencies.map(([,address])=>address)].some(address=>row.from?.hash?.toLowerCase()===address||row.to?.hash?.toLowerCase()===address))
    .map(row=>({index:row.index,from:row.from.hash.toLowerCase(),to:row.to.hash.toLowerCase(),type:row.type,amountRaw:row.value,blockHash,blockNumber:block,url})),
  };
}

export async function captureAegisDependencies(output) {
  const [config,calls]=await Promise.all([
    Promise.all(dependencies.map(async ([label,address,getter])=>{
      const [state,verifiedSource]=await Promise.all([chainState(label,address,getter),source(address)]);
      return {...state,source:verifiedSource};
    })),
    trace(),
  ]);
  const result={version:1,id:'57073:'+AEGIS,txHash,blockNumber:block,blockHash,dependencies:config,trace:calls};
  if (output) await writeFile(output,JSON.stringify(result,null,2)+'\n');
  return result;
}

if (process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const result=await captureAegisDependencies(process.argv[2]??'dashboard/atlas/research-aegis-dependencies.json');
  for(const d of result.dependencies)console.log(d.label,d.source.status,d.source.contractName,JSON.stringify(d.slots),d.owner?.address,d.source.proxy);
  console.log(result.trace.items.length);
}
