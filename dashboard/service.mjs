import { dashboardReader,windowFor } from './read.mjs';
import { economicsCoverage } from './economics/index.mjs';
import { receiptLoader } from './receipt.mjs';
import { poolReserveLoader } from './liquidity/index.mjs';

const err=(message,status=400)=>Object.assign(new Error(message),{status});
function catalogStatus(state){
  if(!state)return null;
  const {name,url,chains,reportedTotal,reportedTotalAt,collected,fetchedAt,status,pageLimit,pagesRead,scopesTotal,scopesDone,scopesLimited,activeChain,activePrefix,unseenAgainstReported}=state;
  return {name,url,chains,reportedTotal,reportedTotalAt,collected,fetchedAt,status,pageLimit,pagesRead,scopesTotal,scopesDone,scopesLimited,
    activeChain,activePrefix,unseenAgainstReported,issue:state.issue||state.sourceLimitIssue||null};
}
export function networkSummary(managers) {
  const groups=Map.groupBy(managers,m=>m.chainId);
  const status=values=>values.every(v=>v==='complete')?'complete':values.some(v=>v==='partial'||v==='complete')?'partial':'unscanned';
  return [...groups.values()].map(group=>{
    if(group.length===1)return group[0];
    const summary=status(group.map(m=>m.status));
    // Hook and swap counts on each row already cover the whole network.
    const first=group[0],network={chainId:first.chainId,name:first.name};
    for(const field of ['hooks','documentedHooks','newHooks','activeHooks','returningHooks','pools','swaps','classifiedHooks','hookedSwaps','allSwaps','unresolvedSwaps','hooklessSwaps']){
      if(first[field]!=null)network[field]=first[field];
    }
    return {...network,status:summary,coverage:summary,managerCount:group.length,
      discovery:{status:status(group.map(m=>m.discovery?.status))},
      activity:{status:status(group.map(m=>m.activity?.status))}};
  });
}
function remoteRow(value,local) {
  return {chainId:value.chainId,address:value.address,name:local?.name||value.name,sourceStatus:'Reported by UniHooks',categoryId:local?.category||'unclassified',
    pools:null,swaps:null,activeDays:null,explorerUrl:local?.explorerUrl,external:value};
}
export function createService(store){
  const local=dashboardReader(store.memory,undefined,store.storage);
  const rawReceipt=receiptLoader(store);
  const reserves=poolReserveLoader(store);
  let lastCoverage,refreshCoverage;
  async function coverageSnapshot(){
    if(!refreshCoverage)refreshCoverage=local(new URLSearchParams({view:'coverage'})).then(value=>{
      lastCoverage={value,at:Date.now()};
      return value;
    }).finally(()=>{refreshCoverage=null;});
    return refreshCoverage;
  }
  return async function read(params){
    const view=params.get('view')||'overview',scope=params.get('scope');
    const chain=params.get('chain')&&params.get('chain')!=='all'?Number(params.get('chain')):null;
    if(chain!=null&&(!Number.isSafeInteger(chain)||chain<1))throw err('Invalid chain.');
    const search=(params.get('q')||'').trim().slice(0,160);
    const external=catalogStatus(store.memory.state.get('external'));
    if(view==='directory'&&scope==='reported'){
      const cursor=params.get('cursor')||null;
      if(cursor && cursor.length>1200) throw err('Invalid directory page.');
      let result;
      try{result=await store.queryReported({chain,address:'',q:search,cursor,limit:40});}
      catch(e){if(cursor)throw err('This external directory page expired.');throw e;}
      return {...result,hooks:result.hooks.map(v=>remoteRow(v)),total:!chain&&!search?external?.collected:null,external,asOf:external?.fetchedAt??null};
    }
    if(view==='hook'){
      const address=(params.get('address')||'').toLowerCase();
      if(!chain||!/^0x[0-9a-f]{40}$/.test(address))throw err('Choose a chain and hook address.');
      const reported=await store.queryReported({chain,address,q:'',cursor:null,limit:1});
      try{const result=await local(params);if(reported)result.hook={...result.hook,external:reported};return result;}
      catch(e){if(e.status!==404||!reported)throw e;}
      return {hook:remoteRow(reported),recent:[],series:[],facts:[],pools:[],total:0,asOf:reported.asOf,external};
    }
    if(view==='coverage'){
      const period=windowFor(params,Math.floor(Date.now()/1000));
      if(!lastCoverage)await coverageSnapshot();
      else if(Date.now()-lastCoverage.at>15000)void coverageSnapshot().catch(()=>{});
      const response=lastCoverage.value;
      const managers=chain?response.chains.filter(m=>m.chainId===chain):response.chains;
      return {...response,run:store.memory.state.get('collector')??response.run,projection:await store.storage.progress(),
        coverageUpdating:Boolean(refreshCoverage),
        chains:networkSummary(managers),managers,external,
        feeCoverage:economicsCoverage(store.memory.state,{...period,chainId:chain})};
    }
    const response=await local(params);
    if(view==='evidence'&&params.get('reserves')==='1'){
      const block=params.get('block');
      if(block!==null&&(!/^\d+$/.test(block)||!Number.isSafeInteger(Number(block))))throw err('Invalid reserve snapshot block.');
      return {...response,reserves:await reserves(response.evidence,{blockNumber:block===null?undefined:Number(block)})};
    }
    if(view==='evidence'&&params.get('raw')==='1')return {...response,raw:await rawReceipt(response.evidence)};
    return view==='overview'?{...response,chains:networkSummary(response.chains),external}:response;
  };
}
