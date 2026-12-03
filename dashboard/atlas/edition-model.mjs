import { categories, counts as countObservatory } from '../storage/model.mjs';
import { contentHash, hookIdentity } from './edition-capture.mjs';

const classificationOf = dossier => dossier.review?.status ?? 'pending';
const isReviewed = status => status === 'reviewed';
const sourceMatches = new Set(['exact-runtime-match', 'runtime-match', 'explorer-full-verification']);
export const deploymentId = row => hookIdentity(row).replace('/', ':');
const compact = value => JSON.parse(JSON.stringify(value));

function catalogEvidence(row, catalog) {
  const id = `catalog:${deploymentId(row)}`;
  return compact({ id, type: 'catalog-record', chainId: row.chainId, address: row.address, sourceStatus: row.sourceStatus,
    sourceUrl: row.sourceUrl ?? row.reference?.sourceUrl, referenceUrl: row.reference?.sourceUrl, explorerUrl: row.explorerUrl,
    capturedAt: catalog.capturedAt, inventoryHash: catalog.inventoryHash });
}

function sourceEvidence(item, kind, hook, sourceCapture) {
  return compact({ ...item, type: item.type ?? item.event ?? (kind === 'pool-initialize' ? 'Initialize' : kind), evidenceType: kind, chainId: hook.chainId,
    hookAddress: hook.address, txHash: item.txHash ?? item.transactionHash, sourceCapture });
}

function relationshipEvidence(item, id) {
  return compact({ ...item, id: item.id ?? `${id}:${contentHash(item).slice(0, 20)}`,
    type: item.type ?? item.kind ?? 'dossier-case', hookId: id });
}

