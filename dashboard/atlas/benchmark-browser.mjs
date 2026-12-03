import { existsSync } from 'node:fs';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join,resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {createServer} from 'node:http';
import { chromium } from '@playwright/test';

const origin=new URL(process.env.DAIBOON_DASHBOARD_URL??'http://127.0.0.1:5193');
const startedAt=new Date().toISOString();
if(!['127.0.0.1','localhost'].includes(origin.hostname))throw Error('Use a local reader for this benchmark');
const snapshot=process.argv[2],samples=Number(process.argv[3]??24);
if(!/^\d{4}-\d{2}-\d{2}-[a-f0-9]{8}$/.test(snapshot??'')||!Number.isSafeInteger(samples)||samples<2)throw Error('Pass an Atlas edition ID and sample count');
const entry=process.argv[4]??'search';
if(!['search','browse'].includes(entry))throw Error('Choose search or browse as the matrix entry point');
const edge='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
// A local deny-only proxy keeps ordinary browser caching enabled. Intercepting
// every local request with Playwright would disable caching and add a round trip.
const deny=createServer((_req,res)=>{res.writeHead(403);res.end();});
deny.on('connect',(_req,socket)=>socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
await new Promise(resolve=>deny.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH??(existsSync(edge)?edge:undefined),
  proxy:{server:'http://127.0.0.1:'+deny.address().port,bypass:'localhost,127.0.0.1'}});
const external=new Set(),directory=new URL('/dashboard',origin);
directory.search=new URLSearchParams({view:'matrix',snapshot});
const options={viewport:{width:1440,height:900},reducedMotion:'reduce'};
async function localOnly(context){
  await context.addInitScript(()=>{
    const result=window.__atlasPaint={ms:null,heading:null};
    let start=new URL(location.href).searchParams.get('view')==='hook'?0:null;
    let interaction=start;
    const visibleText=new Map();
    if(PerformanceObserver.supportedEntryTypes?.includes('element')){
      new PerformanceObserver(entries=>{
        if(interaction===null)return;
        for(const e of entries.getEntries()){
          if(e.renderTime<interaction || !e.intersectionRect?.width || !e.intersectionRect?.height)continue;
          if(!visibleText.has(e.identifier))visibleText.set(e.identifier,e.renderTime);
        }
        if(visibleText.has('atlas-deployment')&&visibleText.has('atlas-explanation')){
          result.nativeTextMs=Math.round(Math.max(visibleText.get('atlas-deployment'),visibleText.get('atlas-explanation'))-interaction);
        }
      }).observe({type:'element',buffered:true});
    }
    let waiting=false;
    function observe(){
      if(start==null||waiting)return;
      const title=document.querySelector('.ha-deployment-copy h2');
      const explanation=document.querySelector('.ha-first-proof, [aria-labelledby="ha-technical-review"] p');
      if(!title?.getClientRects().length||!explanation?.getClientRects().length)return;
      waiting=true;
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if(title.isConnected&&explanation.isConnected&&start!==null){
          result.ms=Math.round(performance.now()-start);result.heading=title.textContent;start=null;
        }
        waiting=false;
      }));
    }
    // Start at the dispatched interaction. Keep the separate automation timing
    // below so that input dispatch and browser-driver polling stay observable.
    document.addEventListener('click',event=>{
      const href=event.target.closest?.('a')?.href;
      if(href&&new URL(href).searchParams.get('view')==='hook'){
        start=performance.now();result.ms=null;result.heading=null;
        interaction=start;visibleText.clear();result.nativeTextMs=null;
      }
    },true);
    new MutationObserver(observe).observe(document,{subtree:true,childList:true});
    document.addEventListener('DOMContentLoaded',observe);
  });
  context.on('request',request=>{
    const url=new URL(request.url());
    if(['http:','https:'].includes(url.protocol)&&url.origin!==origin.origin)external.add(url.origin);
  });
}
const timings={firstVisit:[],repeatSelection:[],firstExplanationPaint:[],selectedExplanationPaint:[],coldTextPaint:[],selectedTextPaint:[]};
async function captureTextPaint(tab,series){
  if(!await tab.locator('[elementtiming="atlas-explanation"]').count())return;
  const time=await tab.waitForFunction(()=>Number.isFinite(window.__atlasPaint?.nativeTextMs)?window.__atlasPaint.nativeTextMs:null,
    undefined,{timeout:1500}).then(handle=>handle.jsonValue()).catch(()=>null);
  if(Number.isFinite(time))series.push(time);
}
const data=resolve(process.env.DAIBOON_DASHBOARD_DATA_DIR||'.daiboon/dashboard','atlas');
const candidates=JSON.parse(await readFile(join(data,'editions',snapshot,'search-index.json')));
const stable=id=>createHash('sha256').update('atlas-browser-v1/'+id).digest('hex');
const groups=Map.groupBy(candidates.map(row=>({...row,rank:stable(row.id)})).sort((a,b)=>a.rank.localeCompare(b.rank)),
  row=>row.economicWitness?'movement':row.sourcePaths?'source':row.attached?'pool':'catalog');
