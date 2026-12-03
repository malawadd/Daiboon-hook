import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import {existsSync} from 'node:fs';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { basename,dirname,resolve } from 'node:path';
import { cp,mkdir,mkdtemp,readFile,rm,writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { startLocalConvex } from '../worker/start-local.mjs';
import { createAtlasService } from './atlas/edition.mjs';
import { withSourceLibrary } from './atlas/source-reader.mjs';
import { manualBuilder } from './atlas/build-host.mjs';
import { nativeEvidenceStore } from './atlas/blob-store.mjs';
import { cacheAtlasReads } from './atlas/reader-cache.mjs';
import {publishedReadClient} from './atlas/published-reader.mjs';
import { ConvexHttpClient } from 'convex/browser';

const root=fileURLToPath(new URL('../',import.meta.url)),web=resolve(root,'web');
const port=Number(process.env.DAIBOON_DASHBOARD_PORT||5193);
const origin='http://127.0.0.1:'+port;
const dataDir=resolve(root,process.env.DAIBOON_DASHBOARD_DATA_DIR||'.daiboon/dashboard');
const stopFile=resolve(dataDir,'stop-request');
const releases=resolve(root,'.daiboon','dashboard-releases');
const until=new AbortController();
let convex,nativeStarting,vite,release,handle,atlas,closing=false,stopTimer;
const server=createServer((req,res)=>{
  if(!['localhost:'+port,'127.0.0.1:'+port].includes(req.headers.host)){res.writeHead(403);return res.end('Unknown dashboard host');}
  req.headers['x-daiboon-local-protocol']='http';
  if(!handle){res.writeHead(503,{'retry-after':'2'});return res.end('Starting Dashboard');}
  handle(req,res);
});
async function close(code=0){
  if(closing)return;
  closing=true;clearInterval(stopTimer);until.abort();server.close();server.closeAllConnections();
  try { if(atlas?.close) await Promise.race([atlas.close(),delay(4000,undefined,{ref:false})]); await vite?.close(); }
  finally {
    const native=convex??await nativeStarting?.catch(()=>null);
    await native?.stop();
    if(release&&dirname(release)===releases&&/^run-[a-z0-9]+$/i.test(basename(release)))await rm(release,{recursive:true,force:true});
    process.exit(code);
  }
}
process.once('SIGINT',()=>close());
process.once('SIGTERM',()=>close());
process.on('message',message=>{if(message==='shutdown')void close();});

if(process.argv.includes('--stop')){
  await mkdir(dataDir,{recursive:true});
  await writeFile(stopFile,String(Date.now()));
  console.log('Requested local dashboard shutdown.');
  process.exit(0);
}
async function installNative(){
  convex=await nativeStarting;
  if(closing)return;
  const client=new ConvexHttpClient(convex.url,{logger:false});
  const blobStore=nativeEvidenceStore(client,convex.workerKey);
  const buildInWorker=manualBuilder({dataDir,convex,signal:until.signal});
  atlas=createAtlasService({dataDir,signal:until.signal,convex,blobStore,buildInWorker,usePublishedPackets:true});
  globalThis[Symbol.for('daiboon.dashboard')]=cacheAtlasReads(withSourceLibrary(atlas,dataDir,blobStore));
}
try {
  await new Promise((ok,fail)=>server.once('error',fail).listen(port,'127.0.0.1',ok));
  await rm(stopFile,{force:true});
  stopTimer=setInterval(async()=>{if(await readFile(stopFile,'utf8').catch(()=>''))void close();},1000);
  const cached=await publishedReadClient(resolve(dataDir,'atlas')).catch(error=>{
    console.error('Waiting for native storage to verify the publication:',error.message);
    return null;
  });
  nativeStarting=startLocalConvex({cwd:root,project:'dashboard',signal:until.signal});
  if(cached){
    const frozen=withSourceLibrary(createAtlasService({client:cached,dataDir}),dataDir);
    const reader=cacheAtlasReads({...frozen,
      async read(params){
        const result=await frozen.read(params);
        return params.get('view')==='operations'?{...result,writable:false}:result;
      },
      async command(){throw Object.assign(Error('The edition is readable while local Convex opens. Retry the build or publish command after startup.'),{status:503});},
    });
    globalThis[Symbol.for('daiboon.dashboard')]=reader;
    void installNative().catch(error=>console.error('The published edition is available read-only. Local Convex startup failed:',error.message));
  }else await installNative();
  const deskOrigin=process.env.DAIBOON_DASHBOARD_DESK_ORIGIN||'http://127.0.0.1:5173';
  const demoOrigin=process.env.DAIBOON_DASHBOARD_DEMO_ORIGIN||'http://127.0.0.1:5283';
  globalThis[Symbol.for('daiboon.desktop')]={dashboardOnly:true,deskOrigin,demoOrigin,
    ports:{issuer:port},origins:{issuer:origin,supplier:deskOrigin,trader:deskOrigin}};
  const require=createRequire(resolve(web,'package.json'));
  process.chdir(web);
  if(!process.argv.includes('--dev')&&(process.argv.includes('--production')||existsSync(resolve(web,'build','handler.js')))){
    process.env.PROTOCOL_HEADER='x-daiboon-local-protocol';
    await mkdir(releases,{recursive:true});
    release=await mkdtemp(resolve(releases,'run-'));
    await cp(resolve(web,'build'),release,{recursive:true});
    handle=(await import(pathToFileURL(resolve(release,'handler.js')).href)).handler;
  }else{
    process.env.DAIBOON_DASHBOARD_DEV='1';
    const {createServer:createVite}=await import(pathToFileURL(require.resolve('vite')).href);
    vite=await createVite({root:web,cacheDir:resolve(web,'node_modules/.vite-dashboard'),server:{middlewareMode:true,ws:{server,host:'127.0.0.1',clientPort:port},
      fs:{allow:[web,resolve(root,'node_modules')],deny:['.env','.env.*','**/*.{crt,pem,key}','**/.git/**','**/.daiboon/**','**/commissioning-chain/**']}}});
    handle=vite.middlewares;
  }
  console.log('Daiboon Dashboard ready at '+origin+'/dashboard');
} catch(error){console.error(error.message);await close(1);}
