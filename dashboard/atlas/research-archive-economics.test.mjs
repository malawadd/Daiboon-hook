import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AbiCoder, Interface, keccak256 } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { contentHash } from './edition-capture.mjs';
import { archiveEconomicCases } from './research-archive-economics.mjs';

const zero='0x'+'0'.repeat(40), sample='0xa0b0d2d00fd544d8e0887f1a3cedd6e24baf10cc';
const who=character=>'0x'+character.repeat(40), hash=character=>'0x'+character.repeat(64);
const manager=who('1'), coin=who('2'), recipient=who('3'), sender=who('4');
const key=[zero,coin,0,1,sample];
const poolId=keccak256(AbiCoder.defaultAbiCoder().encode(['tuple(address,address,uint24,int24,address)'],[key]));
const blockHash=hash('2'), transactionHash=hash('3');
const events=new Interface([
  'event Initialize(bytes32 indexed id,address indexed currency0,address indexed currency1,uint24 fee,int24 tickSpacing,address hooks,uint160 sqrtPriceX96,int24 tick)',
  'event Transfer(address caller,address indexed from,address indexed to,uint256 indexed id,uint256 amount)',
  'event HookFeeReinvested(bytes32 indexed poolId,address indexed sender,uint128 fee0,uint128 fee1)',
  'event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)',
  'event FeeTaken(bytes32 indexed id,address currency,uint256 amount)',
  'event Registered(bytes32 indexed id,address splitter,uint16 feeBps,bool quoteIsCurrency0,int24 edgeTick)',
]);

function fixture() {
  const id='130:'+sample;
  const target={ file:'src/Spot.sol',sha256:'a'.repeat(64),compilationId:'c',startLine:1,endLine:2 };
  const index={ byDeployment:{[id]:'c'},byCompilation:{c:{sources:[target]}} };
  const initial=events.encodeEventLog('Initialize',[poolId,zero,coin,0,1,sample,1,0]);
  const makeLog=(name,address,index,values)=>({...events.encodeEventLog(name,values),address,
    blockNumber:'0x80',blockHash,transactionHash,logIndex:'0x'+index.toString(16),removed:false});
  const logs=[makeLog('Transfer',manager,44,[sample,zero,recipient,BigInt(coin),57]),
    makeLog('HookFeeReinvested',sample,45,[poolId,sender,0,57]),makeLog('Swap',manager,46,[poolId,sender,1000,-900,1,1,0,1702])];
  const receipt={chainId:130,source:'test',header:{hash:blockHash,number:128,timestamp:512},
    receipt:{status:'0x1',blockHash,blockNumber:'0x80',transactionHash,logs}};
  const transaction={receipt,receiptSha256:contentHash(receipt),pool:{manager,poolId,currency0:zero,currency1:coin,fee:0,tickSpacing:1,
    rawTopics:initial.topics,rawData:initial.data,blockNumber:100,explorerUrl:'https://uniscan.xyz/tx/'+hash('4')},
    witness:{transactionHash,blockHash,manager,logIndex:46,blockNumber:128,timestamp:512,rawTopics:logs[2].topics,rawData:logs[2].data}};
  return {id,index,input:{deployments:{[id]:{kind:'spot',source:target,transactions:[transaction]}}},transaction};
}

test('archive input-fee evidence binds the claim, asset, source and swap rather than assuming reinvestment',()=>{
  const {id,input,index}=fixture();
  const result=archiveEconomicCases(id,input,index);
  const flow=result.cases[0].flows[0];
  assert.equal(flow.amountRaw,'57');
  assert.equal(flow.asset,coin);
  assert.equal(flow.recipient,recipient);
  assert.equal(flow.stage,'accumulation');
  assert.match(flow.scope,/Liquidity growth and redemption require their own evidence/);
  assert(result.provenance.some(item=>item.poolId===poolId));
  const unlinked=structuredClone(index);
  unlinked.byDeployment[id]='different';
  assert.equal(archiveEconomicCases(id,input,unlinked),null);
});

test('archive receipt rejects an unrelated claim operator after the envelope is rehashed',()=>{
  const {id,input,index,transaction}=fixture();
  const log=transaction.receipt.receipt.logs[0];
  log.data=events.encodeEventLog('Transfer',[who('5'),zero,recipient,BigInt(coin),57]).data;
  transaction.receiptSha256=contentHash(transaction.receipt);
  assert.equal(archiveEconomicCases(id,input,index),null);
});

