import { deploymentFeed, managerKey, normalizeManagers } from './manifest.mjs';
import { normalizeLogs, sameRecords } from './events.mjs';
import { importHooklist } from './metadata.mjs';
import { buildSources, fetchData, providerCooldowns, RangeSizeError, restoreProviderCooldowns, temporarySourceFailure } from './sources.mjs';

const day = 86400;
const supportedKinds = ['initialize', 'activity'];
const healthCheckDepth = 2;
const maximumLogProbes = 16;
const previousHeads = new WeakMap();
const proofAttempts = new WeakMap();
const registryCache = new WeakMap();
const samplePriority = [1, 8453, 130, 42161, 56, 137, 10, 480, 43114];

function message(error) {
  return String(error?.message ?? error)
    .replace(/https?:\/\/\S+/g, '[endpoint]')
    .replace(/(?:api[ _-]?key|authorization|bearer|token)\s*[=: ]\s*[^\s,]+/gi, '[credential]')
    .slice(0, 300);
}

export function uncoveredRanges(fromBlock, toBlock, ranges) {
  if (toBlock < fromBlock) return [];
  const sorted = [...ranges].sort((left, right) => left.fromBlock - right.fromBlock);
  const result = [];
  let next = fromBlock;
  for (const range of sorted) {
    if (range.toBlock < next) continue;
    if (range.fromBlock > toBlock) break;
    if (range.fromBlock > next) result.push([next, range.fromBlock - 1]);
    next = Math.max(next, range.toBlock + 1);
    if (next > toBlock) break;
  }
  if (next <= toBlock) result.push([next, toBlock]);
  return result;
}

function orderSources(sources, preferred) {
  const first = sources.find((source) => source.label === preferred);
  return first ? [first, ...sources.filter((source) => source !== first)] : sources;
}

async function choose(sources, operation, change = () => {}) {
  const errors = [];
  for (const source of sources) {
    try {
      return { value: await operation(source), source };
    } catch (error) {
      change(source, error);
      errors.push(`${source.label}: ${message(error)}`);
    }
  }
  throw Error(errors.join(' / ') || 'No provider configured');
}

async function observeHead(sources, manager, confirmationDepth) {
  const defaults = sources.chain;
  try {
    const { value, source } = await choose(defaults, (provider) => provider.block('finalized'));
    return { head: value, source, finality: 'finalized' };
  } catch {
    if (manager.status === 'historical') {
      try {
        const archive = await choose(sources.logs.filter((source) => source.archiveHead), async (source) => {
          const height = await source.archiveHead();
          const archiveEnd = manager.historicalCutoffBlock ? Math.min(height, manager.historicalCutoffBlock)
            : Math.max(0, height - confirmationDepth);
          return source.block(archiveEnd);
        });
        return { head: archive.value, source: archive.source, finality: 'archive' };
      } catch {
        // Historical deployments with a functioning live RPC can still be covered.
      }
    }
    const { value, source } = await choose(defaults, async (provider) => {
      const latest = await provider.block('latest');
      return provider.block(Math.max(0, latest.number - confirmationDepth));
    });
    return { head: value, source, finality: 'confirmations' };
  }
}

function createBlockReader(sources, preferred) {
  const providers = orderSources([...new Set([...sources.chain, ...sources.logs])], preferred);
  const cache = new Map();
  const select = async (number, { independent } = {}) =>
    choose(providers.filter((source) => !independent || source.label !== independent), (provider) => provider.block(number));
  const read = async (number, { fresh = false, independent } = {}) => {
    if (!fresh && !independent && cache.has(number)) return cache.get(number);
    const item = await select(number, { independent });
    if (!independent) cache.set(number, item.value);
    return item.value;
  };
  let batchSource;
  const unsupportedBatches = new Set();
  const readMany = async (numbers) => {
    const uncached = [...new Set(numbers)].filter((number) => !cache.has(number));
    for (let offset = 0; offset < uncached.length; offset += 35) {
      const part = uncached.slice(offset, offset + 35);
      const withBatch = orderSources(providers.filter((source) => source.blocks && !unsupportedBatches.has(source)), batchSource?.label);
      const result = await choose(withBatch, (source) => source.blocks(part), (source) => unsupportedBatches.add(source)).catch(() => null);
      if (result) {
        batchSource = result.source;
        for (const block of result.value) cache.set(block.number, block);
      } else {
        for (let index = 0; index < part.length; index += 5) await Promise.all(part.slice(index, index + 5).map((number) => read(number)));
      }
    }
    return cache;
  };
  return { read, readMany, cache, select };
}

