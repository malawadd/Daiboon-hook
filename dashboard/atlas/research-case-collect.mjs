import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { fetchData } from '../indexer/sources.mjs';

const INK_RPC='https://rpc-gel.inkonchain.com';
const ETH_RPC='https://rpc.mevblocker.io';
const INK_EXPLORER='https://explorer.inkonchain.com';
const ETH_EXPLORER='https://eth.blockscout.com';
export const INK_FEE='0x26b86c03bd6576b8661d53a48d70faf8c85b8044';
export const ETH_CREATOR='0x39e18a77d8458e39db4710e1d52f49e1724b6145';
export const AEGIS='0xe449e013004db4a5681e9622ca10c5ba0ea610cc';
const INK_MANAGER='0x360e68faccca8ca495c1b759fd9eee466db9fb32';
const ETH_MANAGER='0x000000000004444c5dc75cb358380d2e3de08a90';
const AEGIS_FEE='0x444083dce778da1269b63671912c00569a2a58fa85827911902301f91793ffd7';
const AEGIS_REINVESTED='0xc1f89b10c9348bc4c3d139a491d2517da03310baf5f58fea7d2673380fc77094';
const AEGIS_CONFIG='0x63afcdf483609be195c3439647ae653e161267fe84d3ab2b2cbf1a9c018fa809';
const INK_FEE_TOPIC='0xa0541925c8f4820954a8fa7e1f0f09a68c45da8782d14da4824506f3e17ffda4';
const INK_POOL='0xb70a129432bf93177825f5f70df37205e7f04614cb94caf77022167fbe991947';
const ETH_POOL='0x0c771f097eb7a6ad02eeeb0e08d325bb9af023bf3c547befd0c8c0ac351b700d';
const AEGIS_POOL='0x92775802e55807c33896544db8e5d71ef062fd73528764883dbc66b4274676c1';
const INK_REPRESENTATIVE='0x29a6c0d0d5dd31bf172c73635fd87f491eb65e32642f5c38cb2be0125c1866ab';
const INK_ROUTE='0x3e2720cf4ceb86f4474c9da537fbc37593d8f7c41bff0e7662762cb020bc35f6';
const ETH_SELL='0x659c6fe8665e741cfb3ff22e5656d9bedd811f51623720a29d178312fbb5eb63';
const ETH_BUY='0x8d1261cd2506bf19b16ec661e44cbf022d65aa2eadc2e2a3c8bc03ae0dce7b86';
const AEGIS_DYNAMIC='0x2caf59bb2bdc5aea2b3567b0d3ddeb389580f6ac5ad986c26ae8864c96a0038a';
const BASE_DYNAMIC_TRANSACTIONS=[
  '0x41d9a29c0c07111fcb61cd1232d6130bdc28feaee45a24a35d5623b790951eae',
  '0x5d1bc649112a55d669b70da7d892c1c9a83140cdf0400ca6fb3f462248694f69',
];
const EIP1967='0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const quantities={ink:'0x3bd3642',ethereum:'0x194f2b0',aegis:'0x3bd08c9'};
const sourceUrl=(base,address)=>base+'/api/v2/smart-contracts/'+address;
const sha256=value=>createHash('sha256').update(value).digest('hex');
const hex=n=>'0x'+n.toString(16);

function makeRpc(url,chainId) {
  const call=async(method,params)=>{
    const reply=await fetchData(url,{timeout:10000,body:{jsonrpc:'2.0',id:1,method,params}});
    if (!Object.hasOwn(reply,'result')) throw Error(reply?.error?.message ?? 'Missing RPC result');
    return reply.result;
  };
  const ready=call('eth_chainId',[]).then(id=>{if(Number(id)!==chainId) throw Error('RPC chain ID mismatch');});
  return {url,chainId,call:async(...args)=>{await ready;return call(...args);}};
}

async function fullReceipt(rpc,txHash,explorer) {
  const receipt=await rpc.call('eth_getTransactionReceipt',[txHash]);
  if (!receipt || receipt.transactionHash!==txHash || Number(receipt.status)!==1) throw Error('Missing successful receipt '+txHash);
  const {number,hash,timestamp,receiptsRoot,parentHash}=await rpc.call('eth_getBlockByNumber',[receipt.blockNumber,false]);
  if (receipt.blockHash!==hash || receipt.blockNumber!==number) throw Error('Receipt does not match canonical block '+txHash);
  return {chainId:rpc.chainId,source:rpc.url,explorerUrl:explorer+'/tx/'+txHash,header:{number,hash,timestamp,receiptsRoot,parentHash},receipt};
}

export async function captureBaseDynamic() {
  const base=makeRpc('https://mainnet.base.org',8453);
  const proofs=await Promise.all(BASE_DYNAMIC_TRANSACTIONS.map(hash=>fullReceipt(base,hash,'https://basescan.org')));
  return {version:1,proofs};
}

