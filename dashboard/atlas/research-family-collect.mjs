import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fetchData } from '../indexer/sources.mjs';

const BASE='https://mainnet.base.org';
const ETHEREUM='https://rpc.mevblocker.io';
const catalogObservations='.daiboon/dashboard/atlas/research-observations.json';
const ETH_CREATOR='1:0x39e18a77d8458e39db4710e1d52f49e1724b6145';
const sha256=value=>createHash('sha256').update(value).digest('hex');

const hookGetters=[['poolManager()','0xdc4c90d3','address']];
const factoryGetters=[...hookGetters,['factory()','0xc45a0155','address']];
const launchGetters=[...hookGetters,['owner()','0x8da5cb5b','address'],['bidWall()','0xba3e69b7','address'],
  ['feeCalculator()','0xb00eb9fe','address'],['fairLaunchFeeCalculator()','0xa1dd2d91','address'],
  ['referralEscrow()','0x8f2bdf75','address']];
const creatorGetters=[...hookGetters,['creator()','0x02d05d3f','address'],['creatorFeeBps()','0x17773ebb','number']];

const descriptors=[
  {
    label:'base-v4',address:'0xb429d62f8f3bffb98cdb9569533ea23bf0ba28cc',block:64973356,
    files:{'src/hooks/ClankerHookStaticFeeV2.sol':[[22,49]],'src/hooks/ClankerHookV2.sol':[[44,52],[92,102],[398,445],[452,493],[503,546]]},
    reads:[...factoryGetters,['PROTOCOL_FEE_NUMERATOR()','0x334e8367','number'],['FEE_DENOMINATOR()','0xd73792a9','number']],
    engineering:[
      'The static-fee override chooses the LP fee by swap direction. The inherited hook can then ask the MEV module to adjust the swap fee.',
      'A PoolKey with Uniswap’s dynamic fee flag authorizes the hook to update the pool’s LP fee. A static directional schedule in the hook can still use that flag.',
      'The hook mints separate ERC-6909 claims in the paired currency across exact-in and exact-out cases. Before a later swap, it burns the existing same-currency balance and takes the asset to the factory.',
      'The LP locker collects through its own path. The source’s 20% protocol fraction is applied to the imposed LP fee base with branch-specific math.',
    ],
    economics:'This v4.1 static hook uses the accumulated paired-currency balance to claim a factory payment. The matched Base receipt proves a transfer of WETH to that factory. The balance can span earlier swaps and several pools.',
    feeMechanisms:['Directional LP fee schedule','Optional launch-period MEV module','Callback fee in paired currency','Hook-aggregate factory claim'],
    roles:['LP locker participants','Clanker factory'],
  },
  {
    label:'base-v5',address:'0x5e320ea6278107968c119942e57d876c5f922acc',block:65138949,
    files:{'src/tax/TaxLaunchHook.sol':[[230,265],[315,375],[507,560],[585,681]],'src/common/FeeEscrow.sol':[[42,101]]},
    reads:[...factoryGetters,['feeEscrow()','0xc4b7de97','address'],['MAX_TOTAL_FEE_RATE()','0x37ff5190','number']],
    engineering:[
      'Pool admission and fee slots are initialized through the factory. Slot admins can change their own recipients under the contract’s validation rules.',
      'The hook computes specified and unspecified fees, mints claims to FeeEscrow, and credits quote-asset recipients and any token burn destination under the configured rates.',
      'Escrow keeps balances by recipient and asset. Its claim path redeems the available balance through PoolManager settlement.',
    ],
    economics:'The reviewed v5 receipts pair pool- and role-specific quote or burn tax entries with escrow credits. The distinct claim receipts aggregate balances by recipient and asset. Neither custody at the escrow nor a credit to a burn sink proves a later beneficiary payment or token destruction.',
    feeMechanisms:['Directional quote tax','Optional burn tax','Pool-specific escrow credits','Recipient and currency claims'],
    roles:['Project protocol','Creator fee slots','Integrator','Dividend tracker','Burn destination'],
  },
  {
    label:'flaunch-pos4',address:'0x23321f11a6d44fd1ab790044fdfde5758c902fdc',block:65122467,
    files:{'src/contracts/PositionManager.sol':[[362,392],[406,436],[876,922],[931,1001],[1151,1161]],'src/contracts/FeeEscrow.sol':[[57,112]]},
    reads:[...launchGetters,['feeEscrow()','0xc4b7de97','address']],
    engineering:[
      'The PositionManager routes launch-phase behavior and gates liquidity changes according to pool state. Authority for protocol settings and control over a particular position are separate.',
      'Fees are collected into pool accounting and distributed once the configured threshold is met. The active BidWall can receive a direct liquidity allocation. Other roles use fee escrow.',
      'Source routes unallocated creator or treasury shares according to creator and BidWall status. An escrow credit and later withdrawal are separate states.',
    ],
    economics:'The December distribution reconciles creator and protocol credits to transfers into FeeEscrow. In April, positive creator credit goes to FeeEscrow and the BidWall allocation funds liquidity in PoolManager, with zero protocol and treasury shares in that distribution.',
    feeMechanisms:['Pool swap fee accounting','flETH distribution','Escrow credit','BidWall liquidity allocation'],
    roles:['Creator','Project protocol','Pool treasury','BidWall','Referrer'],
  },
  {
    label:'flaunch-pos1',address:'0x51bba15255406cfe7099a42183302640ba7dafdc',block:64284610,
    files:{'src/contracts/PositionManager.sol':[[366,396],[410,437],[853,900],[908,978],[1116,1126]]},
    reads:launchGetters,
    engineering:[
      'The PositionManager combines pool initialization, launch-stage trading and fee handling. The tested v1 receipt records fee credits on the PositionManager contract itself.',
      'Pool-specific distribution accounts for creator, BidWall, treasury and project allocation with authority and fee settings that depend on the deployment.',
    ],
    economics:'The retained v1 receipt records creator, treasury and project credits. The same event records a zero BidWall allocation. A beneficiary withdrawal requires another receipt.',
    feeMechanisms:['Pool swap fee accounting','flETH distribution','PositionManager-resident fee credit'],
    roles:['Creator','Project protocol','Pool treasury','BidWall'],
  },
];

