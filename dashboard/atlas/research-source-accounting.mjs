import { id as selectorHash } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';

const file='contracts/StrategyFeeHook.sol';
const sourceSha256='37752a75155709beb7ae1fba4c5df3b2cd2e94c2ba28284bfa2205ed7e3da077';
const acceptedSource=new Set(['runtime-match','exact-runtime-match','explorer-full-verification','explorer-partial-verification',
  'exact-runtime-source-peer','compiler-immutable-runtime-peer']);

export function strategyFeeAccounting(row,match,code,permissions){
  if(!acceptedSource.has(match?.status)||match.qualifiedName!==file+':StrategyFeeHook'||
    !code||code.compilationId!==match.compilationId||!code.sources.some(item=>item.file===file&&item.sha256===sourceSha256)||
    !permissions.includes('afterSwap')||!permissions.includes('afterSwapReturnDelta'))return null;

  const locations=[
    ['strategy-fee-terms','StrategyFeeHook fee constants and configured currency',27,41],
    ['strategy-swap-branch','StrategyFeeHook charge and asset selection',109,146],
    ['strategy-forwarding-branch','StrategyFeeHook native and ERC-20 forwarding',239,254],
  ];
  const provenance=locations.map(([id,label,startLine,endLine])=>({
    id,label,kind:'local-source',status:'source-derived',details:file+' lines '+startLine+'–'+endLine,url:null,
    file,sourceSha256,startLine,endLine,compilationId:code.compilationId,chainId:row.chainId,address:row.address,
  }));
  const scope='Matched source declares this path. Its inputs and transfers require separate historical state or receipt evidence.';
  const findings=[
    ['strategy-source-charge','Direction-selected swap fee',
      'An allowlisted swap enters the direction-selected output branch. The hook takes a positive charge equal to the floor of the absolute output delta multiplied by 1,000 and divided by 10,000. It calls the conversion path when the output differs from the configured AVAX currency.',
      ['strategy-fee-terms','strategy-swap-branch']],
    ['strategy-source-forwarding','Native forwarding and ERC-20 allowance',
      'For native AVAX the hook calls the strategy manager with value. For a configured ERC-20 asset, it resets and grants an allowance before calling receiveFees, then emits FeesSentToStrategy. Asset delivery in the ERC-20 branch requires a matching transfer witness.',
      ['strategy-fee-terms','strategy-forwarding-branch']],
    ['strategy-source-units','Raw fee counter units',
      'The hook adds each charge to totalFeesCollected in its original output currency’s raw units. The counter can mix units from different currencies, so an AVAX revenue total requires asset-by-asset transaction reconciliation.',
      ['strategy-fee-terms','strategy-swap-branch']],
  ];
  return {
    provenance,
    claims:findings.map(([id,title,statement,refs])=>({id,title,statement,status:'source-derived',scope,
      provenanceIds:['source-library','permissions',...refs],caseIds:[]})),
    summary:'The hook computes a 10% charge from the direction-selected output magnitude. The native forwarding branch sends value. The ERC-20 branch grants an allowance and invokes the strategy manager. Actual receipts and a currency-specific reconciliation establish collected amounts.',
    architecture:findings.map(([, , statement])=>statement),
    fees:['Direction-selected output charge','Conditional asset conversion','Strategy manager forwarding'],
    roles:['Configured strategy manager'],
    gaps:['Read the allowlist, configured AVAX currency and strategy manager at the block being studied. A paid amount requires an exact receipt or trace.'],
  };
}
const strategyGetters={
  'FEE_BPS()':['Hook fee numerator','number'],
  'BPS_DENOM()':['Basis-point denominator','number'],
  'AVAX()':['Configured AVAX currency','address'],
  'manager()':['PoolManager','address'],
  'strategyManager()':['Strategy manager','address'],
  'owner()':['Hook owner','address'],
  'totalFeesCollected()':['Raw mixed-asset fee counter','number'],
};
const addressWord=/^0x0{24}[\da-f]{40}$/;
const numericWord=/^0x[\da-f]{64}$/;

export function strategyFeeState(row,archive,runtime,sourceLinked){
  if(archive?.chainId!==row.chainId||runtime?.status!=='observed')return null;
  const id=row.chainId+':'+row.address;
  const pin=archive.rows?.find(record=>record.id===id);
  if(!pin||pin.blockNumber!==runtime.blockNumber||pin.blockHash!==runtime.blockHash||
    pin.runtimeSha256!==runtime.bytecodeSha256)return null;
  const confirmed=archive.pins?.some(witness=>witness.matched&&witness.url===pin.url&&Number(witness.chain)===row.chainId&&
    witness.header?.hash===runtime.blockHash&&Number(witness.header.number)===runtime.blockNumber&&
    Number(witness.header.timestamp)===runtime.timestamp);
  if(!confirmed)return null;
  const {blockNumber,blockHash,timestamp}=runtime;
  const reads=[],provenance=[],claims=[],relationships=[];
  for(const [name,[functionLabel,type]] of Object.entries(strategyGetters)){
    const entry=pin.returns?.[name];
    if(!entry||entry.calldata!==selectorHash(name).slice(0,10)||!(type==='address'?addressWord:numericWord).test(entry.result))continue;
    const value=type==='address'?'0x'+entry.result.slice(-40):BigInt(entry.result).toString();
    if(value!==entry.decoded)continue;
    const proof='strategy-read-'+name;
    const rawCounter=name==='totalFeesCollected()';
    const label=sourceLinked?functionLabel:name+' selector result';
    const details=sourceLinked&&name==='AVAX()'&&BigInt(value)===0n?'The getter returned the zero-address sentinel for native AVAX.':
      name+' returned '+value+(sourceLinked&&rawCounter?' in raw, potentially mixed-currency units.':sourceLinked&&name==='FEE_BPS()'?' basis points.':'.');
    provenance.push({id:proof,kind:'rpc-state',status:'observed',label,details,url:pin.url,blockNumber,blockHash,timestamp,
      chainId:row.chainId,address:row.address,calldata:entry.calldata,result:entry.result});
    reads.push({name,value,blockNumber,blockHash,timestamp,status:'observed',provenanceId:proof,
      calldata:entry.calldata,result:entry.result,url:pin.url,strategyState:true});
    claims.push({id:proof,title:label,statement:details,status:'observed',scope:sourceLinked?
      'Frozen deployment, exact block and historical getter':'Frozen deployment, exact block and ABI-shaped selector probe',
    provenanceIds:sourceLinked?['runtime','strategy-fee-terms',proof]:['runtime',proof],caseIds:[]});
    if(sourceLinked&&['manager()','strategyManager()'].includes(name)&&BigInt(value)!==0n){
      const to=row.chainId+':'+value;
      relationships.push({id:proof,type:'depends-on',label,from:id,to,address:value,chainId:row.chainId,
        scope:'Historical configured dependency',provenanceIds:[proof]});
    }
    if(sourceLinked&&name==='owner()'&&BigInt(value)!==0n)relationships.push({id:value,type:'actor',label,scope:'Historical owner',provenanceIds:[proof]});
  }
  return {reads,provenance,claims,relationships};
}
