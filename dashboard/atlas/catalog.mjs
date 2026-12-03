import { runCensus } from '../indexer/census.mjs';
import { loadEconomics } from '../economics/index.mjs';
import { prepareDiscovery, advanceDiscovery, publicSource } from '../discovery.mjs';

// A new, manually requested edition advances the local source catalog. Revisions
// take their cohort from the specified prior edition and never enter this path.
export async function collectCatalog(store,cutoff,signal) {
  const timestamp=Math.floor(Date.parse(cutoff)/1000);
  const seed=await loadEconomics();
  await store.putEconomics({profiles:seed.profiles,facts:seed.facts.filter(f=>f.timestamp<=timestamp)});
  const summary=await runCensus({store,signal,now:()=>timestamp,throughTimestamp:timestamp,
    maxRangesPerManager:Number(process.env.DAIBOON_DASHBOARD_RANGES||4),parallelism:4});
  await store.setState('collector',{stage:'manual source pass complete',cutoff,summary});
  const external=publicSource(signal),at=Math.floor(Date.now()/1000);
  try{
    const state=await prepareDiscovery(store,external,await store.getState('external')||{},at);
    if(!['partial','source_pages_exhausted'].includes(state.status))await advanceDiscovery(store,external,state,at);
  }catch(error){
    signal?.throwIfAborted();
    await store.setState('externalIssue',{at,message:String(error.message).slice(0,240)});
  }
  await store.prepare();
}
