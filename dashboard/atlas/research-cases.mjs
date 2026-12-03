import { decodeEconomics } from '../economics/index.mjs';
import { addressWord, decodeWords, parseLog, topic } from '../economics/events.mjs';
import { eventTopics } from '../indexer/events.mjs';
import {
  AEGIS, ETH_CREATOR, INK_FEE,
} from './research-case-collect.mjs';

const UNKNOWN_INK_EVENT='0xa0541925c8f4820954a8fa7e1f0f09a68c45da8782d14da4824506f3e17ffda4';
const CREATOR_FEE_EVENT='0xd53303139f486bc880078d2ab0624d4d4041211edbaf1696a5403f0177e2cbba';
const AEGIS_FEE='0x444083dce778da1269b63671912c00569a2a58fa85827911902301f91793ffd7';
const AEGIS_REINVESTED='0xc1f89b10c9348bc4c3d139a491d2517da03310baf5f58fea7d2673380fc77094';
const AEGIS_DYNAMIC_FEE='0x44d5e413ec6bb72d73eb0d375e897d2e6ee47b15757b5ad04f93a0b2dc96508e';
const FLAUNCH_BIDWALL_REPOSITION='0xba69105014fb62310aea3b6cd667c51d18201a3c7112e2ead21829195f6fa3fc';
const NATIVE='0x0000000000000000000000000000000000000000';

const quantity = value => BigInt(value).toString();
const signed = value => BigInt.asIntN(256,BigInt(value)).toString();
const normalized = value => value?.toLowerCase();
const same = (a,b) => normalized(a)===normalized(b);
const zeroFlow = (role,asset,assetSymbol,scope,logIndexes,beneficiary=null) => ({
  stage:'zero',role,asset,assetSymbol,amount:'0',amountRaw:'0',scope,beneficiary,logIndexes,
});
const zeroRate = (role,unit,scope,logIndexes) => ({
  stage:'zero',role,rate:'0 '+unit,rateValue:'0',rateUnit:unit,amount:'0 '+unit,scope,logIndexes,
});

function rawToWitness(raw) {
  return {logIndex:raw.index,address:raw.address,topics:raw.topics,data:raw.data,event:'Receipt log',decoded:null};
}

function adjusted(log, event, decoded={}) {
  return {...rawToWitness(log),event,decoded};
}

function transfer(log) {
  if (log?.signature!==topic.transfer) return null;
  const [amount]=decodeWords(log.data,1)??[];
  const from=addressWord(log.topics[1]),to=addressWord(log.topics[2]);
  if (!amount||!from||!to) return null;
  return {from,to,amountRaw:quantity(amount)};
}

function coreSwap(log) {
  if (log?.signature!==eventTopics.Swap) return null;
  const words=decodeWords(log.data,6)??[];
  if (words.length!==6) return null;
  const [amount0,amount1,sqrtPriceX96,liquidity,tick,fee]=words;
  return {poolId:log.topics[1],sender:addressWord(log.topics[2]),amount0:signed(amount0),amount1:signed(amount1),
    sqrtPriceX96:quantity(sqrtPriceX96),liquidity:quantity(liquidity),tick:Number(signed(tick)),feePips:Number(fee)};
}

function validateReceipt(record,chainId) {
  if (!record || record.chainId!==chainId) return null;
  const {receipt, header}=record;
  const txHash=normalized(receipt?.transactionHash);
  const hash=normalized(receipt?.blockHash);
  if (!/^0x[0-9a-f]{64}$/.test(txHash) || !/^0x[0-9a-f]{64}$/.test(hash) ||
      !same(hash,header?.hash) || Number(receipt.blockNumber)!==Number(header.number) || Number(receipt.status)!==1) return null;
  const logs=receipt.logs.map(parseLog);
  if (logs.some(log=>!log||!same(log.blockHash,hash)||!same(log.transactionHash,txHash)||Number(log.blockNumber)!==Number(header.number)) ||
      new Set(logs.map(row=>row.index)).size!==logs.length) return null;
  return {id:'logcase:'+chainId+':'+txHash,chainId,txHash,blockNumber:Number(header.number),blockHash:hash,
    timestamp:Number(header.timestamp),url:record.explorerUrl,provider:record.source,receiptLogCount:logs.length,
    logs:logs.sort((a,b)=>a.index-b.index)};
}

