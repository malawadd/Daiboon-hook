import { readFile } from 'node:fs/promises';
import { decodeEconomics, evidenceFile } from './index.mjs';
import { BASE } from './profiles.mjs';
import { archiveRpc, baseRpc, baseProviderPool, blockHex, eachBatch, enrichEvidence, fetchProof, scanStream, streams } from './refresh.mjs';

const daySeconds = 86_400;
const oldStateKey = 'economics/base-daily';
const dayKey = 'economics/base-day/';
const historyKey = 'economics/base-history';
const earliestDay = '2025-01-01';
const logPattern = /^0x[0-9a-f]{64}$/;
const terminal = new Set(['complete', 'sampled', 'incomplete']);
const timeBuckets = 6;
let evidence;
const running = new WeakMap();

function utcDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) throw new RangeError('Expected a UTC calendar date');
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new RangeError('Invalid UTC calendar date');
  return date.getTime() / 1000;
}

function offsetDay(value, offset) {
  return new Date((utcDay(value) + offset * daySeconds) * 1000).toISOString().slice(0, 10);
}

function parseBlock(raw, expected) {
  const n = Number(raw?.number);
  const timestamp = Number(raw?.timestamp);
  if (!logPattern.test(raw?.hash) || !Number.isSafeInteger(n) || !Number.isSafeInteger(timestamp) || (expected != null && n !== expected)) {
    throw new Error('Provider returned an invalid Base block');
  }
  return { n, timestamp, hash: raw.hash };
}

async function blockAt(rpc, n) {
  return parseBlock(await rpc('eth_getBlockByNumber', [n === 'finalized' ? n : blockHex(n), false]), n === 'finalized' ? null : n);
}

async function lowerBound(rpc, timestamp, first, last) {
  let low = first;
  let high = last;
  if (low.timestamp >= timestamp) return low;
  while (high.n - low.n > 1) {
    const width = high.n - low.n;
    const estimate = Math.floor(width * (timestamp - low.timestamp) / (high.timestamp - low.timestamp));
    const margin = Math.max(1, Math.floor(width / 8));
    const step = Math.max(margin, Math.min(width - margin, estimate));
    const mid = await blockAt(rpc, low.n + step);
    if (mid.timestamp < timestamp) low = mid;
    else high = mid;
  }
  return high;
}

async function resolveDay(rpc, head, day, { previous, later }) {
  const start = utcDay(day);
  if (head.timestamp < start + daySeconds) return null;
  let floor = await blockAt(rpc, previous?.toBlock != null ? Math.max(0, previous.toBlock - 1) : Math.max(0, head.n - 1_000_000));
  if (floor.timestamp >= start && floor.n > 0) floor = await blockAt(rpc, 0);
  const ceiling = later?.fromBlock != null ? await blockAt(rpc, later.fromBlock) : head;
  const [first, after] = await Promise.all([
    previous?.toBlock != null ? blockAt(rpc, previous.toBlock + 1) : lowerBound(rpc, start, floor, ceiling),
    later?.fromBlock != null ? ceiling : lowerBound(rpc, start + daySeconds, floor, ceiling),
  ]);
  if (first.timestamp < start || after.timestamp < start + daySeconds || first.n > after.n) throw new Error('Saved UTC day boundaries disagree with Base block times');
  return { day, status: 'scanning', fromBlock: first.n, toBlock: after.n - 1, nextBlock: first.n, checkpoint: null, streams: {}, gaps: [], pricedFacts: 0, unpricedFacts: 0 };
}

function evidenceMatches(receipt, hints) {
  return hints.every(log => receipt.logs.some(candidate => candidate.logIndex === log.logIndex
    && candidate.blockHash === log.blockHash && candidate.address.toLowerCase() === log.address.toLowerCase()
    && candidate.data === log.data && candidate.topics.join('') === log.topics.join('')));
}

const receiptCaps = {
  nightly: [6, 20, 20, 15],
  historical: [2, 8, 12, 8],
};

