import { readFileSync } from 'node:fs';
import { boundFamilyState, buildFamilyMechanism, matchFamilyCompilation } from './family-mechanisms.mjs';
import { saturnBootstrapCase } from './family-mechanisms-bootstrap.mjs';
import { profiles } from '../economics/profiles.mjs';
import { eventTopics, normalizeLogs } from '../indexer/events.mjs';
import { staticManagers } from '../indexer/manifest.mjs';
import { buildRepresentativeCases, indexAdapterCases } from './research-cases.mjs';
import { buildEconomicCases } from './research-economic-cases.mjs';
import { archiveEconomicCases } from './research-archive-economics.mjs';
import { creatorFeeDossier } from './research-creator-history.mjs';
import { buildGroveEvidence } from './research-grove.mjs';
import { elysiumCreditDossier } from './research-elysium-claims.mjs';
import { eulerEconomics } from './research-euler-delegates.mjs';
import { wrapperResearch } from './research-wrappers.mjs';
import { buildProxyEvidence } from './research-proxies.mjs';
import { strategyFeeAccounting, strategyFeeState } from './research-source-accounting.mjs';
import { launchSourceAccounting } from './research-launch-accounting.mjs';
import { buildStrategyCases } from './research-strategy-cases.mjs';
import { reviewedCallbackNotes } from './research-source-notes.mjs';
import { AEGIS, ETH_CREATOR, INK_FEE } from './research-case-collect.mjs';

const HOOKS='https://github.com/Uniswap/v4-core/blob/main/src/libraries/Hooks.sol';
const HOOKLIST='https://github.com/Uniswap/hooklist/blob/65905c400938f5f8ca2da23f077017d083f70796/hooks/';
const registryChain = new Map(Object.entries({
  1:'ethereum',10:'optimism',56:'bnb',130:'unichain',137:'polygon',143:'monad',196:'xlayer',
  480:'worldchain',1868:'soneium',4217:'tempo',4326:'megaeth',4663:'robinhood',5042:'arc',
  8453:'base',42161:'arbitrum',42220:'celo',43114:'avalanche',57073:'ink',59144:'linea',81457:'blast',7777777:'zora',
}).map(([id,slug])=>[Number(id),slug]));
const decodeFixture=path=>JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'));
export const bundledEvidence=decodeFixture('./research-case-evidence.json');
const familyEvidence=decodeFixture('./research-family-evidence.json');
const wrapperEvidence=decodeFixture('./research-wrapper-evidence.json');
const baseEconomics=decodeFixture('../economics/evidence.json');
const baseAdapterCases=indexAdapterCases(baseEconomics);
const adapterCache=new WeakMap();
function adapterCasesFor(evidence) {
  if(!evidence?.economicsDatasets?.length)return baseAdapterCases;
  if(!adapterCache.has(evidence)) adapterCache.set(evidence,indexAdapterCases(baseEconomics,evidence.economicsDatasets));
  return adapterCache.get(evidence);
}
const curator=new Map(profiles.map(row=>[row.chainId+':'+row.address,row]));
const managers=new Map(staticManagers.map(row=>[row.chainId,row]));
const hookFlags=['beforeInitialize','afterInitialize','beforeAddLiquidity','afterAddLiquidity','beforeRemoveLiquidity','afterRemoveLiquidity',
  'beforeSwap','afterSwap','beforeDonate','afterDonate','beforeSwapReturnDelta','afterSwapReturnDelta','afterAddLiquidityReturnDelta','afterRemoveLiquidityReturnDelta'];
const explanations=[
  'Can restrict accepted pool keys.','Can initialize hook-local pool state.','Can constrain position additions.','Runs after adding liquidity.',
  'Can constrain removal.','Runs after removing liquidity.','Can supply a fee override to a dynamic-fee pool.','Runs after the core swap.',
  'Runs before donation to core liquidity.','Runs after donation to core liquidity.','May return a swap delta before core accounting.',
  'May return delta on the unspecified swap currency.','May return an addition delta.','May return a removal delta.',
];
const matches=new Set(['exact-runtime-match','runtime-match','explorer-full-verification','explorer-partial-verification']);
const indirectMatches=new Set(['exact-runtime-source-peer','compiler-immutable-runtime-peer','delegate-implementation-pinned-source']);
const idFor = row=>row.chainId+':'+row.address.toLowerCase();
const unique = items=>[...new Set(items.filter(Boolean))];
const provenanceItem=(id,label,kind,status,details,url,fields={})=>({id,label,kind,status,details,url:url??null,...fields});
const claim=(id,title,statement,status,scope,provenanceIds,caseIds=[])=>({id,title,statement,status,scope,provenanceIds,caseIds});

const families=new Map([
  ['Clanker', {
    liquidityModel:'Native concentrated liquidity and locker-managed LP incentives',
    architecture:['Launch contracts initialize v4 pools and their launch positions. Core fees, locker payouts and hook charges depend on the verified deployment and pool terms.'],
    economics:'Clanker launch variants can set core swap fees and use separate hook charge and LP fee paths. Source for the individual deployment and its receipts establish those amounts and recipients.',
    fees:['LP fee','Callback fee'],roles:['Liquidity provider','Configured hook fee beneficiary'],
  }],
  ['Flaunch', {
    liquidityModel:'Launch-phase liquidity, native v4 positions and BidWall liquidity',
    architecture:['Published PositionManager families can route through a fair-launch mechanism before ordinary v4 liquidity, with BidWall and escrow components in identified versions.',
      'Position management and creator rights depend on the verified deployed generation.'],
    economics:'Pool distributions can credit creators, a treasury, the BidWall and the platform. Escrow deposits establish accounting credit. Beneficiary withdrawal requires later evidence.',
    fees:['Launch or swap fees','Pool fee distribution','Escrow accounting'],roles:['Creator','Project protocol','Pool treasury','BidWall','Referrer'],
  }],
  ['Doppler', {
    liquidityModel:'Scheduled bootstrapping or multi-position native liquidity',
    architecture:['Initializer and hook variants place liquidity across price ranges and move it as the launch progresses. Controls depend on the selected initializer.'],
    economics:'Swap fees, integrator allocations and LP withdrawal or migration require the exact pool, initializer and beneficiary terms.',
    fees:['Launch-configured fees'],roles:['Liquidity provider','Configured fee recipient'],
  }],
  ['Arrakis', {
    liquidityModel:'Vault-managed concentrated liquidity',
    architecture:['The private-market hook is listed for Arrakis vault infrastructure. Position ownership and operation depend on the selected vault.'],
    economics:'Position fees, the vault balance and any operator fees require evidence from the position and corresponding fee claims.',
    fees:['Pool LP fee','Vault accounting'],roles:['Vault users','Liquidity operator'],
  }],
  ['Zora', {
    liquidityModel:'Creator-coin or post-coin native liquidity',
    architecture:['Creator and post hook versions apply Zora coin-market rules around swaps. The routing list identifies deployment versions.'],
    economics:'The designated creator, project and referral rights can vary by coin generation and configuration.',
    fees:['Coin fee and reward rules'],roles:['Creator','Project protocol','Configured referrer'],
  }],
  ['Angstrom', {
    liquidityModel:'Bundle-mediated execution and LP rewards',
    architecture:['Angstrom bundle settlement coordinates order intake and pool execution. Bundle and reward behavior is family-level context.'],
    economics:'Settlement proceeds and LP rewards require decomposition by bundle and asset before establishing payments.',
    fees:['Bundle settlement','LP reward accounting'],roles:['Liquidity provider','Order participant'],
  }],
]);

