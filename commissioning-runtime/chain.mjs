import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {register} from 'node:module';
import {gunzipSync} from 'node:zlib';
import {JsonRpcProvider} from './vendor/ethers-6.16.0.mjs';
import {json,writeJSON} from './artifacts.mjs';
import {openWallets} from './wallet_client.mjs';
register('./loader.mjs',import.meta.url);
const net=await import('../contracts/scripts/network.mjs');
const publicProvider=await import('./provider.mjs');
function invariant(ok,message){if(!ok)throw new Error(message);}
const file=process.argv[2],rpc=process.env.OMO_COMMISSION_RPC,readOnly=process.argv[3]==='--read-only';
let wallet,provider,out,pending,ctx;
const priorFile=path.join(file,'network.json'), pendingFile=path.join(file,'inflight.json');
function durableWrite(filename,bytes){
  const tmp=filename+'.tmp';
  const fd=fs.openSync(tmp,'w',0o600);
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(tmp,filename);
}
function saveReceipt(journal){
  if(journal.receiptFile){
    fs.mkdirSync(path.dirname(journal.receiptFile),{recursive:true,mode:0o700});
    durableWrite(journal.receiptFile,json(journal.commit));
  }
}
async function checkpoint(){
  const dump=Buffer.from((await provider.send('anvil_dumpState',[])).slice(2),'hex');
  const decoded=dump[0]===31&&dump[1]===139?gunzipSync(dump):dump;
  JSON.parse(decoded.toString('utf8'));
  durableWrite(path.join(file,'chain.json'),decoded);
}
async function rollback(journal){
  let block=await provider.getBlock('latest');
  if(await provider.send('evm_revert',[journal.snapshot])===true){
    block=await provider.getBlock('latest');
  }else if(block.hash!==journal.before){
    throw new Error('The original rollback snapshot is unavailable. Restore a matching private-node checkpoint before issuing more actions.');
  }
  invariant(block.hash===journal.before,'Private chain rollback did not restore the original block');
  if(journal.network===null)fs.rmSync(priorFile,{force:true});else writeJSON(priorFile,journal.network);
  fs.rmSync(pendingFile,{force:true});
}
async function recover(journal){
  const block=await provider.getBlock('latest');
  if(journal.commit && block.hash===journal.commit.block.hash){
    await checkpoint();
    saveReceipt(journal);
    fs.rmSync(pendingFile,{force:true});
  }else await rollback(journal);
}
async function migratePort(){
  if(!fs.existsSync(priorFile))return;
  const network=JSON.parse(fs.readFileSync(priorFile,'utf8'));
  for(const [role,expected] of Object.entries(network.namedIssuers||{})){
    invariant(await wallet.namedIssuer(role,false)===expected,'Named issuer wallet differs from the original deployment');
  }
  publicProvider.restorePublicWallets(ctx,network);
  invariant(net.digest(network.roles)===net.digest(ctx.roles),'Test wallet roles differ from original deployment');
  if(network.rpc===rpc)return;
  const block=await provider.getBlock(network.identityBlock);
  invariant(block?.hash===network.identityBlockHash,'The restarted node differs from the original deployment');
  if(readOnly){
    ctx.rpc=network.rpc;
    return;
  }
  const prior=network.rpc;network.rpc=rpc;writeJSON(priorFile,network);
  try{await net.load(ctx);}catch(error){network.rpc=prior;writeJSON(priorFile,network);throw error;}
}
function authority(bool,message){invariant(bool,message);}
async function renewal(meta,req){
  const issuer=meta.config.issuerRole,primary=req.primary,standby=req.standby;
  authority(req.role===issuer,'Only the market issuer can renew');
  invariant(net.OPERATOR_ROLES.includes(primary)&&net.OPERATOR_ROLES.includes(standby)&&primary!==standby,'Choose distinct registered providers');
  const state=await net.marketState(ctx,meta);
  invariant(state.flags.launched && !state.flags.recovered,'A live market is required for renewal');
  invariant(/^\d{1,28}$/.test(req.serviceBudget)&&BigInt(req.serviceBudget)>0n,'Positive renewal budget required');
  const total=BigInt(req.serviceBudget),bps=req.primaryBps??8000,seconds=req.serviceSeconds??req.term_seconds;
  invariant(Number.isInteger(bps)&&bps>=1000&&bps<=9000 && Number.isInteger(seconds)&&seconds>=600&&seconds<=31536000,'Invalid renewal split or duration');
  const primaryTotal=total*BigInt(bps)/10000n,standbyTotal=total-primaryTotal;
  invariant(primaryTotal>0n&&standbyTotal>0n,'Both reserved agreements require a positive amount');
  const {c}=net.bind(ctx,meta),owner=ctx.signers[issuer],escrow=c.escrow.connect(owner);
  const fresh=(await provider.getBlock('pending')).timestamp+3600,end=fresh+seconds;
  const liquid=await c.quote.balanceOf(c.escrow.target)-await c.escrow.reserved();
  const additional=total>liquid?total-liquid:0n;
  if(additional){
    const balance=await c.quote.balanceOf(ctx.roles[issuer]);
    if(balance<additional)await net.tx(ctx,'Mint disclosed synthetic renewal funding','curator',()=>c.quote.mint(ctx.roles[issuer],additional-balance));
    await net.tx(ctx,'Issuer approves renewal funding',issuer,()=>c.quote.connect(owner).approve(c.escrow.target,additional));
    await net.tx(ctx,'Issuer deposits renewal funding',issuer,()=>escrow.fund(additional));
  }
  const first=await c.escrow.nextAgreementId(),second=first+1n;
  await net.tx(ctx,'Reserve new primary term',issuer,()=>escrow.createAgreement(meta.poolId,ctx.roles[primary],primaryTotal,fresh,end));
  await net.tx(ctx,'Reserve new standby term',issuer,()=>escrow.createAgreement(meta.poolId,ctx.roles[standby],standbyTotal,fresh,end));
  if(state.policy.validUntil<end)await net.tx(ctx,'Extend policy coverage through renewal',issuer,()=>c.hook.connect(owner).extendExpiry(meta.poolId,end+1));
  await net.tx(ctx,'End prior accrual and bind new agreement',issuer,()=>c.vault.connect(owner).configureService(c.escrow.target,first));
  await net.tx(ctx,'Propose renewed operator',issuer,()=>c.vault.connect(owner).proposeOperator(ctx.roles[primary]));
  await net.tx(ctx,'Propose renewed standby',issuer,()=>c.vault.connect(owner).proposeFallback(ctx.roles[standby],second));
  meta.commission={primary,standby,primaryBps:bps,start:fresh,end,primaryAgreementId:String(first),standbyAgreementId:String(second)};
  writeJSON(priorFile,ctx.network);
  const after=await net.marketState(ctx,meta);
  invariant(after.policy.netOutflow===state.policy.netOutflow,'Renewal reset the flow ledger');
  invariant(after.service.agreements.slice(0,state.service.agreements.length).every((a,i)=>BigInt(a.earned)>=BigInt(state.service.agreements[i].earned)&&a.paid===state.service.agreements[i].paid),'Previous compensation lost');
  return {...meta.commission,additionalFunding:String(additional),primaryTotal:String(primaryTotal),standbyTotal:String(standbyTotal),netOutflowPreserved:true,priorClaimsPreserved:true,acceptanceRequired:true};
}
async function action(req){
  if(req.action==='capSaleQuote'){
    await net.load(ctx);
    const meta=net.marketMeta(ctx,req.marketId);
    const {capSaleQuote}=await import('./cap-sale.mjs');
    return {marketId:meta.id,market:null,result:await capSaleQuote(ctx,meta,req)};
  }
  if(req.action==='serviceCheck'){
    await net.load(ctx);
    const meta=net.marketMeta(ctx,req.marketId);
    const {serviceCheck,serviceWindow}=await import('./service_check.mjs');
    const observe=req.window ? serviceWindow : serviceCheck;
    return {marketId:meta.id,market:null,result:await observe(ctx,meta,net.bind(ctx,meta).c,req)};
  }
  if(req.action==='registerIssuer'){
    const address=await wallet.namedIssuer(req.issuerRole,true);
    return {result:{role:req.issuerRole,address,scope:'Detached local test signer'},marketId:null,market:null};
  }
  if(['customerWalletState','customerFaucet','customerPrepare','customerSubmit'].includes(req.action)){
    await net.load(ctx);
    const meta=net.marketMeta(ctx,req.marketId);
    const result=await (await import('./trader-wallet.mjs')).customerAction(ctx,meta,req);
    return {result,marketId:meta.id,market:req.action==='customerSubmit'?await net.marketState(ctx,meta):null};
  }
  if(req.primaryWallet && ['createCommission','renew'].includes(req.action))await publicProvider.validatePublicWallet(ctx,req.primaryWallet);
  if(req.role?.startsWith('external_') && ['accept','claim','operate','execute'].includes(req.action))throw new Error('The provider wallet must prepare and sign its own transaction.');
  if(req.action==='createCommission'){
    await net.bootstrap(ctx);
    const named=await import('./named_issuer.mjs');
    const created=named.validIssuer(req.config?.issuerRole)?await named.createForNamedIssuer(ctx,wallet,req.config,req.issuerAddress):await net.createMarket(ctx,req);
    const marketId=created.marketId,meta=net.marketMeta(ctx,marketId);
    await net.fund(ctx,meta,{role:meta.config.issuerRole});
    const {approveMarket}=await import('./registry.mjs');
    await approveMarket(ctx,meta,'curator');
    if(req.primaryWallet)req.primary=await publicProvider.selectPublicWallet(ctx,meta,req.primaryWallet);
    const {c}=net.bind(ctx,meta);
    for(const role of [req.primary||'operator',req.standby||'fallback']){
      invariant(net.OPERATOR_ROLES.includes(role)&&await c.registry.approved(ctx.roles[role]),'A selected provider lacks active shared-registry approval');
    }
    const commission=await net.commission(ctx,meta,{...req,role:meta.config.issuerRole});
    return {marketId,market:await net.marketState(ctx,meta),result:{marketId,...commission}};
  }
  if(!['renew','operate','closeCommission','startCoverage','compareOffers','providerApproval','approve','providerPrepare','providerSubmit'].includes(req.action)){
    if(req.action==='swap' && req.expectFailure===true)req.allowRevert=true;
    const normal=await net.dispatch(ctx,req);
    if(req.action==='swap' && req.requireExactDebit){
      invariant(normal.result.amountIn===req.amount && BigInt(normal.result.amountOut)>=BigInt(req.minOutput),
        'The settlement did not meet the authorized input and minimum proceeds.');
    }
    return {result:normal.result,market:normal.market,marketId:normal.market?.id||normal.result?.marketId||null};
  }
  await net.load(ctx);
  const meta=net.marketMeta(ctx,req.marketId);
  let result;
  if(req.action==='approve'){
    result=await (await import('./registry.mjs')).approveMarket(ctx,meta,req.role);
    writeJSON(priorFile,ctx.network);
  }
  if(req.action==='providerApproval')result=await (await import('./registry.mjs')).changeProviderApproval(ctx,meta,req);
  if(req.action==='compareOffers')result=await (await import('./comparison.mjs')).compareOffers(ctx,meta,req);
  if(req.action==='providerPrepare')result=await publicProvider.prepareProvider(ctx,meta,req);
  if(req.action==='providerSubmit')result=await publicProvider.submitProvider(ctx,meta,req);
  if(req.action==='renew'){
    if(req.primaryWallet)req.primary=await publicProvider.selectPublicWallet(ctx,meta,req.primaryWallet);
    result=await renewal(meta,req);
  }
  if(req.action==='startCoverage'){
    const state=await net.marketState(ctx,meta);
    invariant(req.role===meta.config.issuerRole && meta.commission && state.flags.primaryAccepted && state.flags.standbyAccepted,'Issuer and both accepted terms required');
    if(state.blockTimestamp<meta.commission.start){
      await provider.send('evm_setNextBlockTimestamp',[meta.commission.start]);await provider.send('evm_mine',[]);
    }
    result={start:meta.commission.start,scope:'Private-chain clock advanced to accepted service coverage'};
  }
  if(req.action==='operate'){
    const state=await net.marketState(ctx,meta);
    invariant(ctx.roles[req.role]?.toLowerCase()===state.vault.operator.toLowerCase(),'Only the active provider may operate');
    let {proposal}=await net.plan(ctx,meta,req);
    if(req.maxDeployBps!==undefined){
      invariant(Number.isInteger(req.maxDeployBps)&&req.maxDeployBps>=0&&req.maxDeployBps<=9900,'Invalid deployment cap');
      if(proposal.parameters.deployBps>req.maxDeployBps)({proposal}=await net.plan(ctx,meta,{...req,parameters:{...proposal.parameters,deployBps:req.maxDeployBps}}));
    }
    const signer=ctx.signers[req.role];
    const typedAuthorization=await (await import('./typed_plan.mjs')).typedPlan(proposal,signer);
    const signature=await signer.signMessage(proposal.signingMessage);
    if(proposal.decision==='hold'){
      invariant(state.vault.managementReady,'Operator authority is not active');
      result={decision:'hold',proposal,signature,typedAuthorization};
    }else{
      const execution=await net.execute(ctx,meta,{proposal,signature});
      result={...execution,decision:proposal.decision,proposal,signature,typedAuthorization};
    }
  }
  if(req.action==='closeCommission'){
    const issuer=meta.config.issuerRole;
    authority(req.role===issuer,'Only the market issuer can close');
    const before=await net.marketState(ctx,meta);
    if(!before.policy.paused)await net.control(ctx,meta,{action:'pause',role:issuer});
    await net.control(ctx,meta,{action:'endService',role:issuer});
    await net.control(ctx,meta,{action:'recover',role:issuer,minReceive0:req.minReceive0||'0',minReceive1:req.minReceive1||'0'});
    const closed=await net.marketState(ctx,meta),withdrawals={};
    for(const token of ['asset','quote']){
      const amount=closed.balances.vault[token];withdrawals[token]=amount;
      if(BigInt(amount)>0n)await net.control(ctx,meta,{action:'withdraw',role:issuer,token,amount});
    }
    const refund=BigInt(closed.balances.escrow.quote)-BigInt(closed.service.reserved);
    if(refund>0n)await net.control(ctx,meta,{action:'refund',role:issuer,amount:String(refund)});
    result={withdrawals,refund:String(refund),preservedClaimLiability:closed.service.reserved,netOutflow:closed.policy.netOutflow};
  }
  return {result,marketId:meta.id,market:await net.marketState(ctx,meta)};
}
async function main(){
  let input='';for await(const part of process.stdin)input+=part;
  const req=JSON.parse(input),url=new URL(rpc);
  invariant(!readOnly||['state','quote','serviceCheck','capSaleQuote'].includes(req.action),'This action requires exclusive chain access');
  invariant(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)&&!url.password&&!url.username,'Commissioning requires loopback HTTP');
  provider=new JsonRpcProvider(rpc,31337,{cacheTimeout:-1,staticNetwork:true,pollingInterval:40});
  const [id,client]=await Promise.all([provider.send('eth_chainId',[]),provider.send('web3_clientVersion',[])]);
  invariant(BigInt(id)===31337n&&client.toLowerCase().includes('anvil'),'Private Anvil chain 31337 required');
  fs.mkdirSync(file,{recursive:true,mode:0o700});
  if(fs.existsSync(pendingFile)){
    if(readOnly){const error=new Error('Reconcile the outstanding private-chain checkpoint first');error.uncertain=true;throw error;}
    const interrupted=JSON.parse(fs.readFileSync(pendingFile,'utf8'));
    try{await recover(interrupted);}catch(error){error.uncertain=true;throw error;}
  }
  const requestID=req.requestId;
  const fingerprint=net.digest(req),receiptFile=requestID?path.join(file,'ops',createHash('sha256').update(String(requestID)).digest('hex')+'.json'):null;
  if(receiptFile && fs.existsSync(receiptFile)){
    const saved=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
    invariant(saved.fingerprint===fingerprint,'Request identifier was already used for other terms');
    const block=await provider.getBlock(saved.block.number);
    if(block?.hash!==saved.block.hash){const e=new Error('The committed operation is absent from the current private-chain branch');e.uncertain=true;throw e;}
    return saved.response;
  }
  if(req.issuerConsentExpires!==undefined){
    invariant(Number.isSafeInteger(req.issuerConsentExpires) && Date.now()<req.issuerConsentExpires*1000,'The issuer consent expired. Collect fresh authorization for a new command.');
  }
  invariant(!fs.existsSync(priorFile)||fs.existsSync(path.join(file,'test-wallets.json')),'Restore this commissioning workspace’s original private test wallets');
  wallet=await openWallets(file,provider);
  const unlocked=new Set((await provider.send('eth_accounts',[])).map(a=>a.toLowerCase()));
  invariant(!Object.values(wallet.roles).some(a=>unlocked.has(a.toLowerCase())),'Detached signer collides with an unlocked node account');
  ctx={provider,rpc,roles:wallet.roles,signers:wallet.signers,clientVersion:client,receipts:[],paths:{dir:file,network:priorFile}};
  await migratePort();
  const before=await provider.getBlock('latest');
  const journal={receiptFile,before:before.hash};
  if(!readOnly){
    journal.snapshot=await provider.send('evm_snapshot',[]);
    journal.network=fs.existsSync(priorFile)?JSON.parse(fs.readFileSync(priorFile,'utf8')):null;
    durableWrite(pendingFile,json(journal));pending=journal;
  }
  if(!readOnly&&!journal.network && ['bootstrap','createCommission'].includes(req.action)){
    for(const address of Object.values(ctx.roles)){
      if(await provider.getBalance(address)===0n)await provider.send('anvil_setBalance',[address,'0x21e19e0c9bab2400000']);
    }
  }
  const value=await action(req);
  const response={ok:true,outcome:'committed',action:req.action,...value,receipts:ctx.receipts,
    signing:{software:'ethers 6.16.0 Wallet for desk roles',mode:'Desk roles use a detached signer process. Enrolled provider wallets sign EIP-1559 transactions outside the desk.',chainId:31337,roles:ctx.roles,externalProviders:ctx.network?.externalProviders||{},nodeAccountOverlap:false}};
  const block=await provider.getBlock('latest');
  journal.commit={fingerprint,block:{hash:block.hash,number:block.number},response};
  if(readOnly){
    invariant(block.hash===journal.before&&ctx.receipts.length===0,'A read-only action must observe one stable block');
    saveReceipt(journal);
    return response;
  }
  durableWrite(pendingFile,json(journal));
  if(block.hash!==journal.before || !fs.existsSync(path.join(file,'chain.json')))await checkpoint();
  saveReceipt(journal);
  fs.rmSync(pendingFile,{force:true});pending=null;
  return response;
}
try{out=await main();}catch(error){
  let outcome=error.uncertain?'uncertain':'rolled_back',message=error.shortMessage||error.message;
  if(pending?.commit){outcome='uncertain';}
  else if(pending){try{await rollback(pending);}catch(failure){outcome='uncertain';message+='; '+failure.message;}}
  out={ok:false,outcome,error:{code:error.code||'COMMISSION_CHAIN',message},receipts:(ctx?.receipts||[]).map(r=>({...r,canonical:outcome==='rolled_back'?false:null}))};
}finally{wallet?.close();provider?.destroy();}
process.stdout.write(json(out)+'\n');
