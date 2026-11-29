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
type Commission = {
  id: string; revision: number; status: string;
  request: { title: string; issuer: string };
  market: { networkIdentity?: string } | null;
  history: Entry[];
} & Json;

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

async function reconcileReceipt(worker: Worker, legacy: ExecutionRequest, marketId: string, revision: number, saved: Receipt) {
  const hash = saved.transactionHash.toLowerCase();
  let verification: 'canonical' | 'mismatch' | 'unverified' = 'unverified';
  let receipt = saved;
  try {
    const verified = await legacy<{ receipt: Receipt; verification: { status: string; chain_id?: number } }>(
      `/api/activity-receipt?${new URLSearchParams({ id: marketId, hash })}`);
    const proof = verified.verification;
    if (proof.status === 'canonical' && proof.chain_id === 31337 &&
        verified.receipt.transactionHash.toLowerCase() === hash && verified.receipt.blockHash === saved.blockHash) {
      verification = 'canonical';
      receipt = verified.receipt;
    } else if (proof.status === 'canonical' || proof.status === 'mismatch' || proof.chain_id !== undefined && proof.chain_id !== 31337) {
      verification = 'mismatch';
    }
  } catch (error) {
    if (error instanceof LegacyError && error.status === 404) verification = 'mismatch';
  }
  await worker.recordReceipt({ marketId, revision, transactionHash: hash, blockHash: saved.blockHash.toLowerCase(),
    blockNumber: saved.blockNumber, verification, receipt, logs: verification === 'canonical'
      ? receipt.logs.map(({ index, ...log }) => ({ ...log, logIndex: index })) : [] });
}

function settledReceipts(entry: Entry) {
  return (entry.receipts ?? []).filter((item) => item.mined && !item.ephemeral && item.canonical !== false);
}

async function reconcileMarket(worker: Worker, legacy: ExecutionRequest, marketId: string, known?: Commission) {
  const commission = known ?? await legacy<Commission>(`/api/commission?id=${marketId}`);
  if (commission.id !== marketId || !Array.isArray(commission.history) || !commission.request) {
    throw new Error('Invalid commission checkpoint received from V14.');
  }
  const { history, ...snapshot } = commission;
  const cursor = await worker.cursor(marketId);
  if (cursor.revision > commission.revision) {
    throw new Error(`Commission ${marketId} has an older V14 checkpoint than the workspace. Restore matching backup data.`);
  }
  await worker.observe({ marketId, title: commission.request.title, issuer: commission.request.issuer, status: commission.status,
    revision: commission.revision, networkIdentity: commission.market?.networkIdentity, snapshot });
  for (const item of history.filter(({ revision }) => revision > cursor.indexedRevision).sort((a, b) => a.revision - b.revision)) {
    const receipts = settledReceipts(item);
    for (const receipt of receipts) await reconcileReceipt(worker, legacy, marketId, item.revision, receipt);
    const { receipts: _receipts, ...entry } = item;
    await worker.commitRevision({ marketId, revision: item.revision, entry,
      expectedReceipts: receipts.map(({ transactionHash }) => transactionHash.toLowerCase()) });
  }
  const recheck = [...cursor.recheck];
  if (cursor.anchor && Date.now() - cursor.anchor.observedAt > 60_000 &&
      !recheck.some(({ transactionHash }) => transactionHash === cursor.anchor?.transactionHash)) recheck.push(cursor.anchor);
  for (const { transactionHash, revision } of recheck) {
    const item = history.find((entry) => entry.revision === revision);
    const receipt = item && settledReceipts(item).find((entry) => entry.transactionHash.toLowerCase() === transactionHash);
    if (receipt) await reconcileReceipt(worker, legacy, marketId, revision, receipt);
  }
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

async function execute(worker: Worker, legacy: ExecutionRequest, claim: Claim) {
  const heartbeat = setInterval(() => worker.heartbeat(claim).catch(() => {}), 8_000);
  let response: unknown;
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
    response = await legacy(`/api/${claim.operation}`, invocation(claim));
    dispatched = true;
    const id = affectedMarket(claim, response);
    if (id) {
      await worker.step(claim, 'indexing');
      // A replay of a committed command may return its original revision. Fetch the current state in that case.
      const current = await worker.cursor(id);
      await reconcileMarket(worker, legacy, id, isObject(response) && Array.isArray(response.history) && response.id === id &&
        Number(response.revision) >= current.revision
        ? response as Commission : undefined);
      await worker.step(claim, 'reconciled');
    }
    await worker.settle(claim, 'succeeded', { resultText: JSON.stringify(response), marketId: id });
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