// A bounded interpolation search returns the first block in the time window.
// Its bounds are preserved across chains with uneven block production.
async function firstBlockAt(timestamp, start, head, read) {
  if (timestamp > head.timestamp) return head.number + 1;
  let lower = await read(start);
  if (lower.timestamp >= timestamp) return lower.number;
  let upper = head;
  while (upper.number - lower.number > 1) {
    const distance = upper.number - lower.number;
    const margin = Math.max(1, Math.round(distance / 6));
    const estimate = Math.floor(distance * (timestamp - lower.timestamp) / (upper.timestamp - lower.timestamp));
    const pick = lower.number + Math.min(distance - margin, Math.max(margin, estimate));
    const block = await read(pick);
    if (block.timestamp >= timestamp) upper = block;
    else lower = block;
  }
  return upper.number;
}

function endRanges(byKind) {
  const ranges = supportedKinds.flatMap((kind) => byKind[kind] ?? []);
  return [...new Map(ranges.filter((range) => range.endHash).map((range) => [range.toBlock, range])).values()]
    .sort((left, right) => left.toBlock - right.toBlock);
}

async function checkReorg(store, key, byKind, reader) {
  const ends = endRanges(byKind);
  for (const [index, range] of ends.entries()) {
    if (index < ends.length - healthCheckDepth) continue;
    const live = await reader.select(range.toBlock);
    reader.cache.set(range.toBlock, live.value);
    const sameHeight = supportedKinds.flatMap((kind) => byKind[kind]).filter((item) => item.toBlock === range.toBlock);
    if (sameHeight.every((item) => item.endHash === live.value.hash)) continue;
    const independent = await reader.read(range.toBlock, { independent: live.source.label });
    if (independent.hash !== live.value.hash) throw Error('Independent block sources disagree about the stored boundary');
    // Equality of an earlier block hash commits to the whole prior header chain.
    let left = -1;
    let right = index;
    while (right - left > 1) {
      const middle = Math.floor((left + right) / 2);
      const head = ends[middle];
      const existing = await reader.read(head.toBlock);
      if (existing.hash === head.endHash) left = middle;
      else right = middle;
    }
    const fromBlock = left < 0 ? 0 : ends[left].toBlock + 1;
    await store.invalidateFrom({ ...key, fromBlock });
    return true;
  }
  return false;
}

function planRange(kind, manager, fromRecent, head, ranges, strategy) {
  const [lower, upper] = strategy === 'historical'
    ? [manager.startBlock, Math.min(fromRecent - 1, head)]
    : strategy === 'recent' ? [fromRecent, head] : [manager.startBlock, head];
  const missing = uncoveredRanges(lower, upper, ranges);
  const newest = strategy === 'recent';
  const gap = newest ? missing.at(-1) : missing[0];
  return gap ? { kind, gap, newest } : null;
}

function sampledDays(ranges, firstDay, lastDay) {
  const days = new Set();
  for (const range of ranges) {
    if (!Number.isSafeInteger(range.startTimestamp) || !Number.isSafeInteger(range.endTimestamp)) continue;
    const first = Math.max(firstDay, Math.floor(range.startTimestamp / day));
    const last = Math.min(lastDay, Math.floor(range.endTimestamp / day));
    for (let current = first; current <= last; current++) days.add(current);
  }
  return days;
}

export function nextSampleDay(observed, firstDay, lastDay) {
  let largest = 0;
  let candidate;
  let prior = firstDay - 1;
  const anchors = [...observed].filter((value) => value >= firstDay && value <= lastDay)
    .sort((left, right) => left - right);
  for (const following of [...anchors, lastDay + 1]) {
    const missing = following - prior - 1;
    if (missing >= largest && missing > 0) {
      largest = missing;
      candidate = Math.ceil((following + prior) / 2);
    }
    prior = following;
  }
  return candidate;
}

