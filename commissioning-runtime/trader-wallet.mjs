import {getAddress, Transaction, verifyMessage} from './vendor/ethers-6.16.0.mjs';
import {randomUUID} from 'node:crypto';
import {bind,tx,marketState} from '../contracts/scripts/network.mjs';
import {MIN_SQRT,MAX_SQRT} from '../contracts/scripts/evm.mjs';
import {writeJSON} from './artifacts.mjs';
import {capSaleQuote} from './cap-sale.mjs';

const requireValue=(ok,text)=>{if(!ok)throw Error(text);};
const unit=1000000n;
const save=ctx=>writeJSON(ctx.paths.network,ctx.network);
function amount(raw){requireValue(typeof raw==='string'&&/^[1-9][0-9]{0,28}$/.test(raw)&&BigInt(raw)<2n**96n,'Enter a positive raw token amount.');return BigInt(raw);}
async function account(ctx,req){
  const address=getAddress(req.customerWallet);
  requireValue(BigInt(address)!==0n&&!Object.entries(ctx.roles).some(([role,a])=>!role.startsWith('external_')&&a.toLowerCase()===address.toLowerCase()),'Choose an independent customer-owned address.');
  requireValue(await ctx.provider.getCode(address)==='0x','This signer requires an externally owned test wallet.');
  return address;
}
async function balances(ctx,c,address){
  const [asset,quote,gas,assetAllowance,quoteAllowance]=await Promise.all([c.asset.balanceOf(address),c.quote.balanceOf(address),ctx.provider.getBalance(address),c.asset.allowance(address,c.router.target),c.quote.allowance(address,c.router.target)]);
  return {asset:String(asset),quote:String(quote),gas_wei:String(gas),asset_allowance:String(assetAllowance),quote_allowance:String(quoteAllowance)};
}
export async function customerAction(ctx,meta,req){
  const address=await account(ctx,req),{c}=bind(ctx,meta);
  const identity={marketId:meta.id,poolId:meta.poolId,poolKey:meta.poolKey,network:ctx.network.identityHash,chainId:31337,
    customer:address,asset:c.asset.target,quoteToken:c.quote.target,router:c.router.target};
  const faucetMessage=['Open Market Operators | private customer faucet v1','Private chain 31337',identity.network,identity.poolId,address,'Request one grant of 1000 test dUSD and 0.01 test ETH.'].join('\n');
  if(req.action==='customerWalletState'){
    const pending=await ctx.provider.send('eth_getBlockByNumber',['pending',false]), readAt=Math.floor(Date.now()/1000);
    return {...identity,faucetMessage,readAt,chainClock:Math.max(readAt,Number(BigInt(pending.timestamp))),
      balances:await balances(ctx,c,address),funded:Boolean(ctx.network.customerFaucet?.[address.toLowerCase()])};
  }
  if(req.action==='customerFaucet'){
    requireValue(verifyMessage(faucetMessage,req.signature)===address,'Sign the faucet request with its recipient wallet.');
    const granted=ctx.network.customerFaucet??={};
    let grant=granted[address.toLowerCase()];
    if(!grant){
      requireValue(Object.keys(granted).length<32,'The private-network faucet has allocated its 32 wallet grants.');
      const quoteRaw=1000n*unit,gas=10n**16n;
      const funding=await tx(ctx,'Customer faucet mints synthetic test dUSD','curator',()=>c.quote.mint(address,quoteRaw));
      const gasReceipt=await tx(ctx,'Customer faucet transfers private test gas','curator',()=>ctx.signers.curator.sendTransaction({to:address,value:gas}));
      grant={quoteRaw:String(quoteRaw),gasWei:String(gas),quoteHash:funding.transactionHash,gasHash:gasReceipt.transactionHash};
      granted[address.toLowerCase()]=grant;save(ctx);
    }
    return {...identity,grant,balances:await balances(ctx,c,address)};
  }
  const intents=ctx.network.customerIntents??={};
  const now=Math.floor(Date.now()/1000),head=await ctx.provider.getBlock('latest');
  if(req.action==='customerPrepare'){
    requireValue(['quoteIn','quoteOut'].includes(req.direction),'Choose buy or sell.');
    const buy=req.direction==='quoteIn',input=buy?c.quote:c.asset,requested=amount(req.amount);
    requireValue(await input.balanceOf(address)>=requested,'Customer wallet has insufficient input tokens.');
    let capAuthorization;
    if(req.requestedAmount){
      requireValue(!buy&&amount(req.requestedAmount)>requested&&amount(req.minimumOut)>0n,'Supply an exact reduced sale and your minimum proceeds.');
      const observation=await capSaleQuote(ctx,meta,{...req,wallet:address});
      requireValue(observation.status==='quoted',observation.reason);
      capAuthorization=Object.fromEntries(['requested_amount','amount','minimum_out','unfilled_amount','remaining_outflow','block','block_hash']
        .map(key=>[key,observation[key]]));
      if(observation.original_minimum_out)capAuthorization.original_minimum_out=observation.original_minimum_out;
    }
    const available=await input.allowance(address,c.router.target);
    const step=available<requested?'approve':'swap';
    const pending=await ctx.provider.send('eth_getBlockByNumber',['pending',false]);
    const deadline=Math.max(now,head.timestamp,Number(BigInt(pending.timestamp)))+300;
    let target,data,minimum=null,expected=null;
    if(step==='approve'){
      target=input.target;data=input.interface.encodeFunctionData('approve',[c.router.target,requested]);
    }else{
      const z=meta.poolKey[0].toLowerCase()===input.target.toLowerCase();
      const params=[z,-requested,z?MIN_SQRT:MAX_SQRT];
      target=c.router.target;
      const encode=floor=>c.router.interface.encodeFunctionData('swap',[meta.poolKey,params,requested,floor,deadline]);
      const response=await ctx.provider.call({from:address,to:target,data:encode(0n),blockTag:'pending'});
      const [packed]=c.router.interface.decodeFunctionResult('swap',response);
      const d0=BigInt.asIntN(128,packed>>128n),d1=BigInt.asIntN(128,packed);
      expected=z?d1:d0;
      requireValue((z?-d0:-d1)===requested&&expected>0n,'The route cannot fill the entire requested input.');
      minimum=req.minimumOut?amount(req.minimumOut):expected;
      requireValue(minimum<=expected,'The requested minimum exceeds the executable quote.');
      data=encode(minimum);
    }
    const call={from:address,to:target,data,value:0n};
    const [gas,fees,nonce]=await Promise.all([ctx.provider.estimateGas(call),ctx.provider.getFeeData(),ctx.provider.getTransactionCount(address,'pending')]);
    const unsignedTransaction={type:2,chainId:31337,nonce,to:target,data,value:'0',gasLimit:String(gas*12n/10n+20000n),
      maxFeePerGas:String(fees.maxFeePerGas),maxPriorityFeePerGas:String(fees.maxPriorityFeePerGas),accessList:[]};
    const intent={...identity,id:randomUUID(),step,direction:req.direction,amount:String(requested),output:expected?.toString()??null,
      minimum:minimum?.toString()??null,deadline,issuedAt:now,expiresAt:now+300,sourceBlock:head.hash,sourceNumber:head.number,unsignedHash:Transaction.from(unsignedTransaction).unsignedHash,unsignedTransaction};
    if(capAuthorization)intent.cap_authorization=capAuthorization;
    for(const [k,v] of Object.entries(intents))if(v.expiresAt<now)delete intents[k];
    intents[intent.id]=intent;save(ctx);
    return intent;
  }
  requireValue(req.action==='customerSubmit','Unknown customer operation.');
  const intent=intents[req.intentId];
  requireValue(intent&&!intent.settled&&intent.step===req.step&&intent.customer===address&&intent.network===identity.network&&intent.poolId===meta.poolId,'No unsettled preparation for this customer, pool and step.');
  requireValue(now<intent.expiresAt&&head.hash===intent.sourceBlock,'Prepared transaction expired or its source block changed. Prepare a fresh transaction.');
  const signed=Transaction.from(req.rawTransaction);
  requireValue(signed.isSigned()&&signed.from===address&&signed.chainId===31337n&&signed.type===2&&signed.unsignedHash===intent.unsignedHash,'Signature does not match the customer wallet or complete approval/order.');
  requireValue(await ctx.provider.getTransactionCount(address,'pending')===signed.nonce,'Customer nonce changed.');
  const before=await balances(ctx,c,address), beforeFlow=(await c.hook.policies(meta.poolId)).netOutflow.toString();
  await ctx.provider.call({from:address,to:signed.to,data:signed.data,value:0n,blockTag:'pending'});
  const role='customer_'+address.toLowerCase();ctx.roles[role]=address;
  let receipt;
  try{receipt=await tx(ctx,'Customer wallet signs '+intent.step,role,()=>ctx.provider.broadcastTransaction(req.rawTransaction));}
  finally{delete ctx.roles[role];}
  const canonical=await ctx.provider.getTransactionReceipt(signed.hash);
  requireValue(canonical?.from===address&&canonical.status===1&&canonical.blockHash===receipt.blockHash&&canonical.to===signed.to,'Independent signer receipt did not reconcile.');
  const after=await balances(ctx,c,address);
  const inputToken=intent.direction==='quoteIn'?'quote':'asset',outputToken=inputToken==='asset'?'quote':'asset';
  const result={...identity,intent_id:intent.id,receipt,transactionHash:signed.hash,before,after,step:intent.step,direction:intent.direction};
  if(intent.step==='approve'){
    requireValue(after[inputToken+'_allowance']===intent.amount,'Router allowance differs from the approved exact input.');
  }else{
    const debit=BigInt(before[inputToken])-BigInt(after[inputToken]),credit=BigInt(after[outputToken])-BigInt(before[outputToken]);
    requireValue(debit===BigInt(intent.amount)&&credit>=BigInt(intent.minimum),'Wallet movement does not meet the signed order.');
    const state=await marketState(ctx,meta);
    Object.assign(result,{amountIn:String(debit),amountOut:String(credit),exactInput:true,inputToken,outputToken,
      netOutflowBefore:beforeFlow,netOutflowAfter:state.policy.netOutflow});
  }
  intent.settled=signed.hash;save(ctx);
  return result;
}
