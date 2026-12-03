import {Worker} from 'node:worker_threads';

// Worker threads keep directory search, receipt inspection and source reads usable
// while a manual build parses large packets and imports them into native Convex.
export function manualBuilder({dataDir,convex,signal}){
  const workers=new Map();
  return (row,useBaseline)=>new Promise((resolve,reject)=>{
    const family=row.cutoff;
    const recover=!row.reviewsOnly&&![...workers.values()].includes(family);
    const worker=new Worker(new URL('./build-worker.mjs',import.meta.url),{
      workerData:{dataDir,convex:{url:convex.url,workerKey:convex.workerKey},row,useBaseline,recover},
    });
    workers.set(worker,recover?family:null);
    let ready=false;
    const stop=()=>{worker.postMessage('stop');};
    signal.addEventListener('abort',stop,{once:true});
    worker.on('message',message=>{
      if(message.state==='draft'){ready=true;resolve();}
      if(message.state==='failed')reject(Error(message.message));
    });
    worker.once('error',reject);
    worker.once('exit',code=>{
      workers.delete(worker);signal.removeEventListener('abort',stop);
      if(!ready)reject(Error('Manual edition worker exited before completion ('+code+')'));
    });
  });
}
