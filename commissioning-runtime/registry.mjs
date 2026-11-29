import * as net from '../contracts/scripts/network.mjs';
import {describeError} from './artifacts.mjs';

export async function changeProviderApproval(ctx,meta,req){
  if(req.role!=='curator'||!net.OPERATOR_ROLES.includes(req.provider)||typeof req.approved!=='boolean'){
    throw new Error('The curator must specify an exact operator role and boolean shared-registry approval.');
  }
  const account=ctx.roles[req.provider],{c}=net.bind(ctx,meta),registry=c.registry;
  const before=await registry.approved(account);
  const previous=[];
  for(const market of ctx.network.markets)previous.push(await net.marketState(ctx,market));
  if(before!==req.approved)await net.tx(ctx,'Curator changes registry-wide provider approval','curator',
    ()=>registry.connect(ctx.signers.curator).setApproved(account,req.approved));
  if(await registry.approved(account)!==req.approved)throw new Error('Registry approval differs from requested state');
  const impacted=[];
  for(const [i,market] of ctx.network.markets.entries()){
    const was=previous[i],isActive=was.vault.operator.toLowerCase()===account.toLowerCase();
    const isStandby=was.vault.fallback.toLowerCase()===account.toLowerCase();
    if(!isActive&&!isStandby)continue;
    const current=await net.marketState(ctx,market);
    if(current.policy.netOutflow!==was.policy.netOutflow||JSON.stringify(current.vault.positions)!==JSON.stringify(was.vault.positions)){
      throw new Error('Approval change altered a market position or flow ledger');
    }
    let check=null;
    if(isActive&&!req.approved){
      try{
        const local=net.bind(ctx,market).c;
        await local.vault.connect(ctx.signers[req.provider]).setFee.staticCall(was.pool.lpFee);
      }catch(error){check={outcome:'reverted',check:'Same-fee call at current block from the installed provider',reason:describeError(error)};}
      if(!check||current.vault.managementReady)throw new Error('Revoked operator still has active management authority');
    }
    impacted.push({marketId:market.id,poolId:market.poolId,active:isActive,standby:isStandby,
      beforeReady:was.vault.managementReady,afterReady:current.vault.managementReady,
      positionsPreserved:true,netOutflow:current.policy.netOutflow,priorNetOutflow:was.policy.netOutflow,probe:check});
  }
  return {registry:registry.target,provider:req.provider,providerAddress:account,approved:req.approved,
    priorApproval:before,affectedMarkets:impacted,scope:'Shared registry approval covers every market using this registry. Issuers retain custody, each pool policy and agreements stay in force, and operator replacement remains an explicit issuer action.'};
}


export async function approveMarket(ctx,meta,role){
  if(role!=='curator')throw new Error('Only the curator can register the native market policy');
  if(ctx.network.referenceProvidersInitialized!==true && ctx.network.markets.length===1){
    const approved=await net.approve(ctx,meta,{role});
    ctx.network.referenceProvidersInitialized=true;
    return approved;
  }
  const {c}=net.bind(ctx,meta);
  const existing=await c.hook.policies(meta.poolId);
  if(BigInt(existing.vault)!==0n)throw new Error('Market policy already registered');
  const cfg=meta.config,start=(await ctx.provider.getBlock('latest')).timestamp;
  await net.tx(ctx,'Curator registers new policy without changing the shared provider registry',role,
    ()=>c.hook.registerPool(meta.poolKey,c.vault.target,BigInt(cfg.flowBudget),start+cfg.serviceSeconds+7200,cfg.minFee,cfg.maxFee));
  return {approved:true,configHash:net.digest(cfg)};
}
