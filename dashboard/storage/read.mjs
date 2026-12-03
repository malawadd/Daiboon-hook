import { addressKey } from '../store.mjs';
import { categories, counts, DAY, dayOf, hookProfile, invalid, newPoint, summarizeHook, windowFor } from './model.mjs';
import { compareCoreSwaps } from '../comparison.mjs';

const rank=(a,b)=>b.swaps-a.swaps||b.pools-a.pools||a.chainId-b.chainId||a.address.localeCompare(b.address);
const transactionUrl=(memory,row)=>memory.managers.get(addressKey(row.chainId,row.manager))?.explorerUrl
  ?.replace(/\/address\/[^/]+$/i,'/tx/'+row.transactionHash);

async function coverageFor(store,memory,chain,range,query) {
  const activityDays=new Set(),discoveryDays=new Set();
  const completeActivity=new Map(),completeDiscovery=new Map();
  const managers=[...memory.managers.values()].filter(m=>!chain||m.chainId===chain);
  async function byKind(m,kind){
    const intervals=[],sources=new Set(),seen=kind==='activity'?activityDays:discoveryDays;
    const fullDays=new Set();
    let run;
    let rangeCount=0,independentlyCheckedRanges=0;
    function certify(){
      if(!range||!Number.isSafeInteger(run?.firstTime)||!Number.isSafeInteger(run.lastTime))return;
      // A later covered block proves that the UTC day has ended. The first
      // covered block must precede the day unless it is the deployment block.
      const first=run.atDeployment?dayOf(run.firstTime):dayOf(run.firstTime)+DAY;
      const last=dayOf(run.lastTime)-DAY;
      for(let day=Math.max(range.from,first);day<=Math.min(range.to,last);day+=DAY)fullDays.add(day);
    }
    for await(const r of store.rangePages({chainId:m.chainId,manager:m.address,kind},query)){
      const last=intervals.at(-1);
      if(last&&r.fromBlock<=last.toBlock+1)last.toBlock=Math.max(last.toBlock,r.toBlock);
      else intervals.push({fromBlock:r.fromBlock,toBlock:r.toBlock});
      rangeCount++;if(r.verified===true)independentlyCheckedRanges++;
      if(r.source)sources.add(r.source);
      if(range){
        const dated=Number.isSafeInteger(r.startTimestamp)&&Number.isSafeInteger(r.endTimestamp)&&r.startTimestamp<=r.endTimestamp;
        if(!run||r.fromBlock>run.toBlock+1||(dated&&Number.isSafeInteger(run.lastTime)&&r.startTimestamp<run.lastTime)){
          certify();
          run={toBlock:r.toBlock,firstTime:dated?r.startTimestamp:null,lastTime:dated?r.endTimestamp:null,atDeployment:dated&&r.fromBlock===m.startBlock};
        }else {
          run.toBlock=Math.max(run.toBlock,r.toBlock);
          if(dated){run.firstTime??=r.startTimestamp;run.lastTime=r.endTimestamp;}
        }
        if(dated){
          const from=Math.max(range.from,dayOf(r.startTimestamp)),to=Math.min(range.to,dayOf(r.endTimestamp));
          for(let d=from;d<=to;d+=DAY)seen.add(d);
        }
      }
    }
    certify();
    const completed=kind==='activity'?completeActivity:completeDiscovery;
    for(const day of fullDays)completed.set(day,(completed.get(day)||0)+1);
    const target=m.cutoffBlock??m.finalizedBlock??null,gaps=[];
    let cursor=m.startBlock,observedBlocks=0;
    for(const interval of intervals){
      if(Number.isSafeInteger(cursor)&&interval.fromBlock>cursor)gaps.push({fromBlock:cursor,toBlock:interval.fromBlock-1});
      cursor=Math.max(cursor??0,interval.toBlock+1);
      observedBlocks+=interval.toBlock-interval.fromBlock+1;
    }
    if(Number.isSafeInteger(target)&&Number.isSafeInteger(cursor)&&cursor<=target)gaps.push({fromBlock:cursor,toBlock:target});
    const first=intervals[0],throughBlock=first&&Number.isSafeInteger(m.startBlock)&&first.fromBlock<=m.startBlock?first.toBlock:null;
    return {status:throughBlock!==null&&Number.isSafeInteger(target)&&throughBlock>=target?'complete':first?'partial':'unscanned',
      throughBlock,latestObservedBlock:intervals.at(-1)?.toBlock??null,intervals,gaps,rangeCount,observedBlocks,
      sources:[...sources],independentlyCheckedRanges};
  }
  async function network(m){
    const [discovery,activity]=await Promise.all([byKind(m,'initialize'),byKind(m,'activity')]);
    const issues=[...memory.state.entries()].filter(([key])=>key.startsWith('issue/'+addressKey(m.chainId,m.address)+'/')).map(([,v])=>v).filter(v=>v.message);
    const complete=discovery.status==='complete'&&activity.status==='complete'&&m.targetDayReached!==false;
    const status=complete?'complete':discovery.rangeCount||activity.rangeCount?'partial':'unscanned';
    const throughBlock=discovery.throughBlock===null||activity.throughBlock===null?null:Math.min(discovery.throughBlock,activity.throughBlock);
    return {...m,...discovery,manager:m.address,networkStatus:m.status,source:discovery.sources.join(', ')||m.source,
      status,throughBlock,
      fromBlock:m.startBlock??null,finalizedBlock:m.finalizedBlock??null,discovery,activity,
      issue:issues.sort((a,b)=>b.at-a.at)[0]?.message,updatedAt:m.observedAt??null};
  }
  const chains=[];
  for(let i=0;i<managers.length;i+=4)chains.push(...await Promise.all(managers.slice(i,i+4).map(network)));
  return {chains:chains.sort((a,b)=>a.name.localeCompare(b.name)),activityDays,discoveryDays,completeActivity,completeDiscovery};
}

