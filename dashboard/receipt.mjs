import { buildSources } from './indexer/sources.mjs';
import { eventTopics } from './indexer/events.mjs';

export function receiptLoader(store,sourceFactory=buildSources) {
  const cache=new Map(),inFlight=new Map();
  const witnesses=e=>e.logs??[{address:e.manager,logIndex:e.logIndex,topic0:eventTopics[e.type??e.event]}];
  async function load(evidence) {
    const manager=[...store.memory.managers.values()].find(m=>m.chainId===evidence.chainId);
    if(!manager)return {status:'unavailable',reason:'No mainnet source is configured for this chain.'};
    const signal=AbortSignal.timeout(10000);
    const {chain}=sourceFactory(manager,{signal,timeout:3000});
    for(const rpc of chain) {
      if(signal.aborted)break;
      try {
        const receipt=await rpc.receipt(evidence.txHash),block=await rpc.block(Number(receipt.blockNumber));
        if(receipt.transactionHash?.toLowerCase()!==evidence.txHash?.toLowerCase()||
          block.hash!==evidence.blockHash||receipt.blockHash!==block.hash||Number(receipt.status)!==1||
          (evidence.blockNumber!=null&&block.number!==evidence.blockNumber))continue;
        const logs=receipt.logs.map(row=>({address:row.address,logIndex:Number(row.logIndex),topics:row.topics,data:row.data}));
        const expected=witnesses(evidence);
        if(!expected.length||!expected.every(witness=>logs.some(l=>l.logIndex===witness.logIndex&&(!witness.address||l.address.toLowerCase()===witness.address.toLowerCase())&&(!witness.topic0||l.topics[0]?.toLowerCase()===witness.topic0.toLowerCase()))))continue;
        return {status:'verified',source:rpc.label,blockNumber:block.number,blockHash:block.hash,txHash:receipt.transactionHash,logs};
      } catch { /* Try the next configured source within the request deadline. */ }
    }
    return {status:'unavailable',reason:'The configured public sources could not confirm this receipt and its saved block hash.'};
  }
  return async evidence=>{
    const key=JSON.stringify([evidence.chainId,evidence.txHash,evidence.blockHash,evidence.blockNumber,witnesses(evidence)]);
    const cached=cache.get(key);
    if(cached?.until>Date.now())return cached.result;
    if(inFlight.has(key))return inFlight.get(key);
    if(inFlight.size>=6)return {status:'unavailable',reason:'Receipt readers are busy. Retry this record shortly.'};
    const pending=load(evidence).then(result=>{
      if(result.status==='verified'&&result.logs.length<1500){if(cache.size>=40)cache.delete(cache.keys().next().value);cache.set(key,{result,until:Date.now()+60000});}
      return result;
    }).finally(()=>inFlight.delete(key));
    inFlight.set(key,pending);return pending;
  };
}
