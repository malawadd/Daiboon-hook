// Only public wallet addresses and prepared transaction bodies enter this process.
import {getAddress, Transaction, VoidSigner} from './vendor/ethers-6.16.0.mjs';
import {randomUUID} from 'node:crypto';
import * as net from '../contracts/scripts/network.mjs';
import {writeJSON} from './artifacts.mjs';

function requireThat(condition,message){if(!condition)throw new Error(message);}
function externalRole(address){return 'external_'+getAddress(address).toLowerCase();}
function distinctAddress(ctx,address){
  const role=externalRole(address),account=getAddress(address);
  requireThat(BigInt(account)!==0n && !Object.entries(ctx.roles).some(([key,a])=>key!==role&&a.toLowerCase()===account.toLowerCase()),'Choose a provider-owned wallet distinct from a desk role.');
  return account;
}
function addPublicWallet(ctx,address){
  const account=distinctAddress(ctx,address),role=externalRole(account);
  ctx.roles[role]=account;
  ctx.signers[role]=new VoidSigner(account,ctx.provider);
  if(!net.OPERATOR_ROLES.includes(role))net.OPERATOR_ROLES.push(role);
  return role;
}
export function restorePublicWallets(ctx,network){
  for(const [role,address] of Object.entries(network.externalProviders||{})){
    requireThat(role===externalRole(address),'Stored external provider identity differs from its wallet');
    addPublicWallet(ctx,address);
  }
}
export async function validatePublicWallet(ctx,address){
  const account=distinctAddress(ctx,address);
  requireThat(await ctx.provider.getCode(account)==='0x','This signer path requires a provider-owned externally owned wallet.');
  requireThat(!(await ctx.provider.send('eth_accounts',[])).some(a=>a.toLowerCase()===account.toLowerCase()),'Provider wallet must be separate from node accounts.');
}
export async function selectPublicWallet(ctx,meta,address){
  const account=getAddress(address),role=externalRole(account),{c}=net.bind(ctx,meta);
  const known=ctx.network.externalProviders?.[role];
  if(known){
    requireThat(await c.registry.approved(account),'Selected provider has lost shared-registry approval.');
    return role;
  }
  addPublicWallet(ctx,account);
  ctx.network.roles={...ctx.roles};
  (ctx.network.externalProviders??={})[role]=account;
  await net.tx(ctx,'Curator approves selected independent provider wallet','curator',()=>c.registry.setApproved(account,true));
  const gasSeed=10n**17n;
  if(await ctx.provider.getBalance(account)<gasSeed){
    await net.tx(ctx,'Fund disposable private-chain transaction gas for selected provider','curator',()=>ctx.signers.curator.sendTransaction({to:account,value:gasSeed}));
  }
  writeJSON(ctx.paths.network,ctx.network);
  return role;
}
function scopedAccount(ctx,req){
  const address=getAddress(req.providerWallet),role=externalRole(address);
  requireThat(ctx.network.externalProviders?.[role]===address,'Provider wallet is not enrolled on this private chain.');
  return {address,role};
}
async function makeCall(ctx,meta,req,state,address,role){
  const {c}=net.bind(ctx,meta);
  const offered=meta.commission,step=req.step;
  requireThat(offered,'Market has no commissioned agreements.');
  const agreementId=step==='claim'?String(req.agreementId??offered.primaryAgreementId):offered.primaryAgreementId;
  const agreement=state.service.agreements.find(a=>a.id===agreementId);
  requireThat(agreement&&getAddress(agreement.provider)===address,'This funded agreement belongs to a different provider.');
  if(step==='claim'){
    requireThat(BigInt(agreement.claimable)>0n,'This provider agreement has no earned balance to claim.');
    return {agreementId,to:c.escrow.target,data:c.escrow.interface.encodeFunctionData('claim',[agreementId])};
  }
  requireThat(role===offered.primary,'The wallet is not the selected primary provider for this term.');
  if(step==='accept_agreement'){
    requireThat(!agreement.accepted&&!agreement.cancelled,'This service agreement is no longer open for acceptance.');
    return {agreementId,to:c.escrow.target,data:c.escrow.interface.encodeFunctionData('acceptAgreement',[agreementId])};
  }
  if(step==='accept_mandate'){
    requireThat(agreement.accepted&&!agreement.cancelled&&getAddress(state.vault.proposedOperator)===address,'Accept the funded agreement and confirm the current proposed mandate.');
    return {agreementId,to:c.vault.target,data:c.vault.interface.encodeFunctionData('acceptOperator')};
  }
  requireThat(step==='operate','Unsupported provider transaction step.');
  requireThat(getAddress(state.vault.operator)===address&&state.vault.managementReady&&!state.policy.paused,'The provider lacks active management authority.');
  const params=req.parameters;
  requireThat(params&&['lower','upper','fee','deployBps'].every(k=>Number.isSafeInteger(params[k])),'Supply integer lower, upper, fee and deployBps values.');
  requireThat(Number.isSafeInteger(req.maxDeployBps)&&params.deployBps<=req.maxDeployBps,'Requested deployment exceeds the selected offer cap.');
  const {proposal}=await net.plan(ctx,meta,{role,strategy:'provider-authored',parameters:params,rationale:req.rationale});
  requireThat(proposal.decision!=='hold','The proposed setting already holds. No management transaction is needed.');
  return {agreementId,to:c.vault.target,data:proposal.calldata,proposal};
}
export async function prepareProvider(ctx,meta,req){
  const {address,role}=scopedAccount(ctx,req),state=await net.marketState(ctx,meta);
  const call=await makeCall(ctx,meta,req,state,address,role);
  const input={from:address,to:call.to,data:call.data,value:0n};
  const [returnData,gas,fees,nonce]=await Promise.all([
    ctx.provider.call(input),ctx.provider.estimateGas(input),ctx.provider.getFeeData(),ctx.provider.getTransactionCount(address,'pending')]);
  const unsignedTransaction={type:2,chainId:31337,nonce,to:call.to,data:call.data,value:'0',
    gasLimit:String(gas*12n/10n+50000n),maxFeePerGas:String(fees.maxFeePerGas),maxPriorityFeePerGas:String(fees.maxPriorityFeePerGas),accessList:[]};
  const unsignedHash=Transaction.from(unsignedTransaction).unsignedHash,intentId=randomUUID();
  const now=Math.floor(Date.now()/1000),expiresAt=now+600;
  const row={intentId,step:req.step,marketId:meta.id,poolId:meta.poolId,agreementId:call.agreementId,providerWallet:address,role,
    chainId:31337,networkIdentity:ctx.network.identityHash,termsHash:state.vault.termsHash,operatorEpoch:state.vault.epoch,
    planNonce:state.vault.planNonce,sourceBlock:{number:state.blockNumber,hash:state.blockHash},expiresAt,
    unsignedTransaction,unsignedHash,rehearsal:{method:'eth_call and eth_estimateGas from the provider wallet',executable:true,
      returnData,gasEstimate:gas.toString(),blockHash:state.blockHash,canonicalTransactions:0},proposal:call.proposal||null};
  const intents=ctx.network.providerIntents??={};
  for(const [key,value] of Object.entries(intents))if(value.expiresAt<now)delete intents[key];
  intents[intentId]=row;
  writeJSON(ctx.paths.network,ctx.network);
  return row;
}