function pageSize(params){return Math.min(100,Math.max(1,Math.trunc(Number(params.get('limit')||30))||30));}
function offset(value){
  const parsed=Number(value||0);
  if(!Number.isSafeInteger(parsed)||parsed<0)throw invalid('Invalid page.');
  return parsed;
}
function directoryPage(items,{category,q,scope,cursor,limit}){
  const matching=items.filter(h=>(!category||h.categoryId===category)
    &&(scope==='all'||(scope==='attached'?h.attached:h.activeDays>0))
    &&(!q||[h.name,h.family,h.address,h.chainName].some(x=>String(x||'').toLowerCase().includes(q))));
  return {hooks:matching.slice(cursor,cursor+limit),total:matching.length,
    nextCursor:cursor+limit<matching.length?String(cursor+limit):null};
}
async function detailPage(read,kind,args,value,total){
  let cursor=null;
  if(value?.startsWith('p.')&&value.length<=2048)cursor=value.slice(2);
  else if(value){
    let skip=offset(value);
    if(skip>=total)return {rows:[],next:null};
    while(skip){
      const result=await read(kind,{...args,cursor,limit:Math.min(skip,args.limit)});
      if(!result.next)return {rows:[],next:null};
      cursor=result.next;skip-=result.rows.length;
    }
  }
  const result=await read(kind,{...args,cursor});
  return {...result,next:result.next?'p.'+result.next:null};
}

async function eachHookDay(snapshot,selection,visit){
  async function consume(from,to){
    for await(const row of snapshot.pages('hookDays',{...selection,from,to}))visit(row);
  }
  if(selection.hook||selection.to-selection.from<=14*DAY){
    await consume(selection.from,selection.to);
    return;
  }
  const bounds=await snapshot.read('hookDayBounds',selection);
  if(!bounds)return;
  const width=14*DAY;
  for(let from=bounds.from;from<=bounds.to;){
    const group=[];
    for(let index=0;index<4&&from<=bounds.to;index++,from+=width){
      group.push(consume(from,Math.min(bounds.to,from+width-1)));
    }
    await Promise.all(group);
  }
}