function selectSourceFiles(result,spans) {
  return Object.entries(spans).flatMap(([requested,ranges])=>{
    const file=result.sources?.[requested]?requested:Object.keys(result.sources??{}).find(path=>path.endsWith('/'+requested.split('/').at(-1)));
    if (!file) return [];
    const source=result.sources[file].content;
    const sourceLines=source.split(/\r?\n/);
    return [{file,sha256:sha256(source),excerpts:ranges.map(([start,end])=>({file,start,end,lines:sourceLines.slice(start-1,end)}))}];
  });
}

async function rpcBatch(url,chainId,address,blockNumber,readers) {
  const block='0x'+blockNumber.toString(16);
  const requests=[
    ['eth_chainId',[]],['eth_getBlockByNumber',[block,false]],['eth_getCode',[address,block]],
    ...readers.map(([,selector])=>['eth_call',[{to:address,data:selector},block]]),
  ];
  const responses=await fetchData(url,{body:requests.map(([method,params],index)=>({jsonrpc:'2.0',id:index+1,method,params})),timeout:12000});
  const byId=new Map(responses.map(row=>[row.id,row.result]));
  const header=byId.get(2),code=byId.get(3);
  if (Number(byId.get(1))!==chainId||Number(header?.number)!==blockNumber||typeof code!=='string'||code==='0x') {
    throw Error('Code or canonical checkpoint unavailable for '+chainId+':'+address);
  }
  return {blockNumber,blockHash:header.hash,timestamp:Number(header.timestamp),url,codeSize:(code.length-2)/2,
    codeSha256:sha256(Buffer.from(code.slice(2),'hex')),
    results:readers.flatMap(([name,calldata,format],i)=>{
      const result=byId.get(i+4);
      if (!/^0x[0-9a-fA-F]{64}$/.test(result??'')) return [];
      return [{name,calldata,result,value:format==='address'?'0x'+result.slice(-40).toLowerCase():BigInt(result).toString(),status:'observed'}];
    }),
  };
}

async function captureBase(descriptor,cacheDirectory) {
  const {address,block,reads,files,label}=descriptor;
  const url='https://sourcify.dev/server/v2/contract/8453/'+address+'?fields=compilation.name,compilation.fullyQualifiedName,compilation.compilerVersion,deployment,proxyResolution,sources,abi,runtimeBytecode.onchainBytecode';
  const [result,states]=await Promise.all([
    cacheDirectory?readFile(cacheDirectory+'/'+label+'-sourcify.json','utf8').then(JSON.parse):fetchData(url,{timeout:15000}),
    rpcBatch(BASE,8453,address,block,reads),
  ]);
  if (Number(result.chainId)!==8453||result.address?.toLowerCase()!==address||!result.runtimeMatch||
      sha256(Buffer.from(result.runtimeBytecode?.onchainBytecode?.slice(2)??'','hex'))!==states.codeSha256) throw Error('Verifier runtime mismatch for '+address);
  const source={url,status:result.runtimeMatch==='exact_match'?'exact-runtime-match':'runtime-match',
    contractName:result.compilation.name,qualifiedName:result.compilation.fullyQualifiedName,compiler:result.compilation.compilerVersion,
    deployment:result.deployment,proxy:result.proxyResolution,reportedAt:result.verifiedAt,files:selectSourceFiles(result,files),
  };
  return {source,states,engineering:descriptor.engineering,economics:descriptor.economics,
    feeMechanisms:descriptor.feeMechanisms,roles:descriptor.roles};
}

export async function captureFamilyEvidence(output,cacheDirectory) {
  const captured={version:1,deployments:{},errors:[]};
  for(const descriptor of descriptors) {
    try { captured.deployments['8453:'+descriptor.address]=await captureBase(descriptor,cacheDirectory); }
    catch (e) { captured.errors.push({id:'8453:'+descriptor.address,error:e.message}); }
  }
  const observations=JSON.parse(await readFile(catalogObservations,'utf8'));
  const original=observations.deployments[ETH_CREATOR]?.runtime;
  const peers=Object.entries(observations.deployments).filter(([key,row])=>key.startsWith('1:')&&key!==ETH_CREATOR&&
    row.runtime?.status==='observed'&&row.runtime.bytecodeSha256===original?.bytecodeSha256);
  for (const [key,{runtime}] of peers) {
    try {
      const states=await rpcBatch(ETHEREUM,1,key.split(':')[1],runtime.blockNumber,creatorGetters);
      if (states.blockHash!==runtime.blockHash||states.codeSha256!==original.bytecodeSha256) throw Error('Peer runtime mismatch');
      captured.deployments[key]={states,sourcePeer:ETH_CREATOR};
    } catch (e) { captured.errors.push({id:key,error:e.message}); }
  }
  await writeFile(output,JSON.stringify(captured)+'\n');
  return captured;
}

if (process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [, , output='dashboard/atlas/research-family-evidence.json',cache]=process.argv;
  const capture=await captureFamilyEvidence(output,cache);
  console.log(Object.keys(capture.deployments),capture.errors);
}
