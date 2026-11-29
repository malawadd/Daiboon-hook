/* Compare the two retained reference suppliers to the untouched starting position. */
import {stressComparison} from './stress_workbench.mjs';
import * as net from '../contracts/scripts/network.mjs';

function retainerDelta(initial,final){
  const total=s=>s.service.agreements.reduce((sum,a)=>sum+BigInt(a.earned),0n);
  return total(final)-total(initial);
}
function includeAllEarned(branch){
  if(!branch.metrics||!branch.valuation)return;
  const earned=retainerDelta(branch.initial,branch.final);
  branch.metrics.allServiceEarnedDelta=String(earned);
  branch.valuation.allServiceAdjustedChange=String(BigInt(branch.valuation.grossChange)-earned);
}
async function sampleDepth(ctx,meta,multiples){
  const depth=[];
  for(const direction of ['quoteIn','quoteOut'])for(const multiple of multiples){
    const amount=String(BigInt(meta.config.tradeSize)*multiple);
    try{depth.push({ok:true,...await net.quote(ctx,meta,{direction,amount,exactInput:true})});}
    catch(error){depth.push({ok:false,direction,amount,error:{code:error.code||'REFUSED',message:error.message}});}
  }
  return depth;
}
export async function compareOffers(ctx,meta,request){
  const compare=request.workloadId?stressComparison:compareFromStartingState;
  const live=await net.marketState(ctx,meta);
  const activeRole=Object.entries(ctx.roles).find(([,addr])=>addr.toLowerCase()===live.vault.operator.toLowerCase())?.[0];
  const agreement=live.service.agreements.find(a=>a.id===live.service.currentAgreementId);
  const context={canonicalOperator:live.vault.operator,canonicalRole:activeRole,canonicalAgreementId:agreement?.id,
    canonicalServicePayee:agreement?.provider,synthetic:true,measures:'Outcomes of the named strategies on the declared synthetic order tape.'};
  if(!ctx.network.externalProviders?.[activeRole]){
    const result=await compare(ctx,meta,request);
    result.authorityContext={...context,temporaryHandover:false,measurementSigner:live.vault.operator};
    return result;
  }
  const standby=meta.commission.standby;
  if(!live.flags.standbyAccepted||!ctx.signers[standby]||!live.vault.managementReady){
    throw new Error('An external market comparison requires active primary authority and an accepted commissioned standby.');
  }
  const offset=ctx.receipts.length,snap=await ctx.provider.send('evm_snapshot',[]);
  let result;
  try{
    const assignment=await net.control(ctx,meta,{action:'replace',role:meta.config.issuerRole});
    const handover=ctx.receipts.at(-1);
    result=await compare(ctx,meta,{...request,role:standby,canonicalSeedBlock:live.blockHash});
    const counterfactual=result.initialState;
    result.authorityContext={...context,temporaryHandover:true,measurementSigner:assignment.currentOperator,
      measurementRole:standby,measurementServicePayee:counterfactual.service.agreements.find(a=>a.id===counterfactual.service.currentAgreementId)?.provider,
      ephemeralAssignment:{...handover,ephemeral:true},canonicalHeadBefore:live.blockHash,
      limitation:'On a reverted private-chain snapshot the issuer first activates the accepted standby. All arms share the same post-handover starting state and retainer accrual. The standby executes supplied strategy parameters. Only separately settled provider transactions demonstrate that provider acting.'};
    result.assumptions.push(result.authorityContext.limitation);
  }finally{
    ctx.receipts.splice(offset);
    if(!await ctx.provider.send('evm_revert',[snap]))throw new Error('Could not restore the canonical external provider assignment.');
    const restored=await net.marketState(ctx,meta);
    if(restored.stateHash!==live.stateHash || restored.vault.operator!==live.vault.operator)throw new Error('External provider authority, inventory or head changed in comparison.');
    if(result){
      result.authorityContext.canonicalHeadRestored=restored.blockHash;
      result.comparisonStartingState=result.restoredState;
      result.restoredState={verified:true,stateHash:restored.stateHash,blockHash:restored.blockHash};
    }
  }
  return result;
}
async function compareFromStartingState(ctx,meta,request){
  if(request.strategy==='passive'||request.strategy==='unmanaged')throw new Error('Compare an active supplier to the passive and unmanaged controls.');
  const baseline=await net.benchmark(ctx,meta,{...request,strategy:request.strategy||'inventory'});
  const {initialState:initial,tape}=baseline;
  const snapshot=await ctx.provider.send('evm_snapshot',[]),offset=ctx.receipts.length;
  let branch;
  try{
    const depthBefore=await sampleDepth(ctx,meta,[1n]),steps=[];
    let gas=0n,success=0;
    for(const [i,request] of tape.entries()){
      const ts=initial.blockTimestamp+(i+1)*60;
      if((await ctx.provider.getBlock('latest')).timestamp<ts)await ctx.provider.send('evm_setNextBlockTimestamp',[ts]);
      try{
        const result=await net.swap(ctx,meta,{...request,role:'trader',allowRevert:true},{ephemeral:true});
        gas+=BigInt(result.receipt.gasUsed);
        if(result.receipt.status===1)success++;
        steps.push({kind:'trade',index:i,request,result});
      }catch(error){steps.push({kind:'trade',index:i,request,error:{code:error.code||'REFUSED',message:error.message}});}
    }
    const end=initial.blockTimestamp+(tape.length+1)*60;
    if((await ctx.provider.getBlock('latest')).timestamp<end){
      await ctx.provider.send('evm_setNextBlockTimestamp',[end]);await ctx.provider.send('evm_mine',[]);
    }
    const final=await net.marketState(ctx,meta),depthAfter=await sampleDepth(ctx,meta,[1n,5n]);
    const {c}=net.bind(ctx,meta),owner=meta.config.issuerRole;
    const exit=await net.tx(ctx,'Ephemeral exit to measure unmanaged inventory',owner,
      ()=>c.vault.connect(ctx.signers[owner]).closeAllPositions(0,0,{gasLimit:3500000}),{ephemeral:true});
    const settled=await net.marketState(ctx,meta);
    const value=s=>BigInt(s.inventory.totalQuote)+BigInt(s.inventory.totalAsset);
    const v0=value(initial),v1=value(settled),earned=BigInt(final.service.earned)-BigInt(initial.service.earned);
    branch={strategy:'unmanaged',initial,final,settled,steps,depthBefore,depthAfter,ephemeralReceipts:ctx.receipts.slice(offset),
      metrics:{successfulTrades:success,refusedTrades:tape.length-success,managementGas:'0',tradeGas:String(gas),
        exitMeasurementGas:exit.gasUsed,netOutflowChange:String(BigInt(final.policy.netOutflow)-BigInt(initial.policy.netOutflow)),
        remainingAllowance:final.policy.remainingAllowance,quoteInventory:settled.inventory.totalQuote,
        assetInventory:settled.inventory.totalAsset,
        collectedQuoteFees:String(BigInt(settled.inventory.collectedQuoteFees)-BigInt(initial.inventory.collectedQuoteFees)),
        collectedAssetFees:String(BigInt(settled.inventory.collectedAssetFees)-BigInt(initial.inventory.collectedAssetFees)),
        serviceEarnedDelta:String(earned)},
      valuation:{referencePrice:'1',quotePerAsset:'1',source:'Declared constant synthetic reference.',
        initialValue:String(v0),finalValue:String(v1),grossChange:String(v1-v0),serviceAdjustedChange:String(v1-v0-earned),
        limitation:'Closing inventory includes any pre-existing uncollected fees. The two live retainer contracts continue accruing during this experiment.'}};
  }finally{
    ctx.receipts.splice(offset);
    if(!await ctx.provider.send('evm_revert',[snapshot]))throw new Error('Unmanaged comparison failed to restore its snapshot');
    const after=await net.marketState(ctx,meta);
    if(after.stateHash!==initial.stateHash||after.blockHash!==initial.blockHash)throw new Error('Unmanaged comparison altered live state');
    if(branch)branch.restoredState={verified:true,beforeHash:initial.stateHash,afterHash:after.stateHash,beforeBlockHash:initial.blockHash,afterBlockHash:after.blockHash};
  }
  baseline.branches.push(branch);
  for(const branch of baseline.branches)includeAllEarned(branch);
  baseline.assumptions[0]='All three branches begin at the same block and contract state and use the same ordered trades, scheduled times, settlement rules and final measurement horizon.';
  baseline.assumptions.push('Unmanaged carries the existing positions with zero operator transactions. The same contracted primary and standby accrue in all arms. The issuer exit is an ephemeral measurement; gas units remain unpriced.');
  return baseline;
}
