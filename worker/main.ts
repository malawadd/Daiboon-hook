import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { commandMarketLookup, createWorkerClient, serviceOrigin, type Claim } from './client.ts';

type Worker = ReturnType<typeof createWorkerClient>;
type Json = Record<string, unknown>;
type ExecutionRequest = <T>(path: string, body?: Json) => Promise<T>;
type Receipt = {
  transactionHash: string; blockHash: string; blockNumber: number; mined?: boolean;
  ephemeral?: boolean; canonical?: boolean;
  logs: { index: number; address: string; topics: string[]; data: string }[];
};
type Entry = { revision: number; receipts?: Receipt[] } & Json;
type Snapshot = {
  id: string; revision: number; status: string;
  request: { title: string; issuer: string };
  market: { networkIdentity?: string } | null;
} & Json;
type Commission = Snapshot & { history: Entry[] };
type IndexBatch = { snapshot: Snapshot; history: Entry[] };

class LegacyError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const commissionId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

function executionRequest(input: string, allowHttps: boolean, executionKey?: string): ExecutionRequest {
  const origin = serviceOrigin(input, allowHttps);
  if ((origin.startsWith('https:') || executionKey !== undefined) && !/^[!-~]{32,512}$/.test(executionKey ?? '')) {
    throw new Error('Configure a separate service token for the authenticated execution sidecar.');
  }
  return async <T>(path: string, body?: Json): Promise<T> => {
    const headers = new Headers(body ? { 'content-type': 'application/json' } : undefined);
    if (executionKey) headers.set('authorization', `Bearer ${executionKey}`);
    const response = await fetch(origin + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(body ? 530_000 : 40_000),
    });
    const result: unknown = await response.json();
    if (!response.ok) {
      const message = isObject(result) && typeof result.error === 'string' ? result.error : `V14 response ${response.status}.`;
      throw new LegacyError(response.status, message);
    }
    return result as T;
  };
}

async function reconcileReceipt(worker: Worker, legacy: ExecutionRequest, marketId: string, revision: number,
  hash: string, saved?: Receipt) {
  let verification: 'canonical' | 'mismatch' | 'unverified' = 'unverified';
  let receipt = saved;
  try {
    const verified = await legacy<{ receipt: Receipt; verification: { status: string; chain_id?: number } }>(
      `/api/activity-receipt?${new URLSearchParams({ id: marketId, hash, revision: String(revision) })}`);
    const proof = verified.verification;
    if (!saved && verified.receipt.transactionHash.toLowerCase() === hash) saved = verified.receipt;
    if (proof.status === 'canonical' && proof.chain_id === 31337 &&
        verified.receipt.transactionHash.toLowerCase() === hash && verified.receipt.blockHash === saved?.blockHash) {
      verification = 'canonical';
      receipt = verified.receipt;
    } else if (proof.status === 'canonical' || proof.status === 'mismatch' || proof.chain_id !== undefined && proof.chain_id !== 31337) {
      verification = 'mismatch';
    }
  } catch (error) {
    if (error instanceof LegacyError && error.status === 404) verification = 'mismatch';
  }
  receipt ??= saved;
  if (!saved || !receipt) return;
  await worker.recordReceipt({ marketId, revision, transactionHash: hash, blockHash: saved.blockHash.toLowerCase(),
    blockNumber: saved.blockNumber, verification, receipt, logs: verification === 'canonical'
      ? receipt.logs.map(({ index, ...log }) => ({ ...log, logIndex: index })) : [] });
}

function settledReceipts(entry: Entry) {
  return (entry.receipts ?? []).filter((item) => item.mined && !item.ephemeral && item.canonical !== false);
}

