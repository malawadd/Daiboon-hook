import { AbiCoder, Interface, id as signature, keccak256 } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { eventTopics } from '../indexer/events.mjs';
import { adjusted, coreSwap, eventCase, validateReceipt } from './research-cases.mjs';

const contract='0x00ed436dd2d64f2afc7e2c4dd7e141ee386d40cc';
const manager='0x000000000004444c5dc75cb358380d2e3de08a90';
const factory='0x93acc6a8d871eb00fccc48f5f55d52debf6c05d1';
const native='0x'+'0'.repeat(40);
const sourceFile='src/grove/GroveHook.sol';
const sourceHash='1b8559a90d7a3320c1d57aee6f6ec996f8810ab22009b453579a7af7a7e5c862';
const keyType='(address,address,uint24,int24,address)';
const coder=AbiCoder.defaultAbiCoder();
const iface=new Interface([
  'event RingMarked(address indexed token,uint16 levy)',
  'event Scored(address indexed token,bool isBuy,uint256 amount)',
  'event Collected(address indexed recipient,address indexed quote,uint256 amount)',
  'event Initialize(bytes32 indexed id,address indexed currency0,address indexed currency1,uint24 fee,int24 tickSpacing,address hooks,uint160 sqrtPriceX96,int24 tick)',
  'function rings(address) view returns(bool loaded,uint16 levy,address quote,bool zeroSide)',
  'function planterOf(address) view returns(address)',
  'function sap(address,address) view returns(uint256)',
]);
const topics=['RingMarked','Scored','Collected'].map(name=>iface.getEvent(name).topicHash);
const word=(row,name)=>{
  const result=row?.find(x=>x.name===name&&x.data===signature(name).slice(0,10))?.result;
  return /^0x[a-f\d]{64}$/i.test(result??'')?BigInt(result):null;
};
const number=value=>value.toLocaleString('en-US');

function parse(log,name){
  try {return iface.decodeEventLog(name,log.data,log.topics);}
  catch {return null;}
}

function verifiedReceipts(witness){
  const raw=witness.receipt?.result,transaction=witness.transaction?.result;
  const receipt=raw&&validateReceipt({chainId:1,receipt:raw,header:witness.header,source:witness.receipt.url,
    explorerUrl:'https://etherscan.io/tx/'+raw.transactionHash},1);
  if(!receipt||transaction?.blockHash!==receipt.blockHash||Number(transaction.blockNumber)!==receipt.blockNumber||transaction.hash!==receipt.txHash
    || witness.witness?.blockHash!==receipt.blockHash||witness.witness.transactionHash!==receipt.txHash) return null;
  const target=receipt.logs.find(l=>l.address===contract&&l.index===Number(witness.witness.logIndex)&&l.data===witness.witness.data
    &&l.topics.join()===witness.witness.topics.join());
  return target?{receipt,transaction,target}:null;
}

function countScans(snapshot){
  const counts={RingMarked:0,Scored:0,Collected:0},seen=new Map(),ranges=[];
  for(const range of snapshot.scans??[]){
    const {filter,logs}=range,first=Number(filter.fromBlock),last=Number(filter.toBlock);
    if(filter.address!==contract||filter.topics?.[0]?.join()!==topics.join()||!Array.isArray(logs)||!Number.isSafeInteger(first)
      ||!Number.isSafeInteger(last)||first>last||last>snapshot.blockNumber) return null;
    for(const log of logs){
      const i=topics.indexOf(log.topics[0]), name=Object.keys(counts)[i],key=log.transactionHash+':'+log.logIndex;
      if(!name||seen.has(key)||log.address!==contract||log.removed||Number(log.blockNumber)<first||Number(log.blockNumber)>last||!parse(log,name))return null;
      seen.set(key,log);counts[name]++;
    }
    ranges.push({first,last,count:logs.length,url:range.url});
  }
  return ranges.length?{counts,ranges,seen}:null;
}

