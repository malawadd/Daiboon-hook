import { statfs } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

// Processing can resume when the operator frees space. Never discard verified
// history or switch stores as a consequence of disk pressure.
export function diskHeadroom(directory,signal){
  let checked=0,bytes=Infinity,paused=false;
  return async function waitForSpace(){
    while(!signal.aborted){
      if(Date.now()-checked>=30000){
        const fs=await statfs(directory);
        bytes=fs.bavail*fs.bsize;checked=Date.now();
      }
      if(bytes>=8*1024**3){
        if(paused)console.log('Dashboard collection resumed after disk space recovered.');
        paused=false;return;
      }
      if(!paused)console.warn('Dashboard backfill paused to preserve 8 GiB of disk headroom.');
      paused=true;
      await delay(30000,undefined,{signal});
    }
    signal.throwIfAborted();
  };
}
