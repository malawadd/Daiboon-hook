import test from 'node:test';
import assert from 'node:assert/strict';
import {artifactDigest} from '../atlas/archive.mjs';
import {inspectHistoryReceipt,receiptWitness} from '../atlas/event-history.mjs';

test('archived activity exposes the exact local receipt only when its log, bytes and block all reconcile',async()=>{
  const blockHash='0x'+'a'.repeat(64),transactionHash='0x'+'b'.repeat(64),manager='0x'+'c'.repeat(40);
  const event={id:'log:1:test:2',chainId:1,blockNumber:19,blockHash,transactionHash,manager,logIndex:2,rawData:'0xaa',rawTopics:['0x11']};
  const log={address:manager,logIndex:'0x2',topics:['0x11'],data:'0xaa'};
  const packet={chainId:1,source:'local test fixture',header:{number:19,hash:blockHash},receipt:{blockHash,transactionHash,logs:[log]}};
  const archive='0'.repeat(64)+'/1000000000';
  const row={...event,receiptHash:artifactDigest(packet)};
  assert.equal(receiptWitness(event,packet),log);
  assert.equal(receiptWitness({...event,rawData:'0xff'},packet),null);
  const store={bytes:async hash=>hash===row.receiptHash?Buffer.from(JSON.stringify(packet)):null};
  const result=await inspectHistoryReceipt('absent-archive-test-directory',archive,[row],row.id,store);
  assert.equal(result.status,'verified');
  assert.equal(result.logIndex,2);
  assert.equal((await inspectHistoryReceipt('.',archive,[event],event.id,store)).status,'unavailable');
  await assert.rejects(inspectHistoryReceipt('.',archive,[row],'different-event',store),{status:404});
  await assert.rejects(inspectHistoryReceipt('.',archive,[{...row,blockHash:transactionHash}],row.id,store),{status:409});
});