export async function submitProvider(ctx,meta,req){
  const {address,role}=scopedAccount(ctx,req);
  const item=ctx.network.providerIntents?.[req.intentId];
  requireThat(item&&item.marketId===meta.id&&item.providerWallet===address,'No prepared transaction for this provider and market.');
  requireThat(!item.settled,'This provider transaction already settled.');
  requireThat(Math.floor(Date.now()/1000)<item.expiresAt,'The prepared provider transaction expired.');
  requireThat(typeof req.rawTransaction==='string'&&/^0x(?:[a-f0-9]{2}){1,32000}$/i.test(req.rawTransaction),'Provide the signed serialized EIP-1559 transaction.');
  const tx=Transaction.from(req.rawTransaction);
  requireThat(tx.isSigned()&&tx.type===2&&tx.chainId===31337n&&tx.from===address&&tx.unsignedHash===item.unsignedHash,'Signed transaction must match the provider, chain and entire prepared transaction.');
  const state=await net.marketState(ctx,meta);
  requireThat(state.blockHash===item.sourceBlock.hash,'The source block changed. Rehearse and sign a fresh transaction.');
  requireThat((await ctx.provider.getTransactionCount(address,'pending'))===tx.nonce,'Provider wallet nonce changed.');
  await ctx.provider.call({from:address,to:tx.to,data:tx.data,value:0n});
  const snap=await ctx.provider.send('evm_snapshot',[]),offset=ctx.receipts.length;
  let preview,after,restoredState;
  try{
    preview=await net.tx(ctx,'Rehearse signed provider '+item.step,role,()=>ctx.provider.broadcastTransaction(req.rawTransaction),{ephemeral:true});
    after=await net.marketState(ctx,meta);
  }finally{
    ctx.receipts.splice(offset);
    requireThat(await ctx.provider.send('evm_revert',[snap]),'Could not restore the signed rehearsal snapshot.');
    const restored=await net.marketState(ctx,meta);
    restoredState={beforeHash:state.stateHash,afterHash:restored.stateHash,beforeBlockHash:state.blockHash,afterBlockHash:restored.blockHash,
      verified:state.stateHash===restored.stateHash&&state.blockHash===restored.blockHash&&(await ctx.provider.getTransactionCount(address,'pending'))===tx.nonce};
    requireThat(restoredState.verified,'Signed rehearsal changed the live market or sender nonce.');
  }
  const receipt=await net.tx(ctx,'Settle externally signed '+item.step,role,()=>ctx.provider.broadcastTransaction(req.rawTransaction));
  const settled=await ctx.provider.getTransaction(receipt.transactionHash);
  requireThat(settled?.from===address&&settled.hash===tx.hash,'Settled provider identity differs from its signed envelope.');
  item.settled=receipt.transactionHash;
  writeJSON(ctx.paths.network,ctx.network);
  return {intentId:item.intentId,step:item.step,providerWallet:address,role,marketId:meta.id,agreementId:item.agreementId,
    transactionHash:tx.hash,unsignedHash:item.unsignedHash,receipt,proposal:item.proposal,executionSigner:settled.from,
    rehearsal:{method:'exact signed raw transaction mined on reverted snapshot',ephemeralReceipt:preview,restoredState,
      expected:{operator:after.vault.operator,epoch:after.vault.epoch,planNonce:after.vault.planNonce,positions:after.vault.positions,fee:after.pool.lpFee}}};
}
