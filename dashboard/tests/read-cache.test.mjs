import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardReader } from '../read.mjs';
import { retryDashboardRead } from '../storage/client.mjs';

test('a new chain directory page can reuse the completed overview during a long update',async()=>{
  const time=Date.UTC(2026,11,1)/1000,at=Date.now()-65_000;
  const ethereum='0x'+'1'.repeat(40),base='0x'+'2'.repeat(40);
  let changing=false;
  const storage={
    async *rangePages(){},
    async withSnapshot(run){
      if(changing)throw Error('The previous native timestamp expired');
      return run({at,stamp:1,async read(){return null;},async *pages(kind){
        if(kind==='hookTotals'){
          yield {chainId:1,hook:ethereum,pools:3,first:time,last:time};
          yield {chainId:8453,hook:base,pools:4,first:time,last:time};
        }
      }});
    },
    isChanging:()=>changing,
    publishedStamp:()=>changing?2:1,
  };
  const memory={managers:new Map(),profiles:new Map(),state:new Map(),revision:0,storage};
  const read=dashboardReader(memory,()=>time);
  const completed=await read(new URLSearchParams({view:'overview'}));
  assert.equal(completed.totals.pools,7);
  changing=true;
  const directory=await read(new URLSearchParams({view:'directory',scope:'attached',chain:'1'}));
  assert.equal(directory.projectionAsOf,completed.projectionAsOf);
  assert.equal(directory.total,1);
  assert.deepEqual(directory.hooks.map(hook=>[hook.address,hook.pools]),[[ethereum,3]]);
});

test('a transient native read is retried once and persistent faults surface as retryable HTTP 503',async()=>{
  let attempts=0;
  const failure=()=>Error('{"code":"InternalServerError","message":"Your request could not be completed"}');
  const recovered=await retryDashboardRead(async()=>{
    if(++attempts===1)throw failure();
    return 7;
  });
  assert.equal(recovered,7);
  assert.equal(attempts,2);
  attempts=0;
  await assert.rejects(()=>retryDashboardRead(async()=>{attempts++;throw failure();}),error=>error.status===503);
  assert.equal(attempts,2);
});

test('cold overview builds coalesce by key and leave directory and evidence reads free',async()=>{
  const time=Date.UTC(2026,11,1)/1000,hold=Promise.withResolvers(),started=Promise.withResolvers();
  let reads=0;
  const storage={
    async *rangePages(){},
    async withSnapshot(run){
      if(++reads===1){started.resolve();await hold.promise;}
      return run({stamp:1,at:Date.now(),async read(){return null;},async *pages(){}});
    },
    publishedStamp:()=>1,
    evidence:async()=>({fact:{id:'fact-1'}}),
  };
  const memory={managers:new Map(),profiles:new Map(),state:new Map(),revision:0,storage};
  const read=dashboardReader(memory,()=>time),view=(name,range)=>read(new URLSearchParams({view:name,range}));
  const first=view('overview','7'),duplicate=view('overview','7'),second=view('overview','90');
  await started.promise;
  assert.equal(reads,1);
  assert.equal((await view('directory','30')).total,0);
  assert.equal((await read(new URLSearchParams({view:'evidence',id:'fact-1'}))).fact.id,'fact-1');
  assert.equal(reads,2);
  hold.resolve();
  assert.deepEqual(await first,await duplicate);
  await second;
  assert.equal(reads,3);
  await view('overview','7');
  assert.equal(reads,3);
});