async function compareSelection(snapshot,chain,hook,range){
  const pools=new Map(),observations=[],pairs=new Set();
  // The price comparison is a cohort of saved representative logs. Keep the
  // cost of building that cohort independent of total chain trading volume.
  const maxPoolDays=1200,maxSamples=8000;
  let size=0,limited=false;
  async function gather(args){
    const batch=[];
    async function getLogs(){
      const requests=[];
      while(batch.length)requests.push(snapshot.read('comparisonLogs',{pools:batch.splice(0,4)}));
      const results=(await Promise.all(requests)).flat();
      for(const row of results){
        pools.set(row.key,row.pool);
        if(row.pool.currency0&&row.pool.currency1&&args.hook&&row.events.length)pairs.add(row.pool.currency0+'/'+row.pool.currency1);
        observations.push(...row.events.slice(0,Math.max(0,maxSamples-observations.length)));
        if(row.limited||observations.length>=maxSamples)limited=true;
      }
    }
    for await(const item of snapshot.pages('comparisonPools',{chain,...range,...args})){
      if(++size>maxPoolDays||observations.length>=maxSamples){limited=true;break;}
      batch.push(item);
      if(batch.length===16)await getLogs();
    }
    if(batch.length)await getLogs();
  }
  await gather({hook});
  const candidates=[...pairs],available=[];
  for(let i=0;i<candidates.length;i+=16){
    if(size>=maxPoolDays||observations.length>=maxSamples){limited=true;break;}
    available.push(...await snapshot.read('comparisonPairs',{chain,...range,pairs:candidates.slice(i,i+16)}));
  }
  for(const pair of available){
    if(size>=maxPoolDays||observations.length>=maxSamples){limited=true;break;}
    await gather({pair});
  }
  return {...compareCoreSwaps({observations,pools,address:hook,chainId:chain,range}),limited};
}