function inScan(witness,seen){
  const log=witness.witness;
  const original=seen.get(log?.transactionHash+':'+log?.logIndex);
  return original&&original.blockHash===log.blockHash&&original.data===log.data&&original.topics.join()===log.topics.join();
}

function ringRegistration(witness){
  const checked=verifiedReceipts(witness);
  if(!checked)return null;
  const {receipt,target}=checked;
  const config=parse(target,'RingMarked');
  if(!config||config.levy===0n||config.levy>500n)return null;
  const token=config.token.toLowerCase();
  const candidates=receipt.logs.flatMap(log=>{
    if(log.address!==manager||log.signature!==eventTopics.Initialize)return [];
    const init=parse(log,'Initialize');
    if(!init||init.hooks.toLowerCase()!==contract||init.currency0!==native||init.currency1.toLowerCase()!==token)return [];
    const id=keccak256(coder.encode([keyType],[[native,token,init.fee,init.tickSpacing,contract]]));
    return id===init.id?[{log,init,id}]:[];
  });
  if(candidates.length!==1)return null;
  const [{log,init,id}]=candidates;
  if(log.index>=target.index)return null;
  const key={poolId:id,currency0:native,currency1:token,fee:Number(init.fee),tickSpacing:Number(init.tickSpacing),manager,hook:contract};
  const pool={...key,chainId:1,blockNumber:receipt.blockNumber,blockHash:receipt.blockHash,timestamp:receipt.timestamp,
    tick:Number(init.tick),sqrtPriceX96:String(init.sqrtPriceX96),
    transactionHash:receipt.txHash,logIndex:log.index,rawTopics:log.topics,rawData:log.data,explorerUrl:receipt.url,dynamicFee:Number(init.fee)===8388608};
  const logIndexes=[log.index,target.index];
  const value=String(config.levy);
  const proof=[adjusted(log,'PoolManager.Initialize',key),adjusted(target,'RingMarked',{token,levyBps:value})];
  const result=eventCase(receipt,{title:`Grove pool registered with a ${value}-bps quote levy`,
    summary:`The initialization and RingMarked event bind this token, ETH quote asset and ${value}-bps ring levy to the exact pool.`,proof,
    flows:[{stage:'configuration',stageLabel:'Configured',role:'Registered quote levy rate',rateValue:value,rateUnit:'bps',amount:`${value} bps`,poolId:id,
      scope:'Rate recorded by the launch receipt. Later trades apply the ring configuration at execution.',logIndexes}],
    sourceReferents:['grove-location-registration','grove-location-constants','grove-logged-coverage']});
  return {pool,rate:config.levy,case:{...result,kind:'initialization',poolId:id}};
}

function matchNativeCall(input,receipt,transaction,from,to,amount){
  const match=input?.trace?.items?.filter(row=>row.chainId==='1'&&row.txHash===receipt.txHash&&row.blockNumber===receipt.blockNumber
    &&Date.parse(row.timestamp)/1000===receipt.timestamp&&row.txIndex===Number(transaction.transactionIndex)
    &&row.status===true&&row.type==='CALL'&&row.from?.toLowerCase()===from&&row.to?.toLowerCase()===to&&row.value===String(amount));
  if(match?.length!==1||!Number.isSafeInteger(match[0].opIndex))return null;
  return {index:match[0].opIndex,from,to,amountRaw:String(amount),type:'CALL',url:input.traceUrl,raw:match[0]};
}

function readPinnedCall(pin,call,fn,recipient,args){
  const [request,tag]=call?.params??[];
  if(call?.method!=='eth_call'||request?.to!==recipient||Number(tag)!==pin.h||request.data!==iface.encodeFunctionData(fn,args))return null;
  try{return iface.decodeFunctionResult(fn,call.result);}
  catch{return null;}
}

