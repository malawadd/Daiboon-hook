import {parentPort,workerData} from 'node:worker_threads';
import {ConvexHttpClient} from 'convex/browser';
import {openDashboardStore} from '../store.mjs';
import {createService} from '../service.mjs';
import {createAtlasService} from './edition.mjs';
import {buildArchive} from './backfill.mjs';
import {collectResearch} from './collect-research.mjs';
import {collectCatalog} from './catalog.mjs';
import {loadReview} from './review.mjs';
import {nativeEvidenceStore} from './blob-store.mjs';

const {convex,dataDir,row,useBaseline,recover}=workerData;
const controller=new AbortController();
parentPort.on('message',message=>{if(message==='stop')controller.abort();});
const client=new ConvexHttpClient(convex.url,{logger:false});
const query=(name,args)=>client.query(name,{...args,key:convex.workerKey});
const store=await openDashboardStore(convex.url,convex.workerKey,{prepareProjection:false});
const archive=buildArchive({dataDir,query,recover});
try {
  const atlas=createAtlasService({dataDir,convex,store,sourceRead:createService(store),archive,collectCatalog,collectResearch,
    loadReview,signal:controller.signal,blobStore:nativeEvidenceStore(client,convex.workerKey)});
  await atlas.materialize(row,useBaseline);
  parentPort.postMessage({state:'draft'});
  await archive.drain();
} catch(error){
  parentPort.postMessage({state:'failed',message:error.message});
} finally {
  store.storage?.stop();parentPort.close();
}
