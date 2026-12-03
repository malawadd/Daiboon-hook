import { addressKey } from '../store.mjs';

const DAY=86400;
const categories={
  launches:['Launches & distribution','Issuance, launches and distribution of new markets.'],
  liquidity:['Liquidity management','Provisioning and managing liquidity across price ranges.'],
  incentives:['Fees & incentives','Changing fees and distributing trading incentives.'],
  execution:['Order execution','Custom paths for executing and settling orders.'],
  access:['Access & risk','Enforcing market access, limits and risk policies.'],
  unclassified:['Unclassified','A pool names this hook. Its economic purpose is still unverified.'],
};
const dayOf=t=>Math.floor(t/DAY)*DAY;
const invalid=(message,status=400)=>Object.assign(new Error(message),{status});
export { DAY, categories, dayOf, invalid, windowFor };
function dayParam(value) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw invalid('Use a UTC calendar date.');
  const t=Date.parse(value+'T00:00:00Z')/1000;
  if(!Number.isFinite(t)||new Date(t*1000).toISOString().slice(0,10)!==value) throw invalid('Invalid UTC date.');
  return t;
}
function windowFor(params,now) {
  const range=params.get('range')||'30';
  if(!['7','30','90','all'].includes(range)) throw invalid('Unknown period.');
  const end=params.has('to')?dayParam(params.get('to')):dayOf(now);
  const start=params.has('from')?dayParam(params.get('from')):range==='all'?dayParam('2025-01-01'):end-(Number(range)-1)*DAY;
  if(end<start||end-start>DAY*365*20) throw invalid('Invalid period.');
  return {from:start,to:end+DAY-1};
}
function categoryFor(profile) {
  const key=String(profile?.category||'').toLowerCase();
  if(Object.hasOwn(categories,key)) return key;
  if(/launch|issuance|distribution/.test(key)) return 'launches';
  if(/liquid|market.mak/.test(key)) return 'liquidity';
  if(/fee|incentiv/.test(key)) return 'incentives';
  if(/swap|order|execut/.test(key)) return 'execution';
  if(/risk|access/.test(key)) return 'access';
  return 'unclassified';
}
const bits=['afterRemoveLiquidityReturnsDelta','afterAddLiquidityReturnsDelta','afterSwapReturnsDelta','beforeSwapReturnsDelta','afterDonate','beforeDonate','afterSwap','beforeSwap','afterRemoveLiquidity','beforeRemoveLiquidity','afterAddLiquidity','beforeAddLiquidity','afterInitialize','beforeInitialize'];
function permissions(address) {
  const flags=parseInt(address.slice(-4),16);
  return bits.filter((_,i)=>(flags & (1<<i))!==0);
}
export function hookProfile(memory,chainId,address){
  const p=memory.profiles.get(addressKey(chainId,address))||{},ref=p.reference||{},category=categoryFor(p.category?p:ref);
  return {...ref,...p,chainId,address:address.toLowerCase(),name:p.name||ref.name||null,categoryId:category,
    category,permissions:permissions(address),firstSeen:null,lastSeen:null,pools:0,swaps:0,liquidityChanges:0,activeDays:0,
    attached:false,profileSource:p.name?'Project documentation':p.reference?'Registry listing':null};
}
export function summarizeHook(h,chainName,evidenceCount,hadPrior){
  return {...h,chainName,returning:!!(hadPrior&&h.activeDays),evidenceCount,
    sourceStatus:h.attached?'Pool observed':evidenceCount?'Receipt observed':h.profileSource||'Documented deployment'};
}
export function counts(items,within){return {hooks:items.filter(i=>i.attached).length,documentedHooks:items.length,newHooks:items.filter(i=>i.firstSeen!=null&&within(i.firstSeen)).length,
  activeHooks:items.filter(i=>i.activeDays>0).length,returningHooks:items.filter(i=>i.returning).length,pools:items.reduce((s,i)=>s+i.pools,0),
  swaps:items.reduce((s,i)=>s+i.swaps,0),classifiedHooks:items.filter(i=>i.attached&&i.categoryId!=='unclassified').length};}
export function newPoint(day){return {from:day,to:day+DAY-1,swaps:0,hookedSwaps:0,unresolvedSwaps:0,pools:0,newHooks:0,hooks:0,liquidityChanges:0};}
