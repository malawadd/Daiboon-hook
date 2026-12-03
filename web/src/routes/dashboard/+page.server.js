import { fail, redirect } from '@sveltejs/kit';
import { apiFor, readLocation } from '../../lib/dashboard/model';
import { atlasURL, deploymentId, parts } from '../../lib/dashboard/atlas-model';
import { deriveOutputSplit } from '../../lib/dashboard/gross-output-split';

const legacyViews = new Set(['overview', 'category', 'directory', 'coverage', 'evidence']);
const atlasViews = new Set(['atlas', 'matrix', 'compare', 'hook', 'operations']);

async function requestDashboard(fetch, query, init) {
  try {
    const reader = globalThis[Symbol.for('daiboon.dashboard')];
    if (!init && reader) {
      try { return { data: await reader.read(query) }; }
      catch (error) { return { status: error.status || 503, error: error.status ? error.message : 'The local edition could not be read.' }; }
    }
    const response = await fetch(`/api/dashboard?${query}`, {
      ...init,
      headers: { accept: 'application/json', ...init?.headers },
    });
    const data = await response.json();
    if (response.ok && data && typeof data === 'object') return { data };
    return { status: response.status, error: data?.error || `The index returned HTTP ${response.status}.` };
  } catch {
    return { status: 503, error: 'The local edition could not be read.' };
  }
}

function readAtlas(fetch, view, snapshot, inputs = {}) {
  const query = new URLSearchParams({ view, atlas: '1' });
  if (snapshot) query.set('snapshot', snapshot);
  for (const [key, value] of Object.entries(inputs)) if (value) query.set(key, value);
  return requestDashboard(fetch, query);
}

function deploymentFor(row) {
  return row?.deployment ? { ...row, ...row.deployment, dimensions: row.dimensions || row.deployment.dimensions } : row;
}

function directoryRows(directory) {
  return (directory?.rows || directory?.hooks || []).map(deploymentFor);
}

function dossierForPage(dossier,query){
  const selected=query.get('proofDeployment'),proof=!selected||selected===dossier.id?query.get('proof'):null;
  // Keep the map, findings and log coordinates in the first render. The exact
  // source packet or receipt is included when its edition-pinned link is opened.
  const cases=dossier.cases?.map(row=>{
    const flows=row.flows?.map(flow=>{
      const outputSplit=deriveOutputSplit(row,flow);
      return outputSplit?{...flow,outputSplit}:flow;
    });
    if(proof==='receipt:'+row.id)return {...row,flows};
    const {logs,id,title,summary,txHash,blockHash,blockNumber,timestamp,url,poolId,kind,chainId}=row;
    return {id,title,summary,txHash,blockHash,blockNumber,timestamp,url,poolId,kind,chainId,flows,
      logs:logs?.map(({logIndex,event,address,decoded})=>({
        logIndex,event,address,...(event==='PoolManager ERC-6909 mint' && decoded
          ? {decoded:{recipient:decoded.recipient,asset:decoded.asset,amountRaw:decoded.amountRaw}} : {}),
      }))};
  });
  const provenance=dossier.provenance?.map(row=>{
    if(proof==='source:'+row.id)return row;
    const {id,label,kind,status,file,sourceSha256,startLine,endLine,caseId,url,description}=row;
    return {id,label,kind,status,file,sourceSha256,startLine,endLine,caseId,url,description};
  });
  const firstClaim=dossier.claims?.find(c=>!['identity','callback-mask'].includes(c.id));
  const claims=dossier.claims?.map((claim,index)=>{
    if(index<6||proof==='claim:'+claim.id||claim===firstClaim||query.get('findings')==='all')return claim;
    const {id,title,status,provenanceIds,caseIds}=claim;
    return {id,title,status,provenanceIds,caseIds};
  });
  const selectedClaim=proof?.startsWith('claim:')?proof.slice(6):!proof?firstClaim?.id:null;
  const review=dossier.review?{...dossier.review,decisions:dossier.review.decisions?.filter(d=>d.claimId===selectedClaim)}:undefined;
  return {...dossier,review,claims,provenance,cases};
}

