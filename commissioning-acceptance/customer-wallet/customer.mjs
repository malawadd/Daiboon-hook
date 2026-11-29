#!/usr/bin/env node
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {AbiCoder,Interface,Transaction,getAddress,keccak256} from './vendor/ethers-6.16.0.mjs';
import {createWallet,getPassword,unlock,savePrivate} from './transport.mjs';

const {positionals,values:v}=parseArgs({allowPositionals:true,options:Object.fromEntries(['wallet','password-file','market','ticket','out','amount','minimum','step','side'].map(k=>[k,{type:'string'}]))});
const check=(c,m)=>{if(!c)throw Error(m);};
const read=async file=>JSON.parse(await readFile(file,'utf8'));
const eq=(a,b)=>getAddress(a)===getAddress(b);
const router=new Interface(['function swap((address,address,uint24,int24,address),(bool,int256,uint160),uint256,uint256,uint256) returns (int256)']);
const erc20=new Interface(['function approve(address,uint256) returns (bool)']);
async function main(){
  const [cmd]=positionals;
  if(!cmd||cmd==='help')return 'Commands: keygen, sign-faucet, sign. See README.md.';
  check(['keygen','sign-faucet','sign'].includes(cmd),'Unknown command.');
  check(v.wallet,'Supply --wallet file');const pass=await getPassword(v['password-file']);
  if(cmd==='keygen')return {address:await createWallet(v.wallet,pass)};
  const wallet=await unlock(v.wallet,pass),m=await read(v.market);
  check(m.chainId===31337&&eq(m.customer,wallet.address)&&/^0x[0-9a-f]{64}$/i.test(m.network),'Unexpected customer or network.');
  const [c0,c1,fee,ticks,hook]=m.poolKey;
  check(BigInt(c0)<BigInt(c1)&&BigInt(hook)!==0n&&Number(fee)===0x800000&&Number(ticks)===60,'Unexpected MandateHook pool key.');
  check([c0,c1].some(c=>eq(c,m.asset))&&[c0,c1].some(c=>eq(c,m.quoteToken))&&!eq(m.asset,m.quoteToken),'Market assets differ.');
  check(keccak256(AbiCoder.defaultAbiCoder().encode(['tuple(address,address,uint24,int24,address)'],[m.poolKey]))===m.poolId,'Market key and pool ID differ.');
  check(v.out,'Supply a new --out file.');
  if(cmd==='sign-faucet'){
    const message=['Open Market Operators | private customer faucet v1','Private chain 31337',m.network,m.poolId,wallet.address,'Request one grant of 1000 test dUSD and 0.01 test ETH.'].join('\n');
    check(m.faucetMessage===message,'Unexpected faucet request.');await savePrivate(v.out,{wallet:wallet.address,signature:await wallet.signMessage(message)});return {output:v.out,wallet:wallet.address};
  }
  const i=await read(v.ticket),t=Transaction.from(i.unsignedTransaction);
  check(i.step===v.step&&['approve','swap'].includes(v.step)&&['buy','sell'].includes(v.side),'Specify expected --step and --side.');
  check(/^[1-9][0-9]*$/.test(v.amount)&&i.amount===v.amount,'Check the exact --amount in base units.');
  check(i.network===m.network&&i.poolId===m.poolId&&i.marketId===m.marketId&&eq(i.customer,wallet.address)&&eq(i.router,m.router)&&eq(i.asset,m.asset)&&eq(i.quoteToken,m.quoteToken),'Ticket belongs to a different customer, market or network.');
  const now=Math.floor(Date.now()/1000);
  check(i.expiresAt>now&&i.expiresAt<=now+305,'Ticket expired or invalid validity period.');
  check(t.chainId===31337n&&t.type===2&&t.value===0n&&t.unsignedHash===i.unsignedHash&&t.gasLimit<=2000000n&&t.gasLimit*t.maxFeePerGas<=10n**16n,'Unexpected envelope or excessive gas cost.');
  const buy=v.side==='buy',input=buy?m.quoteToken:m.asset;
  check(i.direction===(buy?'quoteIn':'quoteOut'),'Wrong buy/sell direction.');
  if(v.step==='approve'){
    check(eq(t.to,input),'Wrong approval token.');
    check(t.data===erc20.encodeFunctionData('approve',[m.router,v.amount]),'Approval differs from the chosen router and exact amount.');
  }else{
    check(eq(t.to,m.router)&&/^[1-9][0-9]*$/.test(v.minimum)&&i.minimum===v.minimum,'Check the exact --minimum in output base units.');
    const windowEnd=Math.max(now,m.chainClock+Math.max(0,now-m.readAt))+310;
    check(BigInt(i.output)>=BigInt(v.minimum)&&Number.isSafeInteger(i.deadline)&&i.deadline>=now&&i.deadline<=windowEnd,'Invalid output floor or deadline. Refresh the market descriptor if the private chain clock changed.');
    const z=eq(c0,input),price=z?4295128740n:1461446703485210103287273052203988822378723970341n;
    check(t.data===router.encodeFunctionData('swap',[m.poolKey,[z,-BigInt(v.amount),price],v.amount,v.minimum,i.deadline]),'Router calldata differs from the intended swap.');
  }
  const raw=await wallet.signTransaction(i.unsignedTransaction);
  await savePrivate(v.out,{wallet:wallet.address,intent_id:i.id,raw_transaction:raw});
  return {output:v.out,wallet:wallet.address,transactionHash:Transaction.from(raw).hash};
}
try{const result=await main();console.log(typeof result==='string'?result:JSON.stringify(result,null,2));}catch(e){console.error(e.message);process.exitCode=1;}