async function collectRange(rpc, head, fromBlock, toBlock, progress, signal) {
  const bucket = Math.min(timeBuckets - 1, Math.floor((fromBlock - progress.fromBlock) * timeBuckets / (progress.toBlock - progress.fromBlock + 1)));
  const scanMode = progress.lane === 'nightly' ? 'nightly' : 'historical';
  const scans = await Promise.all(streams.map(async (stream, index) => {
    const bucketReceiptLimit = receiptCaps[scanMode][index];
    const used = progress.streams[stream.name]?.receiptBuckets?.[bucket] ?? 0;
    const cap = Math.min(index === 0 ? 4 : 12, Math.max(0, bucketReceiptLimit - used));
    const scan = await scanStream(rpc, { ...stream, guardResultCap: true }, fromBlock, toBlock, cap);
    return { ...scan, coverage: { ...scan.coverage, bucket, bucketReceiptLimit } };
  }));
  signal.throwIfAborted();
  const matches = new Map();
  for (const scan of scans) for (const [hash, rows] of scan.matched) matches.set(hash, [...(matches.get(hash) ?? []), ...rows]);
  const failures = new Map();
  const proofs = (await eachBatch([...matches], async ([hash, hints]) => {
    try {
      const proof = await fetchProof(rpc, hash, head.n);
      if (proof.receipt.logs.length > 600) throw new Error('Receipt exceeds the normalized evidence limit');
      if (!evidenceMatches(proof.receipt, hints)) throw new Error('Receipt does not corroborate filtered logs');
      return proof;
    } catch (error) {
      failures.set(hash, String(error.message).slice(0, 160));
      return null;
    }
  })).filter(Boolean);
  const coverage = scans.map(scan => {
    const failed = scan.transactions.filter(hash => failures.has(hash));
    return { ...scan.coverage, failedReceipts: failed.length,
      ...(failed.length ? { status: 'incomplete', receiptError: failures.get(failed[0]) } : {}) };
  });
  return { version: 1, proofs, coverage, assets: [], prices: [] };
}

function mergeRange(progress, checkpoint, scans, rows) {
  const next = { ...progress, checkpoint, nextBlock: checkpoint.blockNumber + 1, streams: { ...progress.streams }, gaps: [...progress.gaps] };
  for (const scan of scans) {
    const previous = next.streams[scan.stream] ?? { matchingLogs: 0, matchingTransactions: 0, selectedTransactions: 0, failedReceipts: 0, scannedRanges: 0, sampledRanges: 0, gaps: 0 };
    next.streams[scan.stream] = {
      matchingLogs: previous.matchingLogs + scan.matchingLogs,
      matchingTransactions: previous.matchingTransactions + scan.matchingTransactions,
      selectedTransactions: previous.selectedTransactions + scan.selectedTransactions,
      failedReceipts: previous.failedReceipts + scan.failedReceipts,
      scannedRanges: previous.scannedRanges + scan.ranges.length,
      sampledRanges: previous.sampledRanges + Number(scan.selectedTransactions < scan.matchingTransactions),
      gaps: previous.gaps + Number(scan.status === 'incomplete'),
      bucketReceiptLimit: scan.bucketReceiptLimit,
      receiptBuckets: { ...previous.receiptBuckets, [scan.bucket]: (previous.receiptBuckets?.[scan.bucket] ?? 0) + scan.selectedTransactions },
    };
    if (scan.status === 'incomplete') {
      const message = String(scan.receiptError ?? scan.errors?.[0]?.message ?? 'The provider omitted evidence.').slice(0, 160);
      const last = next.gaps.findLast(gap => gap.stream === scan.stream);
      if (last?.toBlock + 1 === scan.fromBlock && last.message === message) {
        next.gaps[next.gaps.indexOf(last)] = { ...last, toBlock: scan.toBlock };
      } else next.gaps.push({ stream: scan.stream, fromBlock: scan.fromBlock, toBlock: scan.toBlock, message });
    }
  }
  next.pricedFacts += rows.filter(fact => fact.priceStatus === 'priced').length;
  next.unpricedFacts += rows.filter(fact => fact.priceStatus === 'unpriced').length;
  if (next.nextBlock > next.toBlock) next.status = next.gaps.length ? 'incomplete' : Object.values(next.streams).some(stream => stream.sampledRanges) ? 'sampled' : 'complete';
  return next;
}

function publicCoverage(progress) {
  if (!progress) return [];
  return streams.map(({ name }) => {
    const counts = progress.streams?.[name];
    return { chainId: BASE, mode: 'utc-day-scan', day: progress.day, stream: name, lane: progress.lane ?? 'nightly',
      fromBlock: progress.fromBlock ?? null, toBlock: progress.toBlock ?? null, scannedThroughBlock: progress.checkpoint?.blockNumber ?? null,
      status: progress.status === 'needs-reconciliation' || progress.status === 'waiting' || progress.status === 'scanning' ? progress.status
        : counts?.gaps ? 'incomplete' : counts?.sampledRanges ? 'sampled' : 'complete',
      ...counts, receiptBucketCount: timeBuckets, ...(progress.message ? { message: progress.message } : {}), sources: progress.sources ?? [],
      gaps: (progress.gaps ?? []).filter(gap => gap.stream === name),
    };
  }).concat({ chainId: BASE, mode: 'price-coverage', day: progress.day,
    pricedFacts: progress.pricedFacts ?? 0, unpricedFacts: progress.unpricedFacts ?? 0, scope: 'Base ETH, WETH and USDC with valid historical Chainlink rounds' });
}