function chooseDossier(rows) {
  return rows.reduce((best, row) => {
    const score = (candidate) => {
      const status = candidate?.dimensions?.reviewStatus || candidate?.classificationStatus || candidate?.evidenceStatus;
      return (['reviewed', 'verified', 'reproduced'].includes(status) ? 12 : 0) +
        (candidate?.reviewRequired ? 6 : 0) + (candidate?.evidenceCount > 0 ? 3 : 0) +
        (candidate?.name && !candidate.name.startsWith('0x') ? 2 : 0) + (candidate?.dimensions?.feeMechanisms?.length ? 1 : 0);
    };
    return !best || score(row) > score(best) ? row : best;
  }, null);
}

function relatedForPage(related, expand) {
  if (!related?.edges) return related;
  const groups = Map.groupBy(related.edges, edge => edge.type);
  const ordered = [];
  // Represent each kind of connection before repeating a densely populated family.
  for (let level=0; ordered.length<related.edges.length; level++) {
    for (const group of groups.values()) if (group[level]) ordered.push(group[level]);
  }
  const edges = expand ? ordered : ordered.slice(0,6);
  const visible = new Set(edges.flatMap(edge => [edge.from,edge.to]));
  const nodes = related.nodes.filter(node => visible.has(node.id)).map(({id,name,address,chainId,chainName}) =>
    ({id,name,address,chainId,chainName}));
  return {edges,nodes,totalEdges:related.edges.length};
}

async function loadLegacy(fetch, url) {
  const location = readLocation(url);
  if (!location.params.snapshot) {
    const operations = await readAtlas(fetch, 'operations');
    const active = operations.data?.published || operations.data?.editions?.find((edition) => edition.status === 'draft');
    if (active) location.params.snapshot = active.id;
  }
  const { data, error } = await requestDashboard(fetch, new URL(apiFor(location), url.origin).searchParams);
  return { variant: 'legacy', legacy: { endpoint: apiFor(location), data, error } };
}