async function checkedReads(rpc,address,blockNumber,inputs) {
  const block = await rpc.call('eth_getBlockByNumber',[blockNumber,false]);
  const results = await Promise.all(inputs.map(async ([name,calldata,decode])=>{
    const result=await rpc.call('eth_call',[{to:address,data:calldata},blockNumber]).catch(()=>null);
    if (!result || result==='0x') return {name,calldata,status:'unavailable'};
    return {name,calldata,result,value:decode(result),status:'observed'};
  }));
  const code=await rpc.call('eth_getCode',[address,blockNumber]);
  const implementationSlot=await rpc.call('eth_getStorageAt',[address,EIP1967,blockNumber]).catch(()=>null);
  const confirmation=await rpc.call('eth_getBlockByNumber',[blockNumber,false]);
  if (block.hash!==confirmation.hash) throw Error('State block changed during capture');
  return {blockNumber:Number(block.number),blockHash:block.hash,timestamp:Number(block.timestamp),url:rpc.url,results,
    codeSha256:sha256(Buffer.from(code.slice(2),'hex')),codeSize:(code.length-2)/2,implementationSlot,implementationSlotKey:EIP1967};
}

const addressResult=result=>'0x'+result.slice(-40);
const numberResult=result=>BigInt(result).toString();
const tokenPairResult=result=>result.slice(2).match(/.{64}/g).map(word=>BigInt('0x'+word).toString());
const poolInput=(selector,poolId)=>selector+poolId.slice(2);

async function contractSource(address,sourceBase,state) {
  const url=sourceUrl(sourceBase,address);
  const scanned=await fetchData(url,{timeout:15000});
  const code=scanned.deployed_bytecode;
  const codeMatches=typeof code==='string' && sha256(Buffer.from(code.slice(2),'hex'))===state.codeSha256;
  if (!scanned.is_verified || !scanned.source_code) {
    return {url,status:'no-verified-explorer-source',codeMatches,explorerProxyType:scanned.proxy_type};
  }
  if (!codeMatches) throw Error('Explorer runtime disagrees with pinned runtime for '+address);
  return {url,status:scanned.is_fully_verified?'explorer-full-verification':'explorer-partial-verification',
    codeMatches,contractName:scanned.name,qualifiedName:scanned.file_path,compiler:scanned.compiler_version,
    sourceSha256:sha256(scanned.source_code),sourceCode:scanned.source_code,abi:scanned.abi,
    deploymentArguments:scanned.decoded_constructor_args,explorerProxyType:scanned.proxy_type,
  };
}

function parseSymbol(value) {
  if (typeof value!=='string'||!/^0x(?:[\da-f]{64})+$/i.test(value)) return null;
  const raw=Buffer.from(value.slice(2),'hex');
  if (raw.length===32) return raw.toString('utf8').replace(/\0+$/,'').slice(0,60);
  const [offset,length]=[Number(BigInt('0x'+value.slice(2,66))),Number(BigInt('0x'+value.slice(66,130)))];
  if (offset!==32||length<1||length>60||raw.length<64+length) return null;
  return raw.toString('utf8',64,64+length);
}

async function captureInkAssets(ink,records) {
  const captures=await Promise.all(records.map(async record=>{
    const contacts=new Set(record.receipt.logs
      .filter(log=>log.address===INK_FEE&&log.topics[0]===INK_FEE_TOPIC&&/^0x0{24}[\da-f]{40}$/.test(log.topics[3]))
      .map(log=>'0x'+log.topics[3].slice(-40)));
    const tokens=await Promise.all([...contacts].map(async address=>{
      const call=selector=>ink.call('eth_call',[{to:address,data:selector},record.header.number]).catch(()=>null);
      const [symbolResult,decimalsResult]=await Promise.all([call('0x95d89b41'),call('0x313ce567')]);
      const symbol=parseSymbol(symbolResult),decimals=Number(decimalsResult??NaN);
      if (!symbol||!Number.isInteger(decimals)||decimals<0||decimals>255) return null;
      return {address,symbol,decimals,symbolResult,decimalsResult,blockNumber:Number(record.header.number),blockHash:record.header.hash,url:ink.url};
    }));
    return [record.receipt.transactionHash,tokens.filter(Boolean)];
  }));
  return Object.fromEntries(captures);
}

async function observeAegisFees(rpc, end) {
  const topicSets=[['charges',AEGIS_FEE],['reinvestments',AEGIS_REINVESTED],['feeUpdates',AEGIS_CONFIG]];
  const from=Math.max(Number(end)-19000,0);
  const windows=Array.from({length:10},(_,index)=>({
    fromBlock:hex(from+index*1900),
    toBlock:hex(Math.min(from+(index+1)*1900-1,Number(end))),
  }));
  return Object.fromEntries(await Promise.all(topicSets.map(async ([name,topic0])=>{
    const logs=[]; const ranges=[];
    for (const range of windows) {
      try {
        const values=await rpc.call('eth_getLogs',[{...range,address:AEGIS,topics:[topic0]}]);
        logs.push(...values);
        ranges.push({...range,status:'observed',count:values.length});
      } catch { ranges.push({...range,status:'unavailable'}); }
    }
    return [name,{topic0,ranges,logs:logs.slice(-5)}];
  })));
}

