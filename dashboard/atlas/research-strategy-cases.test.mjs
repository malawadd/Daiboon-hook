import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AbiCoder, id as signature, keccak256 } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { eventTopics } from '../indexer/events.mjs';
import { buildStrategyCases } from './research-strategy-cases.mjs';

const coder=AbiCoder.defaultAbiCoder();
const address=char=>'0x'+char.repeat(40);
const hash=char=>'0x'+char.repeat(64);
const hook=address('a'),manager=address('b'),strategy=address('c'),token=address('d'),taker=address('e'),native=address('0');
const chainId=43114,id=chainId+':'+hook,keyType='(address,address,uint24,int24,address)';
const receiptHash=hash('1'),receiptBlock=hash('2'),configHash=hash('3'),configBlock=hash('4');
const key=[native,token,3000,60,hook];
const poolId=keccak256(coder.encode([keyType],[key]));
const word=(type,value)=>coder.encode([type],[value]);
const addressTopic=value=>word('address',value);
const swapData=(a,b)=>coder.encode(['int128','int128','uint160','uint128','int24','uint24'],[a,b,1,1,0,3000]);

function packet(){
  const log=(index,address,topics,data)=>({logIndex:'0x'+index.toString(16),address,topics,data,transactionHash:receiptHash,
    blockNumber:100,blockHash:receiptBlock,removed:false});
  const move=(index,from,to,amount)=>log(index,token,[signature('Transfer(address,address,uint256)'),addressTopic(from),addressTopic(to)],word('uint256',amount));
  const receipt={transactionHash:receiptHash,blockHash:receiptBlock,blockNumber:100,transactionIndex:1,status:1,logs:[
    log(11,manager,[eventTopics.Swap,poolId,addressTopic(taker)],swapData(-20,123)),
    move(12,manager,hook,12),
    log(13,hook,[signature('FeesCollected(bytes32,uint256,bool)'),poolId],coder.encode(['uint256','bool'],[12,false])),
    log(14,manager,[eventTopics.Swap,poolId,addressTopic(hook)],swapData(7,-12)),
    move(15,hook,manager,12),
    log(16,strategy,[signature('FeesReceived(uint256)')],word('uint256',7)),
    log(17,hook,[signature('FeesSentToStrategy(uint256)')],word('uint256',7)),
  ]};
  const archived={receipt,rpcUrl:'https://example.org',block:{hash:receiptBlock,number:100,timestamp:1000},coreIndex:11,feeIndex:13,
    allowedReceipt:{address:hook,topics:[signature('PoolAllowed(bytes32,bool)'),poolId],data:word('bool',true),
      transactionHash:configHash,blockHash:configBlock,blockNumber:90},configuredTransaction:{result:{chainId,
        input:signature('setPoolAllowed('+keyType+',bool)').slice(0,10)+coder.encode([keyType,'bool'],[key,true]).slice(2),
        hash:configHash,blockHash:configBlock,blockNumber:90,to:hook}}};
  return {archive:{chainId,pinned:200,result:[{id,receipts:[archived]}]},raw:receipt,
    state:{pinned:200,rows:[{id,runtimeSha256:'6'.repeat(64),
      returns:{'AVAX()':{decoded:native},'manager()':{decoded:manager},'strategyManager()':{decoded:strategy}}}]}};
}

test('the Strategy example re-decodes the charge, conversion and counterpart logs as distinct stages',()=>{
  const {archive,state}=packet();
  const [result]=buildStrategyCases(id,archive,state);
  assert.equal(result.poolId,poolId);
  assert.deepEqual(result.flows.map(f=>[f.stage,f.asset,f.amountRaw]),[
    ['charge',token,'12'],['conversion',native,'7'],['forwarding',native,'7'],
  ]);
  const reported=result.flows.at(-1);
  assert.equal(reported.proofStatus,'receipt-observed');
  assert.equal(reported.recipient,strategy);
  assert.deepEqual(reported.logIndexes,[16,17]);
});

test('an unequal fee transfer or false pool identity cannot publish a Strategy conversion',()=>{
  const {archive,state,raw}=packet();
  raw.logs[1].data=word('uint256',13);
  assert.deepEqual(buildStrategyCases(id,archive,state),[]);
  raw.logs[1].data=word('uint256',12);
  archive.result[0].receipts[0].allowedReceipt.topics[1]=hash('f');
  assert.deepEqual(buildStrategyCases(id,archive,state),[]);
});

test('a forwarding event becomes a paid native call only with a matching successful trace',()=>{
  const {archive,state}=packet();
  const call={chainId,blockNumber:100,txHash:receiptHash,txIndex:1,timestamp:new Date(1000e3).toISOString(),opIndex:26,
    type:'CALL',status:true,value:'7',from:hook,to:strategy,methodId:signature('receiveFees(uint256)').slice(0,10)};
  const payment={chainId,rows:[{id,tx:receiptHash,receiptBlockHash:receiptBlock,runtimeMatches:true,
    runtimeHash:state.rows[0].runtimeSha256,expectedNative:'7',feeRaw:'12',actualRecipient:strategy,
    recipient:{result:addressTopic(strategy)},trace:{items:[call]},traceUrl:'https://example.org/trace'}]};
  const [paid]=buildStrategyCases(id,archive,state,payment);
  assert.equal(paid.flows.at(-1).stage,'transfer');
  assert.equal(paid.traces[0].index,26);
  call.to=taker;
  const [unpaid]=buildStrategyCases(id,archive,state,payment);
  assert.equal(unpaid.flows.at(-1).stage,'forwarding');
  assert.equal(unpaid.traces.length,0);
});