const stages = new Map([
  ['charge','Charged'],['accumulation','Accumulated'],['allocation','Allocated'],['escrow-credit','Escrow credited'],
  ['claim','Claimed'],['transfer','Transferred'],['retained','Received into custody'],['reinvestment','Reinvested'],['zero','Zero observed'],
]);

function eventCase(record,{title,summary,proof,flows=[],sourceReferents=[],traces=[],assets=[]}) {
  const byAddress=new Map(assets.filter(row=>row.blockHash===record.blockHash).map(row=>[row.address,row]));
  return {...record,title,summary,logs:proof,sourceReferents,traces,assets:[...byAddress.values()],
    flows:flows.map((flow,index)=>{
      const asset=byAddress.get(flow.asset);
      return {id:record.id+':flow:'+index,caseId:record.id,claimId:record.id+':flow:'+index,
        stageLabel:stages.get(flow.stage),payer:null,recipient:null,beneficiary:null,asset:null,assetSymbol:null,
        amount:null,amountRaw:null,scope:null,poolId:null,proofStatus:'receipt-observed',logIndexes:[],
        ...(asset&&flow.amountRaw!=null?{assetSymbol:asset.symbol,amount:decimal(flow.amountRaw,asset.decimals),decimals:asset.decimals}:{}),...flow};
    })};
}

