import assert from 'node:assert/strict';
import test from 'node:test';
import { proofOfReceipt } from './recover-elysium-receipts.mjs';

const hash=(part)=>'0x'+part.repeat(64);
const manager='0xe2e105d3f7209a9da11f83ccf3e7398a753823f1';
const blockHash=hash('a'),txHash=hash('b'),rawTopics=[hash('e')],rawData=hash('f');
const header={hash:blockHash,number:20};
const witness={chainId:99901,manager,blockHash,blockNumber:20,transactionHash:txHash,logIndex:7,rawTopics,rawData};
const log={address:manager,blockHash,blockNumber:'0x14',transactionHash:txHash,logIndex:'0x7',topics:rawTopics,data:rawData};
const entry={blockHash,blockNumber:20,txHash,events:[witness]};
const receipt={status:'0x1',blockHash,blockNumber:'0x14',transactionHash:txHash,logs:[log]};

test('Elysium original recovery binds full receipt logs and each expected coordinate',()=>{
  assert(proofOfReceipt(receipt,header,entry));
  assert(!proofOfReceipt({...receipt,logs:[{...log,data:hash('c')}]},header,entry));
  assert(!proofOfReceipt({...receipt,logs:[log,{...log,logIndex:'0x8',transactionHash:hash('c')}]},header,entry));
  assert(!proofOfReceipt({...receipt,logs:[log,{...log,logIndex:'0x8',removed:true}]},header,entry));
  assert(!proofOfReceipt({...receipt,logs:[log,log]},header,entry));
  assert(!proofOfReceipt(receipt,{...header,hash:hash('c')},entry));
  assert(!proofOfReceipt(receipt,header,{...entry,events:[witness,{...witness,logIndex:8}]}));
});