function blockCredit(input,witness,receipt,ring,scans){
  if(!input||input.tx!==receipt.txHash||input.blockHash!==receipt.blockHash||input.block!==receipt.blockNumber
    ||input.hook!==contract||input.quote!==native||!/^0x[a-f\d]{40}$/.test(input.planter??'')||input.planter===native)return null;
  const {planter,pinnedState}=input;
  if(pinnedState?.length!==2)return null;
  const [before,after]=pinnedState;
  if(before.h+1!==after.h||after.h!==receipt.blockNumber||after.header.hash!==receipt.blockHash
    ||Number(after.header.timestamp)!==receipt.timestamp||after.header.parentHash!==before.header.hash||witness.header.parentHash!==before.header.hash)return null;
  const balances=pinnedState.map(pin=>{
    const config=readPinnedCall(pin,pin.ring,'rings',contract,[ring.pool.currency1]);
    const planterRead=readPinnedCall(pin,pin.planterProof,'planterOf',factory,[ring.pool.currency1]);
    if(!config?.[0]||config[1]!==ring.rate||config[2]!==native||config[3]||planterRead?.[0]?.toLowerCase()!==planter)return null;
    return readPinnedCall(pin,pin.sap,'sap',contract,[planter,native])?.[0]??null;
  });
  if(balances.some(value=>value===null))return null;
  const blockLogs=[...scans.seen.values()].filter(log=>Number(log.blockNumber)===receipt.blockNumber);
  if(blockLogs.length!==2||blockLogs.some(log=>log.blockHash!==receipt.blockHash))return null;
  const scored=blockLogs.map(log=>({log,score:parse(log,'Scored')}));
  if(scored.some(row=>!row.score||row.score.token.toLowerCase()!==ring.pool.currency1||row.score.amount<=0n)
    ||new Set(scored.map(row=>row.log.transactionHash)).size!==2||!scored.some(row=>row.log.transactionHash===receipt.txHash))return null;
  const total=balances[1]-balances[0];
  if(total!==scored.reduce((sum,row)=>sum+row.score.amount,0n))return null;
  const entries=scored.map(({log,score})=>({txHash:log.transactionHash,logIndex:Number(log.logIndex),amountRaw:String(score.amount),raw:log}));
  const id='grove-planter-credit-'+receipt.blockNumber;
  const proofCase='proof-'+receipt.id;
  const point={id,kind:'rpc-state',status:'observed',label:'Registered planter’s ETH credit · block '+number(receipt.blockNumber),
    details:`The ${total} wei increase equals the two Scored amounts from distinct transactions in this block.`,
    blockNumber:receipt.blockNumber,blockHash:receipt.blockHash,timestamp:receipt.timestamp,url:after.sap.url,
    stage:'accrual',asset:native,assetSymbol:'ETH',beneficiary:planter,amountRaw:String(total),
    balanceBeforeRaw:String(balances[0]),balanceAfterRaw:String(balances[1]),pinnedState,entries};
  const claim={id:id+'-finding',title:'Planter ledger accrual',status:'state-and-event-reconciled',
    statement:`The registered planter ${planter} accrued ${total} wei across two swaps: ${entries.map(row=>row.amountRaw+' wei in '+row.txHash).join(' and ')}.`,
    scope:`Change from the parent block to the end of block ${number(receipt.blockNumber)}. A later claim would require its own evidence.`,
    caseIds:[receipt.id],provenanceIds:[id,proofCase,'grove-location-levy','grove-logged-coverage']};
  return {point,claim};
}