function inkCases(study) {
  const primary=validateReceipt(study?.receipts.inkSwap,57073);
  const route=validateReceipt(study?.receipts.inkRoute,57073);
  if (!primary || !route) return [];
  const c=primary.logs.find(row=>row.index===110&&same(study.manager,row.address));
  const feeLog=primary.logs.find(row=>row.index===111);
  const organizer=primary.logs.find(row=>row.index===113);
  const marker=primary.logs.find(row=>row.index===112&&row.address===INK_FEE&&row.signature===UNKNOWN_INK_EVENT);
  const swap=coreSwap(c), fee=transfer(feeLog), router=transfer(organizer);
  const words=decodeWords(marker?.data,4);
  if (!swap||swap.poolId!==study.poolId||!fee||!router||!words||
      !same(fee.from,study.manager)||!same(fee.to,INK_FEE)||!same(router.from,study.manager)||
      feeLog.address!==organizer.address||feeLog.address!==addressWord(marker.topics[3])||marker.topics[1]!==swap.poolId||
      words[0]!==('0x'+BigInt(swap.amount0).toString(16).padStart(64,'0'))||
      BigInt(fee.amountRaw)!==BigInt(words[1])||BigInt(words[1])!==BigInt(words[2])+BigInt(words[3])||
      BigInt(swap.amount0)!==BigInt(fee.amountRaw)+BigInt(router.amountRaw)) return [];
  const asset=feeLog.address, amountRaw=fee.amountRaw;
  const first=eventCase(primary,{
    title:'Ink swap with a zero PoolManager fee and a separate hook charge',
    summary:'The core swap emits fee=0. The same output token is split between a transfer into the hook and settlement to the router. The hook emits four words whose values reconcile to gross output, charged amount and two equal parts. Its event ABI and ultimate recipients are unresolved.',
    assets:study.assets?.[primary.txHash],
    proof:[adjusted(c,'PoolManager.Swap',swap),adjusted(feeLog,'ERC-20 Transfer',fee),
      adjusted(marker,'Unverified hook event',{poolId:marker.topics[1],indexedWord:quantity(marker.topics[2]),asset,words:words.map(quantity)}),
      adjusted(organizer,'ERC-20 Transfer',router)],
    flows:[
      zeroRate('PoolManager swap fee field','pips','This pool’s swap leg only',[110]),
      {stage:'charge',role:'After-swap output charge',asset,amountRaw,payer:study.manager,recipient:INK_FEE,
        scope:'Single pool swap leg and output currency',poolId:swap.poolId,logIndexes:[110,111,112,113],
        economicPayer:'Swap taker through reduced v4 output routed to the settlement contract',
        formula:'gross output − router settlement = 432471106771278 − 431389929004350 = 1081177766928 raw units',
        rate:'Observed amount equals 2,500 ppm of output rounded down in this receipt',proofStatus:'receipt-reconciled'},
      {stage:'retained',role:'Hook contract custody at this transfer',asset,amountRaw,payer:study.manager,recipient:INK_FEE,
        scope:'ERC-20 transfer into the hook in this receipt',poolId:swap.poolId,logIndexes:[111],
        proofStatus:'receipt-reconciled'},
      ...words.slice(2).map((amount,index)=>({stage:'allocation',role:'Unlabeled split word '+(index+1),asset,
        amountRaw:quantity(amount),scope:'One hook event; event ABI and beneficiary unresolved',
        poolId:swap.poolId,logIndexes:[112],proofStatus:'inferred-from-event-words'})),
    ],
  });
  const routeProof = [], routeFlows = [];
  for (const marker of route.logs.filter(log=>log.address===INK_FEE&&log.signature===UNKNOWN_INK_EVENT)) {
    const poolId=marker.topics[1], asset=addressWord(marker.topics[3]), words=decodeWords(marker.data,4);
    const core=route.logs.find(log=>log.index===marker.index-2&&log.address===study.manager);
    const charge=route.logs.find(log=>log.index===marker.index-1&&log.address===asset);
    const swap=coreSwap(core), proof=transfer(charge);
    if (!proof||!swap||!words||swap.poolId!==poolId||!same(proof.to,INK_FEE)||!same(proof.from,study.manager)) continue;
    const gross=BigInt(swap.amount0)>0n?BigInt(swap.amount0):BigInt(swap.amount1);
    if (gross<=0n||BigInt(words[0])!==gross||BigInt(proof.amountRaw)!==BigInt(words[1])||
        BigInt(words[1])!==BigInt(words[2])+BigInt(words[3])) continue;
    routeProof.push(adjusted(core,'PoolManager.Swap',swap),adjusted(charge,'ERC-20 Transfer',proof),
      adjusted(marker,'Unverified hook event',{poolId,asset,indexedWord:quantity(marker.topics[2]),words:words.map(quantity)}));
    routeFlows.push({stage:'charge',role:'After-swap output charge',asset,amountRaw:proof.amountRaw,payer:proof.from,recipient:proof.to,
      poolId,scope:'One pool leg in a multi-pool route',economicPayer:'Swap taker on this pool leg',
      logIndexes:[core.index,charge.index,marker.index],proofStatus:'receipt-reconciled',
      rateComparison:{grossRaw:gross.toString(),denominator:400,rawUnitsAboveFloor:(BigInt(proof.amountRaw)-gross/400n).toString()}});
  }
  return [first,...(routeFlows.length?[eventCase(route,{
    title:'Multi-pool route with separate collections into the Ink hook',
    summary:routeFlows.length+' pool legs have matched transfers into the hook and fee-like event amounts. The observed charges differ from floor(output / 400) by zero or one raw unit. The receipts leave a general rounding rule and final payment unresolved.',
    proof:routeProof,flows:routeFlows,assets:study.assets?.[route.txHash],
  })]:[])];
}