export function projectedReader(memory,clock,store){
  const cache=new Map(),summaries=new Map(),overviews=new Map(),refreshing=new Map();
  const refreshAge=12_000, maximumAge=120_000, maximumSummaryBytes=10*1024**2;
  let summaryBytes=0,overviewPending=0,overviewTail=Promise.resolve();
  const chainNames=()=>new Map([...memory.managers.values()].map(m=>[m.chainId,m.name]));
  const scopeKey=(range,chain)=>[range.from,range.to,chain].join('/');
  function rememberSummary(key,entry){
    if(entry.hooks.length>12000)return;
    const bytes=Buffer.byteLength(JSON.stringify(entry.hooks));
    if(bytes>maximumSummaryBytes||summaries.get(key)?.at>entry.at)return;
    summaryBytes-=summaries.get(key)?.bytes||0;
    summaries.delete(key);summaries.set(key,{...entry,bytes});summaryBytes+=bytes;
    while(summaries.size>4||summaryBytes>maximumSummaryBytes){
      const oldest=summaries.keys().next().value;
      summaryBytes-=summaries.get(oldest).bytes;summaries.delete(oldest);
    }
  }
  function refresh(key,build){
    if(refreshing.has(key))return refreshing.get(key);
    const request=build().finally(()=>refreshing.delete(key));
    refreshing.set(key,request);
    return request;
  }
  function serialOverview(build){
    overviewPending++;
    const done=overviewTail.then(build).finally(()=>{overviewPending--;});
    overviewTail=done.catch(()=>{});
    return done;
  }
  return async function read(params){
    const view=params.get('view')||'overview',range=windowFor(params,clock()),{from,to}=range;
    const chain=params.get('chain')&&params.get('chain')!=='all'?Number(params.get('chain')):null;
    if(chain!==null&&(!Number.isSafeInteger(chain)||chain<1))throw invalid('Invalid chain.');
    const category=params.get('category'),q=(params.get('q')||'').toLowerCase().slice(0,160);
    const scope=params.get('scope')||'all';
    const address=['hook','comparison'].includes(view)?params.get('address')?.toLowerCase():null;
    if(view==='coverage'){
      const {chains}=await coverageFor(store,memory,chain,undefined,store.coverageQuery());
      return {asOf:clock(),chains,run:memory.state.get('collector')||null,feeCoverage:memory.state.get('feeCoverage')?.records};
    }
    if(!['overview','category','directory','hook','comparison','evidence'].includes(view))throw invalid('Unknown dashboard view.');
    if(['hook','comparison'].includes(view)&&(!chain||!/^0x[0-9a-f]{40}$/.test(address||'')))throw invalid('Select a chain and a hook address.');
    if((view==='category'&&!category)||(category&&!Object.hasOwn(categories,category)))throw invalid(view==='category'?'Choose a category.':'Unknown category.');
    if(['directory','category'].includes(view)&&!['all','attached','active'].includes(scope))throw invalid('Unknown directory scope.');
    if(view==='evidence'){
      const id=params.get('id');
      if(!id||id.length>320)throw invalid('Evidence record not found.',404);
      const {event,fact,indexing,rewinding}=await store.evidence(id);
      if(rewinding)throw invalid('The dashboard is checking a replaced block. Try again shortly.',503);
      if(indexing)throw invalid('The dashboard is indexing saved evidence. Try again shortly.',503);
      if(event)return {evidence:{...event,id,type:event.event,txHash:event.transactionHash,explorerUrl:transactionUrl(memory,event)}};
      if(fact)return {fact,evidence:fact};
      throw invalid('Evidence record not found.',404);
    }
    const summaryKey=scopeKey(range,chain),viewKey=JSON.stringify([view,summaryKey,category,q,scope,params.get('limit'),params.get('cursor')]);
    const pageOptions=['directory','category'].includes(view)?{category,q,scope,cursor:offset(params.get('cursor')),limit:pageSize(params)}:null;
    const build=()=>store.withSnapshot(async snapshot=>{
      const {read,pages,stamp}=snapshot;
      if(view==='comparison')return {comparison:await compareSelection(snapshot,chain,address,range)};
      const cached=JSON.stringify([stamp,memory.revision,view,from,to,chain,category,q,scope,params.get('limit'),params.get('cursor')]);
      if(view==='category'&&cache.has(cached))return cache.get(cached);
      const networks=new Map(),series=new Map(),hooks=new Map(),byCategory=new Map(),detailDays=[];
      const names=chainNames(),eligible=id=>!chain||id===chain,within=t=>t!=null&&t>=from&&t<=to;
      const prior=from-(to-from+1),selection={chain,from,to,...(address?{hook:address}:{})};
      const coverageResult=view==='overview'?await coverageFor(store,memory,chain,range,snapshot.queryCensus):null;
      const {chains=[],activityDays=new Set(),discoveryDays=new Set(),completeActivity=new Map(),completeDiscovery=new Map()}=coverageResult||{};
      const chainAsOf=new Map();
      function noteTimes(id,time){chainAsOf.set(id,Math.max(chainAsOf.get(id)||0,time||0));}
      for(const m of memory.managers.values())if(eligible(m.chainId))noteTimes(m.chainId,m.observedAt);
      function point(day){if(!series.has(day))series.set(day,newPoint(day));return series.get(day);}
      function hook(chainId,addr){
        const key=addressKey(chainId,addr);
        if(!hooks.has(key))hooks.set(key,{profile:hookProfile(memory,chainId,addr),prior:false,facts:0,priced:0,transactions:0});
        return hooks.get(key);
      }
      function net(id){
        if(!networks.has(id))networks.set(id,{allSwaps:0,hookedSwaps:0,unresolvedSwaps:0,liquidityChanges:0,transactions:0});
        return networks.get(id);
      }
      for(const p of memory.profiles.values())if(eligible(p.chainId)&&(!address||p.address.toLowerCase()===address))hook(p.chainId,p.address);
      let historical=false;
      for await(const row of pages('hookTotals',selection)){
        if(row.first>to&&!row.undated)continue;
        const p=hook(row.chainId,row.hook).profile;
        p.attached=true;p.firstSeen=row.first>=0&&row.first<=to?row.first:null;
        if(row.last<=to){p.lastSeen=row.last>=0?row.last:null;p.pools=row.pools;}
        else{p.pools=row.undated||0;if(p.firstSeen!==null){p.needsHistory=true;historical=true;}}
      }
      if(historical)for await(const {chainId,hook:addr,counts:c} of pages('historical',{...selection,from:0})){
        const p=hooks.get(addressKey(chainId,addr))?.profile;
        if(p?.needsHistory){p.pools+=c.pools;p.lastSeen=Math.max(p.lastSeen||0,c.lastInit||0);}
      }
      await eachHookDay(snapshot,{...selection,from:prior},({chainId,hook:addr,day,counts:c})=>{
        if(day<from){if(c.swaps)hook(chainId,addr).prior=true;return;}
        if(!c.swaps&&!c.liquidityChanges&&!c.donations&&!c.facts)return;
        const h=hook(chainId,addr),p=h.profile;
        const active=Number(c.swaps>0);
        p.swaps+=c.swaps||0;p.liquidityChanges+=c.liquidityChanges||0;p.activeDays+=active;
        if(c.lastSample)p.lastSeen=Math.max(p.lastSeen||0,c.lastSample);
        h.facts+=c.facts||0;h.priced+=c.pricedFacts||0;h.transactions+=c.feeTransactions||0;
        if(active)point(day).hooks++;
        if(address&&(c.swaps||c.liquidityChanges||c.donations))detailDays.push({...newPoint(day),swaps:c.swaps||0,liquidityChanges:c.liquidityChanges||0});
        if(view==='category'&&p.categoryId===category&&(c.swaps||c.liquidityChanges||c.donations)){
          const b=byCategory.get(day)||{from:day,to:day+DAY-1,hooks:0,swaps:0};
          b.hooks+=active;b.swaps+=c.swaps||0;byCategory.set(day,b);
        }
      });
      for await(const {chainId,day,counts:c} of pages('networks',selection)){
        const n=net(chainId),p=point(day);
        const swaps=c.swaps||0,hooked=c.hookedSwaps||0,unresolved=c.unresolvedSwaps||0,liquidity=c.liquidityChanges||0,pools=c.pools||0;
        p.swaps+=swaps;p.hookedSwaps+=hooked;p.unresolvedSwaps+=unresolved;p.liquidityChanges+=liquidity;p.pools+=pools;
        n.allSwaps+=swaps;n.hookedSwaps+=hooked;n.unresolvedSwaps+=unresolved;n.liquidityChanges+=liquidity;n.transactions+=c.feeTransactions||0;
        if(swaps||liquidity||c.donations)activityDays.add(day);
        if(pools)discoveryDays.add(day);
        noteTimes(chainId,c.lastFact);
      }
      const asOf=Math.max(0,...chainAsOf.values())||null,all=[];
      for(const h of hooks.values()){
        const {needsHistory,...profile}=h.profile;
        if(!profile.attached&&!h.facts&&!memory.profiles.has(addressKey(profile.chainId,profile.address))&&!profile.activeDays&&!profile.liquidityChanges)continue;
        if(profile.attached&&within(profile.firstSeen))point(dayOf(profile.firstSeen)).newHooks++;
        all.push(summarizeHook(profile,names.get(profile.chainId)||String(profile.chainId),h.facts,h.prior));
      }
      all.sort(rank);
      async function fees(items,transactions){
        const observed=items.filter(h=>h.evidenceCount),keys=new Set(observed.map(h=>addressKey(h.chainId,h.address)));
        const amounts=new Map();
        let facts=0,pricedFacts=0;
        for(const key of keys){const h=hooks.get(key);facts+=h.facts;pricedFacts+=h.priced;}
        if(!facts)return {hooks:0,transactions:0,facts,pricedFacts,amounts:[]};
        for await(const row of pages('amounts',selection)){
          if(!keys.has(addressKey(row.chainId,row.hook)))continue;
          const {asset,symbol,decimals,stage,beneficiaryRole,id}=row.reference,group=[row.chainId,row.hook,asset,stage,beneficiaryRole].join('/');
          const amount=amounts.get(group)||{chainId:row.chainId,hook:row.hook,asset,symbol,decimals,stage,beneficiaryRole,id,count:0,raw:0n};
          amount.count+=row.count;amount.raw+=BigInt(row.amountRaw);amounts.set(group,amount);
        }
        if(transactions===undefined){
          transactions=[...keys].reduce((sum,key)=>sum+hooks.get(key).transactions,0);
          for await(const entry of pages('sharedReceipts',selection)){
            if(!eligible(entry.chainId))continue;
            const duplicates=Object.keys(entry.hooks).filter(a=>keys.has(addressKey(entry.chainId,a))).length;
            if(duplicates>1)transactions-=duplicates-1;
          }
        }
        return {hooks:observed.length,transactions,facts,pricedFacts,amounts:[...amounts.values()].map(({raw,...amount})=>({...amount,amountRaw:String(raw)}))};
      }
      let result;
      if(view==='overview'){
        const totals=counts(all,within),families=new Map(),repeated=all.filter(h=>h.activeDays>=2);
        const covered=chains.map(c=>{const {transactions,...activity}=net(c.chainId);return {...c,...counts(all.filter(h=>h.chainId===c.chainId),within),...activity,coverage:c.status};});
        const observedNetworks=[...networks.values()];
        totals.hookedSwaps=totals.swaps;totals.allSwaps=observedNetworks.reduce((sum,c)=>sum+c.allSwaps,0);totals.unresolvedSwaps=observedNetworks.reduce((sum,c)=>sum+c.unresolvedSwaps,0);
        totals.hooklessSwaps=totals.allSwaps-totals.hookedSwaps-totals.unresolvedSwaps;
        for(const h of all)if(h.family&&h.swaps)families.set(h.family,(families.get(h.family)||0)+h.swaps);
        const timeline=[];
        for(let day=from;day<=to;day+=DAY){
          const p=point(day),fullActivity=chains.length>0&&completeActivity.get(day)===chains.length;
          const fullDiscovery=chains.length>0&&completeDiscovery.get(day)===chains.length;
          const a=fullActivity||activityDays.has(day),i=fullDiscovery||discoveryDays.has(day),resolved=p.unresolvedSwaps===0;
          timeline.push({...p,newHooks:i?p.newHooks:null,pools:i?p.pools:null,swaps:a?p.swaps:null,
            hooks:a&&(resolved||p.hooks>0)?p.hooks:null,hookedSwaps:a&&(resolved||p.hookedSwaps>0)?p.hookedSwaps:null,
            discoveryCoverage:fullDiscovery?'complete':i?'partial':'unscanned',activityCoverage:fullActivity?'complete':a?'partial':'unscanned',
            attributionCoverage:a&&(resolved&&fullActivity)?'complete':a?'partial':'unscanned',
            coverage:fullDiscovery&&fullActivity&&resolved?'complete':a||i?'partial':'unscanned'});
        }
        const highlights=await Promise.all(all.filter(h=>h.evidenceCount>0).sort((a,b)=>b.evidenceCount-a.evidenceCount).slice(0,8).map(async h=>
          ({...h,facts:(await read('facts',{chain:h.chainId,hook:h.address,from,to,limit:1})).rows})));
        result={range,asOf,totals,chains:covered,series:timeline,highlights,
          categories:Object.entries(categories).map(([id,[label,description]])=>({id,label,description,...counts(all.filter(h=>h.categoryId===id),within)})),
          repeat:{active:totals.activeHooks,activeOnMultipleDays:repeated.length,returning:totals.returningHooks,leaders:repeated.sort((a,b)=>b.activeDays-a.activeDays).slice(0,5)},
          feeSummary:await fees(all,[...networks.values()].reduce((sum,n)=>sum+n.transactions,0)),
          concentration:{families:[...families].sort((a,b)=>b[1]-a[1]).slice(0,5).map(([family,swaps])=>({family,swaps})),denominator:totals.hookedSwaps}};
      }else if(view==='hook'){
        const h=all[0];
        if(!h)throw invalid('Hook has no indexed evidence.',404);
        const includeComparison=params.get('comparison')!=='0';
        const [pools,facts,recent,comparison,feeSummary]=await Promise.all([
          detailPage(read,'pools',{...selection,limit:pageSize(params)},params.get('cursor'),h.pools),
          detailPage(read,'facts',{...selection,limit:60},params.get('factCursor'),h.evidenceCount),
          read('recent',selection),includeComparison?(h.swaps?compareSelection(snapshot,chain,address,range):compareCoreSwaps({observations:[],pools:new Map(),address,chainId:chain,range})):null,
          fees([h],hooks.get(addressKey(chain,address)).transactions),
        ]);
        return {hook:h,range,asOf,series:detailDays.sort((a,b)=>a.from-b.from),...(includeComparison?{comparison}:{}),feeSummary,total:h.pools,nextCursor:pools.next,
          facts:facts.rows,factTotal:h.evidenceCount,factNextCursor:facts.next,
          recent:recent.map(r=>({...r,type:r.event,time:r.timestamp,chainId:chain,txHash:r.transactionHash,hookAddress:address})),
          pools:pools.rows.map(p=>({...p,id:'log:'+p.chainId+':'+p.transactionHash+':'+p.logIndex,explorerUrl:transactionUrl(memory,p),token0:p.currency0,token1:p.currency1,firstSeen:p.timestamp}))};
      }else {
        result={range,asOf,...directoryPage(all,pageOptions)};
        if(view==='category'){
          const items=all.filter(h=>h.categoryId===category);
          const [label,description]=categories[category],row={id:category,label,description,...counts(items,within)};
          Object.assign(result,{category:row,totals:row,series:[...byCategory.values()].sort((a,b)=>a.from-b.from),feeSummary:await fees(items)});
        }
      }
      if(view==='overview'||view==='directory'){
        const at=snapshot.at??Date.now();
        result.projectionAsOf=Math.floor(at/1000);
        rememberSummary(summaryKey,{at,stamp,asOf,chainAsOf,hooks:all});
        if(view==='overview'&&JSON.stringify(result).length<500_000&&!(overviews.get(viewKey)?.at>at)){
          overviews.delete(viewKey);overviews.set(viewKey,{at,stamp,result});
          if(overviews.size>8)overviews.delete(overviews.keys().next().value);
        }
      }else if(view==='category'&&JSON.stringify(result).length<500_000){
        if(cache.size>=8)cache.delete(cache.keys().next().value);cache.set(cached,result);
      }
      return result;
    });
    let previous;
    if(view==='overview')previous=overviews.get(viewKey);
    if(view==='directory'){
      const exact=summaries.get(summaryKey),broader=chain?summaries.get(scopeKey(range,null)):null;
      const entry=exact&&(!broader||exact.at>=broader.at)?exact:broader;
      if(entry&&Date.now()-entry.at<maximumAge){
        const items=chain?entry.hooks.filter(row=>row.chainId===chain):entry.hooks;
        const asOf=chain?entry.chainAsOf.get(chain)||null:entry.asOf;
        previous={at:entry.at,stamp:entry.stamp,broad:entry===broader,
          result:{range,asOf,projectionAsOf:Math.floor(entry.at/1000),...directoryPage(items,pageOptions)}};
      }
    }
    const age=previous?Date.now()-previous.at:Infinity,currentStamp=store.publishedStamp?.();
    const changing=store.isChanging?.(),same=currentStamp!==undefined&&currentStamp===previous?.stamp;
    const load=()=>view==='overview'?serialOverview(build):build();
    if(previous&&age<maximumAge&&(changing||same||(previous.broad&&age<refreshAge))){
      if((age>=refreshAge||!same)&&refreshing.size<4&&(view!=='overview'||overviewPending===0))void refresh(viewKey,load).catch(()=>{});
      return previous.result;
    }
    return view==='overview'||view==='directory'?refresh(viewKey,load):build();
  };
}