async function reconcileMarket(worker: Worker, legacy: ExecutionRequest, marketId: string, known?: Commission) {
  const cursor = await worker.cursor(marketId);
  const page = (after: number, through?: number) => legacy<IndexBatch>(`/api/commission-index?${new URLSearchParams({
    id: marketId, after: String(after), ...(through === undefined ? {} : { through: String(through) }),
  })}`);
  let batch: IndexBatch;
  if (known && known.revision >= cursor.revision) {
    const { history, ...snapshot } = known;
    batch = { snapshot, history: history.slice(cursor.indexedRevision) };
  } else {
    try {
      batch = await page(cursor.indexedRevision);
    } catch (error) {
      if (!(error instanceof LegacyError) || error.status !== 404) throw error;
      const { history, ...snapshot } = await legacy<Commission>(`/api/commission?id=${marketId}`);
      batch = { snapshot, history: history.slice(cursor.indexedRevision) };
    }
  }
  const { snapshot } = batch;
  if (snapshot.id !== marketId || !snapshot.request || !Number.isSafeInteger(snapshot.revision)) {
    throw new Error('Invalid commission checkpoint received from V14.');
  }
  if (cursor.revision > snapshot.revision) {
    throw new Error(`Commission ${marketId} has an older V14 checkpoint than the workspace. Restore matching backup data.`);
  }
  await worker.observe({ marketId, title: snapshot.request.title, issuer: snapshot.request.issuer, status: snapshot.status,
    revision: snapshot.revision, networkIdentity: snapshot.market?.networkIdentity, snapshot });
  let indexedRevision = cursor.indexedRevision;
  while (indexedRevision < snapshot.revision) {
    if (!Array.isArray(batch.history) || !batch.history.length || batch.snapshot.id !== marketId) {
      throw new Error('The V14 reconciliation history is incomplete.');
    }
    for (const item of batch.history) {
      if (item.revision !== indexedRevision + 1 || item.revision > snapshot.revision) {
        throw new Error('The V14 reconciliation history is out of order.');
      }
      const receipts = settledReceipts(item);
      for (const receipt of receipts) {
        await reconcileReceipt(worker, legacy, marketId, item.revision, receipt.transactionHash.toLowerCase(), receipt);
      }
      const { receipts: _receipts, ...entry } = item;
      await worker.commitRevision({ marketId, revision: item.revision, entry,
        expectedReceipts: receipts.map(({ transactionHash }) => transactionHash.toLowerCase()) });
      indexedRevision = item.revision;
    }
    if (indexedRevision < snapshot.revision) batch = await page(indexedRevision, snapshot.revision);
  }
  const recheck = [...cursor.recheck];
  if (cursor.anchor && Date.now() - cursor.anchor.observedAt > 60_000 &&
      !recheck.some(({ transactionHash }) => transactionHash === cursor.anchor?.transactionHash)) recheck.push(cursor.anchor);
  for (const { transactionHash, revision } of recheck) await reconcileReceipt(worker, legacy, marketId, revision, transactionHash);
}

export function reconcileSavedMarket(worker: Worker, legacyOrigin: string, marketId: string) {
  return reconcileMarket(worker, executionRequest(legacyOrigin, false), marketId);
}

async function scanMarket(worker: Worker, legacy: ExecutionRequest, marketId: string) {
  if (!await worker.scanLease(marketId, 'acquire')) return;
  const heartbeat = setInterval(() => worker.scanLease(marketId, 'heartbeat').catch(() => {}), 8_000);
  try {
    await reconcileMarket(worker, legacy, marketId);
  } finally {
    clearInterval(heartbeat);
    await worker.scanLease(marketId, 'release');
  }
}

async function scanWorkspace(worker: Worker, legacy: ExecutionRequest, signal: AbortSignal) {
  const summaries = await legacy<{ requests: { id: string; revision: number }[] }>('/api/commissions');
  for (const summary of summaries.requests) {
    if (signal.aborted) break;
    const cursor = await worker.cursor(summary.id);
    if (cursor.revision !== summary.revision || cursor.indexedRevision < summary.revision || cursor.recheck.length ||
        cursor.anchor && Date.now() - cursor.anchor.observedAt > 60_000) {
      try { await scanMarket(worker, legacy, summary.id); }
      catch (error) { console.error(`V14 reconciliation for ${summary.id}: ${error instanceof Error ? error.message : error}`); }
    }
    try { await indexHistory(worker,legacy,summary.id,summary.revision,signal); }
    catch(error) { if (!signal.aborted) console.error('Market history '+summary.id+': '+String(error)); }
  }
  if (!signal.aborted) await indexObservations(worker,legacy,signal);
}

async function indexObservations(worker: Worker, legacy: ExecutionRequest, signal: AbortSignal) {
  const endpoint = '/api/history-observations?';
  const versions = await legacy<Record<string, number>>(endpoint + 'collection=trader_quotes');
  for (const [collection, through] of Object.entries(versions)) {
    const after = await worker.historySourceCursor(collection);
    if (after >= through || !(await worker.historyLease(collection, false))) continue;
    try {
      let cursor: string | null = null;
      do {
        if (signal.aborted || !(await worker.historyLease(collection, false))) return;
        const query = new URLSearchParams({ collection, after: String(after), through: String(through) });
        if (cursor) query.set('cursor', cursor);
        const page: {
          batches: {
            marketId: string;
            label: string;
            status: string;
            latestRevision: number;
            streams: Record<string, Json[]>;
          }[];
          cursor: string | null;
        } = await legacy(endpoint + query);
        for (const { streams, ...header } of page.batches) {
          for (const [audience, events] of Object.entries(streams))
            for (let i = 0; i < events.length; i += 20)
              await worker.ingestHistory(audience, {
                ...header,
                indexedRevision: 0,
                events: events.slice(i, i + 20),
              });
        }
        cursor = page.cursor;
      } while (cursor);
      await worker.advanceHistorySource(collection, through);
    } finally {
      await worker.historyLease(collection, true);
    }
  }
}