function chargeCase(witness,rings,snapshot,scans){
  const checked=verifiedReceipts(witness);
  if(!checked)return null;
  const {receipt,transaction,target}=checked;
  const score=parse(target,'Scored');
  const ring=score&&rings.get(score.token.toLowerCase());
  const state=witness.state;
  if(!ring||!state||state.runtimeSha256!==snapshot.runtimeSha256||state.tx!==receipt.txHash||state.blockHash!==receipt.blockHash
    ||state.number!==receipt.blockNumber||ring.pool.blockNumber>=receipt.blockNumber
    ||state.ringCalldata!==iface.encodeFunctionData('rings',[ring.pool.currency1]))return null;
  const [loaded,rate,quote,zeroSide]=iface.decodeFunctionResult('rings',state.ringResult);
  if(!loaded||rate!==ring.rate||quote!==native||zeroSide||score.amount<=0n)return null;
  const rawSwaps=receipt.logs.filter(log=>log.address===manager&&log.signature===eventTopics.Swap);
  const log=rawSwaps[0],swap=coreSwap(log);
  if(rawSwaps.length!==1||swap?.poolId!==ring.pool.poolId||swap.sender!==transaction.to)return null;
  const amount0=BigInt(swap.amount0),amount1=BigInt(swap.amount1);
  const buy=score.isBuy;
  const gross=buy?-amount0+score.amount:amount0;
  if(buy?(amount0>=0n||amount1<=0n||target.index+1!==log.index||BigInt(transaction.value)!==gross)
    :(amount0<=0n||amount1>=0n||log.index+1!==target.index||BigInt(transaction.value)!==0n))return null;
  if(gross*rate/10000n!==score.amount)return null;
  const net=gross-score.amount,poolId=swap.poolId;
  const explorer=witness.nativeTrace;
  if(explorer?.traceUrl!=='https://api.routescan.io/v2/network/mainnet/evm/1/internal-operations?txHash='+receipt.txHash)return null;
  const custody=matchNativeCall(explorer,receipt,transaction,manager,contract,score.amount);
  const settlement=buy?[matchNativeCall(explorer,receipt,transaction,swap.sender,manager,gross)]:[
    matchNativeCall(explorer,receipt,transaction,manager,swap.sender,net),matchNativeCall(explorer,receipt,transaction,swap.sender,transaction.from,net)];
  if(!custody||settlement.some(call=>!call)||[custody,...settlement].some((call,i,all)=>i>0&&call.index<=all[i-1].index))return null;
  const credit=blockCredit(witness.credit,witness,receipt,ring,scans);
  if(!credit)return null;
  const evidenceId='grove-ring-state-'+receipt.txHash;
  const proof=[adjusted(log,'PoolManager.Swap',swap),adjusted(target,'Scored',{token:ring.pool.currency1,isBuy:buy,amountRaw:String(score.amount)})]
    .sort((a,b)=>a.logIndex-b.logIndex);
  const summary=buy?`The router settled ${gross} wei with PoolManager. The core swap consumed ${net} wei, and PoolManager sent ${score.amount} wei to Grove hook custody.`:
    `The token-in swap produced ${gross} wei of gross core output. PoolManager sent ${score.amount} wei to Grove hook custody and routed the ${net} wei remainder through the swap router to the transaction sender.`;
  const point={id:evidenceId,kind:'rpc-state',status:'observed',label:'Ring rate and quote asset at the swap block',
    details:`The historical ring getter returned ${rate} bps and native ETH for this launch token. The runtime was independently matched at this block.`,
    blockNumber:receipt.blockNumber,blockHash:receipt.blockHash,timestamp:receipt.timestamp,url:state.url,
    result:state.ringResult,calldata:state.ringCalldata,runtimeSha256:state.runtimeSha256,poolId,
    transaction:{hash:transaction.hash,blockHash:transaction.blockHash,from:transaction.from,to:transaction.to,value:transaction.value}};
  return {point,credit,case:{...eventCase(receipt,{title:buy?'Grove levy on specified ETH input':'Grove levy on gross ETH output',summary,proof,
    traces:[custody,...settlement],
    sourceReferents:['grove-location-constants','grove-location-levy',buy?'grove-location-before':'grove-location-after',evidenceId,credit.point.id,'proof-'+ring.case.id],
    flows:[{stage:'charge',role:'Grove native ETH quote levy',asset:native,assetSymbol:'ETH',amountRaw:String(score.amount),
      rateValue:String(rate),rateUnit:'bps',payer:transaction.from,poolId,
      scope:'Levy borne by this transaction sender. The charge and custody transfer describe the same units.',
      logIndexes:proof.map(l=>l.logIndex),formula:`floor(${gross} × ${rate} / 10,000) = ${score.amount} wei.`,proofStatus:'receipt-reconciled'},
    {stage:'retained',role:'Same levy transferred into Grove hook custody',asset:native,assetSymbol:'ETH',amountRaw:custody.amountRaw,
      payer:custody.from,recipient:custody.to,poolId,logIndexes:proof.map(l=>l.logIndex),traceIndexes:[custody.index],
      scope:`Successful native CALL at operation ${custody.index} sends the charged wei from PoolManager to the hook. The linked block evidence follows the separate planter ledger.`,
      proofStatus:'receipt-and-explorer-trace-reconciled'}]}),poolId}};
}

