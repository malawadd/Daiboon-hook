import { AbiCoder, formatUnits, id as signature, keccak256 } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { addressWord, decodeWords } from '../economics/events.mjs';
import { eventTopics } from '../indexer/events.mjs';
import { adjusted, coreSwap, eventCase, transfer, validateReceipt } from './research-cases.mjs';

const chainId=43114;
const native='0x0000000000000000000000000000000000000000';
const feeTopic=signature('FeesCollected(bytes32,uint256,bool)');
const sentTopic=signature('FeesSentToStrategy(uint256)');
const receivedTopic=signature('FeesReceived(uint256)');
const allowTopic=signature('PoolAllowed(bytes32,bool)');
const keyType='(address,address,uint24,int24,address)';
const configure='0x'+signature('setPoolAllowed('+keyType+',bool)').slice(2,10);
const receiveFees=signature('receiveFees(uint256)').slice(0,10);
const coder=AbiCoder.defaultAbiCoder();
const value=log=>decodeWords(log?.data,1)?.map(BigInt)[0];

function verifiedPoolKey(witness,hook,receiptBlock){
  const config=witness.configuredTransaction?.result;
  const log=witness.allowedReceipt;
  if(config?.input?.slice(0,10)!==configure||config.to?.toLowerCase()!==hook||!log||
    config.hash!==log.transactionHash||config.blockHash!==log.blockHash||Number(config.blockNumber)!==Number(log.blockNumber)||
    Number(config.blockNumber)>=receiptBlock||Number(config.chainId)!==chainId||log.address!==hook||
    log.topics?.[0]!==allowTopic||value(log)!==1n)return null;
  try{
    const encoded='0x'+config.input.slice(10);
    const [key,allowed]=coder.decode([keyType,'bool'],encoded);
    if(!allowed||key[4].toLowerCase()!==hook||coder.encode([keyType,'bool'],[key,allowed])!==encoded)return null;
    const poolId=keccak256(coder.encode([keyType],[key]));
    if(poolId!==log.topics[1])return null;
    return {poolId,currency0:key[0].toLowerCase(),currency1:key[1].toLowerCase(),fee:Number(key[2]),
      tickSpacing:Number(key[3]),hook,configurationTransaction:config.hash,configurationBlockHash:config.blockHash};
  }catch{return null;}
}

const exactTransfer=(log,asset,from,to,amount)=>{
  const event=transfer(log);
  return log?.address===asset&&event?.from===from&&event?.to===to&&event.amountRaw===amount.toString();
};

function nativeCalls(record,receipt,witness,hook,manager,amount,fee,runtimeSha256){
  if(witness?.tx!==record.txHash||witness.receiptBlockHash!==record.blockHash||!witness.runtimeMatches||
    !/^[\da-f]{64}$/.test(runtimeSha256??'')||witness.runtimeHash!==runtimeSha256||
    witness.expectedNative!==amount.toString()||witness.feeRaw!==fee.toString())return {};
  const strategy=addressWord(witness.recipient?.result);
  if(!strategy||strategy!==witness.actualRecipient)return {};
  const matches=(from,to,selector)=>witness.trace?.items?.filter(item=>item.from?.toLowerCase()===from&&
    item.to?.toLowerCase()===to&&item.txHash===record.txHash&&Number(item.chainId)===chainId&&
    Number(item.blockNumber)===record.blockNumber&&Number(item.txIndex)===Number(receipt.transactionIndex)&&
    Number.isSafeInteger(item.opIndex)&&item.opIndex>=0&&Date.parse(item.timestamp)/1000===record.timestamp&&
    (!selector||item.methodId===selector)&&item.value===amount.toString()&&item.type==='CALL'&&item.status===true)??[];
  const make=([item],from,to,method)=>item?{index:item.opIndex,type:'CALL',method,from,to,amountRaw:item.value,
    txHash:record.txHash,blockHash:record.blockHash,url:witness.traceUrl}:null;
  const received=matches(manager,hook),paid=matches(hook,strategy,receiveFees);
  return {strategy,received:received.length===1?make(received,manager,hook,'Native conversion settlement'):null,
    paid:paid.length===1?make(paid,hook,strategy,'receiveFees(uint256)'):null};
}