type HistoryPage = {
  marketId: string;
  label: string;
  status: string;
  latestRevision: number;
  batches: {
    revision: number;
    streams: Record<string, Json[]>;
    checkpoints: Json[];
  }[];
};

async function indexHistory(
  worker: Worker,
  legacy: ExecutionRequest,
  marketId: string,
  latest: number,
  signal: AbortSignal,
) {
  let after = await worker.historyProgress(marketId);
  if (after >= latest || !(await worker.historyLease('market:' + marketId, false))) return;
  try {
    // Yield to other markets on a long backfill. An interrupted batch replays idempotently.
    const stop = Math.min(latest, after + 32);
    while (after < stop && !signal.aborted) {
      if (!(await worker.historyLease('market:' + marketId, false))) return;
      const page = await legacy<HistoryPage>(
        '/api/history-index?' + new URLSearchParams({ id: marketId, after: String(after) }),
      );
      if (page.marketId !== marketId || !page.batches.length) throw Error('Missing history index page.');
      for (const batch of page.batches) {
        if (batch.revision !== after + 1) throw Error('Missing history revision.');
        const header = {
          marketId,
          label: page.label,
          status: page.status,
          latestRevision: page.latestRevision,
          indexedRevision: batch.revision,
        };
        // Write scoped projections first. The issuer cursor marks a fully replayable batch.
        for (const [audience, events] of Object.entries(batch.streams)) {
          if (audience === 'desk') continue;
          for (let i = 0; i < events.length; i += 16)
            await worker.ingestHistory(audience, {
              ...header,
              events: events.slice(i, i + 16),
              source: 'Role-scoped journal',
            });
        }
        const events = batch.streams.desk || [];
        for (let i = 0; i < events.length; i += 16)
          await worker.ingestHistory('desk', {
            ...header,
            indexedRevision: after,
            events: events.slice(i, i + 16),
          });
        await worker.ingestHistory('desk', { ...header, events: [], checkpoints: batch.checkpoints });
        after = batch.revision;
      }
    }
  } finally {
    await worker.historyLease('market:' + marketId, true);
  }
}

function affectedMarket(claim: Claim, response: unknown) {
  if (claim.marketId) return claim.marketId;
  if (!isObject(response)) return undefined;
  if (claim.operation === 'commissions' && commissionId(response.id)) return response.id;
  if (claim.operation === 'issuer-template-instantiate' && commissionId(response.request_id)) return response.request_id;
  if (commissionId(response.commission_id)) return response.commission_id;
}

function invocation(claim: Claim) {
  if (!/^[a-z][a-z-]{1,50}$/.test(claim.operation)) throw new Error('Invalid operation on the durable queue.');
  if (claim.operation === 'trader-order') return claim.parameters;
  const body = { ...claim.parameters, token: claim.wireToken ?? `desk-${claim.id}` };
  if (claim.operation === 'commission-action') return { ...body, id: claim.marketId, revision: claim.expectedRevision };
  return body;
}

async function dispatch(legacy: ExecutionRequest, claim: Claim) {
  const parameters = invocation(claim);
  if (claim.operation === 'commissions' || claim.operation === 'commission-action') {
    try {
      const result = await legacy<Json>('/api/commission-index-command', { operation: claim.operation, parameters });
      if (!commissionId(result.id) || typeof result.commissionNamespace !== 'string' ||
          typeof result.revision !== 'number' || !Number.isSafeInteger(result.revision)) {
        throw Error('Invalid saved commissioning result received from V14.');
      }
      return { response: result, resultRevision: { namespace: result.commissionNamespace, revision: result.revision } };
    } catch (error) {
      if (!(error instanceof LegacyError) || error.status !== 404 || error.message !== 'Unknown endpoint') throw error;
    }
  }
  return { response: await legacy(`/api/${claim.operation}`, parameters) };
}