function creatorCases(study) {
  const sell=validateReceipt(study?.receipts.ethSell,1);
  const buy=validateReceipt(study?.receipts.ethBuy,1);
  if (!sell||!buy) return [];
  const swapLog=sell.logs.find(row=>row.address===study.manager&&row.signature===eventTopics.Swap&&row.topics[1]===study.poolId);
  const feeLog=sell.logs.find(row=>row.address===ETH_CREATOR&&row.signature===CREATOR_FEE_EVENT);
  const swap=coreSwap(swapLog), creator=addressWord(feeLog?.topics[1]);
  const [amount]=decodeWords(feeLog?.data,1)??[];
  const feeRead=study.states.results.find(row=>row.name==='creatorFeeBps()'&&row.value==='0');
  const creatorRead=study.states.results.find(row=>row.name==='creator()'&&row.value===creator);
  if (!swap||!feeRead||!creatorRead||study.states.blockHash!==sell.blockHash||!amount||BigInt(amount)!==0n||BigInt(swap.amount0)<=0n) return [];
  const traces=study.nativeTransfers?.filter(trace=>trace.amountRaw===swap.amount0&&same(trace.from,study.manager))??[];
  const buyLog=buy.logs.find(row=>row.address===study.manager&&row.signature===eventTopics.Swap&&row.topics[1]===study.poolId);
  const buySwap=coreSwap(buyLog);
  return [eventCase(sell,{
    title:'Actual Ethereum sale with a zero creator fee',
    summary:'The token-for-ETH swap emits CreatorFeeTaken for the configured creator with amount zero. Historical state at this block returns creatorFeeBps() = 0. Positive ETH output belongs to swap settlement.',
    proof:[adjusted(swapLog,'PoolManager.Swap',swap),adjusted(feeLog,'CreatorFeeTaken',{creator,amountRaw:'0'})],
    traces,sourceReferents:['source','read-creatorFeeBps()'],
    flows:[zeroFlow('Creator native-ETH fee',NATIVE,'ETH','This Ethereum token-for-ETH swap', [swapLog.index,feeLog.index],creator)],
  }),...(buySwap&&BigInt(buySwap.amount0)<0n&&!buy.logs.some(log=>log.address===ETH_CREATOR&&log.signature===CREATOR_FEE_EVENT)?
    [eventCase(buy,{
      title:'Reverse-direction Ethereum swap',
      summary:'The same pool records native ETH input and token output in the reverse direction. This full receipt has no CreatorFeeTaken log. The source’s reverse-direction branch returns without charging the creator fee.',
      proof:[adjusted(buyLog,'PoolManager.Swap',buySwap)],sourceReferents:['source'],
    })]:[])];
}

function aegisCases(study) {
  const dynamic=validateReceipt(study?.receipts.aegisDynamic,57073);
  if (!dynamic) return [];
  const managerRead=study.states.results.find(row=>row.name==='DYNAMIC_FEE_MANAGER()');
  const chargeRead=study.states.results.find(row=>row.name==='hookFeePpm(bytes32)');
  const source=managerRead?.value;
  const boxes=dynamic.logs.filter(row=>row.address===source&&row.signature===AEGIS_DYNAMIC_FEE);
  const proof=[], flows=[];
  for (const box of boxes) {
    const poolId=box.topics[1];
    const core=dynamic.logs.find(row=>row.index===box.index-1&&row.address===study.manager);
    const swap=coreSwap(core), words=decodeWords(box.data,3);
    if (!swap||!words||swap.poolId!==poolId||BigInt(words[0])+BigInt(words[1])!==BigInt(swap.feePips)) continue;
    proof.push(adjusted(core,'PoolManager.Swap',swap),adjusted(box,'FeeStateChanged',
      {poolId,baseFeePips:Number(words[0]),surgeFeePips:Number(words[1]),inCapEvent:Boolean(Number(words[2]))}));
    if (poolId===study.poolId&&chargeRead?.value==='0'&&study.states.blockHash===dynamic.blockHash
      && !dynamic.logs.some(log=>log.address===AEGIS&&log.signature===AEGIS_FEE&&log.topics[1]===poolId)) {
      flows.push({...zeroRate('Configured Aegis callback fee','ppm','Selected Aegis pool at this block',[core.index,box.index]),poolId});
    }
  }
  const trace=study.dependencies?.blockHash===dynamic.blockHash&&study.dependencies.txHash===dynamic.txHash?
    study.dependencies.trace.items.filter(row=>row.blockHash===dynamic.blockHash&&row.blockNumber===dynamic.blockNumber):[];
  const cases=proof.length?[eventCase(dynamic,{
    title:'Aegis dynamic LP fee alongside a zero callback fee setting',
    summary:'On these two pool legs, the dynamic fee manager’s base plus surge rates equal the core swap fee fields of 2,091 and 3,893 pips. The selected pool’s separate hookFeePpm getter returned 0 at this block. The core fee field may include a protocol component in other swaps.',
    proof,flows,traces:trace,sourceReferents:['source','read-DYNAMIC_FEE_MANAGER()','read-hookFeePpm(bytes32)'],
  })]:[];
  for (const [key,sig,stage,event,label] of [
    ['charges',AEGIS_FEE,'accumulation','HookFee','Aegis hook fee accumulation'],
    ['reinvestments',AEGIS_REINVESTED,'reinvestment','HookFeeReinvested','Aegis reinvestment'],
  ]) {
    const receipt=validateReceipt(study?.receipts[key],57073);
    if (!receipt) continue;
    const relevant=receipt.logs.filter(log=>log.address===AEGIS&&log.signature===sig);
    const proof=[], flows=[];
    for(const log of relevant){
      const amounts=decodeWords(log.data,2);
      if(!amounts)continue;
      const [amount0Raw,amount1Raw]=amounts.map(quantity);
      const poolId=log.topics[1], sender=addressWord(log.topics[2]);
      proof.push(adjusted(log,event,{poolId,sender,amount0Raw,amount1Raw}));
      const engine=study.states.results.find(row=>row.name==='AEGIS_ENGINE()')?.value;
      [amount0Raw,amount1Raw].forEach((amountRaw,index)=>{
        if(amountRaw==='0')return;
        flows.push({role:label,stage,assetSymbol:'Pool currency '+index,amountRaw,poolId,
          recipient:stage==='reinvestment'?engine:AEGIS,scope:'Pool-specific event; raw units',logIndexes:[log.index]});
      });
    }
    if(flows.length)cases.push(eventCase(receipt,{title:label,summary:'The hook emits its pool-level accounting event. Reinvestment and accrued inventory remain separate from a transfer of withdrawable funds to an owner.',proof,flows,sourceReferents:['source']}));
  }
  return cases;
}