async function planBootstrapSample(manager, target, activityRanges, reader, options) {
  if (target < manager.startBlock) return null;
  const [start, head] = await Promise.all([reader.read(manager.startBlock), reader.read(target)]);
  const lastDay = Math.floor(head.timestamp / day);
  const firstDay = Math.max(Math.floor(start.timestamp / day), lastDay - options.activityDays * 2 + 1);
  const sampled = sampledDays(activityRanges, firstDay, lastDay);
  const chosen = nextSampleDay(sampled, firstDay, lastDay);
  if (chosen === undefined) return null;
  const dayStart = chosen * day;
  const midpoint = Math.max(start.timestamp, Math.min(dayStart + day / 2, head.timestamp));
  // Nearby successful ranges narrow the timestamp search on fast L2s.
  let lower = start.number;
  let upper = head.number;
  for (const range of activityRanges) {
    if (range.endTimestamp < midpoint && range.toBlock > lower) lower = range.toBlock;
    if (range.startTimestamp >= midpoint && range.fromBlock < upper) upper = range.fromBlock;
  }
  const sampleStart = await firstBlockAt(midpoint, lower, await reader.read(upper), reader.read);
  const anchor = await reader.read(sampleStart);
  // Very sparse chains can skip an entire UTC day. An adjacent day's block
  // cannot be used as an observation for the selected day.
  if (Math.floor(anchor.timestamp / day) !== chosen) return null;
  let lowerSample = Math.max(manager.startBlock, sampleStart - (options.sampleWindow ?? 25) + 1);
  const proposed = await reader.read(lowerSample);
  if (proposed.timestamp < dayStart) lowerSample = await firstBlockAt(dayStart, lowerSample, anchor, reader.read);
  const gap = uncoveredRanges(lowerSample, sampleStart, activityRanges).at(-1);
  return gap ? {
    kind: 'activity',
    gap,
    newest: true,
    sampleDay: new Date(dayStart * 1000).toISOString().slice(0, 10),
  } : null;
}

function attemptedRange(gap, newest, width) {
  return newest ? [Math.max(gap[0], gap[1] - width + 1), gap[1]]
    : [gap[0], Math.min(gap[1], gap[0] + width - 1)];
}

function buildScanContext(sources, options, previous) {
  return {
    sources, cooldown: new Set(), options,
    preferred: { ...previous?.preferred }, widths: { ...previous?.widths },
  };
}

async function readLogs(context, manager, kind, lane, fromBlock, toBlock) {
  const providers = orderSources(context.sources.logs, context.preferred[lane])
    .filter((source) => !context.cooldown.has(source));
  const errors = [];
  let rejectedSize = false;
  for (const source of providers) {
    try {
      const logs = await source.logs(manager, kind, fromBlock, toBlock);
      return { records: normalizeLogs(logs, manager, kind, fromBlock, toBlock), source };
    } catch (error) {
      if (temporarySourceFailure(error)) context.cooldown.add(source);
      rejectedSize ||= error instanceof RangeSizeError;
      errors.push(`${source.label}: ${message(error)}`);
    }
  }
  const detail = errors.join(' / ') || 'All data providers are unavailable';
  if (rejectedSize) throw new RangeSizeError(detail);
  throw Error(detail);
}

function verificationWindows(kind, records, fromBlock, toBlock) {
  const width = toBlock - fromBlock + 1;
  const first = records[0]?.blockNumber ?? fromBlock;
  const last = records.at(-1)?.blockNumber ?? toBlock;
  return width <= 60
    ? [[fromBlock, toBlock]]
    : kind === 'initialize' && width <= 1000
      ? [[fromBlock, toBlock], [first, first], [last, last]]
      : [[first, first], [last, last]];
}

