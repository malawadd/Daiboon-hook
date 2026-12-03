import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { retryDashboardRead } from '../storage/client.mjs';
import { counts as countObservatory, windowFor } from '../storage/model.mjs';
import { captureCatalog, captureContext, captureDetails, contentHash, writeArtifact } from './edition-capture.mjs';
import { buildParts, buildNeighborhoods, familyRelationships, filterCatalog, summarizeCatalog } from './edition-model.mjs';
import { indexEventHistory,readHistoryPage,inspectHistoryReceipt } from './event-history.mjs';
import { prepareCreatorFeeArchive, readCreatorHistory } from './research-creator-history.mjs';
import { reserveLocation } from './reserve-archive.mjs';
import {collectBlobFiles,addPacketFiles} from './blob-store.mjs';
import {freezeReviewRevision} from './review-revision.mjs';
import {createCitationAudit} from './citation-audit.mjs';
import {preparePublishedReader,publishedReadClient,registerEvidence,rememberPublication} from './published-reader.mjs';
import {censusGaps} from './coverage-gaps.mjs';
import {archiveOriginalFile} from './backfill.mjs';
import { mechanismContent } from './family-mechanisms-content.mjs';
import { combineCodeIndexes } from './family-mechanisms.mjs';
import { mergeExplorerCodeIndex } from './research-explorer-input.mjs';
import { assertReportedQueue, captureReportedQueue, filterReportedQueue, preparedReportedQueuePath,
  reportedHook, reportedQueueName } from './reported-queue.mjs';
import { digestPattern, freezeRuntimeLedger, matchesRuntime, readOptional, runtimeBlobPath,
  runtimeLedgerName, runtimeOriginalFor } from './runtime-originals.mjs';

const editionId = /^\d{4}-\d{2}-\d{2}-[\da-f]{8}$/;
const addressPattern = /^0x[\da-f]{40}$/;
const hashPattern = /^0x[\da-f]{64}$/;
const archivePattern = /^[\da-f]{64}\/\d{9,13}$/;
const now = () => new Date().toISOString();
const problem = (message, status = 400) => Object.assign(new Error(message), { status });
const evidenceBucket = item => contentHash(item).slice(0, 2);
const readJson = file => readFile(file, 'utf8').then(JSON.parse).catch(error => {
  if (error.code === 'ENOENT') return null;
  throw error;
});
const stage = async (file, source) => {
  const previous = await readJson(file);
  if (previous !== null) return previous;
  const value = await source();
  await writeArtifact(file, value);
  return value;
};

function checkedDate(value) {
  const current = now();
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(value ?? '');
  const valid = dayOnly || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value ?? '');
  const date = new Date(dayOnly ? value + 'T23:59:59.000Z' : value);
  if (!valid || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value.slice(0, 10)) throw problem('Choose a valid UTC cutoff.');
  if (dayOnly && value === current.slice(0, 10)) return current;
  if (date.toISOString() > current) throw problem('Choose a UTC cutoff at or before the current time.');
  return date.toISOString();
}

function summarize(row) {
  if (!row) return null;
  const { id, cutoff, createdAt, completedAt, publishedAt, status, progress, lastError, manifest, seed } = row;
  const { capturedAt = null, inventoryHash = null, hash = null, counts = null, gaps = [], scope = null, publication = null, runtimeOriginals } = manifest ?? {};
  return { id, cutoff: cutoff.length === 10 && capturedAt ? capturedAt : cutoff, createdAt, completedAt: completedAt ?? null, publishedAt: publishedAt ?? null, status, progress,
    capturedAt, inventoryHash, hash, counts, scope, publication, runtimeOriginals, seed: seed ?? null, gapCount: manifest?.gapCount ?? gaps.length, error: lastError ?? null };
}

function chainFrom(params) {
  const value = params.get('chain');
  const chain = value && value !== 'all' ? Number(value) : null;
  if (chain !== null && (!Number.isSafeInteger(chain) || chain < 1)) throw problem('Invalid chain.');
  return chain;
}

function hookFrom(params, chain) {
  const address = params.get('address')?.toLowerCase();
  if (!chain || !addressPattern.test(address ?? '')) throw problem('Choose a chain and hook address.');
  return `${chain}:${address}`;
}

function periodStatus(params, available) {
  if (!['range', 'from', 'to'].some(key => params.has(key))) return null;
  const requested = windowFor(params, available.to);
  return { requested, available, supported: requested.from === available.from && requested.to === available.to };
}

function page(rows, params, snapshot, cursorKey = 'cursor') {
  const filter = new URLSearchParams(params);
  filter.delete('cursor');
  filter.delete('factCursor');
  filter.delete('limit');
  filter.delete('atlas');
  filter.delete('snapshot');
  filter.sort();
  const signature = contentHash([snapshot, cursorKey, filter.toString()]).slice(0, 12);
  const cursor = params.get(cursorKey);
  const [raw, expected] = cursor ? cursor.split('.') : ['0', signature];
  const offset = Number(raw);
  if (!Number.isSafeInteger(offset) || offset < 0 || expected !== signature) throw problem('This page belongs to a different edition or filter.');
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(params.get('limit')) || 40)));
  const next = offset + limit;
  return { rows: rows.slice(offset, next), next: next < rows.length ? `${next}.${signature}` : null, total: rows.length };
}

