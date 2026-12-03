import assert from 'node:assert/strict';
import test from 'node:test';
import {bscReceiptsRoot,verifiedBscBlockReceipts} from './recover-bsc-receipts.mjs';

const blockHash='0x'+'1'.repeat(64);
const txHash='0x'+'2'.repeat(64);
const log={blockHash,blockNumber:'0x2',transactionHash:txHash,transactionIndex:'0x0',logIndex:'0x0',
  address:'0x'+'3'.repeat(40),topics:['0x'+'4'.repeat(64)],data:'0x'+'5'.repeat(64)};
const receipt={blockHash,blockNumber:'0x2',transactionHash:txHash,transactionIndex:'0x0',type:'0x2',status:'0x1',
  cumulativeGasUsed:'0x5300',logsBloom:'0x'+'00'.repeat(256),logs:[log]};
const header={hash:blockHash,number:'0x2',receiptsRoot:bscReceiptsRoot([receipt]),transactions:[txHash]};

test('BSC recovery rejects an incomplete block receipt set or tampered event bytes',()=>{
  assert.deepEqual(verifiedBscBlockReceipts(header,[receipt]),[receipt]);
  assert.throws(()=>verifiedBscBlockReceipts(header,[]),/incomplete canonical/i);
  const changed={...receipt,logs:[{...log,data:'0x'+'6'.repeat(64)}]};
  assert.throws(()=>verifiedBscBlockReceipts(header,[changed]),/canonical receipts root/i);
});