const studies = new Map([
  ['57073:'+INK_FEE,{
    name:'Ink output-fee hook',family:'Unidentified output-fee hook',
    summary:'An Ink afterSwap callback charges part of the output of an observed core v4 swap.',
    architecture:['The address enables afterSwap and afterSwapReturnDelta. An onchain getter binds the hook to the Ink PoolManager.',
      'The traced swap transfers the charge to the hook before sending the remaining output to the router.'],
    liquidity:['A core v4 swap records active liquidity for this pool leg. Position ownership and withdrawal controls remain unverified.'],
    unknowns:['The explorer and Sourcify did not provide verified source. The four-word event ABI, admin authority and final beneficiaries remain unresolved.'],
    economics:'The detailed swap shows a charge consistent with 2,500 parts per million of output. The PoolManager Swap log reports zero in its own fee field. The hook receives the charge.',
    gaps:['The two equal event words support a numerical split. Their roles and final recipients remain unknown.',
      'The multi-pool sample contains mixed rounding relative to output divided by 400. It leaves the deployed formula unresolved.',
      'The multi-pool receipt includes transfers of different assets, each with its own raw-unit scale.'],
    fees:['Callback output charge','Core fee field'],roles:['Hook contract custody'],liquidityModel:'Core v4 liquidity observed; ownership unresolved',
  }],
  ['1:'+ETH_CREATOR,{
    name:'Native-ETH creator fee hook',family:'Native-ETH creator fee hook',
    summary:'The verified partial source has native-ETH creator fee paths for swaps and liquidity removals. The fee is immutable and reads zero at the sale block.',
    architecture:['Initialization requires native ETH as currency0. The ETH-input swap branch returns without a callback charge. The token-for-ETH branch calculates a fee on positive ETH output.',
      'The removal callback applies the same formula to positive ETH proceeds. The captured source exposes the configured creator via a getter.'],
    liquidity:['The observed pool uses core native liquidity and a static zero fee setting. Source exposes the removal path. The retained receipts exercise swaps.'],
    unknowns:['LP-level realized income or removal proceeds remain outside the sample.'],
    economics:'The creator is the coded beneficiary of the callback fee. The historical creatorFeeBps getter returned zero in the actual sale block, and CreatorFeeTaken records a zero amount.',
    gaps:['The removal-side result follows from the source branch and immutable rate. An actual removal receipt remains to be captured.',
      'A positive native transfer to the swap recipient is part of the observed trade settlement.'],
    fees:['Creator fee path','Core LP fee field'],roles:['Configured creator'],liquidityModel:'Native ETH / ERC-20 concentrated liquidity',
    sourceRanges:[[18,29],[32,54],[56,72],[74,92]],
  }],
  ['57073:'+AEGIS,{
    name:'AegisHook',family:'Aegis',
    summary:'The Ink AegisHook integrates a dynamic fee manager, oracle, limit-order manager and AegisEngine. Pinned historical getters identify each address.',
    architecture:['beforeSwap obtains a dynamic fee override. afterSwap updates the oracle and limit-order module. The input callback fee path depends on exact-in or exact-out mode.',
      'Owner authorization covers pausing, configuring the pool-specific callback charge and withdrawing market shares. Administration of the external modules requires separate evidence.'],
    liquidity:['The callback fee path can mint ERC-6909 claims and add them to pending pool fees. The engine can convert eligible amounts into full-range liquidity after its cooldown.',
      'The hook holds market shares until the owner withdraws them. The sampled swap receipts establish the LP fee rates.'],
    unknowns:['The checked pool and block establish a zero callback parameter for that pool. Other pools and periods require separate reads.'],
    economics:'In the detailed swap, the selected dynamic LP fee was 2,091 pips including surge. That pool’s callback fee parameter and pending fees read zero. Source supports a distinct callback charge and reinvestment path under other settings.',
    gaps:['The sample did not observe a positive callback charge, reinvestment or owner withdrawal.',
      'No individualized LP payout appears in the selected receipt.'],
    fees:['Dynamic LP fee','Callback input fee','Reinvestment'],roles:['Liquidity provider','Hook-owned position','Owner with market-share withdrawal authority'],
    liquidityModel:'Core concentrated liquidity and conditional full-range engine reinvestment',
    sourceRanges:[[132,170],[174,288],[311,385],[409,491]],
  }],
]);

function sourceText(status) {
  return {
    'exact-runtime-match':'Exact runtime match reported by Sourcify','runtime-match':'Runtime match reported by Sourcify',
    'explorer-full-verification':'Explorer full source verification','explorer-partial-verification':'Explorer partial source verification',
    'no-sourcify-runtime-match':'No Sourcify runtime match found','no-verified-explorer-source':'No verified explorer source found',
    'source-query-unavailable':'Source query unavailable','source-unchecked':'Source verification pending',
    'exact-runtime-peer':'Exact runtime peer of a partially verified Ethereum hook',
    'exact-runtime-source-peer':'Source from a verified deployment with identical pinned runtime',
    'compiler-immutable-runtime-peer':'Runtime matches verified source outside compiler immutable words',
    'delegate-implementation-pinned-source':'Verified implementation of an exact MetaProxy',
    'immutable-runtime-peer':'Runtime matches the verified wrapper after applying deployment immutables',
  }[status]??status;
}

function poolData(row,localProfile,extra) {
  const grouped=new Map();
  for(const pool of [...(localProfile?.pools??[]),...(extra??[])]) {
    if (pool.chainId!==row.chainId||pool.hook?.toLowerCase()!==row.address||!pool.poolId||!pool.manager) continue;
    const key=pool.manager+':'+pool.poolId;
    if (!grouped.has(key)||pool.rawTopics) grouped.set(key,pool);
  }
  return [...grouped.values()].sort((left,right)=>left.blockNumber-right.blockNumber||left.logIndex-right.logIndex);
}

function decodePoolWitness(pool) {
  if (!Array.isArray(pool.rawTopics)||pool.rawTopics[0]!==eventTopics.Initialize) return null;
  try {
    const [log]=normalizeLogs([{
      address:pool.manager,topics:pool.rawTopics,data:pool.rawData,removed:false,
      blockNumber:'0x'+pool.blockNumber.toString(16),blockHash:pool.blockHash,
      logIndex:'0x'+pool.logIndex.toString(16),transactionHash:pool.transactionHash,
    }],pool.manager,'initialize',pool.blockNumber,pool.blockNumber);
    return log?.hook===pool.hook && log.poolId===pool.poolId ? log : null;
  } catch { return null; }
}

function poolCase(pool) {
  const raw=decodePoolWitness(pool);
  const txHash=pool.transactionHash??pool.txHash;
  if (!txHash||!pool.blockHash||!Number.isInteger(pool.logIndex)) return null;
  const id='pool:'+pool.chainId+':'+txHash+':'+pool.logIndex;
  const {poolId,manager,currency0,currency1,fee,tickSpacing,sqrtPriceX96,hook,tick,dynamicFee}=pool;
  return {
    id,title:'PoolManager initialization',kind:'pool',chainId:pool.chainId,txHash,
    blockNumber:pool.blockNumber,blockHash:pool.blockHash,timestamp:pool.timestamp,url:pool.explorerUrl??null,
    summary:'PoolManager '+manager+' records this exact hook in pool '+poolId+'. '+(raw?'The event bytes are retained.':'The frozen index retains the originally decoded coordinates.'),
    provider:pool.receiptSource??pool.source??null,poolId,
    logs:[{logIndex:pool.logIndex,address:manager,event:'PoolManager.Initialize',topics:raw?pool.rawTopics:null,data:raw?pool.rawData:null,
      decoded:{poolId,currency0,currency1,fee,tickSpacing,sqrtPriceX96,hook,tick,dynamicFee}}],
    flows:[],
  };
}