const cohort=[];
while(cohort.length<Math.min(samples,candidates.length)){
  for(const group of groups.values())if(group.length&&cohort.length<samples)cohort.push(group.shift());
}
// Locate sampled deployments using real directory cursors. Every browse trial
// starts on the same unfiltered, multi-row matrix page a reader can open.
async function browsePages(){
  const wanted=new Set(cohort.map(row=>row.id)),found=new Map();
  const query=new URLSearchParams({view:'directory',atlas:'1',snapshot,limit:'30'});
  do{
    const response=await fetch(new URL('/api/dashboard?'+query,origin));
    if(!response.ok)throw Error('Directory traversal failed with HTTP '+response.status);
    const page=await response.json();
    for(const [index,row] of page.hooks.entries())if(wanted.has(row.id))found.set(row.id,{cursor:query.get('cursor'),index});
    if(!page.nextCursor)break;
    query.set('cursor',page.nextCursor);
  }while(found.size<wanted.size);
  if(found.size!==wanted.size)throw Error('Sampled deployments missing from the unfiltered matrix');
  return found;
}
try{
  const pages=entry==='browse'?await browsePages():null;
  const context=await browser.newContext(options);await localOnly(context);
  const matrix=await context.newPage();
  const links=matrix.locator('th[scope="row"] a[href*="view=hook"]');
  for(const deployment of cohort){
    const position=pages?.get(deployment.id);
    if(position){
      if(position.cursor)directory.searchParams.set('cursor',position.cursor);
      else directory.searchParams.delete('cursor');
    }else{
      directory.searchParams.set('q',deployment.address);
      directory.searchParams.set('chain',String(deployment.chainId));
    }
    await matrix.goto(directory.href);
    const link=links.nth(position?.index??0);await link.waitFor();
    const href=await link.evaluate(el=>el.href);
    if(new URL(href).searchParams.get('address')?.toLowerCase()!==deployment.address.toLowerCase())throw Error('Matrix linked the wrong deployment');
    const cold=await browser.newContext(options);await localOnly(cold);
    const fresh=await cold.newPage();
    let t=performance.now();
    await fresh.goto(href,{waitUntil:'commit'});
    await fresh.locator('.ha-deployment-copy h2').first().waitFor({state:'visible'});
    timings.firstVisit.push(Math.round(performance.now()-t));
    await fresh.waitForFunction(()=>Number.isFinite(window.__atlasPaint?.ms));
    timings.firstExplanationPaint.push(await fresh.evaluate(()=>window.__atlasPaint.ms));
    await captureTextPaint(fresh,timings.coldTextPaint);
    await cold.close();
    await link.scrollIntoViewIfNeeded();
    // Preload behavior on pointer hover is part of the actual desktop interaction.
    await link.hover();
    t=performance.now();
    await link.click({noWaitAfter:true});
    await matrix.locator('.ha-deployment-copy h2').first().waitFor({state:'visible'});
    timings.repeatSelection.push(Math.round(performance.now()-t));
    await matrix.waitForFunction(()=>Number.isFinite(window.__atlasPaint?.ms));
    timings.selectedExplanationPaint.push(await matrix.evaluate(()=>window.__atlasPaint.ms));
    await captureTextPaint(matrix,timings.selectedTextPaint);
    await matrix.goBack();await links.first().waitFor();
  }
  const stats=values=>{const sorted=[...values].sort((a,b)=>a-b);return {p50:sorted[Math.ceil(sorted.length*.5)-1],p95:sorted[Math.ceil(sorted.length*.95)-1],max:sorted.at(-1)};};
  const summary={snapshot,entry,startedAt,origin:origin.origin,samples:cohort.length,deployments:cohort.map(row=>row.id),firstVisit:stats(timings.firstVisit),repeatSelection:stats(timings.repeatSelection),
    coldTextPaint:{samples:timings.coldTextPaint.length,...stats(timings.coldTextPaint)},selectedTextPaint:{samples:timings.selectedTextPaint.length,...stats(timings.selectedTextPaint)},
    firstExplanationPaint:stats(timings.firstExplanationPaint),selectedExplanationPaint:stats(timings.selectedExplanationPaint),
    external:[...external],method:'Fresh browser context navigation or matrix click after hover. First two series include driver dispatch and waiting for a visible heading. Explanation paint is timed inside the browser through a render frame with heading and explanation present. Reader stays running.',timings};
  const dir=resolve('.daiboon/dashboard/atlas/benchmarks');
  await mkdir(dir,{recursive:true});
  const report=JSON.stringify(summary,null,2);
  await writeFile(join(dir,snapshot+'-'+cohort.length+'-'+startedAt.replace(/[:.]/g,'-')+'.json'),report,{flag:'wx'});
  await writeFile(join(dir,snapshot+'.json'),report);
  console.log(JSON.stringify({...summary,timings:undefined},null,2));
}finally{await browser.close();deny.close();}
