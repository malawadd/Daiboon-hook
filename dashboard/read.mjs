import { projectedReader } from './storage/read.mjs';

export { windowFor } from './storage/model.mjs';

const millis=()=>Math.floor(Date.now()/1000);

export function dashboardReader(memory,clock=millis,storage=memory.storage){
  return projectedReader(memory,clock,storage);
}
