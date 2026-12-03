import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardReader } from '../read.mjs';

const day=Date.UTC(2026,11,1)/1000,DAY=86400;
const interval=(fromBlock,toBlock,startTimestamp,endTimestamp)=>({fromBlock,toBlock,startTimestamp,endTimestamp,source:'test'});
const observed=[interval(10,20,day-3600,day+400),interval(21,30,day+450,day+DAY)];
const separated=[observed[0],{...observed[1],fromBlock:22}];

function fixture({hasGap=false,unresolved=0,missingManager=false}={}){
  const manager='0x'+'1'.repeat(40),second='0x'+'2'.repeat(40),chainId=1;
  const identity={chainId,address:manager,name:'Ethereum',startBlock:1,cutoffBlock:30};
  const storage={
    async *rangePages({kind,manager:address}){
      if(kind==='activity'&&address===second)return;
      yield*(kind==='activity'&&hasGap?separated:observed);
    },
    async withSnapshot(run){
      return run({stamp:1,async read(){return null;},async *pages(kind){
        if(unresolved&&kind==='networks')yield {chainId,day,counts:{swaps:unresolved,unresolvedSwaps:unresolved}};
      }});
    },
  };
  const memory={managers:new Map([[`${chainId}/${manager}`,identity]]),profiles:new Map(),state:new Map(),revision:1,storage};
  if(missingManager)memory.managers.set(`${chainId}/${second}`,{...identity,address:second});
  return dashboardReader(memory,()=>day+DAY+30)(new URLSearchParams({view:'overview',from:'2026-12-01',to:'2026-12-02'}));
}

test('adjacent ranges certify a quiet UTC day independently of an open next day',async()=>{
  const [quiet,open]=(await fixture()).series;
  assert.equal(quiet.discoveryCoverage,'complete');assert.equal(quiet.activityCoverage,'complete');
  assert.equal(quiet.attributionCoverage,'complete');assert.equal(quiet.coverage,'complete');
  assert.equal(quiet.swaps,0);assert.equal(quiet.hookedSwaps,0);assert.equal(quiet.pools,0);
  assert.equal(open.activityCoverage,'partial');assert.equal(open.coverage,'partial');
});

test('all managers for a network must bracket the day',async()=>{
  const [partial]=(await fixture({missingManager:true})).series;
  assert.equal(partial.discoveryCoverage,'complete');
  assert.equal(partial.activityCoverage,'partial');
  assert.equal(partial.coverage,'partial');
});

test('gaps keep activity partial and unresolved swaps cannot publish a verified zero',async()=>{
  const [gap]=(await fixture({hasGap:true})).series;
  assert.equal(gap.discoveryCoverage,'complete');assert.equal(gap.activityCoverage,'partial');
  const [unresolved]=(await fixture({unresolved:4})).series;
  assert.equal(unresolved.activityCoverage,'complete');assert.equal(unresolved.attributionCoverage,'partial');
  assert.equal(unresolved.swaps,4);assert.equal(unresolved.hookedSwaps,null);assert.equal(unresolved.hooks,null);
  assert.equal(unresolved.coverage,'partial');
});
