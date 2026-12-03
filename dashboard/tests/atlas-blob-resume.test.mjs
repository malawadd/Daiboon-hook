import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {getFunctionName} from 'convex/server';
import {nativeEvidenceStore} from '../atlas/blob-store.mjs';

test('a transient standalone file failure retries the same original with a fresh native upload URL',async t=>{
  const bytes=Buffer.alloc(70_000,13);
  const hash=createHash('sha256').update(bytes).digest('hex');
  const requests=[],confirmed=[];
  let issued=0;
  const client={mutation:async(ref,args)=>{
    if(getFunctionName(ref)==='atlasFiles:prepare'){
      assert.deepEqual(args.hashes,[hash]);
      return [{sha:hash,url:'http://127.0.0.1/upload/'+ ++issued}];
    }
    assert.equal(getFunctionName(ref),'atlasFiles:confirm');
    confirmed.push(...args.files);
  }};
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    requests.push(url.pathname);
    assert.deepEqual(options.body,bytes);
    return requests.length===1?new Response(null,{status:503}):Response.json({storageId:'retained-original'});
  });
  await nativeEvidenceStore(client,'test',{pack:false}).save(new Map([[hash,{bytes}]]));
  assert.deepEqual(requests,['/upload/1','/upload/2']);
  assert.deepEqual(confirmed,[{sha:hash,storage:'retained-original'}]);
});

test('a resumed catalog checks deduplicated native file pages before preparing any uploads',async()=>{
  const hashes=Array.from({length:300},(_,i)=>i.toString(16).padStart(64,'0'));
  const calls=[];
  const client={query:async(_query,{after})=>{
    calls.push(after);
    return after===null?{hashes:hashes.slice(0,256),next:hashes[255]}:{hashes:hashes.slice(256),next:null};
  },mutation:async()=>assert.fail('Previously confirmed evidence should not be uploaded again')};
  const progress=[];
  const files=new Map(hashes.map(hash=>[hash,{path:'no disk read necessary'}]));
  assert.equal(await nativeEvidenceStore(client,'test').save(files,undefined,(done,total)=>progress.push([done,total])),300);
  assert.deepEqual(calls,[null,hashes[255]]);
  assert.deepEqual(progress,[[300,300]]);
});