function addState(evidence,study,provenance,claims) {
  const state=study?.states;
  const runtime=evidence?.runtime?.status!=='runtime-query-unavailable'&&evidence?.runtime ? evidence.runtime : state?{
    status:'observed',blockNumber:state.blockNumber,blockHash:state.blockHash,
    timestamp:state.timestamp,codeSize:state.codeSize,bytecodeSha256:state.codeSha256,url:state.url,
  }:evidence?.runtime??null;
  if (runtime) {
    const {status,blockNumber,blockHash,bytecodeSha256,codeSize,url,timestamp}=runtime;
    const result=status==='observed'?codeSize+' bytes · SHA-256 '+bytecodeSha256:
      status==='no-code-at-block'?'RPC returned empty code at the pinned block.':'Archive state was unavailable from the checked providers.';
    provenance.push(provenanceItem('runtime','Pinned runtime bytecode','rpc-state',status,result,url,{blockNumber,blockHash,timestamp,method:'eth_getCode'}));
    if (status!=='runtime-query-unavailable') claims.push(claim('runtime','Runtime code observation',result,status,'Deployment at the indicated block',['runtime']));
  }
  const report=evidence?.source?.proxy;
  const proxy=state?.implementationSlot?{type:'EIP-1967 implementation slot',value:state.implementationSlot,
    slot:state.implementationSlotKey,blockNumber:state.blockNumber,blockHash:state.blockHash}:
    runtime?.minimalProxyTarget?{type:'ERC-1167 minimal proxy',implementation:runtime.minimalProxyTarget,blockNumber:runtime.blockNumber,blockHash:runtime.blockHash}:
    report?.isProxy?{type:report.proxyType,implementations:report.implementations,status:'Verifier report'}:null;
  if (proxy) {
    provenance.push(provenanceItem('proxy','Implementation evidence','rpc-state','observed',
      state?.implementationSlot?'Recorded storage result for one standard implementation slot.':runtime?.minimalProxyTarget?
      'Observed the standard ERC-1167 minimal proxy runtime pattern.':'Sourcify reported proxy and implementation metadata.',
      state?.url??runtime?.url??evidence?.source?.url,proxy));
  }
  const reads=(state?.results??[]).filter(read=>read.status==='observed').map(read=>{
    const id='read-'+read.name;
    const saved={...read,blockNumber:state.blockNumber,blockHash:state.blockHash,timestamp:state.timestamp,provenanceId:id};
    provenance.push(provenanceItem(id,read.name,'rpc-state',read.status,JSON.stringify(read.value),read.url??state.url,
      {method:'eth_call',calldata:read.calldata,result:read.result,blockNumber:state.blockNumber,blockHash:state.blockHash,timestamp:state.timestamp}));
    claims.push(claim(id,read.name,'Historical state returned '+JSON.stringify(read.value)+'.','observed','Exact address and block',[id]));
    return saved;
  });
  return {runtime,proxy,reads};
}
function addSources(row,evidence,study,content,provenance,claims) {
  const matched=study?.source?.sourceCode || study?.source?.files ? study.source :
    matches.has(evidence?.source?.status) || indirectMatches.has(evidence?.source?.status)
      ? evidence.source : study?.source??evidence?.source;
  const source=matched??{status:'source-unchecked',url:row.explorerUrl??null};
  const {status,contractName,qualifiedName,compiler,sourceSha256,deployment,reportedAt}=source;
  const ranges=content?.sourceRanges??[];
  const sourceLines=source.sourceCode?.split(/\r?\n/);
  const sourceExcerpts=sourceLines?ranges.map(([start,end])=>({file:qualifiedName,start,end,lines:sourceLines.slice(start-1,end)})):
    source.files?.flatMap(file=>file.excerpts.map(excerpt=>({...excerpt,sha256:file.sha256})))??[];
  const description=matches.has(status)?[contractName,qualifiedName,compiler].filter(Boolean).join(' · '):
    status==='immutable-runtime-peer'?'The pinned runtime matches the verified wrapper outside documented compiler immutable slots.':
    status==='exact-runtime-source-peer'?'The pinned runtime SHA-256 equals that of '+source.peerDeployment+'. Its verified source links the same executable. Separate deployment state governs fees and recipients.':
    status==='compiler-immutable-runtime-peer'?'The deployment and verified peer '+source.peerDeployment+' agree over '+source.unmaskedBytes+' runtime bytes, including compiler metadata. Other bytes are compiler-documented immutable words. Separate deployment state governs fees and recipients.':
    status==='delegate-implementation-pinned-source'?'The complete MetaProxy runtime identifies the fixed delegate '+source.implementation+'. The delegate’s runtime at the same block equals the bytes paired with its verified implementation source.':
    status==='no-sourcify-runtime-match'?'The queried verification service returned no runtime match for this chain and address.':
    status==='no-verified-explorer-source'?'The queried explorer exposes runtime bytes and omits a verified source bundle.':
    status==='source-query-unavailable'?'The public source query failed or reached the service limit.':'No verifier response was retained for this address.';
  provenance.push(provenanceItem('source',sourceText(status),'verified-source',status,description,source.url,
    {contractName,qualifiedName,compiler,sourceSha256,sourceExcerpts,deployment,reportedAt,datasetUrl:source.datasetUrl,
      ...(source.runtimeSha256?{runtimeSha256:source.runtimeSha256,blockNumber:source.blockNumber,blockHash:source.blockHash,
        timestamp:source.timestamp,responseSha256:source.responseSha256}:{}),
      ...(source.peerDeployment?{peerDeployment:source.peerDeployment,peerVerificationStatus:source.peerVerificationStatus,
        peerBlockNumber:source.peerBlockNumber,peerBlockHash:source.peerBlockHash}:{}),
      ...(status==='compiler-immutable-runtime-peer'?{normalizedRuntimeSha256:source.normalizedRuntimeSha256,
        compilerEvidenceSha256:source.compilerEvidenceSha256, compilerMetadataMatchId:source.compilerMetadataMatchId,
        compilerImmutableReferences:source.compilerImmutableReferences,compilerImmutableValues:source.compilerImmutableValues,
        runtimeProvider:source.runtimeProvider,runtimeProviderSample:source.runtimeProviderSample,peerRuntimeSha256:source.peerRuntimeSha256,
        ...(source.publisherDocument?{publisherDocument:source.publisherDocument}:{})}:{}),
      ...(status==='delegate-implementation-pinned-source'?{implementation:source.implementation,
        implementationRuntimeSha256:source.implementationRuntimeSha256,implementationRpc:source.implementationRpc,
        implementationVerificationStatus:source.implementationVerificationStatus,implementationDeployment:source.implementationDeployment,
        publisherUrl:source.publisherUrl,publisherSha256:source.publisherSha256,sourcifySha256:source.sourcifySha256}:{}),}));
  if (matches.has(status)) {
    claims.push(claim('source','Source identity',sourceText(status)+'. '+description,'verifier-reported','Deployment source match',['source']));
  } else if(status==='exact-runtime-source-peer') {
    claims.push(claim('source','Source from identical runtime',description,'bytecode-equivalent','Bytecode identity of two deployments',['source','runtime']));
  } else if(status==='compiler-immutable-runtime-peer') {
    claims.push(claim('source','Source matched with compiler immutables',description,'verified-immutable-comparison',
      'Runtime comparison with compiler-declared immutable references',['source','runtime']));
  } else if(status==='delegate-implementation-pinned-source') {
    claims.push(claim('source','Verified delegate source',description,'verified-delegate-comparison',
      'Pinned MetaProxy and delegate runtimes with implementation source',['source','runtime']));
  } else if (study?.source?.status==='no-verified-explorer-source') {
    claims.push(claim('source','Verified source availability',description,'unresolved','Queried explorer and verification dataset',['source']));
  }
  const slug=registryChain.get(row.chainId);
  if (row.sourceUrl) provenance.push(provenanceItem('project',row.profileSource??'Project or registry record','project-reference','source-reported',
    [row.name,row.description].filter(Boolean).join('. '),row.profileSource==='Registry listing'&&slug?HOOKLIST+slug+'/'+row.address+'.json':row.sourceUrl,
    {properties:row.properties??null}));
  if (row.properties?.auditUrl) provenance.push(provenanceItem('published-audit','Audit link from registry','project-reference',
    'registry-reported','The publisher associates this report with the deployment. Its scope and version may need verification.',row.properties.auditUrl));
  for (const [index,url] of (row.supportingSources??[]).entries()) provenance.push(provenanceItem('supporting-'+index,
    'Supporting project record','project-reference','source-reported',row.family??row.name??row.address,url));
  if (row.external?.url) {
    const listing=row.external;
    provenance.push(provenanceItem('directory','UniHooks external listing','directory','source-reported',
      (listing.name??'Hook')+' · '+(listing.reportedPools??'Unknown')+' externally reported pools',listing.url,
      {timestamp:listing.asOf,reportedPools:listing.reportedPools,firstSeenAt:listing.firstSeenAt}));
  }
  return source;
}

function addPeerSource(packet,evidence,provenance,claims) {
  const peer=evidence?.deployments?.[packet.sourcePeer];
  const peerState=peer?.states;
  if (!peerState || peerState.codeSha256!==packet.states?.codeSha256 || !peer.source?.sourceCode) return;
  const read=packet.states.results.find(result=>result.name==='creatorFeeBps()');
  const content=studies.get(packet.sourcePeer);
  const lines=peer.source.sourceCode.split(/\r?\n/);
  provenance.push(provenanceItem('source-peer','Source for identical runtime bytes','verified-source','exact-runtime-peer',
    'This deployment and '+packet.sourcePeer+' have identical retained runtime SHA-256. The creator getter is checked independently.',
    peer.source.url,{
      deployedPeer:packet.sourcePeer,sourceSha256:peer.source.sourceSha256,
      sourceExcerpts:content.sourceRanges.map(([start,end])=>({file:peer.source.qualifiedName,start,end,lines:lines.slice(start-1,end)})),
    }));
  claims.push(claim('source-peer','Exact runtime reuse','The deployment’s observed runtime bytes match the partially verified Ethereum peer.',
    'bytecode-equivalent','Exact bytecode identity. Storage and recipient authority require independent state evidence.',['runtime','source-peer']));
  if (read?.value==='0') claims.push(claim('peer-fee-zero','This deployment’s creator fee rate is zero',
    'The creatorFeeBps getter directly returns zero. The matching runtime implements this immutable multiplier on the creator’s ETH fee path.',
    'source-and-state','Exact deployment and pinned block. An executed fee case needs its own receipt.',['source-peer','read-creatorFeeBps()']));
}