async function buildItem(row, catalog, details, buildDossier, options) {
  const id = deploymentId(row);
  const stored = details.details[hookIdentity(row)];
  const cutoff = Math.floor(Date.parse(options.cutoff) / 1000);
  const boundary = options.boundaries.get(row.chainId);
  const withinCutoff = item => {
    const timestamp = item.timestamp ?? item.firstSeen ?? item.time;
    return (timestamp == null || timestamp <= cutoff) && (boundary?.status !== 'finalized' || item.blockNumber == null ||
      item.blockNumber < boundary.number || item.blockNumber === boundary.number && item.blockHash === boundary.hash);
  };
  const profile = stored ? { ...stored, pools: stored.pools?.filter(withinCutoff), facts: stored.facts?.filter(withinCutoff),
    recent: stored.recent?.filter(withinCutoff) } : null;
  const sourceCapture = { startedAt: details.startedAt, finishedAt: details.finishedAt, asOf: profile?.asOf };
  const dossier = buildDossier({ ...row, observedPools: row.attached ? row.pools : null }, options.caseEvidence ?? undefined, {
    localProfile: profile, cutoff: options.cutoff, observations: options.observations, sourceExport: options.sourceExport,
    explorerEvidence:options.explorerEvidence,contractPaths:options.contractPaths,economicCases:options.economicCases,
    archiveEconomicCases:options.archiveEconomicCases,
    creatorFeeEvidence:options.creatorFeeEvidence,
    groveEvidence:options.groveEvidence,
    elysiumClaims:options.elysiumClaims,
    familyEvidence: options.familyEvidence, wrapperEvidence: options.wrapperEvidence, boundaries: options.boundaries, codeIndex: options.codeIndex,
    familyMechanisms: options.familyMechanisms, familyMechanismState: options.familyMechanismState,
    saturnHistory: options.saturnHistory, saturnDependencies: options.saturnDependencies, proxyEvidence: options.proxyEvidence,
    strategyState:options.strategyState,
    strategyReceipts:options.strategyReceipts,strategyPayments:options.strategyPayments,
  });
  const review = await options.loadReview?.(dossier);
  if (review) dossier.review = { ...dossier.review, ...review };
  const classificationStatus = classificationOf(dossier);
  if (dossier.dimensions) dossier.dimensions.reviewStatus = classificationStatus;
  const local = catalogEvidence(row, catalog);
  const evidence = [local];
  const pools = (profile?.pools ?? []).map(item => sourceEvidence(item, 'pool-initialize', row, sourceCapture));
  const recent = (profile?.recent ?? []).map(item => sourceEvidence(item, 'pool-event', row, sourceCapture));
  const facts = (profile?.facts ?? []).map(item => sourceEvidence(item, 'fee-receipt', row, sourceCapture));
  const comparisonWitnesses=(options.histories?.[id]?.comparison?.witnesses??[]).map(item=>sourceEvidence(item,'matched-swap',{chainId:row.chainId,address:item.hook},sourceCapture));
  evidence.push(...comparisonWitnesses, ...pools, ...recent, ...facts, ...(dossier.cases ?? []).map(item => relationshipEvidence(item, id)),
    ...(dossier.provenance ?? []).map(item => relationshipEvidence({ ...item, id: `provenance:${id}:${item.id}` }, id)));
  const retained = new Map(evidence.filter(item => typeof item.id === 'string').map(item => [item.id, item]));
  if(options.reserves)await Promise.all([...retained.values()].filter(item=>item.type==='Initialize').map(async item=>{
    const values=await options.reserves(item);if(values)item.reserves=values;
  }));
  if (options.receiptHash) await Promise.all([...retained.values()].map(async item => {
    const hash = await options.receiptHash(item);
    if (hash) item.receiptHash = hash;
  }));
  const evidenceStatus = dossier.dimensions?.observationStatus ?? row.sourceStatus;
  const { address, chainId, chainName, attached, returning, firstSeen, lastSeen, sourceStatus,
    profileSource, categoryId, activeDays, liquidityChanges, evidenceCount, swaps, explorerUrl } = row;
  const { name = row.name, family = row.family } = dossier.deployment ?? {};
  const dimensions = dossier.dimensions ?? dossier.deployment?.dimensions;
  const economicRelations=[];
  for(const flow of dossier.economics?.rewardFlows??[]){
    if(!flow.caseId||!flow.role||!flow.amountRaw||!/^\d+$/.test(flow.amountRaw)||BigInt(flow.amountRaw)===0n)continue;
    const label=flow.stage+' · '+flow.role;
    if(!economicRelations.some(r=>r.label===label))economicRelations.push({label,proof:flow.caseId});
  }
  const searchableFindings = dossier.review?.required || dossier.cases?.some(c => c.kind !== 'pool');
  const searchTerms = [...new Set([row.name, name, family, ...(dimensions?.feeMechanisms ?? []),
    ...(dossier.searchTerms ?? []), ...(searchableFindings ? [dossier.economics?.summary,
      ...(dossier.cases ?? []).map(item => item.title)] : [])].filter(value => typeof value === 'string'))].join(' ').slice(0,1800).toLowerCase();
  const deployment = { id, address, chainId, chainName, name, family, explorerUrl: dossier.deployment?.explorerUrl ?? explorerUrl,
    categoryId, attached, returning, firstSeen, lastSeen, activeDays, liquidityChanges, swaps, pools: row.pools, evidenceCount,
    sourceStatus, classificationStatus, evidenceStatus, dimensions };
  const summary = compact({ id, address, chainId, chainName, name, family, explorerUrl, categoryId, attached, returning,
    firstSeen, lastSeen, activeDays, liquidityChanges, swaps, pools: row.pools, evidenceCount,
    sourceStatus, profileSource, classificationStatus, evidenceStatus, evidenceId: local.id, reviewRequired: Boolean(dossier.review?.required),
    reviewCoverage: dossier.review?.coverage?.verdict,
    deployment, codeHash: dossier.state?.runtime?.bytecodeSha256, sourceMatch: sourceMatches.has(dimensions?.sourceStatus),
    runtimeObserved: dossier.state?.runtime?.status === 'observed', mechanismAnalyzed: Boolean(dimensions?.mechanismVariant),
    sourcePaths:(dossier.claims??[]).some(c=>c.id.startsWith('contract-path-')),
    economicWitness:(dossier.cases??[]).some(c=>c.txHash&&c.flows?.some(f=>/^\d+$/.test(f.amountRaw??'')&&BigInt(f.amountRaw)>0n
      && (f.logIndexes??f.logIndices??[]).some(i=>c.logs?.some(log=>log.logIndex===i)))),
    retainedCases: dossier.cases?.length ?? 0,
    scopedClaims: dossier.claims?.length ?? 0, searchTerms,economicRelations,
    compilation:sourceMatches.has(dimensions?.sourceStatus)?options.sourceExport?.positiveMatches?.[id]?.compilationId:null,
  });
  const detail = compact({ hook: { ...row, ...summary }, dossier, range: catalog.range, asOf: catalog.asOf,
    series: profile?.series ?? [], facts, recent, pools, total: row.pools, factTotal: row.evidenceCount,
    feeSummary: profile?.feeSummary, history:options.histories?.[id], creatorFeeArchive:dossier.creatorFeeArchive,
    elysiumClaimArchive:dossier.elysiumClaimArchive,
    evidenceIds: [...retained.keys()], sourceCapture: profile ? sourceCapture : null,
    coverage: { poolsRetained: pools.length, feeFactsRetained: facts.length, sample: true },
  });
  return { summary, detail, evidence: [...retained.values()] };
}