async function readDay(store, day) {
  const saved = await store.getState(dayKey + day);
  if (saved?.progress) return saved.progress;
  const [archived, legacy] = await Promise.all([store.getState(`${oldStateKey}/${day}`), store.getState(oldStateKey)]);
  return archived ?? (legacy?.progress?.day === day ? legacy.progress : null);
}

async function runPass(store, { signal, targetDay: day, lane = 'nightly', rpcUrl, fallbackRpcUrls, fetchImpl = fetch, rangesPerPass = lane === 'nightly' ? 2 : 1 } = {}) {
  utcDay(day);
  if (!Number.isInteger(rangesPerPass) || rangesPerPass < 1 || rangesPerPass > 4) throw new RangeError('rangesPerPass must be between 1 and 4');
  const timeout = AbortSignal.timeout(30_000);
  const passSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  passSignal.throwIfAborted();
  evidence ??= readFile(evidenceFile, 'utf8').then(JSON.parse);
  const retained = await evidence;
  let progress = await readDay(store, day);
  const stableStatus = progress?.status === 'needs-reconciliation' ? progress.resumeStatus : progress?.status;
  if (terminal.has(progress?.status)) return { complete: true, targetDay: day, status: progress.status, addedFacts: 0 };
  const defaults = lane === 'nightly' ? [baseRpc, archiveRpc] : [archiveRpc, baseRpc];
  const providers = rpcUrl ? [rpcUrl, ...(fallbackRpcUrls ?? [])] : defaults;
  const { rpc, used } = baseProviderPool(providers, fetchImpl, passSignal);
  const commit = () => store.setState(dayKey + day, { progress, records: publicCoverage(progress) });
  let addedFacts = 0;
  try {
    const head = await blockAt(rpc, 'finalized');
    const checkpoint = progress?.checkpoint;
    if (checkpoint && (head.n < checkpoint.blockNumber || (await blockAt(rpc, checkpoint.blockNumber)).hash !== checkpoint.blockHash)) {
      progress = { ...progress, status: 'needs-reconciliation', resumeStatus: stableStatus, message: 'Saved finalized checkpoint differs from the selected provider.' };
      await commit();
      return { complete: false, targetDay: day, status: progress.status, addedFacts: 0 };
    }
    if (progress?.fromBlock == null) {
      const [previous, later] = await Promise.all([readDay(store, offsetDay(day, -1)), readDay(store, offsetDay(day, 1))]);
      const resolved = await resolveDay(rpc, head, day, { previous, later });
      if (!resolved) throw new Error('The UTC day is waiting for its finalized end block');
      progress = { ...resolved, lane, sources: [...used] };
      if (progress.nextBlock > progress.toBlock) progress.status = 'complete';
      await commit();
    } else {
      progress = { ...progress, lane: progress.lane ?? lane, status: terminal.has(stableStatus) ? stableStatus : 'scanning', message: null };
    }

    for (let index = 0; index < rangesPerPass && progress.nextBlock <= progress.toBlock; index++) {
      passSignal.throwIfAborted();
      const fromBlock = progress.nextBlock;
      let toBlock = Math.min(progress.toBlock, fromBlock + 4_999);
      const scan = end => Promise.all([blockAt(rpc, end), collectRange(rpc, head, fromBlock, end, progress, passSignal)]);
      let [anchor, batch] = await scan(toBlock);
      if (toBlock - fromBlock > 1 && batch.coverage.some(item => item.errors?.some(item => /cap|range|too many/i.test(item.message)))) {
        toBlock = fromBlock + Math.floor((toBlock - fromBlock) / 2);
        [anchor, batch] = await scan(toBlock);
      }
      const transient = batch.coverage.some(item => item.status === 'incomplete');
      if (transient && progress.retriedFromBlock !== fromBlock) {
        progress = { ...progress, retriedFromBlock: fromBlock };
        throw new Error('A source omitted part of the current range. The range will be retried.');
      }
      await enrichEvidence(rpc, batch, retained);
      passSignal.throwIfAborted();
      const confirmed = await blockAt(rpc, toBlock);
      if (confirmed.hash !== anchor.hash) throw new Error('Finalized scan range changed during collection');
      const hashes = new Set(batch.proofs.map(({ receipt }) => receipt.transactionHash));
      const rows = decodeEconomics([retained, batch]).facts.filter(fact => hashes.has(fact.txHash));
      const merged = mergeRange(progress, { blockNumber: toBlock, blockHash: confirmed.hash }, batch.coverage, rows);
      if (rows.length) await store.putEconomics({ profiles: [], facts: rows });
      progress = { ...merged, sources: [...new Set([...(merged.sources ?? []), ...used])] };
      await commit();
      addedFacts += rows.length;
    }
    return { complete: terminal.has(progress.status), targetDay: day, status: progress.status, addedFacts };
  } catch (error) {
    if (signal?.aborted) throw error;
    progress = { ...progress, day, lane: progress?.lane ?? lane, status: 'waiting', message: String(error.message).slice(0, 200) };
    await commit();
    return { complete: false, targetDay: day, status: progress.status, addedFacts };
  }
}