function decimal(amount,precision) {
  if (!Number.isInteger(precision)) return null;
  const value=String(amount).padStart(precision+1,'0');
  if (!precision) return value;
  const part=value.slice(-precision).replace(/0+$/,'');
  return value.slice(0,-precision)+(part?'.'+part:'');
}

function economicsLog(log) {
  const raw={index:log.logIndex,address:log.address,topics:log.topics,data:log.data,signature:log.topic0};
  if (log.topic0===topic.transfer) return adjusted(raw,log.event,transfer(raw));
  const words=raw.data.slice(2).match(/.{64}/g)?.map(value=>quantity('0x'+value))??[];
  if (log.topic0===topic.flaunchDistributed) {
    const [total,creator,community,treasury,protocol]=words;
    return adjusted(raw,log.event,{poolId:raw.topics[1],total,creator,community,treasury,protocol});
  }
  return adjusted(raw,log.event,{words});
}

function distributionRatio(amountRaw,totalRaw) {
  if (!totalRaw || BigInt(totalRaw)===0n) return {};
  const percent=decimal(((BigInt(amountRaw)*100_000_000n+BigInt(totalRaw)/2n)/BigInt(totalRaw)).toString(),6);
  return {distributionTotalRaw:totalRaw,distributionSharePercent:percent};
}