test('Pangea archive mints reconcile with the registered rate and direction-specific fee basis',()=>{
  const hook='0x8e1bf182a2a1fedf9850379127d4535f18ea68cc';
  const id='56:'+hook, initTx=hash('4'), initBlock=hash('5');
  const poolId=keccak256(AbiCoder.defaultAbiCoder().encode(['tuple(address,address,uint24,int24,address)'],[[zero,coin,0,60,hook]]));
  const log=(name,address,index,v,hash,tx,number)=>({...events.encodeEventLog(name,v),address,
    blockHash:hash,transactionHash:tx,blockNumber:number,logIndex:'0x'+index.toString(16),removed:false});
  const wrap=(hash,tx,number,timestamp,logs)=>({chainId:56,source:'test',header:{hash,number,timestamp},
    receipt:{status:'0x1',blockHash:hash,blockNumber:number,transactionHash:tx,logs}});
  const registered=log('Registered',hook,10,[poolId,recipient,100,true,-660],initBlock,initTx,100);
  const initialized=log('Initialize',manager,12,[poolId,zero,coin,0,60,hook,1,-661],initBlock,initTx,100);
  const initial=wrap(initBlock,initTx,100,500,[registered,initialized]);
  const pool={manager,poolId,currency0:zero,currency1:coin,fee:0,tickSpacing:60,blockNumber:100,blockHash:initBlock,timestamp:500,
    logIndex:12,rawTopics:initialized.topics,rawData:initialized.data,transactionHash:initTx,explorerUrl:'https://bscscan.com/tx/'+initTx};
  const inputs=[[32294484300318003n,322944843003180n,20,21],[-21946826294935501n,221685114090257n,22,20],
    [-29149865201643489n,294443082844883n,20,21]];
  const transactions=inputs.map(([delta,fee,swapIndex,mintIndex],i)=>{
    const tx=hash(String(i+6));
    const swap=log('Swap',manager,swapIndex,[poolId,sender,delta,delta>0n?-9n:9n,1,1,0,0],blockHash,tx,128);
    const mint=log('Transfer',manager,mintIndex,[hook,zero,hook,0,fee],blockHash,tx,128);
    const feeTaken=log('FeeTaken',hook,mintIndex+1,[poolId,zero,fee],blockHash,tx,128);
    const receipt=wrap(blockHash,tx,128,512,[swap,mint,feeTaken]);
    return {receipt,receiptSha256:contentHash(receipt),pool,witness:{transactionHash:tx,blockHash,manager,logIndex:swapIndex,blockNumber:128,
      timestamp:512,rawTopics:swap.topics,rawData:swap.data}};
  });
  const registration={receipt:initial,receiptSha256:contentHash(initial)};
  const input={deployments:{[id]:{kind:'pangea',source:{file:'Pangea.sol',sha256:hash('a').slice(2),compilationId:'test',startLine:398,endLine:512},
    registration,transactions}}};
  const checked=archiveEconomicCases(id,input);
  assert.equal(checked.cases.length,4);
  assert(checked.cases.slice(0,3).every(row=>row.flows.length===1&&row.flows[0].stage==='accumulation'&&row.flows[0].recipient===hook));
  assert.deepEqual(checked.cases.slice(0,3).map(row=>row.flows[0].amountRaw),inputs.map(row=>String(row[1])));
  assert.match(checked.cases[0].flows[0].formula,/32294484300318003 × 100 \/ 10000/);
  assert.match(checked.cases[1].flows[0].formula,/22168511409025758 × 100 \/ 10000/);
  assert.match(checked.cases[2].flows[0].formula,/29149865201643489 × 100 \/ 9900/);
  assert.deepEqual(checked.cases[2].relatedCaseIds,[checked.cases[3].id]);
  assert.equal(checked.cases[3].logs[0].decoded.splitter,recipient);
  registered.data=events.encodeEventLog('Registered',[poolId,recipient,200,true,-660]).data;
  registration.receiptSha256=contentHash(initial);
  assert.equal(archiveEconomicCases(id,input),null);
});