async function verifyLogs(context, manager, kind, fromBlock, toBlock, records, source) {
  const { verification = true } = context.options;
  if (!verification) return {};
  const independent = context.sources.logs.filter((provider) => provider.label !== source.label && !context.cooldown.has(provider));
  const evidence = [];
  for (const [first, last] of verificationWindows(kind, records, fromBlock, toBlock)) {
    if (evidence.some((result) => result.fromBlock === first && result.toBlock === last)) continue;
    const expected = records.filter((row) => row.blockNumber >= first && row.blockNumber <= last);
    let anyMismatch;
    let matches = [];
    for (const provider of independent) {
      try {
        const logs = await provider.logs(manager, kind, first, last);
        const result = normalizeLogs(logs, manager, kind, first, last);
        if (sameRecords(expected, result)) {
          matches.push(provider.label);
          if (!anyMismatch) break;
        } else {
          anyMismatch = provider.label;
        }
      } catch (error) {
        if (temporarySourceFailure(error)) context.cooldown.add(provider);
      }
    }
    if (anyMismatch && !matches.length) {
      throw Error(`Independent logs disagree with ${source.label} in blocks ${first}–${last} (${anyMismatch})`);
    }
    if (!matches.length) continue;
    const result = { fromBlock: first, toBlock: last, source: matches[0], records: expected.length };
    evidence.push(result);
    if (first === fromBlock && last === toBlock) return { verified: true, verification: evidence };
  }
  return evidence.length ? { verification: evidence } : {};
}

async function addTimestamps(records, reader, kind) {
  const missing = records.filter((record) => record.timestamp === undefined).map((record) => record.blockNumber);
  if (missing.length) {
    try {
      await reader.readMany(missing);
    } catch (error) {
      if (kind === 'activity') throw error;
    }
  }
  return records.map((record) => {
    const block = reader.cache.get(record.blockNumber);
    if (!block) return record;
    if (record.blockHash !== block.hash) throw Error('Log block does not match the canonical block hash');
    return { ...record, timestamp: block.timestamp };
  });
}

async function scanRange(context, task, reader, manager, intervals) {
  const { kind, gap, newest } = task;
  const { options } = context;
  const lane = task.sampleDay ? 'activitySample' : kind + (newest ? 'Recent' : 'Older');
  const maxEvents = options.maxEventsPerRange ?? 650;
  const maxWidth = task.sampleDay ? (options.sampleWindow ?? 25)
    : kind === 'initialize' ? (options.initializeWindow ?? 100000) : (options.activityWindow ?? 2400);
  const initialWidth = Math.min(context.widths[lane] ?? maxWidth, maxWidth);
  let width = Math.min(gap[1] - gap[0] + 1, initialWidth);
  let failure;
  for (let attempt = 0; attempt < maximumLogProbes; attempt++) {
    options.signal?.throwIfAborted();
    const [fromBlock, toBlock] = attemptedRange(gap, newest, width);
    let data;
    try {
      data = await readLogs(context, manager, kind, lane, fromBlock, toBlock);
    } catch (error) {
      if (!(error instanceof RangeSizeError) || width <= 1) throw error;
      width = Math.max(1, Math.floor(width / 2));
      failure = error;
      continue;
    }
    if (data.records.length > maxEvents && width > 1) {
      width = Math.max(1, Math.floor(width * Math.min(0.75, (maxEvents * 0.85) / data.records.length)));
      continue;
    }
    const startPromise = reader.read(fromBlock, { fresh: true });
    const [start, end] = await Promise.all([
      startPromise, fromBlock === toBlock ? startPromise : reader.read(toBlock, { fresh: true }),
    ]);
    const prior = intervals.find((range) => range.toBlock === fromBlock - 1);
    if (prior?.endHash && prior.endHash !== start.parentHash) throw Error('Fetched interval does not extend its stored parent');
    const verification = await verifyLogs(context, manager, kind, fromBlock, toBlock, data.records, data.source);
    const records = await addTimestamps(data.records, reader, kind);
    const current = await reader.read(toBlock, { fresh: true });
    if (current.hash !== end.hash) throw Error('Range boundary changed while logs were in flight');
    context.preferred[lane] = data.source.label;
    const smallRemainder = width < initialWidth && width === gap[1] - gap[0] + 1;
    context.widths[lane] = smallRemainder ? initialWidth
      : Math.min(maxWidth, Math.max(1, Math.round(width * (records.length < maxEvents / 4 ? 2 : 1))));
    return {
      fromBlock, toBlock, startHash: start.hash, endHash: end.hash, startTimestamp: start.timestamp,
      endTimestamp: end.timestamp, records, source: data.source.label, verified: false, ...verification,
      ...(task.sampleDay ? { sample: true, sampleDay: task.sampleDay } : {}),
    };
  }
  throw failure ?? Error('Unable to fit the log range into a bounded commit');
}