export function createAtlasService({ store, sourceRead, dataDir, signal, convex, archive, collectCatalog, collectResearch, blobStore, buildInWorker, usePublishedPackets=false,
  client: providedClient, loadResearch = () => import('./research.mjs'), loadReview }) {
  const client = providedClient ?? new ConvexHttpClient(convex.url, { logger: false });
  const key = convex?.workerKey;
  const query = (name, args = {}) => retryDashboardRead(() => client.query(makeFunctionReference(`atlas:${name}`), { ...args, key }));
  const mutate = (name, args) => client.mutation(makeFunctionReference(`atlas:${name}`), { ...args, key });
  const root = resolve(dataDir, 'atlas');
  const editions = join(root, 'editions');
  const memo = new Map();
  const publishedRows = new Map();
  let publishedPackets;
  const archiving = new Map();
  let menu;
  function editionMenu() {
    if (!menu || Date.now() >= menu.until) {
      const request = query('inventory',{compact:true});
      menu = {until:Date.now()+30_000,request};
      request.catch(() => { if(menu?.request === request) menu=undefined; });
    }
    return menu.request;
  }
  let job = null;

  async function readerEdition(id){
    const saved=publishedRows.get(id);
    if(saved)return saved;
    const row=await query('get',{id});
    if(row?.status==='published'){
      publishedRows.set(id,row);
      if(publishedRows.size>8)publishedRows.delete(publishedRows.keys().next().value);
    }
    return row;
  }

  async function readReceipt(archiveKey, item) {
    const chain = item.chainId, blockHash = item.blockHash, txHash = item.txHash;
    if (!archivePattern.test(archiveKey ?? '') || !Number.isSafeInteger(chain) || chain < 1 ||
      !hashPattern.test(blockHash ?? '') || !hashPattern.test(txHash ?? '')) return null;
    const value = await readJson(join(root, 'archives', archiveKey, 'receipts', String(chain), blockHash, txHash + '.json'));
    if (value?.chainId !== chain || value.header?.hash?.toLowerCase() !== blockHash ||
      value.receipt?.transactionHash?.toLowerCase() !== txHash || !Array.isArray(value.receipt.logs)) return null;
    return value;
  }

  async function freezeArchive(row, catalog, context, directory, useBaseline, detailSource) {
    const cutoffSecond = Math.floor(Date.parse(row.cutoff) / 1000);
    const archiveKey = `${catalog.inventoryHash}/${cutoffSecond}`;
    const receiptDirectory = join(root, 'archives', archiveKey);
    const earliest = row.seed ? await readJson(join(editions, row.seed, 'archive.json')) : null;
    const result = await stage(join(directory, 'archive.json'), async () => {
      if (!archiving.has(archiveKey) && archive) {
        const work = Promise.resolve().then(() => archive({ catalog: { ...catalog, cutoffAt: row.cutoff }, context, detailSource, directory: receiptDirectory, signal, waitForRecovery: !row.seed }))
          .catch(error => ({ error: error.message })).finally(() => archiving.delete(archiveKey));
        archiving.set(archiveKey, work);
      }
      const archived = await archiving.get(archiveKey);
      const boundaries = (Array.isArray(archived) ? archived : archived?.boundaries) ??
        await readJson(join(receiptDirectory, 'boundaries.json')) ?? earliest?.boundaries ??
        (useBaseline ? await readJson(join(root, 'archives', catalog.inventoryHash, 'boundaries.json')) : null) ?? [];
      const matching = boundaries.filter(boundary => Math.floor(Date.parse(boundary.cutoff) / 1000) === cutoffSecond);
      let coverage=archived?.coverage??await readJson(join(receiptDirectory,'coverage.json'))??earliest?.coverage??null;
      if(Array.isArray(coverage?.rangeGaps)){
        const {rangeGaps,receiptGaps,originals,...counts}=coverage;
        const proof=contentHash(coverage);
        const location=join(receiptDirectory,'reports');
        await mkdir(location,{recursive:true});await writeArtifact(join(location,proof+'.json'),coverage);
        coverage={...counts,rangeGaps:rangeGaps.length,receiptGaps:receiptGaps.length,proof,
          ...(originals?{originals:originals.length}:{})};
      }
      return {boundaries:matching,receiptArchive:archiveKey,coverage,
        archiveStatus:archived?.error?'unavailable':coverage?.rangeGaps||coverage?.receiptGaps?'partial':
          coverage?.status==='recovering'||!coverage?'pending':'complete',archiveError:archived?.error??null};
    });
    return result;
  }

  async function freezeInputs(row, directory, useBaseline) {
    await mkdir(directory, { recursive: true });
    const day = row.cutoff.slice(0, 10);
    const selectBaseline = async (name, file, fallback) => {
      const baseline = row.seed ? await readJson(join(editions, row.seed, file)) : useBaseline ? await readJson(join(root, name)) : null;
      if (row.seed && !baseline) throw new Error(`Edition ${row.seed} is missing its ${file} input.`);
      return baseline?.cutoff === day ? baseline : fallback();
    };
    const catalog = await stage(join(directory, 'catalog.json'), () => selectBaseline('baseline-catalog.json', 'catalog.json',
      async () => {
        await store?.prepare?.();
        if(collectCatalog)await collectCatalog(store,row.cutoff,signal);
        return captureCatalog(sourceRead, { cutoff: day, signal });
      }));
    if (catalog.cutoff !== day || catalog.hooks.length !== catalog.total || contentHash(catalog.hooks) !== catalog.inventoryHash) {
      throw new Error('The frozen catalog failed its cutoff, count or digest check.');
    }
    const details = await stage(join(directory, 'detail-source.json'), () => selectBaseline('baseline-details-all.json', 'detail-source.json',
      async () => captureDetails(sourceRead, catalog, { signal, checkpoint: await readJson(join(directory, 'detail-checkpoint.json')),
        onCheckpoint: value => writeArtifact(join(directory, 'detail-checkpoint.json'), value) })));
    const context = await stage(join(directory, 'context.json'), () => selectBaseline('baseline-context.json', 'context.json',
      () => captureContext(sourceRead, day)));
    const previous = await readJson(join(directory, 'manifest.json'));
    const reportedQueue = previous ? previous.inputs.reportedQueue ?
      await getMemo(row.id, 'reportedQueue', previous.inputs.reportedQueue) : null :
      await freezeReportedQueue(row, directory, catalog, context);
    const archiveSource = await freezeArchive(row, catalog, context, directory, useBaseline, details);
    const research = await stage(join(directory, 'research-input.json'), async () => {
      const folder = join(directory, 'reviews');
      await mkdir(folder, { recursive: true });
      // The selected decision is stored under the deployment address. Previous
      // decisions are already archived by digest in the shared review ledger.
      await cp(join(root, 'reviews'), folder, { recursive: true, filter:path=>!path.endsWith('.record.json') }).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      let [observations, sourceExport, codeIndex, familyIndex, familyMechanismState, references, explorerInput, saturnHistory,
        saturnDependencies, proxyInput, strategyState, archiveEconomicCases, strategyReceipts, strategyPayments, groveEvidence,elysiumClaims] = await Promise.all([
        readJson(join(root, 'research-observations.json')), readJson(join(root, 'research-source-export.json')),
        readJson(join(root, 'research-code-index.json')), readJson(join(root, 'research-family-mechanism-index.json')),
        readJson(join(root, 'research-family-mechanism-state.json')),
        readJson(new URL('./family-mechanisms-references.json', import.meta.url)),
        readJson(join(root, 'research-explorer-input.json')),
        readJson(join(root, 'research-saturn-bootstrap.json')),
        readJson(new URL('./family-mechanisms-bootstrap-evidence.json', import.meta.url)),
        readJson(join(root, 'research-proxies.json')),
        readJson(join(root, 'independent-review', 'avalanche-strategyfee-pinned.json')),
        readJson(join(root, 'research-archive-economics-cases.json')),
        readJson(join(root, 'independent-review', 'avalanche-strategyfee-indexed-receipts.json')),
        readJson(join(root, 'independent-review', 'avalanche-strategyfee-reconciled.json')),
        readJson(join(root, 'research-grove-evidence.json')),
        readJson(join(root, 'research-elysium-claims.json')),
      ]);
      const fresh=observations?.inventoryCapturedAt===catalog.capturedAt && (observations.cutoffAt??observations.inventoryCapturedAt)===row.cutoff;
      let researchGaps=[];
      if(!fresh){
        const result=collectResearch?await collectResearch({root,catalog,cutoff:row.cutoff,directory,boundaries:archiveSource.boundaries,signal}):null;
        observations=result?.observations??null;
        sourceExport=result?.sourceExport??null;
        codeIndex=result?.codeIndex??null;
        explorerInput=result?.explorerInput??null;
        researchGaps=result?.gaps??[];
      } else if(sourceExport?.inventoryCapturedAt!==catalog.capturedAt){sourceExport=null;codeIndex=null;}
      const sourceWork=fresh?root:join(root,'archives',catalog.inventoryHash,String(Math.floor(Date.parse(row.cutoff)/1000)),'research');
      const rootIndex=await readJson(join(sourceWork,'research-root-index.json'));
      const contractPaths=await readJson(join(sourceWork,'research-contract-paths.json'));
      const explorerEvidence = explorerInput && explorerInput.inventoryCapturedAt === catalog.capturedAt
        && (!sourceExport || explorerInput.inventoryCapturedAt === sourceExport.inventoryCapturedAt) ? explorerInput : null;
      const mergedCodeIndex = mergeExplorerCodeIndex(combineCodeIndexes(
        combineCodeIndexes(codeIndex,rootIndex,sourceExport?.positiveMatches),familyIndex,sourceExport?.positiveMatches),explorerEvidence);
      const creatorFeeEvidence = await prepareCreatorFeeArchive({root,catalog,details,observations,codeIndex:mergedCodeIndex,
        boundaries:archiveSource.boundaries,cutoff:row.cutoff});
      return { observations, sourceExport, explorerEvidence,researchGaps,
        proxyEvidence:proxyInput?.inventoryCapturedAt===catalog.capturedAt ? proxyInput : null,
        strategyState:fresh?strategyState:null,
        strategyReceipts:fresh?strategyReceipts:null,
        strategyPayments:fresh?strategyPayments:null,
        archiveEconomicCases:fresh&&archiveEconomicCases?.inventoryCapturedAt===catalog.capturedAt ? archiveEconomicCases : null,
        groveEvidence:fresh&&groveEvidence?.inventoryCapturedAt===catalog.capturedAt ? groveEvidence : null,
        elysiumClaims:fresh&&elysiumClaims?.inventoryCapturedAt===catalog.capturedAt&&Date.parse(elysiumClaims.cutoff)===Date.parse(row.cutoff)
          &&elysiumClaims.receiptArchive===archiveSource.receiptArchive?elysiumClaims:null,
        contractPaths:{byCompilation:{...(contractPaths?.inventoryCapturedAt===catalog.capturedAt?contractPaths.byCompilation:{}),...explorerEvidence?.contractPaths?.byCompilation}},
        codeIndex:mergedCodeIndex,creatorFeeEvidence,
        familyMechanisms: { references, content: mechanismContent },
        familyMechanismState: familyMechanismState?.inventoryCapturedAt === sourceExport?.inventoryCapturedAt ? familyMechanismState : null,
        saturnHistory: saturnHistory?.inventoryCapturedAt === sourceExport?.inventoryCapturedAt ? saturnHistory : null,
        saturnDependencies,
        caseEvidence: await readJson(new URL('./research-case-evidence.json', import.meta.url)),
        economicCases: await readJson(new URL('./research-economics-cases.json', import.meta.url)),
        familyEvidence: await readJson(new URL('./research-family-evidence.json', import.meta.url)),
        wrapperEvidence: await readJson(new URL('./research-wrapper-evidence.json', import.meta.url)) };
    });
    return { catalog, details, context, research, archiveSource, reportedQueue, cutoff: row.cutoff };
  }

  async function freezeReportedQueue(row, directory, catalog, context) {
    const name = `${reportedQueueName}.json`;
    const existing = await readJson(join(directory, name));
    const seed = row.seed ? await readJson(join(editions, row.seed, 'manifest.json')) : null;
    const digest = seed?.inputs?.reportedQueue;
    if (existing) return assertReportedQueue(existing, row.cutoff, catalog, digest);
    const prepared = digest ? await getMemo(row.seed, 'reportedQueue', digest) :
      await readJson(join(preparedReportedQueuePath(root, row.cutoff, catalog), name));
    if (prepared) {
      assertReportedQueue(prepared, row.cutoff, catalog, digest);
      await writeArtifact(join(directory, name), prepared);
      return prepared;
    }
    return store?.queryReported ? captureReportedQueue({ store, catalog, cutoff: row.cutoff, directory, context, signal }) : null;
  }

  async function prepareParts(directory, inputs) {
    const { catalog, details, context, research, archiveSource, reportedQueue, cutoff } = inputs;
    const { boundaries } = archiveSource;
    const prior = await readJson(join(directory, 'manifest.json'));
    if (prior) {
      const { hash, ...contents } = prior;
      const archiveMatches = prior.inputs.archive ? prior.inputs.archive === contentHash(archiveSource) :
        prior.inputs.boundaries === contentHash(archiveSource.boundaries);
      if (hash !== contentHash(contents) || prior.inventoryHash !== catalog.inventoryHash || prior.inputs.context !== contentHash(context) ||
        !archiveMatches || prior.inputs.research !== contentHash(research) ||
        prior.inputs.reportedQueue && prior.inputs.reportedQueue !== contentHash(reportedQueue) ||
        prior.inputs.details !== contentHash(details)) throw new Error('An edition input no longer matches the build manifest.');
      return prior;
    }
    const { buildDossier } = await loadResearch();
    const batchHashes = [], summaries = [];
    const histories=await stage(join(directory,'event-index.json'),()=>indexEventHistory({root,archiveKey:archiveSource.receiptArchive,catalog,details,cutoff,signal}));
    const options = { ...research, wrapperEvidence: research.wrapperEvidence??null,
      histories, cutoff, boundaries: new Map(boundaries.map(boundary => [boundary.chainId, boundary])),
      reserves:async item=>{
        if(!archivePattern.test(archiveSource.receiptArchive??'')||item.type!=='Initialize')return undefined;
        const head=boundaries.find(b=>b.chainId===item.chainId&&b.status==='finalized');
        const saved={};
        for(const block of [item.blockNumber,head?.number]){
          const file=reserveLocation(join(root,'archives',archiveSource.receiptArchive),item,block);
          if(file){const value=await readJson(file);if(value)saved[block]=value;}
        }
        return Object.keys(saved).length?{head:head?.number,saved}:undefined;
      },
      receiptHash: async item => {
        const value = await readReceipt(archiveSource.receiptArchive, item);
        return value ? contentHash(value) : null;
      },
      loadReview: loadReview ? dossier => loadReview(join(directory, 'reviews'), dossier) : null };
    const citations=createCitationAudit(), runtimeObservations=new Map();
    for await (const items of buildParts(catalog, details, buildDossier, options)) {
      signal?.throwIfAborted();
      for(const {detail:{dossier}} of items){
        citations.check(dossier);
        runtimeObservations.set(dossier.id,dossier.state?.runtime);
      }
      await writeArtifact(join(directory, `part-${batchHashes.length}.json`), items);
      batchHashes.push(contentHash(items));
      summaries.push(...items.map(item => item.summary));
    }
    const relations=buildNeighborhoods(summaries);
    await writeArtifact(join(directory,'relationships.json'),relations);
    await writeArtifact(join(directory,'search-index.json'),summaries);
    const { counts, totals, categories } = summarizeCatalog(catalog, summaries);
    const gaps = [...(research.researchGaps??[]).map(message=>({type:'verified-source',message})),...context.errors.map(message => ({ type: 'source-context', message })),
      ...boundaries.filter(boundary => boundary.status !== 'finalized').map(boundary => ({ type: 'chain-boundary', chainId: boundary.chainId, message: boundary.reason })),
      ...details.errors.map(error => ({ type: 'local-profile', ...error }))];
    if (!boundaries.length) gaps.push({ type: 'chain-boundary', message: 'No finalized block boundaries were retained for this edition.' });
    if (archiveSource.archiveStatus !== 'complete') gaps.push({ type: 'raw-archive',
      message: archiveSource.archiveError ?? 'Raw range and receipt recovery was incomplete when this edition was frozen.' });
    const missing = summaries.filter(summary => summary.classificationStatus !== 'reviewed');
    const report=citations.result();
    await writeArtifact(join(directory,'citation-audit.json'),report);
    const publication = { eligible: summaries.length > 0 && !missing.length&&!report.failed, required: summaries.length, ready: counts.reviewed,
      citations:{digest:contentHash(report),failed:report.failed,claims:report.claims,claimLinks:report.claimLinks,receiptLogLinks:report.receiptLogLinks},
      missing: missing.length, examples: missing.slice(0, 12).map(summary => summary.id) };
    const runtime = await freezeRuntimeLedger(root,directory,runtimeObservations,signal);
    const manifest = { schema: 1, cutoff, scope: catalog.scope, capturedAt: catalog.capturedAt,
      asOf: catalog.asOf, range: catalog.range, counts, totals, categories, inventoryHash: catalog.inventoryHash,
      batchHashes, batches: batchHashes.length, gaps, publication, runtimeOriginals: runtime.ledger.coverage,
      ...(reportedQueue ? { reportedQueue: reportedQueue.summary } : {}),
      inputs: { details: contentHash(details), context: contentHash(context),
        archive: contentHash(archiveSource), research: contentHash(research),relationships:contentHash(relations),search:contentHash(summaries),
        ...(reportedQueue ? { reportedQueue: contentHash(reportedQueue) } : {}),
        runtimeOriginals: runtime.digest } };
    manifest.hash = contentHash(manifest);
    await writeArtifact(join(directory, 'manifest.json'), manifest);
    return manifest;
  }

  async function part(directory, manifest, sequence) {
    const items = await readJson(join(directory, `part-${sequence}.json`));
    if (!items || contentHash(items) !== manifest.batchHashes[sequence]) throw new Error(`Edition batch ${sequence} failed its digest check.`);
    return items;
  }

  async function prepareEvidence(directory, manifest) {
    return stage(join(directory, 'evidence-index.json'), async () => {
      const buckets = new Map();
      const known = new Map();
      for (let index = 0; index < manifest.batches; index++) {
        signal?.throwIfAborted();
        for (const { evidence } of await part(directory, manifest, index)) for (const item of evidence) {
          if (!registerEvidence(known,item)) continue;
          const bucket = evidenceBucket(item.id);
          if (!buckets.has(bucket)) buckets.set(bucket, []);
          buckets.get(bucket).push(item);
        }
      }
      const hashes = [];
      async function store(bucket, records) {
        const value = { bucket, records };
        await writeArtifact(join(directory, `evidence-${hashes.length}.json`), value);
        hashes.push(contentHash(value));
      }
      for (const [bucket, entries] of [...buckets].sort((a, b) => a[0].localeCompare(b[0]))) {
        let records = [], bytes = 0;
        for (const item of entries) {
          const length = Buffer.byteLength(JSON.stringify(item));
          if (records.length && bytes + length > 600_000) {
            await store(bucket, records);
            records = [];
            bytes = 0;
          }
          records.push(item);
          bytes += length;
        }
        if (records.length) await store(bucket, records);
      }
      return { hashes, source: manifest.hash, records: known.size };
    });
  }

  async function run(row, useBaseline) {
    const { id } = row;
    const directory = join(editions, id);
    if(row.reviewsOnly&&!await readJson(join(directory,'manifest.json')))await freezeReviewRevision({root,seed:row.seed,directory,cutoff:row.cutoff,signal,
      loadReportedQueue: digest => getMemo(row.seed, 'reportedQueue', digest)});
    const legacy = row.cutoff.length === 10 || row.reviewsOnly ? await readJson(join(directory, 'manifest.json')) : null;
    const inputs = legacy ? { catalog: await readJson(join(directory, 'catalog.json')), details: await readJson(join(directory, 'detail-source.json')),
      context: await readJson(join(directory, 'context.json')), research: await readJson(join(directory, 'research-input.json')), cutoff: row.cutoff,
      reportedQueue: legacy.inputs.reportedQueue ? await getMemo(id, 'reportedQueue', legacy.inputs.reportedQueue) : null,
      archiveSource: await readJson(join(directory,'archive.json'))??{ boundaries: await readJson(join(directory, 'boundaries.json')) ?? [], archiveStatus: 'pending' } } :
      await freezeInputs(row, directory, useBaseline);
    const manifest = await prepareParts(directory, inputs);
    const context = { ...inputs.context, archive: inputs.archiveSource, boundaries: inputs.archiveSource.boundaries };
    await mutate('freeze', { id, manifest, context });
    const evidence = await prepareEvidence(directory, manifest);
    if (evidence.source !== manifest.hash) throw new Error('The evidence index was produced from a different edition manifest.');
    if(blobStore){
      const files=collectBlobFiles(root,inputs.research);
      for(const [sequence,digest] of evidence.hashes.entries()){
        files.set(digest,{path:join(directory,'evidence-'+sequence+'.json'),json:true});
      }
      for(const [name,digest] of [['search-index',manifest.inputs?.search],['relationships',manifest.inputs?.relationships],
        [reportedQueueName,manifest.inputs?.reportedQueue]]){
        if(digest)files.set(digest,{path:join(directory,name+'.json'),json:true});
      }
      const reportHash=inputs.archiveSource?.coverage?.proof;
      if(digestPattern.test(reportHash??'')&&archivePattern.test(inputs.archiveSource.receiptArchive)){
        const archiveDirectory=join(root,'archives',inputs.archiveSource.receiptArchive);
        const reportPath=join(archiveDirectory,'reports',reportHash+'.json');
        files.set(reportHash,{path:reportPath,json:true});
        const report=await readJson(reportPath);
        if(report&&contentHash(report)!==reportHash)throw Error('The frozen archive report changed');
        for(const original of report?.originals??[]){
          if(!digestPattern.test(original.sha))throw Error('Invalid archive original checksum');
          files.set(original.sha,{path:archiveOriginalFile(archiveDirectory,original),json:true});
        }
      }
      if(manifest.inputs?.runtimeOriginals){
        const ledger=await getMemo(id,'runtimeOriginals',manifest.inputs.runtimeOriginals);
        files.set(manifest.inputs.runtimeOriginals,{bytes:Buffer.from(JSON.stringify(ledger))});
        for(const sha of Object.keys(ledger.originals)){
          if(!digestPattern.test(sha))throw Error('Invalid retained runtime digest.');
          files.set(sha,{path:runtimeBlobPath(root,sha)});
        }
      }
      for(let index=0;index<manifest.batches;index++){
        await addPacketFiles(files,root,inputs.archiveSource.receiptArchive,await part(directory,manifest,index));
        files.set(manifest.batchHashes[index],{path:join(directory,'part-'+index+'.json'),json:true});
      }
      await blobStore.save(files,signal,(files,totalFiles)=>mutate('fileProgress',{id,files,totalFiles}));
    }
    const progress = (await query('get', { id })).progress.batches;
    for (let sequence = progress; sequence < manifest.batches; sequence++) {
      signal?.throwIfAborted();
      const items = (await part(directory, manifest, sequence)).map(({ summary, detail }) => blobStore?{summary}:{summary,detail});
      const hash = manifest.batchHashes[sequence];
      await mutate('append', { id, sequence, hash, items,...(blobStore?{storedPart:true}:{}) });
    }
    const offset = await mutate('prepareEvidence', { id, hashes: evidence.hashes });
    for (let sequence = offset; sequence < evidence.hashes.length; sequence++) {
      signal?.throwIfAborted();
      const value = await readJson(join(directory, `evidence-${sequence}.json`));
      const hash = evidence.hashes[sequence];
      if (!value || contentHash(value) !== hash) throw new Error(`Edition evidence batch ${sequence} failed its digest check.`);
      const indexed=blobStore?{bucket:value.bucket,ids:value.records.map(entry=>entry.id),records:[]}:value;
      await mutate('appendEvidence', { id, sequence, hash, ...indexed });
    }
    await mutate('complete', { id, completedAt: now() });
  }

  function launch(row, useBaseline) {
    const done = (buildInWorker?buildInWorker(row,useBaseline):run(row, useBaseline)).catch(async error => {
      if (signal?.aborted) return;
      const message = String(error.message).slice(0, 500);
      console.error(`Atlas edition ${row.id} stopped: ${message}`);
      await mutate('fail', { id: row.id, message }).catch(failure => console.error('Atlas could not save its failed state', failure.message));
    }).finally(() => { job = null; menu=undefined; });
    menu=undefined;
    job = { id: row.id, done };
  }

  async function applyCommand({ action, snapshot, cutoff } = {}) {
    if (!['build', 'review','resume', 'publish'].includes(action)) throw problem('Choose build, apply reviews, resume, or publish.');
    if (action !== 'build' && !editionId.test(snapshot ?? '')) throw problem('Choose an edition.');
    if (action === 'publish') {
      const row = await query('get', { id: snapshot });
      if (!row || !['draft', 'published'].includes(row.status)) throw problem('Build and review a complete draft before publishing.', 409);
      if (!row.manifest?.publication?.eligible) throw problem('Every included deployment must have matching independent engineering, economics and reviewer assessments before publication.', 409);
      const indexHash=await preparePublishedReader(root,row);
      await mutate('publish', { id: snapshot, publishedAt: now() });
      menu=undefined;
      const published=await query('get', { id: snapshot });
      await rememberPublication(root,published,indexHash);
      publishedPackets=undefined;
      return { edition: summarize(published) };
    }
    const inventory = await query('inventory');
    if (job || action !== 'resume' && inventory.editions.some(row => row.status === 'building')) throw problem('An Atlas edition is already building.', 409);
    let row;
    if (action === 'resume') {
      row = inventory.editions.find(item => item.id === snapshot) ?? await query('get', { id: snapshot });
      if (!row || !['failed', 'building'].includes(row.status)) throw problem('Choose a failed or interrupted edition.', 409);
      if (inventory.editions.some(item => item.id !== row.id && item.status === 'building')) throw problem('An Atlas edition is already building.', 409);
    } else {
      const seed = snapshot ? await query('get', { id: snapshot }) : null;
      if (snapshot && (!seed || !['draft', 'published'].includes(seed.status))) throw problem('Choose a complete edition as the revision source.', 409);
      const seedCutoff = seed?.cutoff.length === 10 ? seed.manifest?.capturedAt : seed?.cutoff;
      if (seed && cutoff && checkedDate(cutoff) !== seedCutoff) throw problem('Keep the original cutoff when revising an edition.');
      const baseline = inventory.editions.length ? null : await readJson(join(root, 'baseline-catalog.json'));
      const captured = cutoff === baseline?.cutoff || !cutoff ? baseline?.capturedAt : null;
      const date = checkedDate(seedCutoff || captured || cutoff || now());
      row = { id: date.slice(0, 10) + '-' + randomUUID().slice(0, 8), cutoff: date, createdAt: now(), seed: seed?.id, reviewsOnly:action==='review' };
    }
    try { await mutate('begin', { id: row.id, cutoff: row.cutoff, createdAt: row.createdAt, ...(row.seed ? { seed: row.seed } : {}),...(row.reviewsOnly?{reviewsOnly:true}:{}) }); }
    catch (error) {
      if (/already building/.test(error.message)) throw problem('An Atlas edition is already building.', 409);
      throw error;
    }
    const begun = await query('get', { id: row.id });
    const baseline = inventory.editions.every(item => item.id === row.id) ? await readJson(join(root, 'baseline-catalog.json')) : null;
    if (!job) launch(begun, baseline?.capturedAt === begun.cutoff);
    return { edition: summarize(begun) };
  }

  let publishing=Promise.resolve();
  function command(request){
    if(request?.action!=='publish')return applyCommand(request);
    // Commit the native pointer and its cold-start copy in the same order even
    // if two local Operations tabs choose different publications at once.
    const operation=publishing.then(()=>applyCommand(request));
    publishing=operation.catch(()=>{});
    return operation;
  }

  async function getMemo(id, kind, expected) {
    if (!memo.has(id)) {
      memo.set(id, {});
      if (memo.size > 4) memo.delete(memo.keys().next().value);
    }
    const entry = memo.get(id);
    if (!entry[kind]) {
      async function indexFile(name){
        const index=await readJson(join(editions,id,name+'.json')).catch(error=>{if(blobStore&&error instanceof SyntaxError)return null;throw error;});
        if(index&&contentHash(index)===expected)return index;
        const bytes=await blobStore?.bytes(expected);
        if(bytes){
          const backup=JSON.parse(bytes);
          if(contentHash(backup)===expected)return backup;
        }
        throw problem('Edition '+name+' failed its checksum.',409);
      }
      const promise = kind === 'context' ? query('context', { id }) : kind==='relationships'?indexFile('relationships'):
        kind==='runtimeOriginals'?indexFile(runtimeLedgerName.slice(0,-5)):
        kind==='reportedQueue'?indexFile(reportedQueueName):(async () => {
        if(expected&&kind==='rows'){
          return indexFile('search-index');
        }
        const rows = [];
        let after = -1;
        do {
          const result = await query('directory', { id, after });
          if (!result) throw problem('Atlas edition is unavailable.', 503);
          rows.push(...result.rows.map(row => row.deployment?.chainId ? row : { ...row, deployment: {
            ...row, ...row.deployment, deployment: undefined,
          } }));
          after = result.next;
        } while (after !== null);
        return rows;
      })();
      entry[kind] = promise;
      void promise.catch(() => { if (entry[kind] === promise) delete entry[kind]; });
    }
    return entry[kind];
  }

  async function runtimeFor(id, manifest, item, dossier) {
    const expected=manifest.inputs?.runtimeOriginals;
    const ledger=expected?await getMemo(id,'runtimeOriginals',expected):null;
    return runtimeOriginalFor(ledger,item,dossier?.state?.runtime);
  }

  async function readReportedDirectory(params, chain, base, manifest) {
    const id = base.edition.id;
    const digest = manifest.inputs?.reportedQueue;
    if (!digest) {
      const context = await getMemo(id, 'context');
      return { ...base, hooks: [], total: null, nextCursor: null, external: context?.coverage?.external ?? context?.overview?.external ?? null,
        unavailable: 'This edition retained the registry summary. Editions with a saved queue include individual reports.' };
    }
    const queue = await getMemo(id, 'reportedQueue', digest);
    const registry = { ...queue.summary, digest, cutoff: queue.cutoff, startedAt: queue.startedAt,
      finishedAt: queue.finishedAt, sourceContextAt: queue.sourceContextAt };
    if (params.has('address')) {
      const identity = hookFrom(params, chain);
      const match = queue.rows.find(({ report }) => `${report.chainId}:${report.address.toLowerCase()}` === identity);
      if (!match) throw problem('This edition has no registry report for the selected deployment.', 404);
      return { ...base, registry, external: queue.source, registryReport: reportedHook(match) };
    }
    const result = page(filterReportedQueue(queue, chain, params.get('q')), params, id);
    const chains = [...Map.groupBy(queue.rows, ({ report }) => report.chainId)].map(([chainId, entries]) =>
      ({ chainId, name: entries[0].report.chain, count: entries.length }));
    return { ...base, registry, external: queue.source, hooks: result.rows.map(reportedHook), chains,
      total: result.total, nextCursor: result.next };
  }

  async function read(params) {
    const view = params.get('view') || 'overview';
    const snapshot = params.get('snapshot');
    if (snapshot && !editionId.test(snapshot)) throw problem('Atlas edition not found.', 404);
    const needsInventory = view === 'editions' || view === 'overview' || !snapshot;
    const { editions, published } = view === 'operations' ? await query('inventory',{compact:true}) :
      needsInventory ? await editionMenu() : { editions:[], published:null };
    const overviewMeta = { published: summarize(published), editions: editions.map(summarize) };
    if (view === 'operations') return { ...overviewMeta, latest: summarize(editions[0]), nextRunAt: null, running: job?.id ?? null };
    if (view === 'editions') return overviewMeta;
    const selected = snapshot || published?.id;
    const row = selected ? await readerEdition(selected) : null;
    if (snapshot && !row) throw problem('Atlas edition not found.', 404);
    if (!row) {
      if (view === 'overview') return { ...overviewMeta, edition: null, totals: null, chains: [], highlights: [] };
      throw problem('Choose a completed Atlas edition.', 404);
    }
    if (!['draft', 'published'].includes(row.status)) throw problem('This Atlas edition has no complete draft yet.', 409);
    const edition = summarize(row), id = edition.id, chain = chainFrom(params), { manifest } = row;
    async function checkedPacket(edition,file,sha){
      if(!editionId.test(edition)||!digestPattern.test(sha??''))throw problem('Invalid edition packet coordinates.',409);
      let stored=await readJson(join(root,'editions',edition,file)).catch(error=>{if(error instanceof SyntaxError)return null;throw error;});
      if(!stored||contentHash(stored)!==sha){
        const bytes=await blobStore?.bytes(sha);
        stored=bytes?JSON.parse(bytes):null;
        if(!stored||contentHash(stored)!==sha)throw problem('The original packet failed its edition checksum.',409);
      }
      return stored;
    }
    async function readItem(args){
      if(usePublishedPackets && row.status==='published' && args.kind!=='hook'){
        try{
          publishedPackets??=publishedReadClient(root);
          const local=await publishedPackets;
          const confirmed=await local?.query(makeFunctionReference('atlas:get'),{id});
          if(confirmed?.manifest?.hash===manifest.hash){
            const item=await local.query(makeFunctionReference('atlas:item'),{id,...args});
            if(item)return item;
          }
        }catch{
          // A missing or damaged working file is recovered from native storage.
        }
      }
      return query('item',{id,...args});
    }
    async function detailRecord(item,kind='detail'){
      const record=await readItem({kind,item});
      const sequence=record?.detail?.atlasPart;
      if(!Number.isSafeInteger(sequence))return record;
      const sha=manifest.batchHashes?.[sequence];
      if(!digestPattern.test(sha??''))throw problem('Dossier packet is outside the edition manifest.',409);
      const items=await checkedPacket(id,'part-'+sequence+'.json',sha);
      const original=items.find(entry=>entry.summary.id===item&&entry.detail.dossier.id===item);
      if(!original)throw problem('The dossier is absent from its indexed packet.',409);
      return {...record,detail:original.detail};
    }
    const base = { edition, range: manifest.range, asOf: manifest.asOf, period: periodStatus(params, manifest.range) };
    if(view==='archive-gaps'||view==='archive-originals'){
      const {archive,coverage,boundaries}=await getMemo(id,'context');
      const proof=archive?.coverage?.proof;
      const unscanned=censusGaps(coverage?.managers??[],boundaries??archive?.boundaries??[]);
      let full;
      if(archivePattern.test(archive?.receiptArchive??'')&&/^[a-f0-9]{64}$/.test(proof??'')){
        full=await readJson(join(root,'archives',archive.receiptArchive,'reports',proof+'.json'))
          .catch(error=>{if(blobStore&&error instanceof SyntaxError)return null;throw error;});
        if((!full||contentHash(full)!==proof)&&blobStore){
          const bytes=await blobStore.bytes(proof);
          if(bytes)full=JSON.parse(bytes);
        }
        if(!full||contentHash(full)!==proof)throw problem('Archived coverage report failed its checksum.',409);
      }
      if(view==='archive-originals'){
        const originals=full?.originals??[];
        const sha=params.get('sha');
        if(sha){
          const original=originals.find(o=>o.sha===sha);
          if(!original)throw problem('This original was not recorded in the edition.',404);
          const file=archiveOriginalFile(join(root,'archives',archive.receiptArchive),original);
          let packet=await readJson(file).catch(()=>null);
          if(!packet||contentHash(packet)!==sha){
            const bytes=await blobStore?.bytes(sha);
            packet=bytes?JSON.parse(bytes):null;
          }
          if(!packet||contentHash(packet)!==sha)throw problem('Archive original failed its checksum.',409);
          return {...base,original,packet};
        }
        const kind=params.get('kind'),term=(params.get('q')??'').trim().toLowerCase();
        const scoped=originals.filter(row=>!kind||row.kind===kind);
        const chains=[...new Set(scoped.map(row=>Number(row.key.split('/')[0])))].sort((a,b)=>a-b);
        const result=page(scoped.filter(row=>(!chain||Number(row.key.split('/')[0])===chain)&&
          (!term||row.key.includes(term)||row.sha.includes(term))),params,id);
        return {...base,originals:result.rows,total:result.total,nextCursor:result.next,chains,q:term,chain};
      }
      const gaps=[...unscanned,...(full?.rangeGaps??[]).map(g=>({...g,kind:'range recovery',chainId:Number(g.range.split('/')[0])})),
        ...(full?.receiptGaps??[]).map(g=>({...g,kind:'receipt recovery',chainId:Number(g.key.split('/')[0])}))];
      const result=page(gaps.filter(g=>!chain||g.chainId===chain),params,id);
      return {...base,gaps:result.rows,total:result.total,nextCursor:result.next,unscanned:unscanned.length,
        recovery:full?{recovered:full.recovered,knownEmpty:full.knownEmpty,events:full.events,receipts:full.receipts,originals:full.originals?.length,
          receiptScope:full.receiptScope}:null,
        note:full?null:'A completed archive recovery report was unavailable in this edition.'};
    }
    if (view === 'evidence') {
      const item = params.get('id');
      if (!item || item.length > 320) throw problem('Atlas evidence was not found.', 404);
      const bucket=evidenceBucket(item);
      let evidence = await readItem({kind:'evidence',item,bucket});
      if(evidence?.atlasEvidencePacket){
        const {edition,sequence,hash}=evidence.atlasEvidencePacket;
        if(!Number.isSafeInteger(sequence)||sequence<0)throw problem('Invalid evidence packet position.',409);
        const packet=await checkedPacket(edition,'evidence-'+sequence+'.json',hash);
        evidence=packet.bucket===bucket&&packet.records.find(record=>record.id===item);
        if(!evidence)throw problem('The expected record is absent from its sealed evidence packet.',409);
      }
      if (!evidence) throw problem('Atlas evidence was not found in this edition.', 404);
      let raw;
      if (params.get('raw') === '1') {
        raw = { status: 'unavailable', reason: 'This edition did not retain a verified full receipt for this record.' };
        if (evidence.receiptHash) {
          const context = await getMemo(id, 'context');
          let held = await readReceipt(context?.archive?.receiptArchive, evidence).catch(() => null);
          if((!held||contentHash(held)!==evidence.receiptHash)&&blobStore){
            const bytes=await blobStore.bytes(evidence.receiptHash);
            if(bytes)held=JSON.parse(bytes);
          }
          if (held && contentHash(held) === evidence.receiptHash) raw = { status: 'verified', source: held.source,
            blockNumber: held.header.number, blockHash: held.header.hash, txHash: held.receipt.transactionHash,
            logs: held.receipt.logs.map(log => ({ address: log.address, logIndex: Number(log.logIndex), data: log.data, topics: log.topics })) };
          else raw.reason = 'The frozen receipt artifact is missing or failed its checksum.';
        }
      }
      const requested=params.get('block'),block=requested===null?evidence.reserves?.head:Number(requested);
      const reserves=params.get('reserves')==='1'?(evidence.reserves?.saved?.[block]??{state:'unavailable',
        reason:'This edition did not retain a verified reserve snapshot at the requested block.'}):null;
      return { ...base, evidence, ...(evidence.amountRaw != null ? { fact: evidence } : {}), ...(raw ? { raw } : {}), ...(reserves ? { reserves } : {}) };
    }
    if (view === 'comparison' || view==='history') {
      const item=hookFrom(params,chain);
      const record=await detailRecord(item);
      if(!record)throw problem('This deployment is outside the edition.',404);
      const history=record.detail?.history;
      if(view==='history'){
        const collection=params.get('collection');
        if(collection==='elysium-claims'){
          const claims=record.detail?.elysiumClaimArchive?.history;
          if(!claims)throw problem('No Elysium claim archive is available for this deployment.',404);
          const selected=await readHistoryPage(root,claims,Number(params.get('page')??0),params.get('day'),blobStore);
          const event=params.get('log');
          const original=event?await inspectHistoryReceipt(root,(await getMemo(id,'context')).archive?.receiptArchive,selected.events,event,blobStore):null;
          return {...base,...selected,original,collection};
        }
        if(collection){
          const selected=await readCreatorHistory(root,record.detail?.creatorFeeArchive,collection,Number(params.get('page')??0),
            params.get('day'),params.get('log'),blobStore);
          return {...base,...selected,collection};
        }
        const records=await readHistoryPage(root,history,Number(params.get('page')??0),params.get('day'),blobStore);
        const selected=params.get('log');
        const original=selected?await inspectHistoryReceipt(root,(await getMemo(id,'context')).archive?.receiptArchive,records.events,selected,blobStore):null;
        return {...base,...records,days:history?.days??{},original};
      }
      return {...base,comparison:history?.comparison??{status:'unavailable',matched:0,
        reason:'No recovered swap cohort was captured for this deployment in this edition.'}};
    }
    if (view === 'coverage') {
      const context = await getMemo(id, 'context');
      const source = context?.coverage ?? {};
      return { ...source, ...base, chains: (source.chains ?? []).filter(item => !chain || item.chainId === chain),
        managers: (source.managers ?? []).filter(item => !chain || item.chainId === chain),
        boundaries: (context?.boundaries ?? []).filter(item => !chain || item.chainId === chain),
        archiveCoverage:context?.archive?.coverage??null,
        gaps: manifest.gaps.filter(item => !chain || !item.chainId || item.chainId === chain), archive: context?.archive ?? null,
        sourceCapture: { startedAt: context?.startedAt, finishedAt: context?.finishedAt }, external: source.external ?? null };
    }
    if (view === 'runtime') {
      const item=hookFrom(params,chain),sha=params.get('sha');
      if(!digestPattern.test(sha??''))throw problem('Choose the runtime SHA-256 from this deployment.');
      const record=await detailRecord(item);
      if(!record)throw problem('This deployment is outside the frozen edition.',404);
      const original=await runtimeFor(id,manifest,item,record.detail?.dossier);
      if(original.status!=='available')throw problem(original.reason??'Exact runtime bytes were unavailable in this edition.',404);
      if(original.sha!==sha)throw problem('This digest does not belong to the deployment’s runtime observation.',404);
      let bytes=await readOptional(runtimeBlobPath(root,sha));
      if(!matchesRuntime(bytes,original)&&blobStore)bytes=await blobStore.bytes(sha);
      if(!matchesRuntime(bytes,original))throw problem('The local runtime bytes are missing or failed their checksum.',409);
      return {edition,deployment:item,...original,hex:'0x'+bytes.toString('hex')};
    }
    if (view === 'hook') {
      const item = hookFrom(params, chain);
      const record = await detailRecord(item,manifest.inputs?.relationships?'detail':'hook');
      if (!record) throw problem('This hook was outside the frozen local catalog.', 404);
      const { detail, peers } = record;
      let neighbors=peers;
      if(manifest.inputs.relationships){
        const {nodes,groups}=await getMemo(id,'relationships',manifest.inputs.relationships);
        const keys=nodes[item]?.keys??[];
        const ids=new Set([item,...keys.flatMap(k=>(groups[k]??[]).slice(0,41))]);
        neighbors=[...ids].map(k=>nodes[k]).filter(Boolean);
      }
      const pools = page(detail.pools, params, id);
      const facts = page(detail.facts, params, id, 'factCursor');
      const runtimeOriginal=await runtimeFor(id,manifest,item,detail.dossier);
      return { ...detail, ...base, runtimeOriginal, pools: pools.rows, nextCursor: pools.next, facts: facts.rows, factNextCursor: facts.next,
        relationships: familyRelationships(neighbors, item) };
    }
    if (['directory', 'category'].includes(view) && params.get('scope') === 'reported') {
      return readReportedDirectory(params, chain, base, manifest);
    }
    const rows = await getMemo(id, 'rows',manifest.inputs?.search);
    if (view === 'relationships') {
      const focus = params.has('address') ? hookFrom(params, chain) : null;
      const matching = filterCatalog(rows, params, focus ? null : chain);
      const relationships = familyRelationships(matching, focus);
      const edges = page(relationships.edges, params, id);
      const shown = new Set(edges.rows.flatMap(edge => [edge.from, edge.to]));
      if (focus) shown.add(focus);
      return { ...base, ...relationships, nodes: relationships.nodes.filter(node => shown.has(node.id)), edges: edges.rows, nextCursor: edges.next, total: edges.total };
    }
    if (view === 'directory' || view === 'category') {
      if (!['all', 'attached', 'active'].includes(params.get('scope') || 'all')) throw problem('Unknown Atlas directory scope.');
      const result = page(filterCatalog(rows, params, chain), params, id);
      const category = manifest.categories.find(value => value.id === params.get('category'));
      const chains = [...Map.groupBy(rows, item => item.chainId).entries()].map(([chainId, hooks]) => ({ chainId, name: hooks[0].chainName, count: hooks.length }));
      return { ...base, hooks: result.rows, total: result.total, nextCursor: result.next, chains, categories: manifest.categories,
        ...(category ? { category } : {}) };
    }
    if (view === 'overview') {
      const context = await getMemo(id, 'context');
      const source = context?.overview ?? {};
      const inPeriod = timestamp => timestamp >= manifest.range.from && timestamp <= manifest.range.to;
      const networks = Map.groupBy(rows, item => item.chainId);
      const chains = [...networks.entries()].map(([network, hooks]) => ({ ...source.chains?.find(item => item.chainId === network),
        chainId: network, name: hooks[0].chainName, ...countObservatory(hooks, inPeriod) })).filter(item => !chain || item.chainId === chain);
      const selected = chain ? rows.filter(item => item.chainId === chain) : rows;
      return { ...source, ...base, ...overviewMeta, counts: manifest.counts, chains,
        totals: { ...(chain ? source.chains?.find(item => item.chainId === chain) : source.totals),
          ...(chain ? countObservatory(selected, inPeriod) : manifest.totals) },
        categories: manifest.categories, highlights: selected.filter(item => item.evidenceCount).slice(0, 8),
        series: chain ? [] : source.series ?? [], external: context?.coverage?.external ?? source.external ?? null,
        registry: manifest.reportedQueue ? { ...manifest.reportedQueue, digest: manifest.inputs.reportedQueue, cutoff: manifest.cutoff } : null,
        sourceCapture: { startedAt: context?.startedAt, finishedAt: context?.finishedAt }, gaps: manifest.gaps };
    }
    throw problem('Unknown Atlas view.');
  }

  return { read, command, materialize:run,close: () => Promise.allSettled([job?.done, ...archiving.values()]) };
}