async function execute(worker: Worker, legacy: ExecutionRequest, claim: Claim) {
  const heartbeat = setInterval(() => worker.heartbeat(claim).catch(() => {}), 8_000);
  let dispatched = false;
  try {
    const lookup = commandMarketLookup(claim.operation, claim.parameters);
    if (lookup) {
      const target = await legacy<Json>(lookup.path);
      const marketId = target[lookup.field];
      if (!commissionId(marketId)) throw new Error('The saved command target did not identify its market.');
      if (claim.marketId && claim.marketId !== marketId) throw new LegacyError(409, 'The command belongs to another market.');
      if (!claim.marketId && !await worker.bindMarket(claim, marketId)) throw new Error('This market is reconciling another command.');
      claim = { ...claim, marketId };
    }
    await worker.step(claim, 'dispatching');
    const { response, resultRevision } = await dispatch(legacy, claim);
    dispatched = true;
    const id = affectedMarket(claim, response);
    if (id) {
      await worker.step(claim, 'indexing');
      // A replay of a committed command may return its original revision. Fetch the current state in that case.
      await reconcileMarket(worker, legacy, id, isObject(response) && Array.isArray(response.history) && response.id === id
        ? response as Commission : undefined);
      await worker.step(claim, 'reconciled');
    }
    await worker.settle(claim, 'succeeded', { ...(resultRevision ? { resultRevision } : { resultText: JSON.stringify(response) }), marketId: id });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const uncertain = dispatched || !(error instanceof LegacyError) || error.status >= 500 ||
      /uncertain|reconcil|outstanding command/i.test(message);
    await worker.settle(claim, uncertain ? 'uncertain' : 'failed', { detail: message,
      httpStatus: error instanceof LegacyError ? error.status : undefined });
  } finally {
    clearInterval(heartbeat);
  }
}

export async function runWorker({ url, key, legacy: executionUrl, signal, allowConvexHttps = false, allowExecutionHttps = false, executionKey }:
  { url: string; key: string; legacy: string; signal: AbortSignal; allowConvexHttps?: boolean; allowExecutionHttps?: boolean; executionKey?: string }) {
  if (executionKey === key) throw new Error('Convex and execution sidecar require separate credentials.');
  const worker = createWorkerClient({ url, key, worker: `desk-${randomUUID()}`, allowHttps: allowConvexHttps });
  const legacy = executionRequest(executionUrl, allowExecutionHttps, executionKey);
  let scanAfter = 0;
  let scanning: Promise<void> | undefined;
  let lastProblem = '';
  while (!signal.aborted) {
    try {
      const claim = await worker.claim();
      if (claim) {
        await execute(worker, legacy, claim);
      } else if (!scanning && Date.now() >= scanAfter) {
        scanning = scanWorkspace(worker, legacy, signal).catch((error) => {
          if (!signal.aborted) console.error(`V14 workspace reconciliation: ${error instanceof Error ? error.message : error}`);
        }).finally(() => {
          scanAfter = Date.now() + 5_000;
          scanning = undefined;
        });
      }
      lastProblem = '';
      if (!claim) await delay(400, undefined, { signal });
    } catch (error) {
      if (signal.aborted) break;
      const problem = error instanceof Error ? error.message : String(error);
      if (problem !== lastProblem) console.error(`Local worker: ${problem}`);
      lastProblem = problem;
      await delay(2_000, undefined, { signal }).catch(() => {});
    }
  }
  await scanning;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { DAIBOON_CONVEX_URL, DAIBOON_WORKER_KEY, DAIBOON_LEGACY_URL, DAIBOON_CONVEX_ALLOW_HTTPS,
    DAIBOON_EXECUTION_ALLOW_HTTPS, DAIBOON_EXECUTION_KEY } = process.env;
  if (!DAIBOON_CONVEX_URL || !DAIBOON_WORKER_KEY || !DAIBOON_LEGACY_URL) throw new Error('Start Daiboon desktop to configure the local worker.');
  const stop = new AbortController();
  process.on('SIGTERM', () => stop.abort());
  process.on('SIGINT', () => stop.abort());
  if (process.connected) process.on('message', (message) => {
    if (message === 'shutdown') stop.abort();
  });
  await runWorker({ url: DAIBOON_CONVEX_URL, key: DAIBOON_WORKER_KEY, legacy: DAIBOON_LEGACY_URL, signal: stop.signal,
    allowConvexHttps: DAIBOON_CONVEX_ALLOW_HTTPS === '1', allowExecutionHttps: DAIBOON_EXECUTION_ALLOW_HTTPS === '1',
    executionKey: DAIBOON_EXECUTION_KEY });
  if (process.connected) process.disconnect();
}