async function readRanges(store, key) {
  const [initialize, activity] = await Promise.all(
    supportedKinds.map((kind) => store.ranges({ ...key, kind })),
  );
  return { initialize, activity };
}

async function proveActivePools(store, key, manager, target, sources, reader, options) {
  if (!store.unresolvedPools || !store.putPoolProofs || options.poolProofs === false) return 0;
  const accelerated = sources.logs.filter((source) => source.indexedTopics);
  if (!accelerated.length || target < manager.startBlock) return 0;
  const limit = options.poolProofLimit ?? 24;
  let previouslyAttempted = proofAttempts.get(store);
  if (!previouslyAttempted) {
    previouslyAttempted = new Map();
    proofAttempts.set(store, previouslyAttempted);
  }
  const now = Date.now();
  if (previouslyAttempted.size > 20000) {
    for (const [key, expiry] of previouslyAttempted) if (expiry <= now) previouslyAttempted.delete(key);
  }
  const selected = (await store.unresolvedPools(key.chainId, key.manager, limit * 3))
    .map((row) => typeof row === 'string' ? row : row.poolId)
    .filter((id) => /^0x[\da-f]{64}$/i.test(id))
    .map((id) => id.toLowerCase());
  const poolIds = [...new Set(selected)].filter((id) => {
    const name = `${managerKey(manager)}:${id}`;
    return !(previouslyAttempted.get(name) > now);
  }).slice(0, limit);
  if (!poolIds.length) return 0;
  for (const id of poolIds) previouslyAttempted.set(`${managerKey(manager)}:${id}`, now + (options.poolProofRetryMs ?? 240000));
  const missing = new Set(poolIds);
  const proved = [];
  for (const source of accelerated) {
    if (!missing.size) break;
    options.signal?.throwIfAborted();
    try {
      const logs = await source.logs(manager.address, 'initialize', manager.startBlock, target, [...missing]);
      const records = normalizeLogs(logs, manager.address, 'initialize', manager.startBlock, target);
      if (records.some((record) => !missing.has(record.poolId))) throw Error('Initializer lookup ignored its requested pool IDs');
      const unique = new Set(records.map((record) => record.poolId));
      if (unique.size !== records.length) throw Error('Initializer lookup returned conflicting evidence for the same pool');
      const hydrated = await addTimestamps(records, reader, 'initialize');
      for (const record of hydrated) {
        const block = await reader.read(record.blockNumber);
        if (block.hash !== record.blockHash) continue;
        const canonical = sources.chain.filter((provider) => provider.receipt);
        const witness = await choose(canonical, async (provider) => {
          const receipt = await provider.receipt(record.transactionHash);
          if (receipt.blockHash?.toLowerCase() !== block.hash) throw Error('Transaction lived in a different block');
          const witnessLogs = receipt.logs.filter((log) => log.address?.toLowerCase() === manager.address
            && log.topics?.[0]?.toLowerCase() === record.rawTopics[0] && log.topics?.[1]?.toLowerCase() === record.poolId);
          const witness = normalizeLogs(witnessLogs, manager.address, 'initialize', record.blockNumber, record.blockNumber);
          if (!sameRecords([record], witness)) throw Error('Canonical receipt lacks the exact initializer');
          return provider.label;
        }).catch(() => null);
        if (!witness) continue;
        missing.delete(record.poolId);
        proved.push({ ...record, ...key, timestamp: block.timestamp, source: source.label, receiptSource: witness.value });
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      await options.onProgress?.({ ...key, type: 'pool-proof', message: message(error) });
    }
  }
  if (!proved.length) return 0;
  await store.putPoolProofs(proved);
  await options.onProgress?.({ ...key, type: 'pool-proof', records: proved.length });
  return proved.length;
}

function schedule(kinds) {
  if (kinds.length === 1 && kinds[0] === 'initialize') return [
    ['initialize', 'oldest'], ['initialize', 'recent'], ['initialize', 'oldest'], ['initialize', 'oldest'],
  ];
  if (kinds.length === 1 && kinds[0] === 'activity') return [
    ['activity', 'recent'], ['activity', 'recent'], ['activity', 'historical'], ['activity', 'recent'],
  ];
  return [
    ['initialize', 'oldest'], ['initialize', 'recent'], ['activity', 'recent'],
    ['activity', 'historical'], ['activity', 'recent'], ['initialize', 'oldest'],
  ];
}

async function managerHead(store, manager, sources, options) {
  let observations = previousHeads.get(store);
  if (!observations) {
    observations = new Map();
    previousHeads.set(store, observations);
  }
  const key = managerKey(manager);
  const old = observations.get(key);
  const time = Date.now();
  if (old?.retryAfter > time) return old;
  try {
    const current = await observeHead(sources, manager, options.confirmationDepth ?? 180);
    const result = {
      current: { ...current, source: { label: current.source.label } },
      observedAt: Math.floor(options.now()),
      retryAfter: time + (options.headCacheMs ?? 45000),
    };
    observations.set(key, result);
    return result;
  } catch (error) {
    options.signal?.throwIfAborted();
    const result = { error, retryAfter: time + (options.headRetryMs ?? 180000), newFailure: true };
    observations.set(key, { ...result, newFailure: false });
    return result;
  }
}

async function lastBlockThrough(targetTime, manager, head, reader) {
  const priorTarget = manager.cutoffBlock;
  let upper = head;
  let lower = await reader.read(Math.min(manager.startBlock, head.number));
  if (lower.timestamp > targetTime) lower = await reader.read(0);
  if (Number.isSafeInteger(priorTarget) && priorTarget > lower.number && priorTarget < head.number) {
    const prior = await reader.read(priorTarget);
    if (prior.timestamp > targetTime) upper = prior;
    else {
      const successor = await reader.read(priorTarget + 1);
      if (successor.timestamp > targetTime) return priorTarget;
      lower = successor;
    }
  }
  return await firstBlockAt(targetTime + 1, lower.number, upper, reader.read) - 1;
}

async function workManager(store, manager, options, summary) {
  const key = { chainId: manager.chainId, manager: manager.address };
  const run = async () => {
    let byKind = await readRanges(store, key);
    const sources = options.sourceFactory(manager, options);
    let state;
    let reader;
    let recentStart = manager.startBlock;
    let target = 0;
    let managerObservation;
    const relevantHistoricalCutoff = manager.historicalCutoffBlock
      && (options.endOfThrough ?? Math.floor(options.now())) >= manager.historicalCutoffTimestamp
      ? manager.historicalCutoffBlock : undefined;
    try {
      const observation = await managerHead(store, manager, sources, options);
      if (observation.error) {
        if (relevantHistoricalCutoff && manager.cutoffBlock !== relevantHistoricalCutoff) {
          await store.putManagers([{ ...manager, cutoffBlock: relevantHistoricalCutoff }]);
        }
        if (!observation.newFailure) return;
        if (manager.chainId === 81457) {
          throw Error(`Public Blast log archive unavailable. Ethereum commits through block ${relevantHistoricalCutoff ?? manager.historicalCutoffBlock}; archived log data requires a working source.`);
        }
        throw observation.error;
      }
      state = observation.current;
      reader = createBlockReader(sources, state.source.label);
      reader.cache.set(state.head.number, state.head);
      target = Math.min(state.head.number, relevantHistoricalCutoff ?? state.head.number);
      const targetTime = Math.min(state.head.timestamp, options.endOfThrough ?? Math.floor(options.now()));
      if (targetTime < state.head.timestamp) {
        target = Math.min(target, await lastBlockThrough(targetTime, manager, state.head, reader));
      }
      const horizon = Math.floor(targetTime / day) * day - (options.activityDays - 1) * day;
      if (manager.startBlock <= target) {
        const reusableStart = manager.recentStartTimestamp === horizon && Number.isSafeInteger(manager.recentStartBlock)
          && manager.recentStartBlock >= manager.startBlock && manager.recentStartBlock <= target;
        recentStart = reusableStart ? manager.recentStartBlock
          : await firstBlockAt(horizon, manager.startBlock, await reader.read(target), reader.read);
      }
      managerObservation = {
        ...manager, finalizedBlock: state.head.number, cutoffBlock: relevantHistoricalCutoff ?? Math.max(0, target),
        recentStartBlock: recentStart, recentStartTimestamp: horizon, finalizedTimestamp: state.head.timestamp,
        observedAt: observation.observedAt, finality: state.finality, finalitySource: state.source.label,
        targetDayReached: options.endOfThrough === undefined || state.head.timestamp >= options.endOfThrough
          || Boolean(relevantHistoricalCutoff && state.head.number >= relevantHistoricalCutoff),
      };
      await store.putManagers([managerObservation]);
      if (await checkReorg(store, key, byKind, reader)) {
        byKind = await readRanges(store, key);
        summary.reorgs++;
      }
    } catch (error) {
      for (const kind of options.kinds) await store.noteIssue({ ...key, kind, message: message(error) });
      summary.issues++;
      await options.onProgress?.({ ...key, type: 'issue', message: message(error) });
      return;
    }
    const context = buildScanContext(sources, options, manager.scanTuning);
    const clock = schedule(options.kinds);
    const halted = new Set();
    const commit = async (task) => {
      const { kind } = task;
      const result = await scanRange(context, task, reader, manager.address, byKind[kind]);
      const { records, ...range } = result;
      await store.commitRange({ ...key, kind, ...result });
      byKind[kind].push(range);
      summary.ranges++;
      summary[kind] += records.length;
      if (result.verified) summary.verifiedRanges++;
      if (result.sample) summary.samples++;
      await options.onProgress?.({ ...key, type: 'range', kind, ...range, records: records.length });
    };
    // Retry the other lanes even when one provider or event family is blocked.
    for (let index = 0, count = 0; index < options.maxRangesPerManager + clock.length && count < options.maxRangesPerManager; index++) {
      options.signal?.throwIfAborted();
      const [kind, strategy] = clock[index % clock.length];
      if (halted.has(kind)) continue;
      const task = planRange(kind, manager, recentStart, target, byKind[kind], strategy);
      if (!task) continue;
      try {
        await commit(task);
        count++;
      } catch (error) {
        halted.add(kind);
        await store.noteIssue({ ...key, kind, message: message(error) });
        summary.issues++;
        await options.onProgress?.({ ...key, type: 'issue', kind, message: message(error) });
      }
    }
    const samplePass = (manager.scanTuning?.samplePass ?? 0) + 1;
    if (options.samples !== false && options.kinds.includes('activity')
        && (samplePriority.includes(manager.chainId) || samplePass % 3 === 0)) {
      try {
        const sample = await planBootstrapSample(manager, target, byKind.activity, reader, options);
        if (sample) await commit(sample);
      } catch (error) {
        options.signal?.throwIfAborted();
        await options.onProgress?.({ ...key, type: 'sample-issue', message: message(error) });
      }
    }
    if (options.kinds.includes('activity')) {
      summary.poolProofs += await proveActivePools(store, key, manager, target, sources, reader, options);
    }
    const tuning = { preferred: context.preferred, widths: context.widths, samplePass };
    if (JSON.stringify(tuning) !== JSON.stringify(manager.scanTuning)) {
      await store.putManagers([{ ...managerObservation, scanTuning: tuning }]);
    }
    if (managerObservation.targetDayReached && managerObservation.cutoffBlock === target
        && options.kinds.every((kind) => !uncoveredRanges(manager.startBlock, target, byKind[kind]).length)) {
      summary.caughtUp++;
    }
  };
  if (store.withLease) {
    const held = await store.withLease(key, run);
    if (held === null) summary.leased++;
  } else {
    await run();
  }
}

/**
 * Import the verified Uniswap manager registry and advance non-overlapping
 * checkpoints. Each call has per-manager and per-range limits so a local
 * scheduler can resume safely and give every chain a turn.
 */
export async function runCensus({
  store, chains, kinds = supportedKinds, maxRangesPerManager = 6, parallelism = 4,
  activityDays = 30, through, throughTimestamp, sourceFactory = buildSources, now = () => Date.now() / 1000, ...provided
}) {
  if (!kinds.length || !kinds.every((kind) => supportedKinds.includes(kind)) || new Set(kinds).size !== kinds.length) {
    throw Error('Select initialize and/or activity');
  }
  if (![maxRangesPerManager, parallelism, activityDays].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw Error('Range count, parallelism and activity days must be positive integers');
  }
  let endOfThrough;
  if (through !== undefined) {
    const date = new Date(`${through}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(through) || Number.isNaN(date.getTime())
        || date.toISOString().slice(0, 10) !== through) throw Error('through must be a valid YYYY-MM-DD UTC date');
    endOfThrough = Math.floor(date.getTime() / 1000) + day - 1;
  }
  if(throughTimestamp!==undefined){
    if(!Number.isSafeInteger(throughTimestamp)||throughTimestamp<0)throw Error('throughTimestamp must be a UTC timestamp in seconds');
    endOfThrough=Math.min(endOfThrough??throughTimestamp,throughTimestamp);
  }
  const options = { ...provided, kinds, maxRangesPerManager, parallelism, activityDays, sourceFactory, now, endOfThrough };
  const summary = {
    managers: 0, ranges: 0, initialize: 0, activity: 0, verifiedRanges: 0,
    issues: 0, reorgs: 0, leased: 0, metadata: 0, caughtUp: 0, poolProofs: 0, samples: 0,
  };
  const savedCooldowns = (await store.getState?.('censusProviderCooldowns'))?.values;
  restoreProviderCooldowns(savedCooldowns);
  const previous = await store.listManagers();
  let feed;
  if (options.registry !== false) {
    const prior = registryCache.get(store);
    try {
      if (prior?.expires > Date.now()) feed = prior.feed;
      else {
        feed = await fetchData(deploymentFeed, options);
        registryCache.set(store, { feed, expires: Date.now() + (options.registryCacheMs ?? 600000) });
      }
    } catch (error) {
      options.signal?.throwIfAborted();
      await options.onProgress?.({ type: 'registry', message: message(error) });
    }
  }
  const managers = options.managers ?? normalizeManagers(feed, previous);
  await store.putManagers(managers);
  const priority = (id) => (samplePriority.includes(id) ? samplePriority.indexOf(id) : samplePriority.length);
  const active = (chains?.length ? managers.filter(({ chainId }) => chains.includes(chainId)) : [...managers])
    .sort((left, right) => priority(left.chainId) - priority(right.chainId));
  summary.managers = active.length;
  const metadata = importHooklist(store, managers, options).catch(async (error) => {
    await options.onProgress?.({ type: 'metadata', message: message(error) });
    return 0;
  });
  let cursor = 0;
  const worker = async () => {
    while (cursor < active.length) {
      options.signal?.throwIfAborted();
      const manager = active[cursor++];
      try {
        await workManager(store, manager, options, summary);
      } catch (error) {
        options.signal?.throwIfAborted();
        summary.issues++;
        await options.onProgress?.({ type: 'issue', chainId: manager.chainId, manager: manager.address, message: message(error) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(active.length, parallelism) }, worker));
  summary.metadata = await metadata;
  summary.complete = summary.managers > 0 && summary.caughtUp === summary.managers;
  const currentCooldowns = providerCooldowns();
  if (JSON.stringify(savedCooldowns ?? {}) !== JSON.stringify(currentCooldowns)) {
    await store.setState?.('censusProviderCooldowns', { values: currentCooldowns });
  }
  return summary;
}