function exclusive(store, key, execute) {
  const jobs = running.get(store) ?? new Map();
  if (jobs.has(key)) return jobs.get(key);
  const pass = execute().finally(() => jobs.delete(key));
  jobs.set(key, pass);
  running.set(store, jobs);
  return pass;
}

export function refreshEconomics(store, options) {
  return exclusive(store, options.targetDay, () => runPass(store, { ...options, lane: 'nightly' }));
}

async function runHistory(store, { targetDay, fromDay = earliestDay, ...options }) {
  utcDay(targetDay);
  utcDay(fromDay);
  const ceiling = offsetDay(targetDay, -1);
  let cursor = await store.getState(historyKey);
  if (!cursor) {
    const legacy = (await store.getState(oldStateKey))?.progress?.day;
    const lastTarget = legacy && legacy <= targetDay ? legacy : targetDay;
    cursor = { lastTarget, historicalNext: offsetDay(lastTarget, -1), missedNext: null, missedThrough: null, turn: 'catchup' };
  }
  if (targetDay > cursor.lastTarget) {
    cursor = { ...cursor, missedNext: cursor.missedNext ?? cursor.lastTarget, missedThrough: ceiling, lastTarget: targetDay };
  }
  if (cursor.missedNext && cursor.missedNext < fromDay) cursor = { ...cursor, missedNext: cursor.missedThrough >= fromDay ? fromDay : null };
  const catchup = cursor.missedNext != null && cursor.missedNext >= fromDay && cursor.missedNext <= cursor.missedThrough && cursor.missedNext <= ceiling;
  const older = cursor.historicalNext >= fromDay && cursor.historicalNext <= ceiling;
  if (!catchup && !older) {
    await store.setState(historyKey, cursor);
    return { complete: true, targetDay, status: 'complete', addedFacts: 0 };
  }
  const lane = catchup && (!older || cursor.turn === 'catchup') ? 'catchup' : 'historical';
  const day = lane === 'catchup' ? cursor.missedNext : cursor.historicalNext;
  await store.setState(historyKey, cursor);
  const result = await exclusive(store, day, () => runPass(store, { ...options, targetDay: day, lane }));
  cursor = { ...cursor, turn: lane === 'catchup' ? 'historical' : 'catchup' };
  if (result.complete) {
    if (lane === 'historical') cursor.historicalNext = offsetDay(day, -1);
    else cursor.missedNext = day < cursor.missedThrough ? offsetDay(day, 1) : null;
  }
  await store.setState(historyKey, cursor);
  const complete = cursor.historicalNext < fromDay && cursor.missedNext == null;
  return { ...result, complete, dayComplete: result.complete, targetDay, day, lane };
}

export function backfillEconomics(store, options) {
  return exclusive(store, historyKey, () => runHistory(store, options));
}

export function economicsCoverage(state, { from, to, chainId } = {}) {
  const records = new Map();
  const add = record => {
    if (chainId && record.chainId !== chainId) return;
    if (record.day && ((from != null && utcDay(record.day) + daySeconds <= from) || (to != null && utcDay(record.day) > to))) return;
    records.set([record.chainId, record.mode, record.day, record.stream].join('/'), record);
  };
  for (const record of state.get('feeCoverage')?.records ?? []) add(record);
  for (const [key, value] of state) if (key.startsWith(dayKey)) for (const record of value.records ?? []) add(record);
  return [...records.values()].sort((a, b) => (b.day ?? '').localeCompare(a.day ?? '') || (a.stream ?? '').localeCompare(b.stream ?? ''));
}