export async function* buildParts(catalog, detailSource, buildDossier, options) {
  let items = [], bytes = 0;
  for (const row of catalog.hooks) {
    const item = await buildItem(row, catalog, detailSource, buildDossier, options);
    const length = Buffer.byteLength(JSON.stringify(item));
    if (length > 720_000) throw new Error(`Atlas dossier ${item.summary.id} exceeds the local record limit.`);
    if (items.length && (items.length >= 40 || bytes + length > 720_000)) {
      yield items;
      items = [];
      bytes = 0;
    }
    items.push(item);
    bytes += length;
  }
  if (items.length) yield items;
}

export function summarizeCatalog(catalog, rows) {
  const inPeriod = time => time >= catalog.range.from && time <= catalog.range.to;
  const reviewed = rows.filter(row => isReviewed(row.classificationStatus)).length;
  const counts = { hooks: rows.length, attached: rows.filter(row => row.attached).length, documented: rows.length,
    reviewed, pending: rows.length - reviewed, observed: rows.filter(row => row.attached || row.evidenceCount > 0).length,
    bounded: rows.filter(row=>row.reviewCoverage==='bounded-gap' && isReviewed(row.classificationStatus)).length,
    sufficient: rows.filter(row=>row.reviewCoverage==='sufficient' && isReviewed(row.classificationStatus)).length,
    revisionRequired: rows.filter(row=>row.classificationStatus==='revision required').length,
    dimensions: rows.filter(row => Boolean(row.deployment.dimensions)).length, sourceMatches: rows.filter(row => row.sourceMatch).length,
    runtimeObserved: rows.filter(row => row.runtimeObserved).length, mechanisms: rows.filter(row => row.mechanismAnalyzed).length,
    economicWitnesses:rows.filter(row=>row.economicWitness).length,sourcePaths:rows.filter(row=>row.sourcePaths).length,
    material: rows.filter(row => row.reviewRequired).length,
    retainedCases: rows.reduce((sum, row) => sum + row.retainedCases, 0), scopedClaims: rows.reduce((sum, row) => sum + row.scopedClaims, 0) };
  const categoryRows = Object.entries(categories).filter(([id])=>id!=='unclassified').map(([id, [label, description]]) => ({ id, label, description,
    ...countObservatory(rows.filter(row => row.categoryId === id), inPeriod) }));
  return { counts, totals: countObservatory(rows, inPeriod), categories: categoryRows };
}

function tokenMatches(value, expected) {
  return (Array.isArray(value) ? value : [value]).some(item => {
    if (item && typeof item === 'object') item = item.id ?? item.key ?? item.value ?? item.label;
    return String(item ?? '').toLowerCase() === expected;
  });
}

