/* Deploy the existing contract bundle for an issuer registered by this local desk. */
import {AbiCoder,Contract,ContractFactory,keccak256} from './vendor/ethers-6.16.0.mjs';
import {randomUUID} from 'node:crypto';
import {artifact,writeJSON} from './artifacts.mjs';
import * as net from '../contracts/scripts/network.mjs';

export const validIssuer=role=>typeof role==='string' && /^issuer_[0-9a-f]{24}$/.test(role);

export async function createForNamedIssuer(ctx,wallet,config,expectedAddress){
  const role=config.issuerRole;
  if(!validIssuer(role))throw new Error('Unknown local issuer scope');
  const issuer=await wallet.namedIssuer(role,false);
  if(issuer.toLowerCase()!==String(expectedAddress).toLowerCase())throw new Error('The issuer signer differs from the registered address.');
  if(Object.entries(ctx.roles).some(([key,address])=>key!==role&&address.toLowerCase()===issuer.toLowerCase()))throw new Error('Issuer wallet collides with another role');
  if(ctx.network.namedIssuers?.[role] && ctx.network.namedIssuers[role]!==issuer)throw new Error('Original issuer wallet is required');
  if(!/^[A-Za-z][A-Za-z0-9]{1,11}$/.test(config.symbol)||!config.name||config.name.length>80)throw new Error('Invalid named issuer market configuration');
  for(const k of ['assetInventory','quoteInventory','flowBudget','tradeSize','serviceBudget']){
    if(!/^[0-9]+$/.test(config[k])||BigInt(config[k])>=2n**96n||(k!=='flowBudget'&&BigInt(config[k])===0n))throw new Error('Invalid market amount');
  }
  if(config.minTick!==-12000||config.maxTick!==12000||![config.minFee,config.initialFee,config.maxFee].every(Number.isInteger)||
     config.minFee<0||config.maxFee>100000||config.initialFee<config.minFee||config.initialFee>config.maxFee||
     !Number.isInteger(config.serviceSeconds)||config.serviceSeconds<600||config.serviceSeconds>2592000)throw new Error('Unexpected commissioned market constraints');
  (ctx.network.namedIssuers??={})[role]=issuer;
  ctx.network.roles={...ctx.roles};
  const gasSeed=10n**18n;
  const balance=await ctx.provider.getBalance(issuer);
  if(balance<gasSeed){
    await net.tx(ctx,'Fund named issuer with private test gas','curator',()=>ctx.signers.curator.sendTransaction({to:issuer,value:gasSeed-balance}));
  }
  const contracts={},codes={};
  async function deploy(key,kind,args){
    const factory=new ContractFactory(artifact(kind).abi,artifact(kind).bytecode.object,ctx.signers[role]);
    let contract;
    const receipt=await net.tx(ctx,'Deploy '+kind,role,async()=>{contract=await factory.deploy(...args);return contract.deploymentTransaction();});
    const address=await contract.getAddress();
    contracts[key]={artifact:kind,address,deploymentBlock:receipt.blockNumber};
    codes[key]=keccak256(await ctx.provider.getCode(address));
    return address;
  }
  const id='market-'+randomUUID().slice(0,12), uid=net.digest({network:ctx.network.identityHash,id});
  const supply=BigInt(config.assetInventory)*4n;
  const asset=await deploy('asset','LaunchAsset',[config.name,config.symbol,issuer,supply]), shared=ctx.network.contracts;
  const pair=[asset,shared.quote.address].sort((a,b)=>BigInt(a)<BigInt(b)?-1:1);
  const key=[...pair,0x800000,60,shared.hook.address],poolId=keccak256(AbiCoder.defaultAbiCoder().encode(['tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)'],[key]));
  const ordered=pair[0]===asset?[config.assetInventory,config.quoteInventory]:[config.quoteInventory,config.assetInventory];
  const vault=await deploy('vault','IssuerVault',[shared.manager.address,issuer,shared.registry.address,key,config.minTick,config.maxTick,2n**120n,...ordered]);
  const escrow=await deploy('escrow','ServiceEscrow',[issuer,shared.quote.address]);
  const directory=new Contract(shared.directory.address,artifact('MarketDirectory').abi,ctx.signers.curator);
  await net.tx(ctx,'Register discoverable market bundle','curator',()=>directory.register(uid,asset,vault,escrow,net.digest(config)));
  const origination={template:'finite-issuer-launch',totalSupply:String(supply),issuedTo:issuer,distribution:'Finite issuance to the registered local owner. Funded test allocations are separate from external demand.'};
  ctx.network.markets.push({id,uid,name:config.name,symbol:config.symbol,config,contracts,poolId,poolKey:key,quoteDecimals:6,assetDecimals:6,
    createdAt:new Date().toISOString(),createdBlock:contracts.asset.deploymentBlock,runtimeCodeHashes:codes,commission:null,origination});
  writeJSON(ctx.paths.network,ctx.network);
  return {marketId:id,origination};
}