function reconcileFlaunch(record, facts, proof, flows, distribution) {
  for (const fact of facts) {
    if (fact.stage!=='distributed' || !fact.to || fact.to===fact.from) continue;
    const witnesses=fact.logs.map(log=>log.logIndex);
    const depositIndex=Math.min(...witnesses);
    const transfers=record.logs.flatMap(log=>{
      const values=log.address===fact.asset?transfer(log):null;
      return values?[{log,...values}]:[];
    });
    const credit=flows.find(flow=>flow.role===fact.beneficiaryRole.replaceAll('-',' ')&&flow.amountRaw===fact.amountRaw&&flow.poolId===fact.poolId);
    if (!credit) continue;
    if (fact.beneficiaryRole!=='bid-wall') {
      const incoming=transfers.findLast(t=>t.log.index<depositIndex&&t.from===fact.from&&t.to===fact.to&&t.amountRaw===fact.amountRaw);
      if (incoming) {
        proof.set(incoming.log.index,adjusted(incoming.log,'ERC-20 Transfer',transfer(incoming.log)));
        credit.logIndexes=[incoming.log.index,...credit.logIndexes];
        credit.destinationType='FeeEscrow credit and receipt';
      }
      continue;
    }
    const changes=record.logs.flatMap(log=>{
      if (log.signature!==eventTopics.ModifyLiquidity||log.topics[1]!==fact.poolId||
        addressWord(log.topics[2])!==fact.to||log.index<=depositIndex||log.index>=distribution.logIndex) return [];
      const words=decodeWords(log.data,4);
      return words?[{log,tickLower:Number(signed(words[0])),tickUpper:Number(signed(words[1])),
        liquidityDelta:signed(words[2]),salt:words[3]}]:[];
    });
    const [exit,entry]=changes;
    if (changes.length!==2||exit.log.address!==entry.log.address||exit.salt!==entry.salt||
      exit.tickLower!==entry.tickLower||exit.tickUpper!==entry.tickUpper||BigInt(exit.liquidityDelta)>=0n||BigInt(entry.liquidityDelta)<=0n) continue;
    const manager=entry.log.address;
    const release=transfers.find(t=>t.log.index>exit.log.index&&t.log.index<entry.log.index&&t.from===manager&&t.to===fact.to);
    const returnToHook=transfers.find(t=>release&&t.log.index>release.log.index&&t.log.index<entry.log.index&&
      t.from===fact.to&&t.to===fact.from&&t.amountRaw===release.amountRaw);
    const settlement=transfers.find(t=>t.log.index>entry.log.index&&t.log.index<distribution.logIndex&&t.from===fact.from&&t.to===manager);
    const reposition=record.logs.find(log=>settlement&&log.signature===FLAUNCH_BIDWALL_REPOSITION&&log.address===fact.to&&
      log.topics[1]===fact.poolId&&log.index>settlement.log.index&&log.index<distribution.logIndex);
    const words=decodeWords(reposition?.data,3);
    if (!release||!returnToHook||!settlement||!words||quantity(words[0])!==settlement.amountRaw||
      Number(signed(words[1]))!==entry.tickLower||Number(signed(words[2]))!==entry.tickUpper||
      BigInt(settlement.amountRaw)-BigInt(release.amountRaw)!==BigInt(fact.amountRaw)) continue;
    for (const {log,tickLower,tickUpper,liquidityDelta,salt} of changes)
      proof.set(log.index,adjusted(log,'PoolManager.ModifyLiquidity',{poolId:fact.poolId,positionOwner:fact.to,tickLower,tickUpper,liquidityDelta,salt}));
    for (const {log} of [release,returnToHook,settlement]) proof.set(log.index,adjusted(log,'ERC-20 Transfer',transfer(log)));
    proof.set(reposition.index,adjusted(reposition,'BidWallRepositioned',{poolId:fact.poolId,amountRaw:settlement.amountRaw,tickLower:entry.tickLower,tickUpper:entry.tickUpper}));
    credit.destinationType='BidWall allocation for liquidity';
    flows.push({...credit,stage:'reinvestment',role:'BidWall liquidity deployment',recipient:manager,beneficiary:fact.to,
      destinationType:'PoolManager liquidity for the BidWall position',
      logIndexes:[depositIndex,exit.log.index,release.log.index,returnToHook.log.index,entry.log.index,settlement.log.index,reposition.index,distribution.logIndex],
      proofStatus:'receipt-reconciled',formula:settlement.amountRaw+' raw flETH deposited − '+release.amountRaw+
        ' raw flETH released = '+fact.amountRaw+' new raw flETH deployed into the BidWall position.'});
  }
}

function adapterFacts(facts) {
  const flows = [];
  for (const f of facts) {
    const isLiquidity=f.beneficiaryRole==='bid-wall';
    const stage=f.stage==='paid'?(f.kind==='hook-fee-paid'&&f.asset!==NATIVE&&f.logs.some(log=>log.topic0===topic.transfer)?'transfer':'claim'):
      f.stage==='accrued'?'escrow-credit':f.stage==='distributed'?(isLiquidity?'allocation':f.to?'escrow-credit':'allocation'):'allocation';
    const scope=f.scope==='pool'?'Specific pool':f.scope==='hook-aggregate'?'Hook-aggregate claim; originating pools unallocated':'Recipient and asset across pools';
    const role=f.beneficiaryRole.replaceAll('-',' ');
    const base={role,stage,asset:f.asset,assetSymbol:f.symbol,amount:decimal(f.amountRaw,f.decimals),amountRaw:f.amountRaw,
      poolId:f.poolId,scope,payer:f.from,recipient:f.to,beneficiary:f.beneficiary,
      logIndexes:f.logs.map(log=>log.logIndex),proofStatus:f.verification,attribution:f.attribution,
      ...distributionRatio(f.amountRaw,f.distributionTotalRaw),
      ...(f.priceStatus==='priced'?{usd:{estimatedUsdMicros:f.estimatedUsdMicros,priceRoundId:f.priceRoundId,priceSource:f.priceSource}}:{}),
    };
    flows.push(base);
    if (f.stage==='paid'&&stage==='transfer') flows.push({...base,stage:'claim',role:role+' claim'});
    if (f.stage==='paid'&&stage==='claim'&&f.asset!==NATIVE&&f.logs.some(log=>log.topic0===topic.transfer)) flows.push({...base,stage:'transfer'});
  }
  return flows;
}