export function filterCatalog(rows, params, chain) {
  const q = (params.get('q') ?? '').toLowerCase().trim().slice(0, 160);
  const category = params.get('category'), scope = params.get('scope') ?? 'all';
  const status = params.get('status') || params.get('classification');
  const family = params.get('family')?.toLowerCase();
  const evidence = params.get('evidenceStatus')?.toLowerCase();
  const mechanism = params.getAll('mechanism').map(item => {
    const split = item.indexOf(':');
    return [item.slice(0, split), item.slice(split + 1).toLowerCase()];
  });
  const matchMechanism = (row, dimension, value) => {
    const dimensions = row.deployment.dimensions;
    const entries = Array.isArray(dimensions) ? dimensions.filter(item => (item.dimension ?? item.key) === dimension).map(item => item.value) : dimensions?.[dimension];
    return tokenMatches(entries, value);
  };
  const terms=q.split(/\s+/).filter(Boolean);
  function relevance(row){
    const title=[row.name,row.family,row.address].filter(Boolean).join(' ').toLowerCase();
    const text=[title,row.searchTerms,row.chainName].filter(Boolean).join(' ').toLowerCase();
    return terms.every(term=>text.includes(term)) ? 1+terms.filter(term=>title.includes(term)).length : 0;
  }
  const filtered=rows.filter(row => (!chain || row.chainId === chain) && (!category || category === 'all' || row.categoryId === category)
    && (scope === 'all' || scope === 'attached' && row.attached || scope === 'active' && row.activeDays > 0)
    && (!status || status === 'all' || row.classificationStatus === status || status === 'pending' && !isReviewed(row.classificationStatus)
      || row.reviewCoverage===status && isReviewed(row.classificationStatus)
      || status==='mechanism'&&row.mechanismAnalyzed || status==='economic-witness'&&row.economicWitness || status==='source-path'&&row.sourcePaths)
    && (!family || row.family?.toLowerCase() === family) && (!evidence || row.evidenceStatus?.toLowerCase() === evidence)
    && (!q || relevance(row)>0)
    && mechanism.every(([dimension, value]) => matchMechanism(row, dimension, value)));
  return q?filtered.sort((a,b)=>relevance(b)-relevance(a)||Number(b.reviewRequired)-Number(a.reviewRequired)):filtered;
}

export function familyRelationships(rows, focus = null) {
  const families = Map.groupBy(rows.filter(row => row.family), row => row.family.trim().toLowerCase());
  const addresses = Map.groupBy(rows, row => row.address);
  const runtimes = Map.groupBy(rows.filter(row => row.codeHash), row => row.codeHash);
  const compilations=Map.groupBy(rows.filter(row=>row.compilation),row=>row.compilation);
  const economics=Map.groupBy(rows.flatMap(row=>(row.economicRelations??[]).map(relation=>({row,relation}))),item=>item.relation.label);
  const groups = [...families.values()].map(group => ({ id: group[0].family, label: group[0].family, count: group.length }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  if (focus && !rows.some(row => row.id === focus)) return { groups, nodes: [], edges: [] };
  const nodes = new Map(), edges = [];
  if (focus) nodes.set(focus, rows.find(row => row.id === focus));
  function connect(candidates, type, label, itemEvidence = row => row.evidenceId) {
    if (candidates.length < 2 || focus && !candidates.some(row => row.id === focus)) return;
    const root = focus ? candidates.find(row => row.id === focus) : candidates[0];
    const related = candidates.filter(row => row.id !== root.id).slice(0, 40);
    nodes.set(root.id, root);
    for (const row of related) {
      nodes.set(row.id, row);
      edges.push({ from: root.id, to: row.id, type, label, evidenceId: itemEvidence(row), sourceEvidenceId: itemEvidence(root) });
    }
  }
  for (const group of families.values()) connect(group, 'documented-family', group[0].family);
  for (const group of addresses.values()) connect(group, 'same-address', 'Same address on different chains');
  for (const group of runtimes.values()) connect(group, 'same-runtime', 'Same observed runtime SHA-256', row => `provenance:${row.id}:runtime`);
  for(const group of compilations.values())connect(group,'same-compilation','Shares a verified source compilation',row=>'provenance:'+row.id+':source');
  for(const [label,group] of economics)connect(group.map(item=>item.row),'similar-accounting','Both record '+label,
    row=>row.economicRelations.find(relation=>relation.label===label).proof);
  return { nodes: [...nodes.values()], edges, groups };
}

export function buildNeighborhoods(rows){
  const groups={},nodes={};
  for(const row of rows){
    const keys=['address:'+row.address,...[row.family&&'family:'+row.family.toLowerCase(),row.codeHash&&'runtime:'+row.codeHash,
      row.compilation&&'compilation:'+row.compilation].filter(Boolean),...(row.economicRelations??[]).map(r=>'accounting:'+r.label)];
    nodes[row.id]={id:row.id,chainId:row.chainId,address:row.address,name:row.name,family:row.family,codeHash:row.codeHash,
      chainName:row.chainName,evidenceId:row.evidenceId,compilation:row.compilation,economicRelations:row.economicRelations,keys};
    for(const key of keys)(groups[key]??=[]).push(row.id);
  }
  return {nodes,groups};
}
