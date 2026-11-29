import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { JsonRpcProvider, Contract, ContractFactory, AbiCoder, getCreate2Address, keccak256, zeroPadValue, toBeHex, MaxUint256, Interface } from 'ethers';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const RPC = process.env.OMO_DEMO_RPC || 'http://127.0.0.1:18545';
export const U = 1_000_000n;
export const LIQUIDITY = 300_000n * U;
export const MIN_SQRT = 4295128740n;
export const MAX_SQRT = 1461446703485210103287273052203988822378723970341n;
export const ROLES = ['curator', 'issuer', 'operator', 'fallback', 'trader'];
export const json = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v, 2);
export function writeJSON(filename, value) {
  fs.mkdirSync(path.dirname(filename), {recursive: true});
  fs.writeFileSync(filename + '.tmp', json(value) + '\n');
  fs.renameSync(filename + '.tmp', filename);
}
export function artifact(name) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'out', `${name}.sol`, `${name}.json`), 'utf8'));
}
export function sourceHashes() {
  const result = {};
  function walk(dir) { for (const e of fs.readdirSync(dir, {withFileTypes:true})) { const p=path.join(dir,e.name); if(e.isDirectory()) walk(p); else if(e.name.endsWith('.sol')) result[path.relative(ROOT,p)] = createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } }
  walk(path.join(ROOT,'src'));
  result['package-lock.json'] = createHash('sha256').update(fs.readFileSync(path.join(ROOT,'package-lock.json'))).digest('hex');
  return result;
}
export async function connect(rpc=RPC) {
  const url = new URL(rpc);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.protocol !== 'http:') throw new Error('Only a local HTTP Anvil node is supported. Never use funded public-network accounts.');
  const provider = new JsonRpcProvider(rpc, undefined, {cacheTimeout:-1});
  const network = await provider.getNetwork();
  const version = await provider.send('web3_clientVersion', []);
  if (network.chainId !== 31337n || !String(version).toLowerCase().includes('anvil')) { provider.destroy(); throw new Error('This demonstration requires Anvil with chain ID 31337.'); }
  const signers = {};
  const addresses = {};
  for (let i=0;i<ROLES.length;i++) { signers[ROLES[i]]=await provider.getSigner(i); addresses[ROLES[i]]=await signers[ROLES[i]].getAddress(); }
  return {provider, signers, addresses, rpc, clientVersion:version};
}
export function describeError(error) {
  let data = error?.data || error?.info?.error?.data;
  if (data && typeof data === 'object') data=data.data || data.result;
  const wrapped = new Interface(['error WrappedError(address target, bytes4 selector, bytes reason, bytes details)']);
  const interfaces = ['MandateHook','IssuerVault','ServiceEscrow','DemoSwapRouter'].map(n=>new Interface(artifact(n).abi));
  let description = error?.shortMessage || error?.message || String(error);
  for (let i=0; i<4 && typeof data==='string' && data.startsWith('0x'); i++) {
    let found;
    try { found=wrapped.parseError(data); } catch {}
    if (found) { data=found.args.reason; continue; }
    for (const iface of interfaces) { try { const parsed=iface.parseError(data); if(parsed) return `${parsed.name}(${Array.from(parsed.args).map(String).join(', ')})`; } catch {} }
    break;
  }
  return description.slice(0,1200);
}
export async function transact(ctx, label, role, operation, expectFailure=false) {
  let receipt;
  let errorMessage;
  try {
    const tx=await operation();
    try { receipt=await tx.wait(); } catch(error) { receipt=error.receipt || await ctx.provider.getTransactionReceipt(tx.hash); errorMessage=describeError(error); }
  } catch(error) { throw new Error(`No mined transaction for ${label}: ${describeError(error)}`); }
  if (!receipt) throw new Error(`Missing receipt for ${label}`);
  const row={label,role,transactionHash:receipt.hash,blockNumber:receipt.blockNumber,status:receipt.status,gasUsed:receipt.gasUsed.toString(),expectedFailure:expectFailure};
  if(errorMessage) row.error=errorMessage;
  ctx.receipts?.push(row);
  if(expectFailure && receipt.status!==0) throw new Error(`${label} unexpectedly succeeded`);
  if(!expectFailure && receipt.status!==1) throw new Error(`${label} unexpectedly reverted`);
  return row;
}
export function bind(ctx, deployment) {
  ctx.deployment=deployment;
  ctx.contracts={};
  for (const [name, item] of Object.entries(deployment.contracts)) ctx.contracts[name]=new Contract(item.address,artifact(item.artifact).abi,ctx.signers.curator);
  return ctx;
}
export async function deploy(ctx) {
  ctx.receipts=[];
  const contracts={};
  async function create(name, artifactName, args) {
    const a=artifact(artifactName);
    const c=await new ContractFactory(a.abi,a.bytecode.object,ctx.signers.curator).deploy(...args);
    const r=await c.deploymentTransaction().wait();
    ctx.receipts.push({label:`Deploy ${name}`,role:'curator',transactionHash:r.hash,blockNumber:r.blockNumber,status:r.status,gasUsed:r.gasUsed.toString(),expectedFailure:false});
    contracts[name]={artifact:artifactName,address:await c.getAddress()};
    return c;
  }
  const manager=await create('manager','PoolManager',[ctx.addresses.curator]);
  const registry=await create('registry','OperatorRegistry',[ctx.addresses.curator]);
  const quote=await create('quote','DemoERC20',['Demo USDC','dUSDC',6]);
  const asset=await create('asset','DemoERC20',['Demo Issuer Asset','dASSET',6]);
  const factory=await create('factory','HookFactory',[]);
  const hookArtifact=artifact('MandateHook');
  const hookCode=(await new ContractFactory(hookArtifact.abi,hookArtifact.bytecode.object,ctx.signers.curator).getDeployTransaction(await manager.getAddress(),ctx.addresses.curator,await quote.getAddress())).data;
  const initHash=keccak256(hookCode);
  let salt,hookAddress;
  for(let i=0n;i<2_000_000n;i++) {
    salt=zeroPadValue(toBeHex(i),32);
    hookAddress=getCreate2Address(await factory.getAddress(),salt,initHash);
    if((BigInt(hookAddress)&0x3fffn)===0x2ac0n) break;
    if(i===1_999_999n) throw new Error('Hook salt search exhausted');
  }
  await transact(ctx,'Deploy permission-mined hook','curator',()=>factory.deploy(salt,hookCode,{gasLimit:5_000_000}));
  contracts.hook={artifact:'MandateHook',address:hookAddress};
  const hook=new Contract(hookAddress,hookArtifact.abi,ctx.signers.curator);
  const tokenAddresses=[await asset.getAddress(),await quote.getAddress()].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);
  const key=[...tokenAddresses,0x800000,60,hookAddress];
  const poolId=keccak256(AbiCoder.defaultAbiCoder().encode(['tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)'],[key]));
  const vault=await create('vault','IssuerVault',[await manager.getAddress(),ctx.addresses.issuer,await registry.getAddress(),key,-12000,12000,1_000_000n*U,100_000n*U,100_000n*U]);
  const escrow=await create('escrow','ServiceEscrow',[ctx.addresses.issuer,await quote.getAddress()]);
  await create('router','DemoSwapRouter',[await manager.getAddress()]);
  await create('lens','MarketLens',[await manager.getAddress()]);
  const now=(await ctx.provider.getBlock('latest')).timestamp;
  const deployment={schemaVersion:1,mode:'real-evm-local',chainId:31337,rpc:ctx.rpc,clientVersion:ctx.clientVersion,createdAt:new Date().toISOString(),contracts,roles:ctx.addresses,poolKey:key,poolId,quoteDecimals:6,assetDecimals:6,initialPosition:{lower:-6000,upper:6000,liquidity:LIQUIDITY.toString()},sourceHashes:sourceHashes(),dependencies:{uniswapV4Core:'1.0.2',solc:'0.8.26',foundry:'1.7.1'},create2:{salt,initCodeHash:initHash,flags:'0x2ac0'},serviceAgreementId:'0'};
  bind(ctx,deployment);
  await transact(ctx,'Approve primary operator','curator',()=>registry.setApproved(ctx.addresses.operator,true));
  await transact(ctx,'Approve fallback operator','curator',()=>registry.setApproved(ctx.addresses.fallback,true));
  await transact(ctx,'Register funded-market policy','curator',()=>hook.registerPool(key,contracts.vault.address,20_000n*U,now+30*86400,500,20000));
  for(const [role, token, amount] of [['issuer',asset,100_000n*U],['issuer',quote,103_000n*U],['trader',asset,1_000_000n*U],['trader',quote,1_000_000n*U]]) {
    await transact(ctx,`Mint ${await token.symbol()} to ${role} (test asset)`,'curator',()=>token.mint(ctx.addresses[role],amount));
  }
  for(const token of [asset,quote]) {
    await transact(ctx,`Approve vault for ${await token.symbol()}`,'issuer',()=>token.connect(ctx.signers.issuer).approve(contracts.vault.address,MaxUint256));
    await transact(ctx,`Fund vault with ${await token.symbol()}`,'issuer',()=>vault.connect(ctx.signers.issuer).fund(token.target,100_000n*U));
    await transact(ctx,`Approve router for ${await token.symbol()}`,'trader',()=>token.connect(ctx.signers.trader).approve(contracts.router.address,MaxUint256));
  }
  await transact(ctx,'Approve service escrow','issuer',()=>quote.connect(ctx.signers.issuer).approve(contracts.escrow.address,3000n*U));
  await transact(ctx,'Fund separate service budget','issuer',()=>escrow.connect(ctx.signers.issuer).fund(3000n*U));
  await transact(ctx,'Authorize vault to end outgoing service agreements','issuer',()=>escrow.connect(ctx.signers.issuer).setController(contracts.vault.address));
  const serviceStart=(await ctx.provider.getBlock('latest')).timestamp+60;
  deployment.serviceStart=serviceStart;
  deployment.serviceEnd=serviceStart+3600;
  deployment.standbyAgreementId='1';
  await transact(ctx,'Create primary operating retainer','issuer',()=>escrow.connect(ctx.signers.issuer).createAgreement(poolId,ctx.addresses.operator,2400n*U,serviceStart,serviceStart+3600));
  await transact(ctx,'Create separate fallback availability retainer','issuer',()=>escrow.connect(ctx.signers.issuer).createAgreement(poolId,ctx.addresses.fallback,600n*U,serviceStart,serviceStart+3600));
  await transact(ctx,'Primary accepts service terms','operator',()=>escrow.connect(ctx.signers.operator).acceptAgreement(0));
  await transact(ctx,'Fallback accepts standby service terms','fallback',()=>escrow.connect(ctx.signers.fallback).acceptAgreement(1));
  await transact(ctx,'Link exact funded service agreement to vault','issuer',()=>vault.connect(ctx.signers.issuer).configureService(contracts.escrow.address,0));
  await transact(ctx,'Propose primary operator','issuer',()=>vault.connect(ctx.signers.issuer).proposeOperator(ctx.addresses.operator));
  await transact(ctx,'Accept exact primary terms','operator',()=>vault.connect(ctx.signers.operator).acceptOperator());
  await transact(ctx,'Propose fallback operator','issuer',()=>vault.connect(ctx.signers.issuer).proposeFallback(ctx.addresses.fallback,1));
  await transact(ctx,'Accept exact fallback terms','fallback',()=>vault.connect(ctx.signers.fallback).acceptFallback());
  await ctx.provider.send('evm_setNextBlockTimestamp',[serviceStart]);
  await ctx.provider.send('evm_mine',[]);
  await transact(ctx,'Initialize actual v4 market','issuer',()=>vault.connect(ctx.signers.issuer).launch(2n**96n,3000));
  await transact(ctx,'Place first concentrated position','operator',()=>vault.connect(ctx.signers.operator).modifyPositions([[-6000,6000,LIQUIDITY,100_000n*U,100_000n*U,0,0]]));
  deployment.runtimeCodeHashes={};
  for(const [name,item] of Object.entries(contracts)) deployment.runtimeCodeHashes[name]=keccak256(await ctx.provider.getCode(item.address));
  writeJSON(path.join(ROOT,'artifacts/deployment.json'),deployment);
  return ctx;
}
export async function state(ctx) {
  const c=ctx.contracts,d=ctx.deployment;
  const p=await c.hook.policies(d.poolId);
  const block=await ctx.provider.getBlock('latest');
  const serviceId=await c.vault.serviceAgreementId();
  const result={mode:'real-evm-local',chainId:31337,blockNumber:block.number,blockTimestamp:block.timestamp,poolId:d.poolId,contracts:d.contracts,roles:d.roles,policy:{issuer:p.issuer,vault:p.vault,budget:p.budget,netOutflow:p.netOutflow,remainingAllowance:await c.hook.remainingAllowance(d.poolId),validUntil:p.validUntil,minFee:p.minFee,maxFee:p.maxFee,initialized:p.initialized,paused:p.paused},vault:{operator:await c.vault.operator(),fallback:await c.vault.fallbackOperator(),epoch:await c.vault.operatorEpoch(),termsHash:await c.vault.termsHash(),acceptedTermsHash:await c.vault.operatorTermsHash(),totalLiquidity:await c.vault.totalLiquidity(),positionCount:await c.vault.positionCount()},pool:{},balances:{},service:{currentAgreementId:serviceId,reserved:await c.escrow.reserved(),earned:await c.escrow.earned(serviceId),agreements:[]}};
  for(let i=0n;i<await c.escrow.nextAgreementId();i++) {
    const a=await c.escrow.agreements(i), earned=await c.escrow.earned(i);
    result.service.agreements.push({id:i,provider:a.provider,mandateId:a.mandateId,total:a.total,paid:a.paid,start:a.start,end:a.end,cancelledAt:a.cancelledAt,accepted:a.accepted,cancelled:a.cancelled,earned,claimable:earned-a.paid});
  }
  const ps=await c.lens.poolState(d.poolKey);
  result.pool={sqrtPriceX96:ps.sqrtPriceX96,tick:ps.tick,protocolFee:ps.protocolFee,lpFee:ps.lpFee,activeLiquidity:ps.liquidity};
  result.vault.positions=Array.from(await c.vault.getPositions()).map(p=>({id:p.id,lower:p.lower,upper:p.upper,liquidity:p.liquidity}));
  result.vault.minimumFunding0=await c.vault.minimumFunding0();
  result.vault.minimumFunding1=await c.vault.minimumFunding1();
  for(const [role,address] of Object.entries({...d.roles,vault:d.contracts.vault.address,escrow:d.contracts.escrow.address,poolManager:d.contracts.manager.address})) result.balances[role]={quote:await c.quote.balanceOf(address),asset:await c.asset.balanceOf(address)};
  return result;
}
export async function swap(ctx, {amount, direction='quoteOut', exactInput=false, role='trader', maxInput=MaxUint256, minOutput, expectFailure=false, label}) {
  const d=ctx.deployment;
  const value=BigInt(amount);
  if(value<=0n) throw new Error('Swap amount must be a positive integer in base units');
  const quoteIs0=d.poolKey[0].toLowerCase()===d.contracts.quote.address.toLowerCase();
  const zeroForOne=direction==='quoteIn' ? quoteIs0 : !quoteIs0;
  const input=direction==='quoteIn' || exactInput;
  const params=[zeroForOne,input?-value:value,zeroForOne?MIN_SQRT:MAX_SQRT];
  const now=(await ctx.provider.getBlock('latest')).timestamp;
  const router=ctx.contracts.router.connect(ctx.signers[role]);
  const minimum=minOutput!==undefined?BigInt(minOutput):(input?0n:value);
  let preflightError;
  if(expectFailure) { try { await router.swap.staticCall(d.poolKey,params,BigInt(maxInput),minimum,now+300); } catch(e) { preflightError=describeError(e); } }
  const receipt=await transact(ctx,label||`${direction} swap`,role,()=>router.swap(d.poolKey,params,BigInt(maxInput),minimum,now+300,{gasLimit:1_500_000}),expectFailure);
  if(preflightError) receipt.preflightError=preflightError;
  return receipt;
}
export async function loadDeployment(rpc=RPC) {
  const d=JSON.parse(fs.readFileSync(path.join(ROOT,'artifacts/deployment.json'),'utf8'));
  const ctx=await connect(rpc);
  for(const [name,item] of Object.entries(d.contracts)) {
    const code=await ctx.provider.getCode(item.address);
    if(code==='0x' || keccak256(code)!==d.runtimeCodeHashes[name]) {ctx.provider.destroy();throw new Error('Local deployment is absent or changed. Run the deployment again on this Anvil node.');}
  }
  return bind(ctx,d);
}