const adapterTitle = facts => facts.some(f=>f.scope==='hook-aggregate')?'Clanker v4 factory claim and matching transfer':
  facts.some(f=>f.kind.includes('distributed'))?'Flaunch pool fee distribution and deposits':
  facts.some(f=>f.stage==='paid')?'Clanker v5 recipient and asset claim':'Clanker v5 pool-specific tax escrow credits';

export function indexAdapterCases(dataset,supplemental=[]) {
  const datasets=[dataset,...supplemental];
  const {facts}=decodeEconomics(datasets);
  const proofs=new Map(datasets.flatMap(entry=>entry.proofs).map(record=>[record.receipt.transactionHash,record]));
  const supplementalHashes=new Set(supplemental.flatMap(entry=>entry.proofs.map(record=>record.receipt.transactionHash)));
  const hookTxs=new Map();
  for(const fact of facts){
    const id=fact.chainId+':'+fact.hook;
    if(!hookTxs.has(id))hookTxs.set(id,new Map());
    const map=hookTxs.get(id), values=map.get(fact.txHash)??[];
    values.push(fact); map.set(fact.txHash,values);
  }
  const cases={};
  for(const [id,txs] of hookTxs){
    cases[id]=[];
    for(const [txHash,group] of txs){
      const first=group[0];
      const record=validateReceipt({...proofs.get(txHash),explorerUrl:first.explorerUrl},first.chainId);
      if(!record)continue;
      const raw=new Map(group.flatMap(f=>f.logs).map(log=>[log.logIndex,economicsLog(log)]));
      const flows=adapterFacts(group);
      const distribution=[...raw.values()].find(log=>log.topics[0]===topic.flaunchDistributed);
      if (distribution) {
        reconcileFlaunch(record,group,raw,flows,distribution);
        for (const [name,rawAmount] of Object.entries(distribution.decoded)) {
          if (name!=='total'&&rawAmount==='0') flows.push({...zeroFlow(name+' allocation',first.asset,first.symbol,
            'This distribution event',[distribution.logIndex]),poolId:first.poolId,...distributionRatio('0',distribution.decoded.total)});
        }
      }
      const proof=[...raw.values()].sort((a,b)=>a.logIndex-b.logIndex);
      const title=adapterTitle(group);
      const summary=first.scope==='hook-aggregate'?
        'The PoolManager’s ERC-20 transfer to the project factory agrees with the same-asset hook claim. The receipt does not split the claim among the pools that generated it.':
        distribution?(flows.some(flow=>flow.stage==='reinvestment')?
          'The PoolManager’s position changes and flETH transfers reconcile the BidWall allocation to liquidity. The creator’s amount is credited in FeeEscrow. Both shares use the same distribution total.':
          'Pool-specific allocations share the event’s distribution denominator. The proof links allocable roles to the recorded escrow or PositionManager credit. Any beneficiary withdrawal requires its own receipt.'):
        first.stage==='paid'?'The recipient and asset are verified. A claim can settle several credits from different pools or roles. The ERC-20 transfer is linked where present. Native payouts require a call trace to show the transfer independently.':
        'Hook role events are paired with same-asset escrow credits. Each flow identifies its own pool and recipient role. A later withdrawal is a separate event.';
      const adapterSource=supplementalHashes.has(txHash)?'base-adapter-supplement':'base-adapter';
      cases[id].push(eventCase(record,{title,summary,flows,proof,sourceReferents:['project',adapterSource]}));
    }
  }
  return cases;
}

export function buildRepresentativeCases(id,study) {
  if(id==='57073:'+INK_FEE)return inkCases(study);
  if(id==='1:'+ETH_CREATOR)return creatorCases(study);
  if(id==='57073:'+AEGIS)return aegisCases(study);
  return [];
}

export { adjusted, coreSwap, eventCase, transfer, validateReceipt };