export function buildGroveEvidence(id,packet,codeIndex,runtime){
  if(id!=='1:'+contract||!packet?.snapshot||!Array.isArray(packet.registrations)||!Array.isArray(packet.swaps)||runtime?.status!=='observed')return null;
  const {snapshot}=packet;
  const compilation=codeIndex?.byCompilation?.[codeIndex?.byDeployment?.[id]];
  if(!compilation?.sources?.some(f=>f.file===sourceFile&&f.sha256===sourceHash)||snapshot.id!==id
    ||snapshot.blockNumber!==runtime.blockNumber||snapshot.blockHash!==runtime.blockHash||snapshot.runtimeSha256!==runtime.bytecodeSha256
    ||word(snapshot.reads,'LEVY_DENOM()')!==10000n||word(snapshot.reads,'MAX_LEVY()')!==500n||word(snapshot.reads,'factory()')!==BigInt(factory))return null;
  const scans=countScans(snapshot);
  if(!scans||![...packet.registrations,...packet.swaps].every(row=>inScan(row,scans.seen)))return null;
  const registered=packet.registrations.map(ringRegistration);
  if(registered.some(row=>!row)||registered.length!==scans.counts.RingMarked)return null;
  const rings=new Map(registered.map(r=>[r.pool.currency1,r]));
  if(rings.size!==registered.length)return null;
  const verified=packet.swaps.map(row=>chargeCase(row,rings,snapshot,scans));
  if(verified.length!==2||verified.some(row=>!row)||registered.length!==3)return null;
  const sourceId='grove-logged-coverage';
  const count=Object.values(scans.counts).reduce((a,b)=>a+b,0);
  const received=word(snapshot.reads,'levyRate()');
  return {pools:registered.map(row=>row.pool),cases:[...registered.map(r=>r.case),...verified.map(r=>r.case)],
    provenance:[{id:sourceId,kind:'chain-event-scan',status:'observed',label:'Grove registration, charge and claim event queries',
      details:`The two bounded hook event queries returned ${count} logs. They cover ${scans.ranges.map(r=>number(r.first)+'–'+number(r.last)).join(' and ')}.`,
      count,scope:{counts:scans.counts,ranges:scans.ranges},blockNumber:runtime.blockNumber,blockHash:runtime.blockHash,timestamp:runtime.timestamp,url:snapshot.provider},
    {id:'grove-global-levy-state',kind:'rpc-state',status:'observed',label:'Grove global levy settings',
      details:`The cutoff getter returned a global levy of ${received} bps. Registration copies this parameter into a ring.`,
      results:snapshot.reads,blockNumber:runtime.blockNumber,blockHash:runtime.blockHash,timestamp:runtime.timestamp,url:snapshot.provider},
    ...verified.flatMap(r=>[r.point,r.credit.point])],claims:verified.map(r=>r.credit.claim),
    economics:`Three ETH-quoted pool registrations record a 100-bps ring levy. The bounded hook queries returned ${scans.counts.Scored} Scored events and ${scans.counts.Collected} Collected events. Two canonical swap receipts and successful native calls reconcile the ETH levy and its transfer into Grove hook custody on the specified-input and realized-output branches. Pinned state identifies the same registered planter in both blocks and reconciles each block’s ledger accrual to two distinct swaps.`,
    gaps:['The planter ledger proof covers two block-level accruals. A later withdrawal and its ultimate cash recipient require a separate claim and transfer witness.',
      'The two event queries leave the blocks between them open. No lifetime total is established.']};
}
