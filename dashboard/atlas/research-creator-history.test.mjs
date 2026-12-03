import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { artifactDigest, writeArtifact } from './archive.mjs';
import { createAtlasService } from './edition.mjs';
import { creatorReceiptFile, creatorScanCoverage, readCreatorHistory } from './research-creator-history.mjs';

test('creator scan coverage counts successful zero-result ranges and leaves exact holes',()=>{
  assert.deepEqual(creatorScanCoverage(100,110,[{first:106,last:110,count:0},{first:100,last:103,count:3}]),{
    first:100,last:110,blocks:11,covered:9,spans:[{first:100,last:103,count:3},{first:106,last:110,count:0}],gaps:[{first:104,last:105}],
  });
  assert.deepEqual(creatorScanCoverage(100,110,[]).gaps,[{first:100,last:110}]);
  assert.equal(creatorScanCoverage(100,110,[{first:100,last:103},{first:103,last:109}]),null);
});

test('creator history isolates the range scan from the individually verified local receipt',async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'atlas-creator-')),root=join(workspace,'atlas');
  t.after(()=>rm(workspace,{recursive:true,force:true}));
  const hash=character=>'0x'+character.repeat(64),address=character=>'0x'+character.repeat(40);
  const timestamp=1800000000,blockHash=hash('4'),transactionHash=hash('5'),manager=address('6');
  const core={address:manager,logIndex:'0x1',topics:[hash('7'),hash('8')],data:hash('9'),blockHash,transactionHash,removed:false};
  const receipt={source:'Independent Ethereum receipt capture',chainId:1,header:{number:100,hash:blockHash,timestamp},receipt:{
    transactionHash,blockHash,status:'0x1',logs:[core],
  }};
  const receiptHash=artifactDigest(receipt);
  await writeArtifact(creatorReceiptFile(root,receiptHash),receipt);
  const sample={id:'log:1:'+transactionHash+':1',event:'Swap',chainId:1,manager,blockNumber:100,timestamp,blockHash,transactionHash,
    logIndex:1,original:core,rawTopics:core.topics,rawData:core.data,receiptHash};
  const event={id:'log:1:'+transactionHash+':2',event:'CreatorFeeTaken',timestamp,amountRaw:'0',original:{topics:[hash('b')],data:hash('0')}};
  const history=async row=>{
    const sha=artifactDigest([row]);
    await writeArtifact(join(root,'event-library',sha.slice(0,2),sha+'.json'),[row]);
    return {count:1,days:{},chunks:[{sha,newest:timestamp,oldest:timestamp,count:1}]};
  };
  const archive={history:await history(event),receipts:await history(sample)};
  assert.deepEqual((await readCreatorHistory(root,archive,'creator-fees',0)).events,[event]);
  assert.equal((await readCreatorHistory(root,archive,'creator-receipts',0,null,sample.id)).original.status,'verified');
  await assert.rejects(readCreatorHistory(root,archive,'creator-fees',0,null,sample.id),{status:404});
  const snapshot='2026-12-02-5ab2df19';
  const edition={id:snapshot,status:'draft',cutoff:'2026-12-02T17:09:05Z',manifest:{range:{from:0,to:timestamp},asOf:timestamp}};
  const client={query:async(_,args)=>{
    if(args.kind==='detail'){
      assert.equal(args.item,'1:'+address('a'));
      return {detail:{creatorFeeArchive:archive}};
    }
    assert.equal(args.id,snapshot);
    return edition;
  }};
  const service=createAtlasService({dataDir:workspace,client});
  const response=await service.read(new URLSearchParams({view:'history',snapshot,chain:'1',address:address('a'),collection:'creator-fees'}));
  assert.equal(response.collection,'creator-fees');
  assert.deepEqual(response.events,[event]);
  await writeArtifact(creatorReceiptFile(root,receiptHash),{...receipt,source:'altered'});
  await assert.rejects(readCreatorHistory(root,archive,'creator-receipts',0,null,sample.id),{status:409});
});