export async function captureCases(target) {
  await mkdir(new URL('./',target),{recursive:true});
  const ink=makeRpc(INK_RPC,57073),eth=makeRpc(ETH_RPC,1), ethReceipts=makeRpc('https://ethereum-rpc.publicnode.com',1);
  const [inkState,ethState,aegisState,inkSwap,inkRoute,ethSell,ethBuy,aegisDynamic]=await Promise.all([
    checkedReads(ink,INK_FEE,quantities.ink,[['owner()','0x8da5cb5b',addressResult],['poolManager()','0xdc4c90d3',addressResult]]),
    checkedReads(eth,ETH_CREATOR,quantities.ethereum,[
      ['creatorFeeBps()','0x17773ebb',numberResult],['creator()','0x02d05d3f',addressResult],
      ['poolManager()','0xdc4c90d3',addressResult],
    ]),
    checkedReads(ink,AEGIS,quantities.aegis,[
      ['owner()','0x8da5cb5b',addressResult],['poolManager()','0xdc4c90d3',addressResult],['paused()','0x5c975abb',numberResult],
      ['AEGIS_ENGINE()','0x8c8d83f1',addressResult],['DYNAMIC_FEE_MANAGER()','0x2cf815f5',addressResult],
      ['LIMIT_ORDER_MANAGER()','0xd6745e5f',addressResult],['ORACLE_MANAGER()','0xd24bc1a4',addressResult],
      ['REINVEST_COOLDOWN()','0xa51c96f2',numberResult],['MIN_REINVEST_LIQUIDITY()','0x974e4155',numberResult],
      ['hookFeePpm(bytes32)',poolInput('0x8881301f',AEGIS_POOL),numberResult],
      ['pendingFees(bytes32)',poolInput('0x01785603',AEGIS_POOL),tokenPairResult],
    ]),
    fullReceipt(ink,INK_REPRESENTATIVE,INK_EXPLORER),
    fullReceipt(ink,INK_ROUTE,INK_EXPLORER),
    fullReceipt(ethReceipts,ETH_SELL,ETH_EXPLORER),
    fullReceipt(ethReceipts,ETH_BUY,ETH_EXPLORER),
    fullReceipt(ink,AEGIS_DYNAMIC,INK_EXPLORER),
  ]);
  const [inkSource,ethSource,aegisSource,aegisLogs,ethereumTrace,inkAssets]=await Promise.all([
    contractSource(INK_FEE,INK_EXPLORER,inkState),contractSource(ETH_CREATOR,ETH_EXPLORER,ethState),
    contractSource(AEGIS,INK_EXPLORER,aegisState),observeAegisFees(ink,quantities.aegis),
    fetchData(ETH_EXPLORER+'/api/v2/transactions/'+ETH_SELL+'/internal-transactions',{timeout:9000}).catch(()=>null),
    captureInkAssets(ink,[inkSwap,inkRoute]),
  ]);
  const fees={};
  for (const [key,{logs}] of Object.entries(aegisLogs)) {
    if (logs.length) fees[key]=await fullReceipt(ink,logs.at(-1).transactionHash,INK_EXPLORER);
  }
  const { captureAegisDependencies }=await import('./research-aegis-collect.mjs');
  const dependencies=await captureAegisDependencies().catch(()=>null);
  const baseDynamic=await captureBaseDynamic().catch(()=>null);
  const result={version:1,economicsDatasets:baseDynamic?[baseDynamic]:[],deployments:{
    ['57073:'+INK_FEE]:{states:inkState,source:inkSource,manager:INK_MANAGER,poolId:INK_POOL,receipts:{inkSwap,inkRoute},assets:inkAssets},
    ['1:'+ETH_CREATOR]:{states:ethState,source:ethSource,manager:ETH_MANAGER,poolId:ETH_POOL,receipts:{ethSell,ethBuy},
      nativeTransfers:ethereumTrace?.items?.filter(row=>row.type==='call'&&BigInt(row.value??0)>0&&!row.error)
        .map(row=>({index:row.index,from:row.from.hash,to:row.to.hash,amountRaw:row.value,url:ETH_EXPLORER+'/api/v2/transactions/'+ETH_SELL+'/internal-transactions'}))??[],
    },
    ['57073:'+AEGIS]:{states:aegisState,source:aegisSource,manager:INK_MANAGER,poolId:AEGIS_POOL,
      receipts:{aegisDynamic,...fees},logSamples:aegisLogs,dependencies},
  }};
  await writeFile(target,JSON.stringify(result)+'\n');
  return result;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw Error('Pass an output path for the immutable evidence capture.');
  const found=await captureCases(pathToFileURL(process.argv[2]));
  for (const [key,{receipts,states,source}] of Object.entries(found.deployments)) console.log(key,Object.keys(receipts),states.results,source.status);
}

