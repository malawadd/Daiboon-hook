import fs from 'node:fs';
import path from 'node:path';
import {randomUUID, createHash} from 'node:crypto';
import {JsonRpcProvider, Contract, ContractFactory, AbiCoder, Interface, getCreate2Address, keccak256, zeroPadValue, toBeHex, MaxUint256, ZeroAddress, hashMessage, verifyMessage, toUtf8Bytes} from 'ethers';
import {artifact, sourceHashes, describeError, json, writeJSON, MIN_SQRT, MAX_SQRT} from './evm.mjs';
import {decide as passiveDecision} from '../../workbench/clients/passive.mjs';
import {decide as inventoryDecision} from '../../workbench/clients/inventory.mjs';

export {json};
export const Q=1_000_000n;
export const ROLE_INDEX={curator:0,issuer:1,operator:2,fallback:3,trader:4,issuer2:5,operator3:6,trader2:7};
export const OPERATOR_ROLES=['operator','fallback','operator3'];
const Q96=2n**96n;
const ZERO_HASH='0x'+'0'.repeat(64);
export class BridgeError extends Error { constructor(code,message,details={}){super(message);this.code=code;Object.assign(this,details);} }
function ensure(value,code,message){if(!value)throw new BridgeError(code,message);}
export function canonical(value){if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';return JSON.stringify(typeof value==='bigint'?value.toString():value);}
export const digest=value=>keccak256(toUtf8Bytes(canonical(value)));
const asBig=value=>BigInt(value??0);
function uint(value,name,{positive=true,max=(2n**96n)-1n}={}){ensure(typeof value==='string'&&/^[0-9]{1,78}$/.test(value),'CONFIG',name+' must be a base-unit integer string.');const n=BigInt(value);ensure((positive?n>0n:n>=0n)&&n<=max,'CONFIG',name+' is outside its permitted bounds.');return n.toString();}
function int(value,name,min,max){ensure(Number.isInteger(value)&&value>=min&&value<=max,'CONFIG',name+' is outside its permitted bounds.');return value;}
function relativeRole(ctx,address){return Object.keys(ctx.roles).find(k=>ctx.roles[k].toLowerCase()===String(address).toLowerCase())||null;}
function snapPublic(network){return {...network,markets:undefined};}
async function miningClock(ctx,latestTimestamp){
  // This adapter is restricted to local Anvil. Its future time offset can keep
  // advancing while no block is mined, so neither latest nor wall time alone
  // describes the timestamp a new transaction will receive. Do not mine here:
  // that would invalidate state-bound proposals and disturb isolated rehearsals.
  let pending;
  try{pending=await ctx.provider.send('eth_getBlockByNumber',['pending',false]);}
  catch(error){throw new BridgeError('CLOCK_UNAVAILABLE','The local pending mining clock could not be read: '+error.message);}
  const pendingTimestamp=Number(BigInt(pending?.timestamp??'-1'));
  ensure(Number.isSafeInteger(pendingTimestamp)&&pendingTimestamp>=0,'CLOCK_UNAVAILABLE','The local pending block has no valid timestamp.');
  const wallTimestamp=Math.floor(Date.now()/1000),baseTimestamp=Math.max(Number(latestTimestamp),pendingTimestamp,wallTimestamp);
  return {source:'local-anvil-pending',latestTimestamp:Number(latestTimestamp),pendingTimestamp,wallTimestamp,baseTimestamp};
}
export function paths(){const dir=path.resolve(process.env.OMO_NETWORK_DIR||path.join(process.cwd(),'network-data'));ensure(dir!=='/'&&dir.length>3,'DATA_DIRECTORY','Use a dedicated local data directory.');fs.mkdirSync(dir,{recursive:true});return {dir,network:path.join(dir,'network.json')};}
export async function connect(){
  const rpc=process.env.OMO_NETWORK_RPC||'http://127.0.0.1:18547';
  const url=new URL(rpc);ensure(url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname),'LOCAL_ONLY','The workbench only supports a disposable local Anvil HTTP node.');
  const provider=new JsonRpcProvider(rpc,31337,{cacheTimeout:-1,staticNetwork:true});
  try{
    const [chainId,client]=await Promise.all([provider.send('eth_chainId',[]),provider.send('web3_clientVersion',[])]);
    ensure(BigInt(chainId)===31337n&&String(client).toLowerCase().includes('anvil'),'LOCAL_ONLY','Expected disposable Anvil chain 31337.');
    const signers={},roles={};for(const [role,index]of Object.entries(ROLE_INDEX)){signers[role]=await provider.getSigner(index);roles[role]=await signers[role].getAddress();}
    return {provider,rpc,roles,signers,receipts:[],paths:paths(),clientVersion:client};
  }catch(error){provider.destroy();throw error;}
}
async function codeHashes(ctx,contracts){const r={};for(const [name,item]of Object.entries(contracts))r[name]=keccak256(await ctx.provider.getCode(item.address));return r;}
async function verifyContracts(ctx,contracts,hashes){for(const [name,item]of Object.entries(contracts)){const code=await ctx.provider.getCode(item.address);ensure(code!=='0x'&&keccak256(code)===hashes[name],'NETWORK_CHANGED','The '+name+' deployment is missing or changed. Use a fresh data directory for a reset chain.');}}
export function bind(ctx,meta){const contracts={...ctx.network.contracts,...meta?.contracts};const c={};for(const [name,item]of Object.entries(contracts))c[name]=new Contract(item.address,artifact(item.artifact).abi,ctx.signers.curator);return {...ctx,c,meta};}
export async function tx(ctx,label,role,fn,{ephemeral=false,allowRevert=false}={}){
  let transaction,receipt,error;
  function unknown(code,cause,phase){
    const transactionHash=transaction?.hash||cause?.transactionHash||cause?.receipt?.hash||null;
    const message=label+': '+describeError(cause)+(transactionHash?' Known transaction: '+transactionHash+'.':' The RPC may have accepted the submission before its response was lost.')+' Inspect chain state before retrying.';
    ctx.receipts.push({label,role,signer:ctx.roles[role],transactionHash,status:'unknown',mined:false,ephemeral,phase,error:message});
    throw new BridgeError(code,message,{transactionHash,phase});
  }
  try{transaction=await fn();}
  catch(e){
    if(e.receipt)receipt=e.receipt;
    else if(['INVALID_ARGUMENT','MISSING_ARGUMENT','UNEXPECTED_ARGUMENT'].includes(e.code)||(e.code==='CALL_EXCEPTION'&&e.action==='estimateGas'))throw new BridgeError('TRANSACTION_REJECTED',label+': '+describeError(e),{phase:'before-broadcast'});
    else unknown('UNKNOWN_OUTCOME',e,'submission');
  }
  if(!receipt){
    try{receipt=await transaction.wait();}
    catch(e){
      error=describeError(e);receipt=e.receipt;
      if(!receipt){try{receipt=await ctx.provider.getTransactionReceipt(transaction.hash);}catch(lookupError){unknown('RECEIPT_UNKNOWN',lookupError,'receipt');}}
    }
  }
  if(!receipt)unknown('RECEIPT_UNKNOWN',new Error('The submitted transaction has no confirmed receipt.'),'receipt');
  const status=Number(receipt.status);if(receipt.status===null||receipt.status===undefined||(status!==0&&status!==1))unknown('RECEIPT_UNKNOWN',new Error('The returned receipt has no settled transaction status.'),'receipt');
  const r={label,role,signer:ctx.roles[role],transactionHash:receipt.hash||transaction?.hash,blockNumber:receipt.blockNumber,blockHash:receipt.blockHash,status,mined:true,gasUsed:receipt.gasUsed.toString(),ephemeral,logs:receipt.logs.map(l=>({address:l.address,topics:Array.from(l.topics),data:l.data,index:l.index}))};
  if(error)r.error=error;ctx.receipts.push(r);
  if(status!==1&&!allowRevert)throw new BridgeError('TRANSACTION_REVERTED',label+' reverted: '+(error||r.transactionHash),{transactionHash:r.transactionHash,phase:'mined'});
  return r;
}
async function create(ctx,contracts,name,type,args,role='curator'){
  const a=artifact(type);let c;
  const r=await tx(ctx,'Deploy '+name,role,async()=>{c=await new ContractFactory(a.abi,a.bytecode.object,ctx.signers[role]).deploy(...args);return c.deploymentTransaction();});
  if(!c)throw new BridgeError('UNKNOWN_OUTCOME','Deployment receipt was returned without a usable contract binding. Inspect it before retrying.',{transactionHash:r.transactionHash,phase:'deployment-binding'});
  contracts[name]={artifact:type,address:await c.getAddress(),deploymentBlock:r.blockNumber};return c;
}
export async function load(ctx,{optional=false}={}){
  if(!fs.existsSync(ctx.paths.network)){if(optional)return false;throw new BridgeError('BOOTSTRAP_REQUIRED','Bootstrap the shared local network first.');}
  const network=JSON.parse(fs.readFileSync(ctx.paths.network,'utf8'));
  ensure(network.rpc===ctx.rpc,'RPC_MISMATCH','This data directory belongs to another local RPC.');
  await verifyContracts(ctx,network.contracts,network.runtimeCodeHashes);
  const b=await ctx.provider.getBlock(network.identityBlock);ensure(b?.hash===network.identityBlockHash,'NETWORK_CHANGED','The chain identity no longer matches the persisted network.');
  ctx.network=network;return true;
}
function save(ctx){writeJSON(ctx.paths.network,ctx.network);}
export async function bootstrap(ctx){
  if(await load(ctx,{optional:true}))return {reused:true,identityHash:ctx.network.identityHash};
  const contracts={};
  const manager=await create(ctx,contracts,'manager','PoolManager',[ctx.roles.curator]);
  await create(ctx,contracts,'registry','OperatorRegistry',[ctx.roles.curator]);
  const quote=await create(ctx,contracts,'quote','DemoERC20',['Local demo dollar','dUSD',6]);
  const factory=await create(ctx,contracts,'hookFactory','HookFactory',[]);
  const ha=artifact('MandateHook');const code=(await new ContractFactory(ha.abi,ha.bytecode.object,ctx.signers.curator).getDeployTransaction(manager.target,ctx.roles.curator,quote.target)).data;const codeHash=keccak256(code);
  let salt,address;
  for(let i=0n;i<2_000_000n;i++){salt=zeroPadValue(toBeHex(i),32);address=getCreate2Address(factory.target,salt,codeHash);if((BigInt(address)&0x3fffn)===0x2ac0n)break;ensure(i!==1_999_999n,'SALT_SEARCH','Hook salt search exhausted.');}
  await tx(ctx,'Deploy permission-mined shared hook','curator',()=>factory.deploy(salt,code,{gasLimit:5_000_000}));contracts.hook={artifact:'MandateHook',address,deploymentBlock:ctx.receipts.at(-1).blockNumber};
  await create(ctx,contracts,'router','DemoSwapRouter',[manager.target]);
  await create(ctx,contracts,'lens','MarketLens',[manager.target]);
  await create(ctx,contracts,'directory','MarketDirectory',[ctx.roles.curator,manager.target]);
  const block=await ctx.provider.getBlock('latest');
  ctx.network={schemaVersion:2,mode:'local-evm-test-assets',chainId:31337,rpc:ctx.rpc,clientVersion:ctx.clientVersion,createdAt:new Date().toISOString(),contracts,roles:ctx.roles,identityBlock:block.number,identityBlockHash:block.hash,identityHash:digest({chain:31337,block:block.hash,contracts}),runtimeCodeHashes:await codeHashes(ctx,contracts),sourceHashes:sourceHashes(),markets:[]};save(ctx);
  return {reused:false,identityHash:ctx.network.identityHash};
}
function normalizedConfig(raw){
  const c={name:String(raw.name||'').trim(),symbol:String(raw.symbol||'').trim(),issuerRole:raw.issuerRole||'issuer',objective:String(raw.objective||'Maintain executable secondary-market liquidity within issuer policy.').slice(0,600)};
  ensure(c.name.length>=2&&c.name.length<=80&&/^[A-Za-z][A-Za-z0-9]{1,11}$/.test(c.symbol),'CONFIG','Use a market name and a 2 to 12 character asset symbol.');ensure(['issuer','issuer2'].includes(c.issuerRole),'CONFIG','Issuer must be issuer or issuer2.');
  for(const k of ['assetInventory','quoteInventory','serviceBudget','flowBudget','tradeSize'])c[k]=uint(raw[k]??({assetInventory:'100000000000',quoteInventory:'100000000000',serviceBudget:'3000000000',flowBudget:'20000000000',tradeSize:'1000000000'}[k]),k,{positive:k!=='flowBudget'});
  c.minFee=int(raw.minFee??500,'minFee',0,100000);c.maxFee=int(raw.maxFee??20000,'maxFee',c.minFee,100000);c.initialFee=int(raw.initialFee??3000,'initialFee',c.minFee,c.maxFee);
  c.minTick=int(raw.minTick??-12000,'minTick',-120000,0);c.maxTick=int(raw.maxTick??12000,'maxTick',0,120000);ensure(c.minTick<0&&c.maxTick>0&&c.minTick%60===0&&c.maxTick%60===0,'CONFIG','Tick limits must straddle the launch price and be multiples of 60.');
  c.serviceSeconds=int(raw.serviceSeconds??86400,'serviceSeconds',600,31536000);return c;
}
export async function createMarket(ctx,request){
  const config=normalizedConfig(request.config||{}),contracts={},id='market-'+randomUUID().slice(0,12),uid=digest({network:ctx.network.identityHash,id});
  const issuerRole=config.issuerRole,issuer=ctx.roles[issuerRole];
  const asset=await create(ctx,contracts,'asset','LaunchAsset',[config.name,config.symbol,issuer,BigInt(config.assetInventory)*4n],issuerRole);
  const shared=ctx.network.contracts,key=[asset.target,shared.quote.address].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1).concat([0x800000,60,shared.hook.address]);
  const poolId=keccak256(AbiCoder.defaultAbiCoder().encode(['tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)'],[key]));
  const quoteIs0=key[0].toLowerCase()===shared.quote.address.toLowerCase();
  const min0=BigInt(quoteIs0?config.quoteInventory:config.assetInventory),min1=BigInt(quoteIs0?config.assetInventory:config.quoteInventory);
  await create(ctx,contracts,'vault','IssuerVault',[shared.manager.address,issuer,shared.registry.address,key,config.minTick,config.maxTick,2n**120n,min0,min1],issuerRole);
  await create(ctx,contracts,'escrow','ServiceEscrow',[issuer,shared.quote.address],issuerRole);
  const directory=new Contract(shared.directory.address,artifact('MarketDirectory').abi,ctx.signers.curator);
  await tx(ctx,'Register discoverable market bundle','curator',()=>directory.register(uid,asset.target,contracts.vault.address,contracts.escrow.address,digest(config)));
  const meta={id,uid,name:config.name,symbol:config.symbol,config,contracts,poolId,poolKey:key,quoteDecimals:6,assetDecimals:6,createdAt:new Date().toISOString(),createdBlock:ctx.receipts[0].blockNumber,runtimeCodeHashes:await codeHashes(ctx,contracts),commission:null,origination:{template:'finite-issuer-launch',totalSupply:(BigInt(config.assetInventory)*4n).toString(),issuedTo:issuer,distribution:'Finite issuance to the issuer. Funding includes a visible seed allocation to two disposable trader identities. No CCA integration or organic demand is claimed.'}};
  ctx.network.markets.push(meta);save(ctx);return {marketId:id,origination:meta.origination};
}
export function marketMeta(ctx,id){const m=ctx.network.markets.find(m=>m.id===id);ensure(m,'MARKET_NOT_FOUND','Select a market created on this network.');return m;}
export async function marketState(ctx,meta){
  const {c}=bind(ctx,meta);const block=await ctx.provider.getBlock('latest'),at={blockTag:block.number};
  const p=await c.hook.policies(meta.poolId,at),serviceId=await c.vault.serviceAgreementId(at),positions=Array.from(await c.vault.getPositions(at)).map(p=>({id:p.id,lower:Number(p.lower),upper:Number(p.upper),liquidity:p.liquidity.toString()}));
  const ps=await c.lens.poolState(meta.poolKey,at),vault={operator:await c.vault.operator(at),proposedOperator:await c.vault.proposedOperator(at),fallback:await c.vault.fallbackOperator(at),proposedFallback:await c.vault.proposedFallback(at),epoch:(await c.vault.operatorEpoch(at)).toString(),planNonce:(await c.vault.planNonce(at)).toString(),termsHash:await c.vault.termsHash(at),acceptedTermsHash:await c.vault.operatorTermsHash(at),totalLiquidity:(await c.vault.totalLiquidity(at)).toString(),positionCount:positions.length,positions,minimumFunding0:(await c.vault.minimumFunding0(at)).toString(),minimumFunding1:(await c.vault.minimumFunding1(at)).toString(),launched:await c.vault.launched(at)};
  const balances={};for(const [role,address]of Object.entries({...ctx.roles,vault:meta.contracts.vault.address,escrow:meta.contracts.escrow.address,poolManager:ctx.network.contracts.manager.address})){balances[role]={address,quote:(await c.quote.balanceOf(address,at)).toString(),asset:(await c.asset.balanceOf(address,at)).toString()};}
  const agreements=[];for(let i=0n,n=await c.escrow.nextAgreementId(at);i<n;i++){const a=await c.escrow.agreements(i,at),earned=await c.escrow.earned(i,at);agreements.push({id:i.toString(),provider:a.provider,role:relativeRole(ctx,a.provider),mandateId:a.mandateId,total:a.total.toString(),paid:a.paid.toString(),start:Number(a.start),end:Number(a.end),cancelledAt:Number(a.cancelledAt),accepted:a.accepted,cancelled:a.cancelled,earned:earned.toString(),claimable:(earned-a.paid).toString(),covers:await c.escrow.covers(i,meta.poolId,a.provider,at)});}
  vault.operatorEligible=await c.registry.approved(vault.operator,at);
  vault.managementReady=vault.operator!==ZeroAddress&&vault.operatorEligible&&vault.termsHash===vault.acceptedTermsHash&&Boolean(agreements.find(a=>a.id===serviceId.toString())?.covers);
  let principal0=0n,principal1=0n;for(const position of positions){const amounts=await c.lens.amountsForLiquidity(ps.sqrtPriceX96,position.lower,position.upper,position.liquidity,at);principal0+=amounts[0];principal1+=amounts[1];}
  const quoteIs0=meta.poolKey[0].toLowerCase()===ctx.network.contracts.quote.address.toLowerCase();
  const policy={issuer:p.issuer,vault:p.vault,budget:p.budget.toString(),netOutflow:p.netOutflow.toString(),remainingAllowance:(p.vault===ZeroAddress?0n:await c.hook.remainingAllowance(meta.poolId,at)).toString(),validUntil:Number(p.validUntil),minFee:Number(p.minFee),maxFee:Number(p.maxFee),initialized:p.initialized,paused:p.paused,registered:p.vault!==ZeroAddress};
  const funded=BigInt(balances.vault.asset)>=BigInt(meta.config.assetInventory)&&BigInt(balances.vault.quote)>=BigInt(meta.config.quoteInventory)&&BigInt(balances.escrow.quote)>=BigInt(meta.config.serviceBudget);
  const flags={funded:funded||Boolean(meta.fundedAt),approved:policy.registered,commissioned:agreements.length>0,accepted:vault.operator!==ZeroAddress,primaryAccepted:vault.operator!==ZeroAddress,standbyAccepted:vault.fallback!==ZeroAddress,launched:vault.launched,recovered:vault.launched&&positions.length===0&&Boolean(meta.recoveredAt)};
  let stage='created';for(const [flag,label]of [['funded','funded'],['approved','approved'],['commissioned','commissioned'],['accepted','accepted'],['launched','active']])if(flags[flag])stage=label;if(policy.paused&&flags.launched)stage='paused';if(flags.recovered)stage='recovered';
  const fee0=await c.vault.collectedFees0(at),fee1=await c.vault.collectedFees1(at);
  const state={id:meta.id,name:meta.name,symbol:meta.symbol,config:meta.config,stage,flags,contracts:{...ctx.network.contracts,...meta.contracts},poolId:meta.poolId,poolKey:meta.poolKey,roles:ctx.roles,issuerRole:meta.config.issuerRole,primaryRole:meta.commission?.primary||null,standbyRole:meta.commission?.standby||null,origination:meta.origination,policy,vault,pool:{sqrtPriceX96:ps.sqrtPriceX96.toString(),tick:Number(ps.tick),protocolFee:Number(ps.protocolFee),lpFee:Number(ps.lpFee),activeLiquidity:ps.liquidity.toString()},balances,inventory:{idleQuote:balances.vault.quote,idleAsset:balances.vault.asset,positionQuote:(quoteIs0?principal0:principal1).toString(),positionAsset:(quoteIs0?principal1:principal0).toString(),totalQuote:(BigInt(balances.vault.quote)+(quoteIs0?principal0:principal1)).toString(),totalAsset:(BigInt(balances.vault.asset)+(quoteIs0?principal1:principal0)).toString(),collectedQuoteFees:(quoteIs0?fee0:fee1).toString(),collectedAssetFees:(quoteIs0?fee1:fee0).toString(),valuation:'Principal amounts at pool price. Uncollected fees excluded until liquidity modification.'},service:{currentAgreementId:serviceId.toString(),reserved:(await c.escrow.reserved(at)).toString(),earned:agreements.find(a=>a.id===serviceId.toString())?.earned||'0',agreements},blockNumber:block.number,blockTimestamp:block.timestamp,blockHash:block.hash,networkIdentity:ctx.network.identityHash};
  state.stateHash=digest({network:state.networkIdentity,market:state.id,blockHash:state.blockHash,policy,vault,pool:state.pool,balances,service:state.service});return state;
}
function requiredRole(ctx,meta,request,kind){const role=request.role|| (kind==='issuer'?meta.config.issuerRole:kind);ensure(ctx.signers[role],'ROLE','Unknown local test identity.');if(kind==='issuer')ensure(role===meta.config.issuerRole,'AUTHORITY','Only this market\'s issuer can perform this commissioning action.');else if(kind==='curator')ensure(role==='curator','AUTHORITY','Only the curator approves the market.');return role;}
export async function fund(ctx,meta,request){
  const role=requiredRole(ctx,meta,request,'issuer'),{c}=bind(ctx,meta),conf=meta.config;
  ensure(!await c.vault.launched(),'LIFECYCLE','Initial funding is complete after launch; use an explicit later funding integration.');
  const a=BigInt(conf.assetInventory),q=BigInt(conf.quoteInventory),s=BigInt(conf.serviceBudget),needed=q+s,held=await c.quote.balanceOf(ctx.roles[role]);
  if(held<needed)await tx(ctx,'Mint explicitly disposable quote inventory','curator',()=>c.quote.mint(ctx.roles[role],needed-held));
  for(const [name,token,target]of [['asset',c.asset,a],['quote',c.quote,q]]){
    const current=await token.balanceOf(c.vault.target);if(current<target){await tx(ctx,'Approve vault '+name+' funding',role,()=>token.connect(ctx.signers[role]).approve(c.vault.target,target-current));await tx(ctx,'Fund actual vault '+name+' inventory',role,()=>c.vault.connect(ctx.signers[role]).fund(token.target,target-current));}
  }
  const escrowBalance=await c.quote.balanceOf(c.escrow.target);if(escrowBalance<s){await tx(ctx,'Approve separate service budget',role,()=>c.quote.connect(ctx.signers[role]).approve(c.escrow.target,s-escrowBalance));await tx(ctx,'Fund separate service escrow',role,()=>c.escrow.connect(ctx.signers[role]).fund(s-escrowBalance));}
  if(!meta.seeded){for(const traderRole of ['trader','trader2']){await tx(ctx,'Seed finite launch allocation to '+traderRole,role,()=>c.asset.connect(ctx.signers[role]).transfer(ctx.roles[traderRole],a/4n));await tx(ctx,'Mint disposable buyer quote to '+traderRole,'curator',()=>c.quote.mint(ctx.roles[traderRole],q*4n));for(const token of [c.asset,c.quote])await tx(ctx,'Authorize local trader router for '+traderRole,traderRole,()=>token.connect(ctx.signers[traderRole]).approve(c.router.target,MaxUint256));}meta.seeded=true;}
  meta.fundedAt=new Date().toISOString();save(ctx);return {funded:true,seedAllocationEach:(a/4n).toString(),disclosure:'Inventory movements are actual local-chain transfers. Seed recipients and disposable quote minting are supplied test demand, not independent buyers.'};
}
export async function approve(ctx,meta,request){
  const role=requiredRole(ctx,meta,request,'curator'),{c}=bind(ctx,meta);const p=await c.hook.policies(meta.poolId);ensure(p.vault===ZeroAddress,'ALREADY_APPROVED','This market policy is already registered.');
  for(const op of OPERATOR_ROLES)if(!await c.registry.approved(ctx.roles[op]))await tx(ctx,'Approve reference operator '+op,role,()=>c.registry.setApproved(ctx.roles[op],true));
  const now=(await ctx.provider.getBlock('latest')).timestamp;
  await tx(ctx,'Curator registers exact market policy',role,()=>c.hook.registerPool(meta.poolKey,c.vault.target,BigInt(meta.config.flowBudget),now+meta.config.serviceSeconds+7200,meta.config.minFee,meta.config.maxFee));return {approved:true,configHash:digest(meta.config)};
}
export async function commission(ctx,meta,request){
  const role=requiredRole(ctx,meta,request,'issuer'),{c}=bind(ctx,meta),primary=request.primary||'operator',standby=request.standby||'fallback';
  ensure(OPERATOR_ROLES.includes(primary)&&OPERATOR_ROLES.includes(standby)&&primary!==standby,'OPERATORS','Select distinct primary and standby operator identities.');ensure((await c.hook.policies(meta.poolId)).vault!==ZeroAddress,'APPROVAL_REQUIRED','Curator approval is required before commissioning.');ensure(!await c.vault.launched(),'LIFECYCLE','This commission action is for initial accepted terms; use replacement after launch.');
  ensure(await c.escrow.nextAgreementId()===0n,'ALREADY_COMMISSIONED','Service agreements already exist for this initial commission.');
  const budget=BigInt(meta.config.serviceBudget);ensure(await c.quote.balanceOf(c.escrow.target)>=budget,'FUNDING_REQUIRED','Fund the separate service escrow before commission.');
  const primaryBps=int(request.primaryBps??8000,'primaryBps',1000,9000),primaryTotal=budget*BigInt(primaryBps)/10000n,standbyTotal=budget-primaryTotal;
  const start=(await ctx.provider.getBlock('latest')).timestamp+3600,end=start+meta.config.serviceSeconds;
  await tx(ctx,'Authorize vault service cancellation',role,()=>c.escrow.connect(ctx.signers[role]).setController(c.vault.target));
  await tx(ctx,'Create funded primary operating offer',role,()=>c.escrow.connect(ctx.signers[role]).createAgreement(meta.poolId,ctx.roles[primary],primaryTotal,start,end));
  await tx(ctx,'Create funded standby availability offer',role,()=>c.escrow.connect(ctx.signers[role]).createAgreement(meta.poolId,ctx.roles[standby],standbyTotal,start,end));
  await tx(ctx,'Bind primary service agreement',role,()=>c.vault.connect(ctx.signers[role]).configureService(c.escrow.target,0));
  await tx(ctx,'Propose primary exact terms',role,()=>c.vault.connect(ctx.signers[role]).proposeOperator(ctx.roles[primary]));
  await tx(ctx,'Propose standby exact terms',role,()=>c.vault.connect(ctx.signers[role]).proposeFallback(ctx.roles[standby],1));
  meta.commission={primary,standby,primaryBps,start,end,primaryAgreementId:'0',standbyAgreementId:'1'};save(ctx);
  return {...meta.commission,primaryTotal:primaryTotal.toString(),standbyTotal:standbyTotal.toString(),acceptanceRequired:true,clockNote:'Offers start one local-chain hour ahead to permit explicit acceptance. Launch advances this disposable chain to the accepted service start.'};
}
export async function accept(ctx,meta,request){
  const role=requiredRole(ctx,meta,request,'operator'),{c}=bind(ctx,meta),offer=meta.commission;ensure(offer,'COMMISSION_REQUIRED','Commission explicit primary and standby terms first.');ensure([offer.primary,offer.standby].includes(role),'AUTHORITY','This identity has no offered service for this market.');
  const primary=role===offer.primary,id=primary?offer.primaryAgreementId:offer.standbyAgreementId,agreement=await c.escrow.agreements(id);
  if(!agreement.accepted)await tx(ctx,'Operator accepts its own funded agreement',role,()=>c.escrow.connect(ctx.signers[role]).acceptAgreement(id));
  await tx(ctx,primary?'Accept exact primary mandate':'Accept exact standby mandate',role,()=>primary?c.vault.connect(ctx.signers[role]).acceptOperator():c.vault.connect(ctx.signers[role]).acceptFallback());return {accepted:true,role,agreementId:id};
}
export async function launch(ctx,meta,request){
  const role=requiredRole(ctx,meta,request,'issuer'),{c}=bind(ctx,meta);ensure(meta.commission,'COMMISSION_REQUIRED','Commission and accept service terms first.');
  const current=(await ctx.provider.getBlock('latest')).timestamp,start=meta.commission.start;let clockAdvance=0;
  if(current<start){clockAdvance=start-current;await ctx.provider.send('evm_setNextBlockTimestamp',[start]);await ctx.provider.send('evm_mine',[]);}
  await tx(ctx,'Issuer initializes actual v4 market',role,()=>c.vault.connect(ctx.signers[role]).launch(Q96,meta.config.initialFee,{gasLimit:1_500_000}));
  return {launched:true,liquidityPlaced:false,clockAdvanceSeconds:clockAdvance,initialPrice:'1 raw quote unit per raw asset unit; both local assets have six decimals.',next:'The accepted operator must propose, rehearse and execute initial liquidity.'};
}
function unpack(delta){return {amount0:BigInt.asIntN(128,delta>>128n),amount1:BigInt.asIntN(128,delta)};}
function swapSpec(ctx,meta,request){
  const direction=request.direction||'quoteIn';ensure(['quoteIn','quoteOut'].includes(direction),'TRADE','Choose quoteIn or quoteOut.');const amount=BigInt(uint(request.amount,'amount')),exactInput=request.exactInput!==false;
  const quoteIs0=meta.poolKey[0].toLowerCase()===ctx.network.contracts.quote.address.toLowerCase(),zeroForOne=direction==='quoteIn'?quoteIs0:!quoteIs0;
  return {direction,amount,exactInput,params:[zeroForOne,exactInput?-amount:amount,zeroForOne?MIN_SQRT:MAX_SQRT],inputToken:direction==='quoteIn'?'quote':'asset',outputToken:direction==='quoteIn'?'asset':'quote'};
}
export async function quote(ctx,meta,request){
  const role=request.role||'trader';ensure(ctx.signers[role],'ROLE','Unknown local trader.');const {c}=bind(ctx,meta),s=await marketState(ctx,meta),spec=swapSpec(ctx,meta,request),deadlineClock=await miningClock(ctx,s.blockTimestamp),deadline=request.deadline===undefined?deadlineClock.baseTimestamp+300:int(request.deadline,'deadline',0,Number.MAX_SAFE_INTEGER);
  ensure(deadline>=deadlineClock.baseTimestamp,'QUOTE_EXPIRED','The requested quote deadline precedes the current local mining time.');
  const maxInput=BigInt(uint(request.maxInput??(spec.exactInput?spec.amount.toString():MaxUint256.toString()),'maxInput',{max:MaxUint256})),minOutput=BigInt(uint(request.minOutput??(spec.exactInput?'0':spec.amount.toString()),'minOutput',{positive:false,max:MaxUint256}));
  try{const packed=await c.router.connect(ctx.signers[role]).swap.staticCall(meta.poolKey,spec.params,maxInput,minOutput,deadline,{blockTag:'pending'});const d=unpack(packed),input=spec.params[0]?-d.amount0:-d.amount1,output=spec.params[0]?d.amount1:d.amount0;ensure(input>0n&&output>0n,'NO_LIQUIDITY','This route has no executable liquidity at the requested size.');return {direction:spec.direction,exactInput:spec.exactInput,amount:spec.amount.toString(),amountIn:input.toString(),amountOut:output.toString(),maxInput:maxInput.toString(),minOutput:minOutput.toString(),inputToken:spec.inputToken,outputToken:spec.outputToken,blockNumber:s.blockNumber,blockHash:s.blockHash,stateHash:s.stateHash,remainingAllowance:s.policy.remainingAllowance,deadline,deadlineClock,route:{kind:'actual-v4-pool',poolId:meta.poolId,router:c.router.target},priceLimit:spec.params[2].toString()};}
  catch(error){if(error instanceof BridgeError)throw error;throw new BridgeError('QUOTE_REFUSED',describeError(error));}
}
export async function swap(ctx,meta,request,{ephemeral=false}={}){
  const role=request.role||'trader';ensure(['trader','trader2'].includes(role),'ROLE','A local trader identity must submit its own trade.');const {c}=bind(ctx,meta),before=await marketState(ctx,meta),spec=swapSpec(ctx,meta,request);
  if(request.stateHash||request.quotedStateHash)ensure((request.stateHash||request.quotedStateHash)===before.stateHash,'STALE_QUOTE','The market changed after the quote. Obtain a fresh quote.');
  const maxInput=BigInt(uint(request.maxInput??(spec.exactInput?spec.amount.toString():MaxUint256.toString()),'maxInput',{max:MaxUint256}));
  const minOutput=BigInt(uint(request.minOutput??(spec.exactInput?'0':spec.amount.toString()),'minOutput',{positive:false,max:MaxUint256}));
  const deadlineClock=await miningClock(ctx,before.blockTimestamp),deadline=request.deadline===undefined?deadlineClock.baseTimestamp+300:int(request.deadline,'deadline',0,Number.MAX_SAFE_INTEGER);
  ensure(deadline>=deadlineClock.baseTimestamp,'TRADE_EXPIRED','This trade deadline has expired under the current local mining clock. Request a fresh quote.');
  const receipt=await tx(ctx,'Public trader '+spec.direction+' swap',role,()=>c.router.connect(ctx.signers[role]).swap(meta.poolKey,spec.params,maxInput,minOutput,deadline,{gasLimit:1_500_000}),{ephemeral,allowRevert:request.allowRevert===true});
  const after=await marketState(ctx,meta);return {receipt,amountIn:(BigInt(before.balances[role][spec.inputToken])-BigInt(after.balances[role][spec.inputToken])).toString(),amountOut:(BigInt(after.balances[role][spec.outputToken])-BigInt(before.balances[role][spec.outputToken])).toString(),direction:spec.direction,exactInput:spec.exactInput,inputToken:spec.inputToken,outputToken:spec.outputToken,netOutflowBefore:before.policy.netOutflow,netOutflowAfter:after.policy.netOutflow};
}
function liquidityForAmounts(price,lo,hi,amount0,amount1){
  const l0=(a,b,amount)=>amount*((a*b)/Q96)/(b-a),l1=(a,b,amount)=>amount*Q96/(b-a);
  if(price<=lo)return l0(lo,hi,amount0);if(price>=hi)return l1(lo,hi,amount1);const x=l0(price,hi,amount0),y=l1(lo,price,amount1);return x<y?x:y;
}
function planPayload(proposal){const {id,signingMessage,signingHash,...payload}=proposal;return payload;}
export async function plan(ctx,meta,request){
  const s=await marketState(ctx,meta),{c}=bind(ctx,meta),role=request.role||relativeRole(ctx,s.vault.operator),strategy=String(request.strategy||'inventory');
  ensure(OPERATOR_ROLES.includes(role),'ROLE','An operator identity must propose a plan.');ensure(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/.test(strategy),'STRATEGY','Use a bounded strategy identifier.');ensure(s.vault.launched,'LAUNCH_REQUIRED','Launch the actual pool before proposing liquidity.');
  const quoteIs0=meta.poolKey[0].toLowerCase()===ctx.network.contracts.quote.address.toLowerCase();
  const budget=BigInt(s.policy.budget),used=BigInt(s.policy.netOutflow)>0n?BigInt(s.policy.netOutflow):0n,utilizationBps=budget===0n?10000:Number(used*10000n/budget),mid=Math.round(s.pool.tick/60)*60;
  let parameters,rationale;
  if(request.parameters){parameters={lower:Number(request.parameters.lower),upper:Number(request.parameters.upper),fee:Number(request.parameters.fee),deployBps:Number(request.parameters.deployBps??9000)};rationale=[String(request.rationale||'External strategy supplied explicit bounded parameters. The bridge constructs exact v4 calldata and does not rewrite its strategy decision.').slice(0,1200)];}
  else if(strategy==='passive'||strategy==='inventory'){const decision=(strategy==='passive'?passiveDecision:inventoryDecision)(s);parameters=decision.parameters;rationale=[decision.rationale,'Uses the same versioned strategy module as the separately running reference client.'];}
  else throw new BridgeError('STRATEGY_PARAMETERS','An external strategy must supply lower, upper, fee and deployBps parameters.');
  int(parameters.lower,'lower',meta.config.minTick,meta.config.maxTick);int(parameters.upper,'upper',meta.config.minTick,meta.config.maxTick);ensure(parameters.lower<parameters.upper&&parameters.lower%60===0&&parameters.upper%60===0,'STRATEGY_BOUNDS','Strategy ticks must be ordered multiples of 60 within the mandate.');int(parameters.fee,'fee',s.policy.minFee,s.policy.maxFee);int(parameters.deployBps,'deployBps',0,9900);
  const amountQuote=BigInt(s.inventory.totalQuote)*BigInt(parameters.deployBps)/10000n,amountAsset=BigInt(s.inventory.totalAsset)*BigInt(parameters.deployBps)/10000n,amount0=quoteIs0?amountQuote:amountAsset,amount1=quoteIs0?amountAsset:amountQuote;
  const [lo,hi]=await Promise.all([c.lens.sqrtAtTick(parameters.lower),c.lens.sqrtAtTick(parameters.upper)]),liquidity=parameters.deployBps===0?0n:liquidityForAmounts(BigInt(s.pool.sqrtPriceX96),lo,hi,amount0,amount1);
  ensure(liquidity<2n**120n,'STRATEGY_LIQUIDITY','The constructed liquidity exceeds the vault bound.');
  const matchingPosition=s.vault.positions.length===1&&s.vault.positions[0].lower===parameters.lower&&s.vault.positions[0].upper===parameters.upper&&s.pool.lpFee===parameters.fee;
  const currentLiquidity=matchingPosition?BigInt(s.vault.positions[0].liquidity):0n,liquidityDifference=currentLiquidity>liquidity?currentLiquidity-liquidity:liquidity-currentLiquidity;
  const holding=matchingPosition&&(strategy==='passive'||liquidityDifference*10000n<=currentLiquidity*50n);
  if(holding)rationale.push(strategy==='passive'?'Hold the existing fixed position and fee without a live management transaction.':'Hold the matching range and fee: the target liquidity change is at most 0.5%, avoiding repeated rounding-driven churn.');
  const changes=holding?[]:s.vault.positions.map(p=>[p.lower,p.upper,(-BigInt(p.liquidity)).toString(),'0','0','0','0']);
  if(!holding&&liquidity>0n)changes.push([parameters.lower,parameters.upper,liquidity.toString(),(quoteIs0?BigInt(s.inventory.totalQuote):BigInt(s.inventory.totalAsset)).toString(),(quoteIs0?BigInt(s.inventory.totalAsset):BigInt(s.inventory.totalQuote)).toString(),'0','0']);
  ensure(changes.length<=16,'POSITION_LIMIT','A typed plan can modify at most 16 positions.');
  const deadlineClock=await miningClock(ctx,s.blockTimestamp),expiry=deadlineClock.baseTimestamp+600,core={schema:'omo-agent-plan/1',chainId:31337,networkIdentity:ctx.network.identityHash,marketId:meta.id,poolId:meta.poolId,vault:c.vault.target,operator:ctx.roles[role],role,strategy,source:{blockNumber:s.blockNumber,blockHash:s.blockHash},stateHash:s.stateHash,termsHash:s.vault.termsHash,operatorEpoch:s.vault.epoch,planNonce:s.vault.planNonce,expiry,deadlineClock,parameters,observations:{tick:s.pool.tick,lpFee:s.pool.lpFee,remainingAllowance:s.policy.remainingAllowance,netOutflow:s.policy.netOutflow,inventory:s.inventory,utilizationBps},rationale,decision:holding?'hold':'rebalance',actions:{fee:parameters.fee,changes}};
  const planId=digest(core),calldata=c.vault.interface.encodeFunctionData('executePlan',[planId,core.operatorEpoch,core.termsHash,expiry,core.planNonce,parameters.fee,changes]),payload={...core,planId,calldata},signingMessage=canonical(payload),proposal={...payload,id:digest(payload),signingMessage,signingHash:hashMessage(signingMessage)};
  return {proposal};
}
async function validateProposal(ctx,meta,proposal,{signature,requireSignature=false,checkState=true}={}){
  ensure(proposal&&typeof proposal==='object','PROPOSAL','Supply the complete generated proposal.');const payload=planPayload(proposal),message=canonical(payload);
  ensure(message===proposal.signingMessage&&digest(payload)===proposal.id&&hashMessage(message)===proposal.signingHash,'PROPOSAL_CHANGED','The proposal or signing message was changed.');
  const {planId,calldata,...core}=payload;ensure(digest(core)===planId,'PROPOSAL_CHANGED','The plan ID does not bind the proposed actions.');
  ensure(proposal.schema==='omo-agent-plan/1'&&proposal.chainId===31337&&proposal.networkIdentity===ctx.network.identityHash&&proposal.marketId===meta.id&&proposal.poolId===meta.poolId&&proposal.vault.toLowerCase()===meta.contracts.vault.address.toLowerCase(),'PROPOSAL_DOMAIN','The proposal belongs to another chain, market or vault.');
  ensure(OPERATOR_ROLES.includes(proposal.role)&&ctx.roles[proposal.role].toLowerCase()===String(proposal.operator).toLowerCase(),'PROPOSAL_SIGNER','The proposal operator is not its declared local identity.');
  if(requireSignature){let signer;try{signer=verifyMessage(message,signature);}catch{throw new BridgeError('SIGNATURE','A valid operator EIP-191 signature is required.');}ensure(signer.toLowerCase()===proposal.operator.toLowerCase(),'SIGNATURE','The signature does not belong to the proposed operator.');}
  const s=await marketState(ctx,meta),{c}=bind(ctx,meta);
  ensure(s.vault.operator.toLowerCase()===proposal.operator.toLowerCase(),'OPERATOR_CHANGED','Only the current accepted operator can execute or rehearse its authority.');
  ensure(s.vault.termsHash===proposal.termsHash&&s.vault.epoch===proposal.operatorEpoch&&s.vault.planNonce===proposal.planNonce,'STALE_TERMS','The mandate terms, operator epoch or plan nonce changed.');
  const clock=await miningClock(ctx,s.blockTimestamp);ensure(clock.baseTimestamp<=proposal.expiry,'PROPOSAL_EXPIRED','This proposal expired under the current local mining clock.');if(checkState)ensure(s.stateHash===proposal.stateHash,'STALE_PROPOSAL','Chain state changed after this proposal. Observe and propose again.');
  const expected=c.vault.interface.encodeFunctionData('executePlan',[proposal.planId,proposal.operatorEpoch,proposal.termsHash,proposal.expiry,proposal.planNonce,proposal.actions.fee,proposal.actions.changes]);ensure(expected===proposal.calldata,'PROPOSAL_CHANGED','Calldata does not match the signed typed plan.');return s;
}
async function executePlan(ctx,meta,proposal,{ephemeral=false}={}){
  const {c}=bind(ctx,meta),signer=ctx.signers[proposal.role];
  const input={to:c.vault.target,data:proposal.calldata};let gasEstimate;
  try{await ctx.provider.call({...input,from:proposal.operator});gasEstimate=await signer.estimateGas(input);}catch(error){throw new BridgeError('PREFLIGHT_REFUSED',describeError(error));}
  const receipt=await tx(ctx,'Execute '+proposal.strategy+' typed agent plan',proposal.role,()=>signer.sendTransaction({...input,gasLimit:gasEstimate*12n/10n+50000n}),{ephemeral});return {proposalId:proposal.id,planId:proposal.planId,gasEstimate:gasEstimate.toString(),receipt};
}
export async function execute(ctx,meta,request){await validateProposal(ctx,meta,request.proposal,{signature:request.signature,requireSignature:true});return executePlan(ctx,meta,request.proposal);}
async function restored(ctx,meta,snapshot,before){const ok=await ctx.provider.send('evm_revert',[snapshot]);ensure(ok,'SNAPSHOT_RESTORE_FAILED','The isolated chain snapshot could not be restored. Stop further actions.');const after=await marketState(ctx,meta),r={beforeHash:before.stateHash,afterHash:after.stateHash,beforeBlockHash:before.blockHash,afterBlockHash:after.blockHash,verified:before.stateHash===after.stateHash&&before.blockHash===after.blockHash};ensure(r.verified,'SNAPSHOT_RESTORE_FAILED','Live chain state differs after the isolated rehearsal. Stop further actions.');return r;}
export async function rehearse(ctx,meta,request){
  const before=await validateProposal(ctx,meta,request.proposal),snapshot=await ctx.provider.send('evm_snapshot',[]),receiptStart=ctx.receipts.length;let result;
  try{const execution=await executePlan(ctx,meta,request.proposal,{ephemeral:true}),expectedMarket=await marketState(ctx,meta),quotes=[];for(const direction of ['quoteIn','quoteOut']){try{quotes.push({ok:true,...await quote(ctx,meta,{direction,amount:meta.config.tradeSize,exactInput:true,role:'trader'})});}catch(error){quotes.push({ok:false,direction,error:{code:error.code||'REFUSED',message:error.message}});}}result={proposalId:request.proposal.id,executable:true,execution,expectedMarket,quotes,refusal:null};}
  catch(error){result={proposalId:request.proposal.id,executable:false,refusal:{code:error.code||'REHEARSAL_REFUSED',message:error.message}};}
  finally{const ephemeralReceipts=ctx.receipts.splice(receiptStart);const restoredState=await restored(ctx,meta,snapshot,before);result={...result,ephemeralReceipts,restoredState,scope:'Isolated local-EVM counterfactual. These temporary transactions were reverted and are not live-chain receipts.'};}
  return result;
}
export async function benchmark(ctx,meta,request){
  const before=await marketState(ctx,meta),role=request.role||relativeRole(ctx,before.vault.operator),selected=String(request.strategy||'inventory'),size=BigInt(meta.config.tradeSize),headroom=BigInt(before.policy.remainingAllowance);
  ensure(before.vault.launched&&!before.policy.paused,'BENCHMARK_STATE','An unpaused launched market is required.');
  const tape=request.tape||[{direction:'quoteIn',amount:(size*2n).toString(),exactInput:true},{direction:'quoteOut',amount:size.toString(),exactInput:true},{direction:'quoteOut',amount:(size*3n).toString(),exactInput:false},{direction:'quoteIn',amount:size.toString(),exactInput:true},{direction:'quoteOut',amount:(headroom+size*3n).toString(),exactInput:false}];
  ensure(Array.isArray(tape)&&tape.length>0&&tape.length<=12,'BENCHMARK_TAPE','Use 1 to 12 explicit trade requests.');for(const order of tape)swapSpec(ctx,meta,order);
  const branches=[];
  for(const strategy of ['passive',selected]){
    const snapshot=await ctx.provider.send('evm_snapshot',[]),start=ctx.receipts.length,steps=[];let branch,restoreEvidence;
    try{
      const initial=await marketState(ctx,meta);let managementGas=0n,tradeGas=0n,successful=0,refused=0;const depthBefore=[];
      for(const direction of ['quoteIn','quoteOut']){try{depthBefore.push({ok:true,...await quote(ctx,meta,{direction,amount:meta.config.tradeSize,exactInput:true})});}catch(error){depthBefore.push({ok:false,direction,error:{code:error.code||'REFUSED',message:error.message}});}}
      for(let i=0;i<=tape.length;i++){
        const p=(await plan(ctx,meta,{strategy,role,parameters:strategy===selected?request.parameters:undefined})).proposal;
        if(p.decision!=='hold'){
          try{const managed=await executePlan(ctx,meta,p,{ephemeral:true});managementGas+=BigInt(managed.receipt.gasUsed);steps.push({kind:'management',strategy,afterOrders:i,proposal:p,result:managed});}
          catch(error){steps.push({kind:'management',strategy,afterOrders:i,proposal:p,error:{code:error.code||'REFUSED',message:error.message}});}
        }else steps.push({kind:'management',strategy,afterOrders:i,proposal:p,decision:'hold'});
        if(i===tape.length)break;
        const order={...tape[i],role:'trader',allowRevert:true};
        const requestedTimestamp=initial.blockTimestamp+(i+1)*60;
        const currentTimestamp=(await ctx.provider.getBlock('latest')).timestamp;
        if(currentTimestamp<requestedTimestamp)await ctx.provider.send('evm_setNextBlockTimestamp',[requestedTimestamp]);
        try{const trade=await swap(ctx,meta,order,{ephemeral:true});tradeGas+=BigInt(trade.receipt.gasUsed);if(trade.receipt.status===1)successful++;else refused++;steps.push({kind:'trade',index:i,request:tape[i],result:trade});}
        catch(error){refused++;steps.push({kind:'trade',index:i,request:tape[i],error:{code:error.code||'REFUSED',message:error.message}});}
      }
      const endTimestamp=initial.blockTimestamp+(tape.length+1)*60;
      if((await ctx.provider.getBlock('latest')).timestamp<endTimestamp){await ctx.provider.send('evm_setNextBlockTimestamp',[endTimestamp]);await ctx.provider.send('evm_mine',[]);}
      const final=await marketState(ctx,meta),depthAfter=[];
      for(const direction of ['quoteIn','quoteOut'])for(const multiple of [1n,5n]){try{depthAfter.push({ok:true,...await quote(ctx,meta,{direction,amount:(BigInt(meta.config.tradeSize)*multiple).toString(),exactInput:true})});}catch(error){depthAfter.push({ok:false,direction,amount:(BigInt(meta.config.tradeSize)*multiple).toString(),error:{code:error.code||'REFUSED',message:error.message}});}}
      const {c}=bind(ctx,meta);const settlement=await tx(ctx,'Ephemeral exit to measure realizable inventory',meta.config.issuerRole,()=>c.vault.connect(ctx.signers[meta.config.issuerRole]).closeAllPositions(0,0,{gasLimit:3_500_000}),{ephemeral:true});const settled=await marketState(ctx,meta);
      const quoteFees=BigInt(settled.inventory.collectedQuoteFees)-BigInt(initial.inventory.collectedQuoteFees),assetFees=BigInt(settled.inventory.collectedAssetFees)-BigInt(initial.inventory.collectedAssetFees),initialValue=BigInt(initial.inventory.totalQuote)+BigInt(initial.inventory.totalAsset),finalValue=BigInt(settled.inventory.totalQuote)+BigInt(settled.inventory.totalAsset),serviceCost=BigInt(final.service.earned)-BigInt(initial.service.earned);
      branch={strategy,initial,final,settled,steps,depthBefore,depthAfter,valuation:{referencePrice:'1',quotePerAsset:'1',source:'Declared synthetic constant reference, equal to the demonstration launch price. It is not an external market oracle.',initialValue:initialValue.toString(),finalValue:finalValue.toString(),grossChange:(finalValue-initialValue).toString(),serviceAdjustedChange:(finalValue-initialValue-serviceCost).toString(),limitation:'The starting principal excludes uncollected historical fees. Fee deltas include any historical fees collected in the branch; they are not attributed entirely to benchmark orders. Endogenous price, arbitrage and external demand are not modeled.'},metrics:{successfulTrades:successful,refusedTrades:refused,managementGas:managementGas.toString(),tradeGas:tradeGas.toString(),exitMeasurementGas:settlement.gasUsed,netOutflowChange:(BigInt(final.policy.netOutflow)-BigInt(initial.policy.netOutflow)).toString(),remainingAllowance:final.policy.remainingAllowance,quoteInventory:settled.inventory.totalQuote,assetInventory:settled.inventory.totalAsset,collectedQuoteFees:quoteFees.toString(),collectedAssetFees:assetFees.toString(),serviceEarnedDelta:serviceCost.toString()},ephemeralReceipts:ctx.receipts.slice(start)};
    }catch(error){branch={strategy,steps,error:{code:error.code||'BRANCH_FAILED',message:error.message},ephemeralReceipts:ctx.receipts.slice(start)};}
    finally{ctx.receipts.splice(start);restoreEvidence=await restored(ctx,meta,snapshot,before);}
    branch.restoredState=restoreEvidence;branches.push(branch);
  }
  return {kind:'controlled-local-counterfactual',selectedStrategy:selected,initialState:before,tape,tapeHash:digest(tape),branches,restoredState:{verified:branches.every(b=>b.restoredState.verified),stateHash:before.stateHash,blockHash:before.blockHash},assumptions:['Both branches begin at the identical live-chain snapshot and receive the same requested order tape and scheduled order times.','The realized price path differs with liquidity and refusals; no exogenous price oracle or organic demand model is supplied.','A strategy may refuse more trades while preserving inventory. No winner or investment return is asserted.','Gas is reported in gas units. Primary service accrual is compared at the same elapsed-chain-time horizon; standby retains its separately disclosed availability retainer.','Each branch closes all positions ephemerally to measure realizable inventory including collected fees; exit gas is separate from operating gas.','The constant one-quote-per-asset valuation is a declared synthetic reference, not an external price or a realized investment return.','No uncapped-control branch or incumbent-manager benchmark is implemented.','All branch transactions are ephemeral and restored before the next branch.']};
}
export async function control(ctx,meta,request){
  const {c}=bind(ctx,meta),action=request.action;let role=request.role|| (action==='claim'?relativeRole(ctx,await c.vault.operator()):meta.config.issuerRole);ensure(ctx.signers[role],'ROLE','Unknown local test identity.');
  if(action==='replace'){
    const before=await marketState(ctx,meta);await tx(ctx,'Issuer activates accepted funded standby',role,()=>c.vault.connect(ctx.signers[role]).activateFallback({gasLimit:600_000}));const after=await marketState(ctx,meta);ensure(before.policy.netOutflow===after.policy.netOutflow,'LEDGER_CHANGED','The handover unexpectedly changed the flow ledger.');return {previousOperator:before.vault.operator,currentOperator:after.vault.operator,netOutflowPreserved:true,oldEpoch:before.vault.epoch,newEpoch:after.vault.epoch};
  }
  if(action==='pause'||action==='resume'){
    await tx(ctx,action==='pause'?'Pause the exact hooked market':'Issuer resumes the exact hooked market',role,()=>c.hook.connect(ctx.signers[role]).setPaused(meta.poolId,action==='pause',{gasLimit:400_000}));return {paused:action==='pause'};
  }
  if(action==='recover'){
    const min0=BigInt(uint(String(request.minReceive0??'0'),'minReceive0',{positive:false})),min1=BigInt(uint(String(request.minReceive1??'0'),'minReceive1',{positive:false}));
    await tx(ctx,'Recover all actual concentrated positions',role,()=>c.vault.connect(ctx.signers[role]).closeAllPositions(min0,min1,{gasLimit:3_500_000}));meta.recoveredAt=new Date().toISOString();save(ctx);return {recovered:true,withdrawalRequired:true};
  }
  if(action==='withdraw'){
    ensure(['asset','quote'].includes(request.token),'TOKEN','Choose asset or quote inventory.');const amount=BigInt(uint(request.amount,'amount')),token=request.token==='asset'?c.asset:c.quote;
    await tx(ctx,'Withdraw idle '+request.token+' to issuer',role,()=>c.vault.connect(ctx.signers[role]).withdraw(token.target,amount,ctx.roles[meta.config.issuerRole],{gasLimit:400_000}));return {withdrawn:amount.toString(),token:request.token,recipient:ctx.roles[meta.config.issuerRole]};
  }
  if(action==='claim'){
    let id=request.agreementId;if(id===undefined){for(let i=0n,n=await c.escrow.nextAgreementId();i<n;i++)if((await c.escrow.agreements(i)).provider.toLowerCase()===ctx.roles[role].toLowerCase()){id=i.toString();break;}}
    ensure(id!==undefined,'AGREEMENT','Select an agreement owned by this operator.');id=uint(String(id),'agreementId',{positive:false});await tx(ctx,'Operator claims earned service retainer',role,()=>c.escrow.connect(ctx.signers[role]).claim(id,{gasLimit:400_000}));return {agreementId:id,role};
  }
  if(action==='endService'){
    requiredRole(ctx,meta,{role},'issuer');
    if(await c.vault.operator()!==ZeroAddress||await c.vault.proposedOperator()!==ZeroAddress)await tx(ctx,'Issuer revokes current operator and ends future primary accrual',role,()=>c.vault.connect(ctx.signers[role]).revokeOperator({gasLimit:500_000}));
    for(let id=0n,n=await c.escrow.nextAgreementId();id<n;id++){const agreement=await c.escrow.agreements(id);if(!agreement.cancelled)await tx(ctx,'Issuer ends future service accrual for agreement '+id,role,()=>c.escrow.connect(ctx.signers[role]).cancelAgreement(id,{gasLimit:400_000}));}
    const state=await marketState(ctx,meta);return {ended:true,earnedClaimsPreserved:true,reserved:state.service.reserved,unreserved:(BigInt(state.balances.escrow.quote)-BigInt(state.service.reserved)).toString(),agreements:state.service.agreements,marketPaused:state.policy.paused,scope:'Ending services does not pause public swaps or recover liquidity. Those remain separate explicit issuer actions.'};
  }
  if(action==='refund'){
    const amount=BigInt(uint(request.amount,'amount'));await tx(ctx,'Issuer refunds unreserved service funds',role,()=>c.escrow.connect(ctx.signers[role]).refundUnreserved(amount,{gasLimit:400_000}));return {refunded:amount.toString()};
  }
  throw new BridgeError('ACTION','Unknown market control action.');
}
export async function events(ctx){
  const from=ctx.network.contracts.manager.deploymentBlock,addresses=Object.values(ctx.network.contracts).concat(ctx.network.markets.flatMap(m=>Object.values(m.contracts))).map(c=>c.address);
  const logs=await ctx.provider.getLogs({fromBlock:from,toBlock:'latest',address:addresses}),interfaces=new Map();for(const item of Object.values(ctx.network.contracts).concat(ctx.network.markets.flatMap(m=>Object.values(m.contracts))))interfaces.set(item.address.toLowerCase(),new Interface(artifact(item.artifact).abi));
  return logs.map(log=>{let decoded=null;try{const e=interfaces.get(log.address.toLowerCase())?.parseLog(log);if(e)decoded={name:e.name,args:Object.fromEntries(e.fragment.inputs.map((v,i)=>[v.name||String(i),typeof e.args[i]==='bigint'?e.args[i].toString():e.args[i]]))};}catch{}return {blockNumber:log.blockNumber,blockHash:log.blockHash,transactionHash:log.transactionHash,logIndex:log.index,address:log.address,topics:Array.from(log.topics),data:log.data,decoded};});
}
export async function dispatch(ctx,request){
  ensure(request&&typeof request==='object'&&!Array.isArray(request),'REQUEST','Use one JSON command object.');const action=request.action||'state';let result={},meta;
  if(action==='bootstrap')result=await bootstrap(ctx);else await load(ctx);
  if(action==='createMarket'){result=await createMarket(ctx,request);meta=marketMeta(ctx,result.marketId);}
  else if(action==='state'||action==='bootstrap'){if(request.marketId)meta=marketMeta(ctx,request.marketId);if(request.includeEvents===true)result.events=await events(ctx);}
  else if(action==='advanceTime'){
    const seconds=int(request.seconds,'seconds',1,604800),before=(await ctx.provider.getBlock('latest')).timestamp;await ctx.provider.send('evm_increaseTime',[seconds]);await ctx.provider.send('evm_mine',[]);const after=(await ctx.provider.getBlock('latest')).timestamp;result={seconds:after-before,before,after,scope:'Explicit local-Anvil time advance affects every market and accepted retainer on this shared chain.'};if(request.marketId)meta=marketMeta(ctx,request.marketId);
  }else if(action!=='createMarket'){
    meta=marketMeta(ctx,request.marketId);await verifyContracts(ctx,meta.contracts,meta.runtimeCodeHashes);
    const handlers={fund,approve,commission,accept,launch,plan,rehearse,execute,quote,swap,benchmark};
    if(handlers[action])result=await handlers[action](ctx,meta,request);else result=await control(ctx,meta,request);
  }
  const markets=[];for(const item of ctx.network.markets)markets.push(await marketState(ctx,item));const market=meta?markets.find(m=>m.id===meta.id):null;
  return {ok:true,action,network:snapPublic(ctx.network),markets,market,result,receipts:ctx.receipts};
}