export async function load({ fetch, url }) {
  const query = url.searchParams;
  const rawView = query.get('view');
  if (legacyViews.has(rawView) || (!rawView && ['lens', 'chain', 'range', 'from', 'to'].some((key) => query.has(key)))) {
    return loadLegacy(fetch, url);
  }

  const view = rawView === 'dossier' ? 'hook' : atlasViews.has(rawView) ? rawView : 'atlas';
  const explicit = query.get('snapshot') || null;
  const operationsRequest = readAtlas(fetch, view === 'operations' ? 'operations' : 'editions');
  if (view === 'operations') {
    const inspect = explicit && query.get('gaps') === '1';
    const kind=query.get('originals');
    const [operations, report, originals] = await Promise.all([operationsRequest, inspect
      ? readAtlas(fetch, 'archive-gaps', explicit, { cursor: query.get('cursor'), limit: '12' }) : {},
      explicit&&['span','receipt'].includes(kind)
        ? readAtlas(fetch,'archive-originals',explicit,{kind,q:query.get('q'),chain:query.get('chain'),cursor:query.get('after'),limit:'12'}):{}]);
    return { variant: 'atlas', atlas: { view, operations: operations.data && { ...operations.data, gapReport: report.data,
      originals:originals.data&&{...originals.data,kind} }, error: operations.error || report.error || originals.error } };
  }
  const home = explicit ? null : (await operationsRequest).data;
  const draft = !explicit && !home?.published
    ? home?.editions?.find((edition) => edition.status === 'draft') ??
      (home?.latest?.status === 'draft' ? home.latest : null)
    : null;
  const snapshot = explicit || home?.published?.id || draft?.id;
  const filters = { limit: view === 'atlas' ? '50' : '30' };
  if (view === 'matrix') {
    for (const key of ['q', 'chain', 'category', 'scope', 'mechanism', 'status', 'cursor']) {
      const value = query.get(key);
      if (value) filters[key] = value;
    }
  }

  const selection = [...new Set([query.get('left'), query.get('right')])].filter((id) => id && parts(id));
  const selectedHook = parts(query.get('deployment') || `${query.get('chain')}:${query.get('address')}`);
  const needsDirectory = view !== 'hook' && (view !== 'compare' || selection.length < 2);
  const directoryRequest = needsDirectory ? readAtlas(fetch, 'directory', snapshot, filters) : Promise.resolve({});
  const overviewRequest = view === 'atlas' ? readAtlas(fetch, 'overview', snapshot) : Promise.resolve({});
  const featuredRequest = view === 'atlas' && snapshot ? readAtlas(fetch, 'directory', snapshot, { status: 'reviewed', limit: '6' }) : Promise.resolve({});
  const hookDefaults = Object.fromEntries(['range', 'from', 'to', 'cursor', 'factCursor'].map(key => [key, query.get(key)]));
  const hookRequest = view === 'hook' && selectedHook
    ? readAtlas(fetch, 'hook', snapshot, { ...selectedHook, ...hookDefaults, comparison: '0' }) : Promise.resolve({});
  const comparisonRequests = view === 'compare'
    ? selection.map((id) => readAtlas(fetch, 'hook', snapshot, { ...parts(id), comparison: '0' })) : [];
  const [directoryResult, overview, featured, targeted, comparisons, operations] = await Promise.all([
    directoryRequest,
    overviewRequest,
    featuredRequest,
    hookRequest,
    Promise.all(comparisonRequests),
    operationsRequest,
  ]);
  const record = operations.data;
  const selectedEdition = record?.editions?.find((edition) => edition.id === explicit);
  const directory = directoryResult.data;
  const edition = directory?.edition || overview.data?.edition || targeted.data?.edition || comparisons.find((result) => result.data?.edition)?.data?.edition ||
    (explicit ? ['draft', 'published'].includes(selectedEdition?.status) ? selectedEdition : null : record?.published || draft);
  const notes = new Set();
  const rememberError = (result) => { if (result.error) notes.add(result.error); };
  for (const result of [directoryResult, overview, targeted, ...comparisons]) rememberError(result);
  if (operations.error && !edition) rememberError(operations);

  let hookResult = targeted;
  if (view === 'atlas' && edition) {
    const candidates = (overview.data?.highlights || []).map(deploymentFor);
    // Start with the Ink fee split when its proof is present in this edition.
    const ink = await readAtlas(fetch, 'hook', edition.id, {
      chain: 57073, address: '0x26b86c03bd6576b8661d53a48d70faf8c85b8044', comparison: '0',
    });
    const hasFlow = ink.data?.dossier?.cases?.some((receipt) => receipt.flows?.some((flow) => flow.formula && flow.logIndexes?.length));
    if (hasFlow) hookResult = ink;
    else {
      const lead = chooseDossier([...directoryRows(featured.data), ...candidates, ...directoryRows(directory)]);
      if (lead) {
        hookResult = await readAtlas(fetch, 'hook', edition.id, { chain: lead.chainId, address: lead.address, comparison: '0' });
        rememberError(hookResult);
      }
    }
  }
  const dossiers = [hookResult, ...comparisons].flatMap((result) => result.data?.dossier
    ? [{ ...result.data.dossier, runtimeOriginal: result.data.runtimeOriginal }] : []);
  const choices = view === 'matrix' && selection.length
    ? directoryRows(directory).filter((deployment) => selection.includes(deploymentId(deployment))) : [];
  if (view === 'matrix') {
    const missing = selection.filter((id) => !choices.some((deployment) => deploymentId(deployment) === id));
    const extra = await Promise.all(missing.map((id) => readAtlas(fetch, 'hook', edition?.id || snapshot, { ...parts(id), comparison: '0' })));
    for (const result of extra) {
      const deployment = result.data?.dossier?.deployment || result.data?.hook;
      if (deployment) choices.push(deployment);
      else rememberError(result);
    }
  }
  const related = relatedForPage(hookResult.data?.relationships,query.get('neighbors')==='all');
  let externalEvidence;
  const proofId = query.get('catalogEvidence');
  if (edition && proofId?.startsWith('catalog:')) {
    const proof = await readAtlas(fetch, 'evidence', edition.id, { id: proofId });
    if (proof.data?.evidence) {
      const { id, address, sourceStatus, chainId, capturedAt, inventoryHash, sourceUrl, referenceUrl, explorerUrl } = proof.data.evidence;
      externalEvidence = {
        id,
        label: 'Frozen deployment record',
        kind: 'inventory',
        status: sourceStatus || 'observed',
        url: referenceUrl || sourceUrl || explorerUrl,
        chainId,
        timestamp: capturedAt,
        details: { address, inventoryHash },
      };
    }
  }
  let sourceExcerpt;
  let sourceError;
  const sourceSha = query.get('sourceSha');
  if (edition && sourceSha) {
    const reference = query.get('proofDeployment');
    const selected = dossiers.find((dossier) => dossier.id === reference) || dossiers[0];
    if (selected) {
      const result = await readAtlas(fetch, 'source', edition.id, {
        chain: selected.deployment.chainId,
        address: selected.deployment.address,
        sha: sourceSha,
        first: query.get('sourceFirst') || '1',
        last: query.get('sourceLast') || '60',
      });
      if(result.data)sourceExcerpt = {...result.data,file:result.data.file?.file??result.data.file};
      sourceError = result.error;
    }
  }
  let archivePage;
  if(view==='hook' && selectedHook && edition && query.has('historyPage')){
    const response=await readAtlas(fetch,'history',edition.id,{...selectedHook,page:query.get('historyPage'),day:query.get('historyDay'),log:query.get('historyLog')});
    if(response.error)rememberError(response);
    archivePage=response.data;
  }
  let creatorArchivePage;
  if(view==='hook' && selectedHook && edition && query.has('creatorPage')){
    const response=await readAtlas(fetch,'history',edition.id,{...selectedHook,collection:query.get('creatorCollection'),
      page:query.get('creatorPage'),log:query.get('creatorLog')});
    if(response.error)rememberError(response);
    creatorArchivePage=response.data;
  }
  let elysiumClaimPage;
  if(view==='hook'&&selectedHook&&edition&&query.has('claimsPage')){
    const response=await readAtlas(fetch,'history',edition.id,{...selectedHook,collection:'elysium-claims',
      page:query.get('claimsPage'),log:query.get('claimReceipt')});
    if(response.error)rememberError(response);
    elysiumClaimPage=response.data;
  }
  return {
    variant: 'atlas',
    atlas: {
      view,
      edition,
      preview: edition != null && edition.id !== record?.published?.id && edition.status !== 'published',
      operations: record && {
        published: record.published && {id:record.published.id},
        editions: record.editions?.filter(item=>['draft','published'].includes(item.status))
          .map(({id,cutoff,status,counts})=>({id,cutoff,status,counts:{reviewed:counts?.reviewed}})),
      },
      directory,
      selection: choices,
      dossiers:dossiers.map(dossier=>dossierForPage(dossier,query)),
      related,
      externalEvidence,
      sourceExcerpt,
      sourceError,
      notes: [...notes],
    },
    retained: view === 'hook' && hookResult.data?.hook ? {
      history: hookResult.data.history && {count:hookResult.data.history.count,days:hookResult.data.history.days}, archivePage,
      creatorFeeArchive: hookResult.data.creatorFeeArchive, creatorArchivePage,
      elysiumClaimArchive:hookResult.data.elysiumClaimArchive,elysiumClaimPage,
      ...(['records','factCursor','cursor'].some(key=>query.has(key)) ? {
        hook: hookResult.data.hook, pools: hookResult.data.pools, facts: hookResult.data.facts, recent: hookResult.data.recent,
        factTotal: hookResult.data.factTotal, factNextCursor: hookResult.data.factNextCursor, nextCursor: hookResult.data.nextCursor,
        comparison: hookResult.data.comparison,
      } : {}),
    } : null,
  };
}

export const actions = {
  async edition({ request, fetch }) {
    const form = await request.formData();
    const action = form.get('command');
    const snapshot = form.get('snapshot') || undefined;
    const cutoff = form.get('cutoff') || undefined;
    if (!['build', 'review','resume', 'publish'].includes(action)) return fail(400, { error: 'Choose an edition action.' });
    if (cutoff && (typeof cutoff !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(cutoff))) return fail(400, { error: 'Enter a UTC cutoff date.' });
    const result = await requestDashboard(fetch, new URLSearchParams({ view: 'operations', atlas: '1' }), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, snapshot, cutoff }),
    });
    if (result.error) return fail(result.status >= 400 ? result.status : 503, { error: result.error });
    const id = result.data.edition?.id || result.data.snapshot?.id || result.data.id || snapshot;
    redirect(303, atlasURL('operations', typeof id === 'string' ? id : null, { action }));
  },
};
