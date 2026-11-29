/* Private, isolated matched policy experiments on a commissioned market. */
import * as net from '../contracts/scripts/network.mjs';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const bytes=readFileSync(new URL('../commissioning-evaluation/workloads/commissioning-v1.json',import.meta.url));
const frozen=JSON.parse(bytes);
const manifestSha256=createHash('sha256').update(bytes).digest('hex');
const sumService=s=>s.service.agreements.reduce((a,b)=>a+BigInt(b.earned),0n);
const amount=(value,mark)=>BigInt(value.totalQuote)+BigInt(value.totalAsset)*BigInt(mark)/1000000n;
const errorRecord=e=>({code:e.code||'REFUSED',message:e.shortMessage||e.message});

function holdoutOrders(generator,seed){
  const orders=[];
  for(let i=0;i<generator.orders;i++){
    const bytes=createHash('sha256').update(seed+':'+i).digest();
    orders.push({direction:bytes[0]%2?'quoteIn':'quoteOut',
      multiple:generator.amount_multipliers[bytes[1]%generator.amount_multipliers.length],
      mark_ppm:generator.marks_ppm[bytes[2]%generator.marks_ppm.length]});
  }
  return orders;
}
function getTape(workload,start,seed){
  const size=BigInt(start.config.tradeSize);
  const steps=workload.generator?holdoutOrders(workload.generator,seed):workload.steps;
  return steps.map((step,i)=>{
    let raw=step.amount?BigInt(step.amount):size*BigInt(step.multiple||1);
    if(step.above_headroom)raw=BigInt(start.policy.remainingAllowance)+size;
    if(raw<=0n || raw>=2n**96n)throw new Error('Requested order outside supported raw unit range.');
    return {index:i,direction:step.direction,amount:String(raw),exactInput:!step.above_headroom,
      markPpm:step.mark_ppm,event:step.event||null,origin:step.origin||null};
  });
}
async function restore(ctx,meta,snapshot,initial){
  if(!await ctx.provider.send('evm_revert',[snapshot]))throw new Error('Experiment snapshot restoration failed.');
  const restored=await net.marketState(ctx,meta);
  if(restored.stateHash!==initial.stateHash||restored.blockHash!==initial.blockHash)throw new Error('Experiment left the source block or market state changed.');
  return {verified:true,stateHash:restored.stateHash,blockHash:restored.blockHash};
}
async function checkpoint(ctx,time){
  const latest=await ctx.provider.getBlock('latest');
  if(latest.timestamp>time)throw new Error('Private chain exceeded its experimental time slot.');
  if(latest.timestamp<time){await ctx.provider.send('evm_setNextBlockTimestamp',[time]);await ctx.provider.send('evm_mine',[]);}
}
async function closeForMeasurement(ctx,meta){
  const {c}=net.bind(ctx,meta),issuer=meta.config.issuerRole;
  const receipt=await net.tx(ctx,'Measure realizable issuer inventory',issuer,
    ()=>c.vault.connect(ctx.signers[issuer]).closeAllPositions(0,0,{gasLimit:3500000}),{ephemeral:true});
  return {inventory:(await net.marketState(ctx,meta)).inventory,receipt};
}
function spot(state){
  const squared=BigInt(state.pool.sqrtPriceX96)**2n;
  const quoteIs0=state.poolKey[0].toLowerCase()===state.contracts.quote.address.toLowerCase();
  return String(quoteIs0?1000000n*(2n**192n)/squared:1000000n*squared/(2n**192n));
}
async function manage(ctx,meta,request,strategy){
  if(strategy==='unmanaged')return {decision:'carry'};
  let args={strategy,role:request.role,parameters:strategy===request.strategy?request.parameters:undefined};
  let {proposal}=await net.plan(ctx,meta,args);
  const cap=strategy==='passive'?request.passiveCapBps:request.candidateCapBps;
  if(proposal.parameters.deployBps>cap){
    ({proposal}=await net.plan(ctx,meta,{...args,parameters:{...proposal.parameters,deployBps:cap}}));
  }
  if(proposal.decision==='hold')return {decision:'hold',parameters:proposal.parameters};
  const signature=await ctx.signers[request.role].signMessage(proposal.signingMessage);
  const execution=await net.execute(ctx,meta,{proposal,signature});
  return {decision:'rebalance',parameters:proposal.parameters,receipt:execution.receipt.transactionHash,plan:proposal.id};
}
async function inventoryAtStart(ctx,meta,start){
  const snap=await ctx.provider.send('evm_snapshot',[]),offset=ctx.receipts.length;
  try{return (await closeForMeasurement(ctx,meta)).inventory;}
  finally{ctx.receipts.splice(offset);await restore(ctx,meta,snap,start);}
}
async function runArm(ctx,meta,request,strategy,initial,opening,tape){
  const snap=await ctx.provider.send('evm_snapshot',[]),offset=ctx.receipts.length,steps=[];
  let branch;
  try{
    const gas={management:0n,customer:0n,issuer:0n,measurement:0n},nativeWei={...gas};
    const receiptKinds=new Map();
    async function track(kind,operation){
      const before=ctx.receipts.length;
      try{return await operation();}
      finally{for(const r of ctx.receipts.slice(before))receiptKinds.set(r.transactionHash,kind);}
    }
    for(const order of tape){
      const t=initial.blockTimestamp+(order.index+1)*frozen.order_spacing_seconds;
      await checkpoint(ctx,t-10);
      let policyEvent=null;
      if(order.event)policyEvent=await track('issuer',()=>net.control(ctx,meta,{action:order.event,role:meta.config.issuerRole}));
      const atDecision=await net.marketState(ctx,meta);
      let management;
      if(atDecision.policy.paused)management={decision:'issuer_paused'};
      else{
        try{management=await track('management',()=>manage(ctx,meta,request,strategy));}
        catch(e){management={decision:'refused',error:errorRecord(e)};}
      }
      await ctx.provider.send('evm_setNextBlockTimestamp',[t]);
      let trade;
      try{
        const result=await track('customer',()=>net.swap(ctx,meta,{...order,role:'trader',allowRevert:true},{ephemeral:true}));
        const requested=result[order.exactInput?'amountIn':'amountOut'];
        const status=result.receipt.status!==1?'refused':requested===order.amount?'filled':'partial';
        trade={status,inputRaw:result.amountIn,outputRaw:result.amountOut,receipt:result.receipt.transactionHash,
          reason:status==='refused'?(atDecision.policy.paused?'Issuer paused the pool':result.receipt.error||'Transaction reverted'):null};
      }catch(e){trade={status:'refused',inputRaw:'0',outputRaw:'0',error:errorRecord(e)};}
      const after=await net.marketState(ctx,meta);
      steps.push({order,policyEvent,management,trade,time:after.blockTimestamp,spotPpm:spot(after),tick:after.pool.tick,
        markedPrincipalRaw:String(amount(after.inventory,order.markPpm)),remainingAllowance:after.policy.remainingAllowance});
    }
    await checkpoint(ctx,initial.blockTimestamp+(tape.length+1)*frozen.order_spacing_seconds);
    const final=await net.marketState(ctx,meta);
    const exit=await track('measurement',()=>closeForMeasurement(ctx,meta));
    const fees=sumService(final)-sumService(initial), mark=tape.at(-1).markPpm;
    const openingValue=amount(opening,1000000),terminal=amount(exit.inventory,mark),hold=amount(opening,mark);
    const receipts=[];
    for(const r of ctx.receipts.slice(offset)){
      const native=await ctx.provider.getTransactionReceipt(r.transactionHash),kind=receiptKinds.get(r.transactionHash);
      if(!kind || !native || native.blockHash!==r.blockHash)throw new Error('Missing private branch receipt');
      gas[kind]+=native.gasUsed;nativeWei[kind]+=native.fee;
      receipts.push({...r,kind,ephemeral:true,feeWei:String(native.fee)});
    }
    const demand={};
    for(const s of steps){
      const key=s.order.direction+(s.order.exactInput?'ExactInput':'ExactOutput');
      const row=demand[key]||{requestedRaw:'0',unfilledRaw:'0'};
      const met=BigInt(s.order.exactInput?s.trade.inputRaw:s.trade.outputRaw);
      row.requestedRaw=String(BigInt(row.requestedRaw)+BigInt(s.order.amount));
      row.unfilledRaw=String(BigInt(row.unfilledRaw)+BigInt(s.order.amount)-met);demand[key]=row;
    }
    branch={strategy,steps,receipts,metrics:{fills:steps.filter(s=>s.trade.status==='filled').length,partials:steps.filter(s=>s.trade.status==='partial').length,
      refused:steps.filter(s=>s.trade.status==='refused').length,demand,feesQuoteRaw:String(BigInt(exit.inventory.collectedQuoteFees)-BigInt(opening.collectedQuoteFees)),
      feesAssetRaw:String(BigInt(exit.inventory.collectedAssetFees)-BigInt(opening.collectedAssetFees)),earnedServiceRaw:String(fees),
      openingInventory:opening,closingInventory:exit.inventory,openingValueRaw:String(openingValue),closingValueRaw:String(terminal),
      netMarkedChangeRaw:String(terminal-openingValue-fees),excessVsHoldingRaw:String(terminal-hold-fees),
      gas:Object.fromEntries(Object.entries(gas).map(([k,v])=>[k,String(v)])),nativeFeesWei:Object.fromEntries(Object.entries(nativeWei).map(([k,v])=>[k,String(v)])),
      remainingAllowance:final.policy.remainingAllowance,openingSpotPpm:spot(initial),closingSpotPpm:spot(final)}};
  }finally{
    ctx.receipts.splice(offset);const verified=await restore(ctx,meta,snap,initial);
    if(branch)branch.restoredState=verified;
  }
  return branch;
}
export async function stressComparison(ctx,meta,request){
  const workload=frozen.workloads[request.workloadId];
  if(!workload||request.manifestSha256!==manifestSha256)throw new Error('Unknown or changed evaluation workload.');
  if(![request.passiveCapBps,request.candidateCapBps].every(n=>Number.isInteger(n)&&n>=0&&n<=9900))throw new Error('Missing bound on offered deployment.');
  const initial=await net.marketState(ctx,meta);
  if(!initial.vault.managementReady||initial.policy.paused||!initial.flags.launched)throw new Error('Choose an operating market with active authority.');
  const source=request.canonicalSeedBlock||initial.blockHash;
  const generatorSeed=workload.generator?workload.generator.version+':'+initial.poolId+':'+source:null;
  const opening=await inventoryAtStart(ctx,meta,initial),tape=getTape(workload,initial,generatorSeed);
  const branches=[];
  for(const strategy of ['passive',request.strategy,'unmanaged'])branches.push(await runArm(ctx,meta,request,strategy,initial,opening,tape));
  return {kind:'commissioned-market-stress-v1',workloadId:request.workloadId,manifestSha256,generatorSeed,initialState:initial,tape,tapeHash:net.digest(tape),branches,
    restoredState:{verified:true,stateHash:initial.stateHash,blockHash:initial.blockHash},assumptions:[
      'Synthetic assets on private Anvil. All three arms use the same opening market, ordered requests and timestamps; all transaction receipts are reverted after measurement.',
      'Opening and closing inventory are independently recovered in ephemeral exits and include collectible position fees. Gas is reported in native wei by payer category; no fiat conversion is assumed.',
      'Accounting marks apply only to the owner’s holdings. The actual pool price is moved by funded v4 trades; neither marks nor future orders are provided to the policies.',
      'The all-provider retainer actually earned over the common horizon is deducted in every arm. The unchanged-position control retains prior liquidity. Outside supplier overhead is unknown.',
      workload.source]};
}