function sourceRole(file,root) {
  if(file===root) return {rank:0,label:'Root source file'};
  if(/(?:^|\/)interfaces?\/|(?:^|\/)I[A-Z][^/]*\.sol$/.test(file)) return {rank:4,label:'Interface source file'};
  if(/(?:^|\/)libraries\/Hooks\.sol$/.test(file)) return {rank:5,label:'Hook library source file'};
  if(/^(?:src|contracts|project)\//.test(file)) return {rank:1,label:'Project source file'};
  if(/(?:^|\/)Base\w*Hook\.sol$/.test(file)) return {rank:2,label:'Base hook source file'};
  return {rank:3,label:'Other compilation source file'};
}

function addCodeIndex(row,index,source,provenance,claims) {
  const compilationId=index?.byDeployment?.[idFor(row)];
  const compilation=index?.byCompilation?.[compilationId];
  if (!compilation?.sources?.length) return;
  const {sources,callbacks,expectedFiles}=compilation;
  const root=source?.qualifiedName?.slice(0,source.qualifiedName.lastIndexOf(':'));
  const ranked=(callbacks??[]).map(callback=>({...callback,...sourceRole(callback.file,root)}))
    .sort((a,b)=>a.rank-b.rank||a.file.localeCompare(b.file)||a.start-b.start);
  provenance.push(provenanceItem('source-library','Downloaded verified compilation files','local-source','source-declaration',
    sources.length+' source files retained'+(expectedFiles?' of '+expectedFiles+' listed':'')+'.',
    null,{compilationId,sources,callbacks:ranked,expectedFiles}));
  for (const [position,callback] of ranked.slice(0,14).entries()) {
    const id='source-location-'+position;
    provenance.push(provenanceItem(id,callback.function,'local-source','source-declaration',
      callback.label+' · '+callback.file+' lines '+callback.start+'–'+callback.end,null,
      {compilationId,file:callback.file,sourceSha256:callback.sha256,startLine:callback.start,endLine:callback.end,
        sourceRole:callback.label,chainId:row.chainId,address:row.address}));
    claims.push(claim(id,'Callback declaration in retained source',
      'The matched compilation includes '+callback.function+' in '+callback.file+' at lines '+callback.start+'–'+callback.end+'.',
      'source-declaration','Verified compilation contents. Dispatch for this hook and any executed transaction require separate proof.',['source-library',id]));
  }
  return {sources,callbacks:ranked,compilationId,expectedFiles};
}

function addPrimaryPaths(paths,match,code,permissions,provenance,claims){
  const primary=paths?.byCompilation?.[code?.compilationId];
  if(!primary||primary.qualifiedName!==match?.qualifiedName||!code.sources.some(f=>f.file===primary.file&&f.sha256===primary.sha256))return [];
  const sources=new Map(code.sources.map(f=>[f.file,f.sha256]));
  const root=primary.findings.map(f=>({...f,file:primary.file,sha256:primary.sha256}));
  const priority=f=>Number(Boolean(f.callback))*8+Number(f.economic)*4-Number(Boolean(f.possibleOverride))*8-
    Number(f.group==='Inherited callback body')*4+Number(!f.declaredBy)+
    Number(['Callback fee arithmetic','Callback amount quote','Mint instruction'].includes(f.group))*2;
  const eligible=[...root,...(primary.inheritedFindings??[])].filter(f=>sources.get(f.file)===f.sha256&&
    (!f.callback||permissions.includes(f.callback))).sort((a,b)=>priority(b)-priority(a));
  const distinct=[...new Map(eligible.map(f=>[[f.file,f.sha256,f.first,f.last,f.method,f.group,f.detail].join('\n'),f])).values()];
  const displayed=new Map();
  for(const f of distinct){
    const eachBranch=['Callback fee arithmetic','Callback amount quote','Callback currency selection'].includes(f.group);
    const key=f.group+' '+(f.callback??f.method)+(eachBranch?' '+f.detail:'');
    if(!displayed.has(key))displayed.set(key,f);
  }
  const candidates=[...displayed.values()];
  const acrossPhases=['beforeSwap','afterSwap','afterAddLiquidity','afterRemoveLiquidity']
    .map(phase=>candidates.find(f=>f.callback===phase&&f.economic&&!f.possibleOverride)).filter(Boolean);
  const first=[...new Set([...acrossPhases,...candidates])].slice(0,7);
  const rows=[...new Set([...first,...distinct])].map(f=>f.declaredBy?{...f,detail:f.declaredBy+'.'+f.detail}:f);
  for(const [index,f] of rows.entries()){
    const id='contract-path-'+index;
    const scope=f.possibleOverride?'Inherited declaration with a possible override in a descendant.':
      f.declaredBy?'Declaration in the resolved inheritance chain.':'Declared primary contract body.';
    provenance.push(provenanceItem(id,(f.declaredBy??primary.contract)+' · '+f.method,'local-source','source-declaration',f.detail,null,{
      file:f.file,sourceSha256:f.sha256,startLine:f.first,endLine:f.last,compilationId:code.compilationId,
      callback:f.callback,sourceFunction:f.method,economicOperation:Boolean(f.economic),
      ...(f.inheritedBy?{sourceRole:scope,inheritedBy:f.inheritedBy}:{}),
    }));
    claims.push(claim(id,f.group,f.detail,'source-declaration',scope+' Execution, deployed settings and settled amounts require separate evidence.',[id,'source-library']));
  }
  return rows;
}

function chainExplorer(row) {
  return row.explorerUrl??managers.get(row.chainId)?.explorerUrl?.replace(/\/address\/0x[0-9a-f]+$/i,'/address/'+row.address)??null;
}

function withinEdition(item,cutoff,boundary) {
  const time=item?.timestamp;
  if (Number.isFinite(cutoff)&&Number.isFinite(time)&&time>cutoff) return false;
  if (boundary?.status!=='finalized' || !Number.isFinite(item?.blockNumber)) return true;
  return item.blockNumber<boundary.number || item.blockNumber===boundary.number&&item.blockHash===boundary.hash;
}

function addCases(cases,provenance,claims,relationships) {
  const localCaseIds=new Set(cases.map(item=>item.id));
  for (const data of cases) {
    const p='proof-'+data.id;
    const coordinate=data.blockNumber+' · '+data.blockHash+(data.logs.length?' · logs '+data.logs.map(log=>log.logIndex).join(', '):'');
    provenance.push(provenanceItem(p,data.title,data.kind==='pool'?'pool-log':'transaction-receipt',
      data.logs.some(log=>!log.topics)?'saved-index':'retained-log',coordinate,data.url,
      {blockNumber:data.blockNumber,blockHash:data.blockHash,timestamp:data.timestamp,txHash:data.txHash,caseId:data.id,logs:data.logs.map(log=>log.logIndex)}));
    if (data.kind==='pool') {
      relationships.push({id:data.poolId,type:'pool',label:data.poolId,scope:'Observed PoolManager initialization',provenanceIds:[p]});
      claims.push(claim(data.id,'Exact hook-to-pool binding',data.summary,data.logs[0].topics?'receipt-observed':'frozen-index-observation',
        'Single PoolManager and pool ID',[p],[data.id]));
      continue;
    }
    const usableSource=(data.sourceReferents??[]).filter(ref=>provenance.some(item=>item.id===ref));
    const assetLinks=new Map();
    for (const asset of data.assets??[]) {
      const ref='asset-'+data.id+'-'+asset.address;
      provenance.push(provenanceItem(ref,asset.symbol+' token scale','rpc-state','observed',
        asset.decimals+' decimal places at the receipt block.',asset.url,{
          blockNumber:asset.blockNumber,blockHash:asset.blockHash,asset:asset.address,
          method:'eth_call',decimalsResult:asset.decimalsResult,symbolResult:asset.symbolResult,
        }));
      assetLinks.set(asset.address,ref);
    }
    for (const trace of data.traces??[]) {
      const ref='trace-'+data.id+'-'+trace.index;
      const label=trace.type?'Contract '+trace.type:'Native swap settlement call';
      provenance.push(provenanceItem(ref,label,'trace','explorer-reported',
        trace.amountRaw+' wei from '+trace.from+' to '+trace.to+'.',trace.url,{
          blockNumber:data.blockNumber,blockHash:data.blockHash,txHash:data.txHash,caseId:data.id,trace,
        }));
      relationships.push({type:'calls',id:data.chainId+':'+trace.to.toLowerCase(),from:data.chainId+':'+trace.from.toLowerCase(),
        to:data.chainId+':'+trace.to.toLowerCase(),chainId:data.chainId,address:trace.to.toLowerCase(),
        label,scope:'Explorer trace for this transaction',provenanceIds:[ref],caseId:data.id});
      usableSource.push(ref);
    }
    const caseIds=[data.id,...(data.relatedCaseIds??[]).filter(id=>localCaseIds.has(id))];
    claims.push(claim(data.id,data.title,data.summary,'receipt-observed','Single transaction',[p,...usableSource],caseIds));
    for (const flow of data.flows) {
      const rationale=flow.formula??(flow.rateValue!=null?flow.stageLabel+' '+flow.rateValue+' '+flow.rateUnit+'.':
        flow.amountRaw!=null?flow.stageLabel+' '+flow.amountRaw+' raw units.':flow.stageLabel+'.');
      claims.push(claim(flow.claimId,flow.role,rationale,flow.proofStatus,
        flow.poolId?flow.scope+' · '+flow.poolId:flow.scope,unique([p,...usableSource,assetLinks.get(flow.asset)]),caseIds));
      for (const actor of unique([flow.beneficiary,flow.recipient])) {
        if (!relationships.some(edge=>edge.type==='actor'&&edge.id===actor)) relationships.push({
          type:'actor',id:actor,label:flow.role,scope:flow.scope,provenanceIds:[p],
        });
      }
    }
  }
}

function addAegisDependencies(study,state,provenance,claims) {
  const dependencies=study?.dependencies;
  if (!dependencies || dependencies.blockHash!==study.states.blockHash) return [];
  const lines=[];
  for (const dependency of dependencies.dependencies) {
    const read=state.reads.find(row=>row.name===dependency.getter&&row.value===dependency.address&&row.blockHash===dependency.blockHash);
    if (!read) continue;
    const id='dependency-'+dependency.address;
    const status=dependency.source.explorerSha256===dependency.bytecodeSha256?'runtime-matched':'rpc-observed';
    const empty=Object.values(dependency.slots).every(slot=>/^0x0{64}$/.test(slot.result??''));
    const text=dependency.label+' '+dependency.address+' has '+dependency.codeSize+' runtime bytes at block '+dependency.blockNumber+'. '+
      (empty?'The EIP-1967 implementation and beacon slots both return zero. ':'')+
      (status==='runtime-matched'?'The explorer’s verified file identifies '+dependency.source.contractName+'. ':'')+
      (dependency.owner?'The owner getter returns '+dependency.owner.address+'.':'An owner getter value was unavailable.');
    provenance.push(provenanceItem(id,dependency.label,'rpc-state',status,text,dependency.source.url,{
      rpc:dependency.url,blockNumber:dependency.blockNumber,blockHash:dependency.blockHash,address:dependency.address,
      bytecodeSha256:dependency.bytecodeSha256,slots:dependency.slots,owner:dependency.owner,verifier:dependency.source,
    }));
    claims.push(claim(id,dependency.label+' deployment state',text,status,
      'Exact configured dependency and pinned block. Proxy assessment covers the two captured standard slots and verifier metadata.',
      [id,read.provenanceId]));
    lines.push(text);
  }
  return lines;
}

export function buildDossier(catalogRow,evidence=bundledEvidence,options={}) {
  const id=idFor(catalogRow);
  const local=options.localProfile??null;
  const profile=curator.get(id);
  const row={...profile,...local?.hook,...catalogRow,address:catalogRow.address.toLowerCase()};
  const unixCutoff=Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(options.cutoff??'')?options.cutoff+'T23:59:59Z':options.cutoff)/1000;
  const boundary=options.boundaries?.get?.(row.chainId);
  const within=record=>withinEdition(record,unixCutoff,boundary);
  const wrapperCandidate=wrapperResearch(id,options.wrapperEvidence===undefined?wrapperEvidence:options.wrapperEvidence);
  const wrapper=wrapperCandidate&&within(wrapperCandidate.states)?wrapperCandidate:null;
  const observed=options.observations?.deployments?.[id]??{};
  const observation=observed.runtime&&!within(observed.runtime)?{...observed,runtime:null}:observed;
  const activityCandidate=buildEconomicCases(id,options.economicCases);
  const activity=activityCandidate && activityCandidate.source.runtimeSha256===observation.runtime?.bytecodeSha256
    && within(activityCandidate.pool)&&activityCandidate.cases.every(within)&&activityCandidate.provenance.every(within)?activityCandidate:null;
  const archiveCandidate=archiveEconomicCases(id,options.archiveEconomicCases,options.codeIndex);
  const archiveSource=archiveCandidate?.source;
  const archiveActivity=archiveSource && observation.runtime?.status==='observed'
    && archiveSource.runtimeSha256===observation.runtime.bytecodeSha256 && archiveSource.blockHash===observation.runtime.blockHash
    && within(archiveSource) && archiveCandidate.cases.every(within)&&archiveCandidate.provenance.every(within)?archiveCandidate:null;
  const creatorEntry=options.creatorFeeEvidence?.deployments?.[id];
  const creatorStudy=creatorEntry && creatorEntry.runtime.blockHash===observation.runtime?.blockHash
    && creatorEntry.runtime.bytecodeSha256===observation.runtime.bytecodeSha256
    && within(creatorEntry.runtime)&&within(creatorEntry.pool)&&creatorEntry.samples.every(within)?creatorFeeDossier(creatorEntry):null;
  const groveCandidate=buildGroveEvidence(id,options.groveEvidence,options.codeIndex,observation.runtime);
  const groveStudy=groveCandidate&&groveCandidate.pools.every(within)&&groveCandidate.cases.every(within)&&groveCandidate.provenance.every(within)?groveCandidate:null;
  const originalPacket=(options.familyEvidence??familyEvidence).deployments[id];
  const packet=originalPacket?.states&&!within(originalPacket.states)?null:originalPacket;
  const studyCandidate=evidence?.deployments?.[id]??packet??wrapper??activity;
  const study=studyCandidate?.states&&!within(studyCandidate.states)?null:studyCandidate;
  const proxyInput=options.proxyEvidence?.deployments?.[id];
  const proxy=proxyInput && observation.runtime?.status==='observed' &&
    proxyInput.proxyBytecodeSha256===observation.runtime.bytecodeSha256 && proxyInput.blockHash===observation.runtime.blockHash &&
    proxyInput.blockNumber===observation.runtime.blockNumber && proxyInput.timestamp===observation.runtime.timestamp &&
    within(proxyInput) ? buildProxyEvidence(row,proxyInput) : null;
  const explorerInput=options.explorerEvidence?.exactMatches?.[id]??options.explorerEvidence?.compilerPeers?.[id]
    ??options.explorerEvidence?.delegatePeers?.[id];
  const peerChain=explorerInput?.peerDeployment?Number(explorerInput.peerDeployment.split(':')[0]):null;
  const peerPin=peerChain?{blockNumber:explorerInput.peerBlockNumber,blockHash:explorerInput.peerBlockHash,timestamp:explorerInput.peerTimestamp}:null;
  const explorerSource=explorerInput && within(explorerInput) && (!peerPin||withinEdition(peerPin,unixCutoff,options.boundaries?.get?.(peerChain)))
    && explorerInput.runtimeSha256===observation.runtime?.bytecodeSha256 ? explorerInput : null;
  const bulkSource=options.sourceExport?.positiveMatches?.[id]??explorerSource??observation.source;
  const elysiumCandidate=elysiumCreditDossier(id,options.elysiumClaims,observation.runtime,bulkSource);
  const elysiumStudy=elysiumCandidate&&elysiumCandidate.pools.every(within)&&elysiumCandidate.cases.every(within)
    &&elysiumCandidate.provenance.every(within)?elysiumCandidate:null;
  const context={...observation,source:bulkSource};
  const euler=eulerEconomics(bulkSource);
  const content=wrapper?.content??activity?.content??(study?studies.get(id):null)??euler;
  const curatedFamily=profile?.family??row.family??null;
  const family=families.get(curatedFamily);
  const mask=Number(BigInt(row.address)&0x3fffn);
  const permissions=hookFlags.filter((flag,index)=>mask&(1<<(13-index)));
  const compiledFamily=observation.runtime?.status!=='no-code-at-block' && within(bulkSource?.deployment??{})
    ?matchFamilyCompilation(bulkSource,mask,options.familyMechanisms):null;
  const familyRead=boundFamilyState(options.familyMechanismState?.deployments?.[id]??options.explorerEvidence?.compilerState?.[id],
    compiledFamily,bulkSource,observation.runtime);
  const familyPin=familyRead&&within(familyRead)
    ?{states:{...familyRead,results:familyRead.results.map(result=>({...result,mechanismState:true}))}}:null;
  const pools=poolData(row,local,[...(options.poolWitnesses??study?.pools??[]),...(wrapper?.pool?[wrapper.pool]:[]),
    ...(activity?.pool?[activity.pool]:[]),...(groveStudy?.pools??[])]).filter(within);
  const chainName=row.chainName??'chain '+row.chainId;
  const provenance=[provenanceItem('inventory','Frozen deployment record','inventory','observed',chainName+' · '+row.address,chainExplorer(row),
    {cutoff:options.cutoff,reportedPools:row.external?.reportedPools??row.reportedPools??null,sourceStatus:row.sourceStatus??null}),
    provenanceItem('permissions','Uniswap v4 address flags','address-bits','derived','Low 14 bits of the contract address.',HOOKS,
      {mask:'0x'+mask.toString(16),permissions})];
  const claims=[
    claim('identity','Deployment identity',row.address+' on '+chainName+'.','observed','Frozen local catalog membership',['inventory']),
    claim('callback-mask','Callback flags',permissions.length?permissions.join(', ')+'.':'No v4 callback bits are encoded.',
      'deterministic','Address-encoded permissions',['permissions']),
  ];
  const source=addSources(row,context,study,content,provenance,claims);
  const retainedCode=addCodeIndex(row,explorerInput&&!explorerSource?null:options.codeIndex,source,provenance,claims);
  const capturedPaths=options.contractPaths?.byCompilation?.[retainedCode?.compilationId];
  const paths=explorerSource&&!capturedPaths?options.explorerEvidence?.contractPaths:options.contractPaths;
  const pathProvenance=[],pathClaims=[];
  const primaryPaths=addPrimaryPaths(paths,bulkSource,retainedCode,permissions,pathProvenance,pathClaims);
  const pathAnalysis=paths?.byCompilation?.[retainedCode?.compilationId];
  const callbackNotes=pathAnalysis?.qualifiedName===bulkSource?.qualifiedName?
    reviewedCallbackNotes(row,retainedCode,pathAnalysis,permissions):[];
  const reviewedEconomicNote=callbackNotes.find(note=>note.evidence.economicOperation);
  pathProvenance.push(...callbackNotes.map(note=>note.evidence));
  pathClaims.push(...callbackNotes.map(note=>note.claim));
  const strategySource=strategyFeeAccounting(row,bulkSource,retainedCode,permissions);
  const sourceAccounting=strategySource??launchSourceAccounting(row,bulkSource,retainedCode,permissions);
  if(sourceAccounting){
    provenance.push(...sourceAccounting.provenance);
    claims.push(...sourceAccounting.claims);
  }
  const probe=options.explorerEvidence?.observations?.[id];
  if(probe) provenance.push(provenanceItem('secondary-source-check','Public verification search','source-check',probe.status,
    'Sourcify’s captured export and a secondary source check or a runtime comparison are recorded for this address.',
    probe.source??probe.sourcify.datasetUrl,{check:probe}));
  if(euler) {
    provenance.push(provenanceItem('euler-delegate-config','EulerSwap deployment parameters','rpc-state','observed',
      'Immutable parameters decoded from the full MetaProxy runtime and successful getter calls pinned to its block.',
      bulkSource.cloneProvider,{blockNumber:bulkSource.blockNumber,blockHash:bulkSource.blockHash,timestamp:bulkSource.timestamp,
        runtimeSha256:bulkSource.runtimeSha256,parameters:bulkSource.parameters,results:bulkSource.reads}));
    claims.push(claim('euler-fee-configuration','EulerSwap fee configuration',euler.economics,'observed-configuration',
      'Immutable proxy arguments and sampled state. Payments require separate receipts.',['source','euler-delegate-config']));
  }
  const state=addState(context,study?.states?study:familyPin??study,provenance,claims);
  const strategy=strategyFeeState(row,options.strategyState,observation.runtime,Boolean(strategySource));
  if(strategy){
    state.reads.push(...strategy.reads);
    provenance.push(...strategy.provenance);
    claims.push(...strategy.claims);
  }
  if(proxy){
    state.proxy=proxy.state;
    provenance.push(...proxy.evidence);
    claims.push(...proxy.claims);
  }
  const mechanism=buildFamilyMechanism({id,match:bulkSource,family:compiledFamily,state,codeIndex:options.codeIndex});
  if (mechanism) {
    provenance.push(...mechanism.provenance);
    claims.push(...mechanism.claims);
  }
  if(activity)provenance.push(...activity.provenance);
  if(archiveActivity)provenance.push(...archiveActivity.provenance);
  if(creatorStudy){provenance.push(...creatorStudy.provenance);claims.push(creatorStudy.claim);}
  if(groveStudy){provenance.push(...groveStudy.provenance);claims.push(...groveStudy.claims);}
  if(elysiumStudy){provenance.push(...elysiumStudy.provenance);claims.push(...elysiumStudy.claims);}
  const bootstrapper=state.reads.find(read=>read.mechanismState&&read.name==='LIQUIDITY_BOOTSTRAPPER()');
  const dependency=options.saturnDependencies?.dependencies?.[id];
  if (bootstrapper&&dependency?.address===bootstrapper.value&&dependency.blockHash===bootstrapper.blockHash&&within(dependency)) {
    provenance.push(provenanceItem('saturn-bootstrapper','Pinned liquidity bootstrapper source','verified-source','exact-runtime-match',
      dependency.qualifiedName+' · runtime SHA-256 '+dependency.runtimeSha256,dependency.url,dependency));
    claims.push(claim('saturn-bootstrapper-code','Bootstrapper pool and position design',
      'This pinned bootstrapper allocates approximately half the token supply to a one-sided v3 position. It sends that position NFT to a dead address. The remaining token inventory funds '+dependency.poolCount+
      ' configured v4 ranges using positions held by this bootstrapper.',
      'source-derived','Matched code of the exact dependency at the getter block',['saturn-bootstrapper',bootstrapper.provenanceId]));
  }
  const historicalPacket=options.saturnHistory?.deployments?.[id];
  const matchesConfig=historicalPacket&&familyRead&&Object.entries({manager:'POOL_MANAGER()',token:'TOKEN()',bootstrapper:'LIQUIDITY_BOOTSTRAPPER()'})
    .every(([key,name])=>historicalPacket.config[key]===familyRead.results.find(row=>row.name===name)?.value);
  const historical=mechanism?.family==='Saturn Omnichain'&&matchesConfig
    ?saturnBootstrapCase(id,bulkSource,historicalPacket):null;
  const saturnCase=historical&&within(historical)?historical:null;
  if (saturnCase&&provenance.some(item=>item.id==='saturn-bootstrapper')) saturnCase.sourceReferents.push('saturn-bootstrapper');
  if(wrapper){
    provenance.push(wrapper.provenance);
    claims.push(claim('wrapper-runtime','Wrapper source bound to this deployment',wrapper.provenance.details,
      'verified-immutable-comparison','Pinned runtime and compiler-defined immutable slots',['runtime','wrapper-runtime-proof']));
  }
  const dependencies=addAegisDependencies(study,state,provenance,claims);
  if (packet?.sourcePeer) addPeerSource(packet,evidence,provenance,claims);
  const peerBound=provenance.some(item=>item.id==='source-peer');
  const familyName=content?.family??mechanism?.family??proxy?.family??(peerBound?'Native-ETH creator fee hook':curatedFamily)??null;
  const name=content?.name??(row.name&&row.name.toLowerCase()!=='hook'?row.name:source.contractName??row.name??null);
  const representative=(activity?activity.cases:wrapper?(wrapper.pool&&within(wrapper.pool)?wrapper.cases:[]):
    study?buildRepresentativeCases(id,evidence?.deployments?.[id]):[]).filter(within);
  const adapter=(adapterCasesFor(evidence)[id]??[]).filter(within);
  const dynamicClanker=id==='8453:0xd60d6b218116cfd801e28f78d011a203d2b068cc'&&adapter.length>0;
  const poolCases=pools.slice(0,4).map(poolCase).filter(Boolean);
  const existingCases=wrapper||activity?[...poolCases,...representative]:[...representative,...adapter,...(saturnCase?[saturnCase]:[]),...poolCases];
  const caseIds=new Set(existingCases.map(item=>item.id));
  const strategyCases=strategySource&&strategy?.reads.length?buildStrategyCases(id,options.strategyReceipts,options.strategyState,
    options.strategyPayments).filter(item=>within(item)&&!caseIds.has(item.id)):[];
  for(const item of strategyCases)caseIds.add(item.id);
  const supplementalCases=[...(archiveActivity?.cases??[]),...(creatorStudy?.cases??[]),...(groveStudy?.cases??[]),...(elysiumStudy?.cases??[])].filter(item=>{
    if(caseIds.has(item.id))return false;
    caseIds.add(item.id);
    return true;
  });
  const cases=[...existingCases,...strategyCases,...supplementalCases];
  if (adapter.some(item=>item.sourceReferents.includes('base-adapter'))) provenance.push(provenanceItem('base-adapter','Retained Base fee receipt dataset','local-receipt-dataset','reconciled',
    'Canonical block headers and full successful receipts with asset metadata and optional historical prices.',null,{path:'dashboard/economics/evidence.json'}));
  if (adapter.some(item=>item.sourceReferents.includes('base-adapter-supplement'))) provenance.push(provenanceItem(
    'base-adapter-supplement','Retained Base fee claim receipts','local-receipt-dataset','reconciled',
    'Full successful receipts and pinned Base block headers. The fee token and factory transfers reconcile to the claim log.',
    null,{path:'dashboard/atlas/research-case-evidence.json'}));
  if (family && row.sourceUrl && !mechanism) {
    claims.push(claim('family-context','Published family mechanism',family.architecture[0],'source-reported',curatedFamily+' family context',['project']));
  } else if (row.sourceUrl && row.description && !content) {
    claims.push(claim('registry-context','Reported hook behavior',row.description,'source-reported','Publisher description for the deployment',['project']));
  }
  const registryFacts=[];
  if (row.profileSource==='Registry listing'&&row.properties) {
    const {dynamicFee,requiresCustomSwapData,swapAccess,upgradeable,vanillaSwap}=row.properties;
    if (dynamicFee) registryFacts.push('The directory reports dynamic fee logic.');
    if (requiresCustomSwapData) registryFacts.push('The directory reports required custom swap data.');
    if (swapAccess&&swapAccess!=='none') registryFacts.push('The directory reports '+swapAccess+' swap access.');
    if (upgradeable) registryFacts.push('The directory reports upgradeability.');
    if (vanillaSwap) registryFacts.push('The directory reports standard core swap behavior.');
    if (registryFacts.length) claims.push(claim('registry-properties','Reported deployment properties',registryFacts.join(' '),'source-reported',
      'Registry flags for this chain and address',['project']));
  }
  const linkedSource=wrapper?'wrapper-runtime-proof':mechanism?'mechanism-source':proxy?.state.implementationName?'proxy-source':
    matches.has(source.status)||indirectMatches.has(source.status)?'source':row.sourceUrl?'project':'inventory';
  const relationships=familyName?[{id:'family:'+familyName.toLowerCase().replace(/[^a-z0-9]+/g,'-'),type:'shared-family',
    label:familyName,scope:content?'Deployment study':mechanism?'Verified compilation design':'Published family context',provenanceIds:[linkedSource]}]:[];
  if (mechanism) relationships.push(...mechanism.relationships);
  if (proxy) relationships.push(...proxy.relationships);
  if (strategy) relationships.push(...strategy.relationships);
  if (bulkSource?.status==='compiler-immutable-runtime-peer'&&bulkSource.publisherDocument&&bulkSource.peerDeployment) {
    const [chain,address]=bulkSource.peerDeployment.split(':');
    relationships.unshift({type:'same-implementation',id:'compiler-peer:'+bulkSource.peerDeployment,from:id,
      to:bulkSource.peerDeployment,address,chainId:Number(chain),targetLabel:bulkSource.contractName,
      label:'Same implementation outside compiler-identified immutable values',
      scope:'Pinned runtime comparison with the compiler metadata retained. Pool settings and actual payees are deployment-specific.',
      provenanceIds:['source','runtime'],evidenceId:'provenance:'+bulkSource.peerDeployment+':source',sourceEvidenceId:'provenance:'+id+':source'});
  }
  if (euler) relationships.push({type:'depends-on',id:row.chainId+':'+bulkSource.implementation,from:id,
    to:row.chainId+':'+bulkSource.implementation,address:bulkSource.implementation,chainId:row.chainId,label:'EulerSwap delegate',
    scope:'Immutable delegate embedded in the MetaProxy runtime',provenanceIds:['source']});
  if (saturnCase) relationships.push({id:'saturn-historical-pools:'+id,type:'pool',label:saturnCase.initializedPools.length+' launch pools',
    scope:'Historical launch receipt, separate from the activity window',provenanceIds:['proof-'+saturnCase.id],caseId:saturnCase.id});
  if (state.runtime?.bytecodeSha256) relationships.push({type:'code-identity',id:'sha256:'+state.runtime.bytecodeSha256,
    label:'Exact runtime SHA-256',scope:'Chain-pinned runtime bytes',provenanceIds:['runtime']});
  addCases(cases,provenance,claims,relationships);
  const sourceBound=matches.has(source.status)||indirectMatches.has(source.status)||peerBound||Boolean(wrapper);
  const callbackNames=unique(retainedCode?.callbacks.filter(item=>item.rank<=3).map(item=>item.function)??[]);
  const codeFindings=callbackNames.length?['Retained source locations include '+callbackNames.slice(0,8).join(', ')+'.']:retainedCode?
    ['The matched compilation has '+retainedCode.sources.length+' retained files. Hook callback spans are pending.']:[];
  const architecture=content?.architecture??packet?.engineering??mechanism?.architecture??proxy?.architecture??sourceAccounting?.architecture??(dynamicClanker?[
    'The published deployment identity is Clanker v4.1 Dynamic Fee Hook. Both matched receipts link the configured hook’s claim event to a WETH transfer from the PoolManager to the Clanker factory.',
    'The receipts establish factory settlement of a pooled prior balance. Per-pool charge composition and the inputs to the dynamic LP fee require separate evidence.',
  ]:null)??(peerBound?studies.get(packet.sourcePeer)?.architecture:null)??
    [...callbackNotes.map(note=>note.claim.statement),...primaryPaths.slice(0,7).map(path=>path.detail),
      ...(family?.architecture??(row.description?[row.description]:[])),...codeFindings];
  if (content || packet?.engineering || peerBound) {
    for (const [index,statement] of architecture.entries()) {
      const references=[wrapper?'wrapper-runtime-proof':peerBound?'source-peer':sourceBound?'source':'permissions',
        ...(euler?['euler-delegate-config']:[]),
        ...state.reads.filter(read=>statement.includes(read.name.replace('()',''))).map(read=>read.provenanceId)];
      const proof=representative.filter(data=>data.title.includes('charge')||data.title.includes('callback')).map(data=>data.id);
      claims.push(claim('engineering-'+index,'Deployment engineering',statement,sourceBound?'source-derived':'receipt-and-address',
        'Exact deployment and retained paths',unique([...references,...proof.map(id=>'proof-'+id)]),proof));
    }
  }

  const dynamicPools=pools.filter(pool=>pool.dynamicFee).length;
  const poolFeeModes=unique(pools.map(pool=>pool.dynamicFee?'Dynamic LP fee flag':pool.fee===0?'Zero static fee configuration':'Static LP fee configuration'));
  const liquidityModel=content?.liquidityModel??mechanism?.liquidityModel??proxy?.liquidityModel??family?.liquidityModel??(pools.length?'Core pool observed; LP position model unresolved':'Unresolved');
  const feeMechanisms=unique([...(content?.fees??packet?.feeMechanisms??mechanism?.fees??proxy?.fees??sourceAccounting?.fees??
    (dynamicClanker?['Clanker v4 callback fee claims','Directional dynamic fee']:null)??family?.fees??[]),...poolFeeModes,
    creatorStudy?'Native ETH creator charge':null,row.properties?.dynamicFee?'Dynamic fee reported by registry':null]);
  const rewardFlows=cases.flatMap(data=>data.flows);
  const beneficiaries=unique([...(content?.roles??packet?.roles??mechanism?.roles??proxy?.roles??sourceAccounting?.roles??family?.roles??[]),...rewardFlows.filter(flow=>flow.beneficiary).map(flow=>flow.role)]);
  for(const read of state.reads) {
    if (read.strategyState) continue;
    if (typeof read.value!=='string'||!/^0x[\da-f]{40}$/.test(read.value)) continue;
    if (read.mechanismState&&relationships.some(edge=>edge.provenanceIds?.includes(read.provenanceId))) continue;
    if(!relationships.some(edge=>edge.type==='actor'&&edge.id===read.value)) relationships.push({
      type:'actor',id:read.value,label:read.name,scope:'Getter at pinned block',provenanceIds:[read.provenanceId]});
    if (/poolManager|factory|feeEscrow|bidWall|FeeCalculator|feeCalculator|AEGIS_ENGINE|DYNAMIC_FEE_MANAGER|LIMIT_ORDER_MANAGER|ORACLE_MANAGER|referralEscrow/.test(read.name)) {
      relationships.push({type:'depends-on',id:row.chainId+':'+read.value,from:id,to:row.chainId+':'+read.value,address:read.value,
        chainId:row.chainId,label:read.name.replace('()',''),scope:'Dependency returned by pinned contract state',
        provenanceIds:[read.provenanceId]});
    }
  }
  const authorities=state.reads.filter(read=>['owner()','creator()','poolManager()','AEGIS_ENGINE()','DYNAMIC_FEE_MANAGER()',
    'LIMIT_ORDER_MANAGER()','ORACLE_MANAGER()'].includes(read.name)).map(read=>read.name+' → '+read.value+' at block '+read.blockNumber+'.');
  const count=row.observedPools??(row.attached?row.pools:0)??0;
  const poolFacts=pools.length?[
    pools.length+' saved pool initialization'+(pools.length===1?' links':'s link')+' this hook to a PoolManager.',
    dynamicPools+' of these initialized pools requested dynamic LP fees.',
  ]:count>0?[count+' pools were counted by the frozen index. Raw initialization witnesses are pending.']:
    ['No pool initialization evidence for this address appears in the frozen local observations.'];
  const unknowns=[
    ...(content?.unknowns??[]),
    ...(mechanism?.gaps??[]),
    ...(proxy?.gaps??[]),
    ...(!sourceBound&&!content?['Callback implementation, access control, fee formulas and treasury dependencies await a deployment-specific source match.']:[]),
    ...(!state.proxy&&!euler?['A complete proxy and implementation control analysis remains open.']:[]),
    ...(!state.reads.length&&!proxy?.findings.length&&!euler?['Historical getter or storage reads for authorities and fee configuration are pending.']:[]),
    ...(!pools.length&&!saturnCase?['The local evidence lacks an exact downloaded pool initialization for this deployment.']:[]),
  ];
  const economicsSummary=elysiumStudy?.economics??groveStudy?.economics??creatorStudy?.summary??content?.economics??activity?.economics??archiveActivity?.economics??packet?.economics??
    (strategyCases.length?strategyCases[0].summary:null)??
    (dynamicClanker?'Two WETH withdrawals from PoolManager reconcile to this deployment’s fee claims and the same verified Clanker factory. The claims cover accumulated hook balances and leave the originating pools unallocated.':null)??
    (peerBound?'The deployment shares the Ethereum creator-fee runtime. Its separately pinned creator and creatorFeeBps getters capture the role and exact zero rate. This record has no executed fee-case receipt.':null)??
    mechanism?.economics??proxy?.economics??sourceAccounting?.summary??reviewedEconomicNote?.claim.statement??
    (primaryPaths.some(path=>path.economic)?primaryPaths.find(path=>path.economic).detail+' A transaction witness is needed to establish a realized amount.':null)??family?.economics??(profile?.revenueCoverage==='fee-free-by-design'?profile.revenueMethod:
    'The retained evidence does not identify this hook’s fee recipients or a realized cash flow.');
  const economicsGaps=elysiumStudy?.gaps??groveStudy?.gaps??creatorStudy?.gaps??content?.gaps??archiveActivity?.gaps??mechanism?.gaps??proxy?.gaps??
    (strategyCases.length?['The retained transaction covers one exact pool charge, asset conversion and forwarding. Later recipients, strategy income and lifetime collections require their own evidence.']:sourceAccounting?.gaps)??(rewardFlows.length?[
    'The saved receipts cover the listed transactions. A lifetime total requires all relevant events.',
    'Allocation, accrued custody, claims and transfers may refer to the same asset units at different stages.',
  ]:['No decoded economic receipt has been joined to this deployment. Revenue, beneficiaries and withdrawal status remain unknown.']);
  const timeline=cases.map(data=>({id:data.id,title:data.title,detail:data.summary,kind:data.kind??'transaction',
    timestamp:data.timestamp,blockNumber:data.blockNumber,caseId:data.id,provenanceId:'proof-'+data.id}));
  for (const read of state.reads) timeline.push({id:read.provenanceId,title:read.name,detail:JSON.stringify(read.value),
    kind:'state',timestamp:read.timestamp,blockNumber:read.blockNumber,provenanceId:read.provenanceId});
  if (state.runtime?.timestamp) timeline.push({id:'runtime',title:'Runtime sampled',detail:state.runtime.bytecodeSha256??state.runtime.status,
    kind:'state',timestamp:state.runtime.timestamp,blockNumber:state.runtime.blockNumber,provenanceId:'runtime'});
  timeline.sort((a,b)=>(a.timestamp??0)-(b.timestamp??0)||a.id.localeCompare(b.id));
  timeline.push(...economicsGaps.map((detail,index)=>({id:'gap-'+index,title:'Evidence gap',detail,kind:'gap',timestamp:null})));
  const review={status:'pending-independent-review',issues:[],...options.review,required:Boolean(representative.length||archiveActivity||creatorStudy||groveStudy||elysiumStudy||adapter.length||peerBound||wrapper||mechanism||proxy||euler||sourceAccounting||strategy?.reads.length||reviewedEconomicNote)};
  const sourceStatus=peerBound?'exact-runtime-peer':source.status;
  const searchTerms=unique([name,familyName,proxy?.state.implementationName,proxy?.state.implementation,...feeMechanisms,...beneficiaries,
    ...cases.filter(data=>data.kind!=='pool').map(data=>data.title),siteCaseAliases(id)]);

  return {
    id,deployment:{...row,name,family:familyName,explorerUrl:chainExplorer(row)},
    engineering:{
      summary:content?.summary??mechanism?.summary??proxy?.summary??primaryPaths[0]?.detail??(name?name+' on '+chainName+'. ':'')+
        (codeFindings[0]??(sourceBound?'The retained verifier evidence matches runtime code. Root contract: '+
          (source.contractName??'name pending')+'.':permissions.length?'The address enables '+permissions.join(', ')+'.':
          'The address encodes no v4 callback flags.')),
      permissions,architecture,
      liquidity:content?.liquidity??(saturnCase?[saturnCase.summary,...(count?[count+' pools were counted in the activity window.']:[])]:poolFacts),
      findings:unique([...(mechanism?.findings??[]),...(proxy?.findings??[]),...authorities,...dependencies,...registryFacts,...(content||mechanism||proxy?poolFacts:[]),
        ...permissions.map(name=>name+' · '+explanations[hookFlags.indexOf(name)])]),
      unknowns,sourceStatus,liquidityModel,
    },
    economics:{summary:economicsSummary,rewardFlows,evidenceGaps:economicsGaps,...(mechanism?{routes:mechanism.routes}:{})},
    ...(creatorStudy?{creatorFeeArchive:{history:creatorStudy.history,receipts:creatorStudy.receipts,feeCoverage:creatorStudy.feeCoverage,
      liquidityCoverage:creatorStudy.liquidityCoverage,zeroClaims:creatorStudy.zeroClaims,totals:creatorStudy.totals,recipients:creatorStudy.recipients}}:{}),
    ...(elysiumStudy?{elysiumClaimArchive:{history:elysiumStudy.history,totals:elysiumStudy.totals,coverage:elysiumStudy.coverage}}:{}),
    dimensions:{family:familyName,liquidityModel,feeMechanisms,beneficiaries,sourceStatus,
      ...(mechanism||euler?{mechanismVariant:(mechanism??euler).variant}:{}),
      ...(proxy?{implementationSourceStatus:proxy.state.sourceStatus}:{}),
      observationStatus:pools.length?'pool-initialize-witness':saturnCase?'historical-pool-initialize-witness':
        count>0?'pool-index-observation':state.runtime?.status??'directory-only',
      reviewStatus:review.status,callbackFlags:permissions},
    state,provenance:[...provenance,...pathProvenance],claims:[...claims,...pathClaims],cases,relationships,timeline,review,searchTerms,
  };
}

function siteCaseAliases(id) {
  return {
    ['57073:'+INK_FEE]:'fee zero pool manager output charge fee split wMSTRx afterSwap',
    ['1:'+ETH_CREATOR]:'zero creator fee creatorFeeBps CreatorFeeTaken native ETH sell',
    ['57073:'+AEGIS]:'Aegis dynamic LP fee zero hookFeePpm ERC6909 reinvestment OracleManager',
  }[id];
}

export function buildDossiers(catalogRows,evidence=bundledEvidence,options={}) {
  return catalogRows.map(row=>{
    const keyed=idFor(row);
    return buildDossier(row,evidence,{...options,localProfile:options.details?.[keyed]??options.details?.[keyed.replace(':','/')],
      review:options.reviews?.[keyed],poolWitnesses:options.poolWitnesses?.[keyed]});
  });
}