function conversionCase(witness,hook,manager,strategy,paymentWitness,runtimeSha256){
  const raw=witness.receipt;
  const record=raw&&validateReceipt({chainId,receipt:raw,header:witness.block,source:witness.rpcUrl,
    explorerUrl:'https://snowscan.xyz/tx/'+raw.transactionHash},chainId);
  if(!record)return null;
  const pool=verifiedPoolKey(witness,hook,record.blockNumber);
  if(!pool||pool.currency0!==native||pool.currency1===native)return null;
  const {poolId,currency1:asset}=pool;
  const at=(index,address,topic)=>record.logs.find(log=>log.index===index&&log.address===address&&log.signature===topic);
  const initial=at(witness.coreIndex,manager,eventTopics.Swap);
  const charge=at(witness.feeIndex,hook,feeTopic);
  const swap=coreSwap(initial);
  const [fee,feeIsConfiguredNative]=decodeWords(charge?.data,2)?.map(BigInt)??[];
  if(!swap?.sender||swap.poolId!==poolId||swap.sender===hook||charge?.topics[1]!==poolId||initial.index>=charge.index||
    feeIsConfiguredNative!==0n||BigInt(swap.amount0)>=0n||BigInt(swap.amount1)<=0n||fee<=0n||BigInt(swap.amount1)/10n!==fee)return null;
  const inbound=record.logs.filter(log=>log.index>initial.index&&log.index<charge.index&&exactTransfer(log,asset,manager,hook,fee));
  if(inbound.length!==1)return null;
  const conversion=record.logs.flatMap(log=>{
    if(log.address!==manager||log.index<=charge.index)return [];
    const swap=coreSwap(log);
    return swap?.poolId===poolId&&swap.sender===hook&&BigInt(swap.amount0)>0n&&BigInt(swap.amount1)===-fee?[{log,swap}]:[];
  });
  if(conversion.length!==1)return null;
  const nested=conversion[0];
  const nativeRaw=BigInt(nested.swap.amount0);
  const outbound=record.logs.filter(log=>log.index>nested.log.index&&exactTransfer(log,asset,hook,manager,fee));
  const forwarded=record.logs.filter(log=>log.index>nested.log.index&&log.address===hook&&log.signature===sentTopic&&value(log)===nativeRaw);
  if(outbound.length!==1||forwarded.length!==1||outbound[0].index>=forwarded[0].index)return null;
  const nativeMovement=nativeCalls(record,raw,paymentWitness,hook,manager,nativeRaw,fee,runtimeSha256);
  const receiver=nativeMovement.strategy??strategy;
  const reported=record.logs.filter(log=>log.index>outbound[0].index&&log.index<forwarded[0].index&&
    log.address===receiver&&log.signature===receivedTopic&&value(log)===nativeRaw);
  const receiving=reported.length===1?reported[0]:null;
  const paid=receiving?nativeMovement.paid:null;
  const nativeAmount={asset:native,assetSymbol:'AVAX',amountRaw:nativeRaw.toString(),amount:formatUnits(nativeRaw,18),decimals:18};
  const flow=(stage,fields)=>({stage,poolId,proofStatus:'receipt-reconciled',...fields});
  const result=eventCase(record,{
    title:paid?'Strategy fee, same-pool conversion and native payment':'Strategy fee, same-pool conversion and forwarding event',
    summary:'The core output and token transfer reconcile the 10% callback charge. A second swap spends the charged token in the same pool. '+
      (paid?'A successful native call delivers the conversion output to the strategy manager for this transaction.':'The forwarding event records the native output amount. Final native delivery requires a payment witness.'),
    proof:[adjusted(initial,'PoolManager swap',swap),adjusted(inbound[0],'Fee token received by hook',transfer(inbound[0])),
      adjusted(charge,'FeesCollected', {poolId,feeRaw:fee.toString(),feeIsConfiguredNative:false}),
      adjusted(nested.log,'Same-pool conversion swap',nested.swap),adjusted(outbound[0],'Fee token returned to PoolManager',transfer(outbound[0])),
      ...(receiving?[adjusted(receiving,'Strategy FeesReceived event',{amountRaw:nativeRaw.toString(),strategy:receiver})]:[]),
      adjusted(forwarded[0],'FeesSentToStrategy',{amountRaw:nativeRaw.toString()})],
    traces:[nativeMovement.received,paid].filter(Boolean),
    sourceReferents:['source','strategy-swap-branch','strategy-forwarding-branch'],
    flows:[flow('charge',{role:'Direction-selected output charge',asset,amountRaw:fee.toString(),payer:manager,recipient:hook,
      economicPayer:'Taker through this pool leg’s output token',scope:'One output-side charge credited to hook custody',
      logIndexes:[initial.index,inbound[0].index,charge.index],formula:'floor('+swap.amount1+' × 1,000 / 10,000) = '+fee+' raw units'}),
    flow('conversion',{stageLabel:'Converted',role:'Hook-funded fee conversion',...nativeAmount,
      ...(nativeMovement.received?{payer:manager,recipient:hook}:{}),
      scope:'Same-pool conversion output recorded by PoolManager',logIndexes:[nested.log.index,outbound[0].index],
      formula:fee+' fee token raw units produced '+nativeRaw+' native AVAX raw units'}),
    paid?flow('transfer',{role:'Native payment to strategy manager',...nativeAmount,payer:hook,recipient:paid.to,
      scope:'Successful native call in this transaction. Later custody and recipients remain separate.',
      logIndexes:[receiving.index,forwarded[0].index]}):
    flow('forwarding',{stageLabel:'Forwarding event',role:'Strategy fee forwarding',...nativeAmount,
      recipient:receiving?.address??null,proofStatus:'receipt-observed',scope:'Hook forwarding event and matching strategy event when retained. Payment settlement awaits its own evidence.',
      logIndexes:[...(receiving?[receiving.index]:[]),forwarded[0].index]})],
  });
  return {...result,poolId,poolKey:pool};
}

export function buildStrategyCases(id,archive,strategyState,paymentArchive){
  if(archive?.chainId!==chainId||archive.pinned!==strategyState?.pinned)return [];
  const row=archive.result?.find(item=>item.id===id);
  const state=strategyState.rows?.find(item=>item.id===id);
  if(!row||!state||!id.startsWith(chainId+':'))return [];
  const hook=id.slice(String(chainId).length+1);
  const manager=state.returns?.['manager()']?.decoded;
  const strategy=state.returns?.['strategyManager()']?.decoded;
  if(!manager||state.returns?.['AVAX()']?.decoded!==native)return [];
  const payments=paymentArchive?.chainId===chainId?paymentArchive.rows?.filter(item=>item.id===id)??[]:[];
  return (row.receipts??[]).map(item=>conversionCase(item,hook,manager,strategy,
    payments.find(payment=>payment.tx===item.receipt?.transactionHash),state.runtimeSha256)).filter(Boolean);
}
