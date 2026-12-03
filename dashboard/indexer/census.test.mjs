import assert from 'node:assert/strict';
import test from 'node:test';
import { AbiCoder } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { nextSampleDay, runCensus, uncoveredRanges } from './census.mjs';
import { decodeLog, eventTopics, hookFlags } from './events.mjs';
import { normalizeManagers, staticManagers, zeroAddress } from './manifest.mjs';
import { hooklistRows, importHooklist } from './metadata.mjs';
import { fetchData, providerCooldowns, restoreProviderCooldowns } from './sources.mjs';

const hash = (number) => '0x' + number.toString(16).padStart(64, '0');
const address = (number) => '0x' + number.toString(16).padStart(40, '0');
const topicAddress = (value) => '0x' + value.slice(2).padStart(64, '0');
const abi = AbiCoder.defaultAbiCoder();
const manager = { chainId: 1, address: address(5000), name: 'Fixture', status: 'active', startBlock: 7 };
const nextDay = Date.parse('2026-12-02T00:00:00Z') / 1000;

function log(type, blockNumber, pool, logIndex = 0, hook = zeroAddress, fork = 0) {
  const initialize = type === 'Initialize';
  return {
    address: manager.address,
    blockNumber,
    blockHash: hash(blockNumber + fork),
    transactionHash: hash(blockNumber + 10000 + fork),
    logIndex,
    topics: [eventTopics[type], hash(pool), topicAddress(address(1)),
      ...(initialize ? [topicAddress(address(2))] : [])],
    data: initialize
      ? abi.encode(['uint24', 'int24', 'address', 'uint160', 'int24'], [8388608, 20, hook, 2n ** 159n, -42])
      : abi.encode(['int128', 'int128', 'uint160', 'uint128', 'int24', 'uint24'],
        [-(2n ** 127n), 2n ** 126n, 2n ** 159n, 2n ** 127n, -1, 111]),
  };
}

function sources(logs = [], hashAt = (number) => hash(number), { head = 20, start = nextDay - 165, interval = 10 } = {}) {
  const at = (number) => {
    const height = typeof number === 'number' ? number : head;
    return { number: height, hash: hashAt(height), parentHash: hashAt(height - 1),
      timestamp: start + height * interval };
  };
  const provider = (label, indexedTopics) => ({
    label, indexedTopics,
    async block(number) { return at(number); },
    async blocks(numbers) { return numbers.map(at); },
    async logs(_, kind, from, to, ids) {
      return logs.filter((row) => row.blockNumber >= from && row.blockNumber <= to
        && (row.topics[0] === eventTopics.Initialize) === (kind === 'initialize')
        && (!ids || ids.includes(row.topics[1])));
    },
    async receipt(txHash) {
      const rows = logs.filter((row) => row.transactionHash === txHash);
      return { blockHash: rows[0].blockHash, logs: rows };
    },
  });
  const first = provider('source one', true);
  const second = provider('source two', false);
  return { logs: [first, second], chain: [first, second] };
}

function fixtureStore({ initialRanges = [], unresolved = [] } = {}) {
  const commits = [];
  const intervals = [...initialRanges];
  const invalidations = [];
  const proofs = [];
  const issues = [];
  let currentManagers = [];
  return {
    commits, invalidations, proofs, issues,
    async putManagers(rows) { currentManagers = rows; },
    async listManagers() { return currentManagers; },
    async ranges({ kind }) { return intervals.filter((interval) => interval.kind === kind); },
    async commitRange(range) { intervals.push(range); commits.push(range); },
    async invalidateFrom({ fromBlock }) {
      invalidations.push(fromBlock);
      intervals.splice(0, intervals.length, ...intervals.filter((range) => range.toBlock < fromBlock));
    },
    async noteIssue(issue) { issues.push(issue); },
    async unresolvedPools() { return unresolved; },
    async putPoolProofs(rows) { proofs.push(...rows); },
  };
}

const options = {
  managers: [manager], registry: false, metadata: false, now: () => nextDay + 7200,
  through: '2026-12-01', headCacheMs: 0,
};

test('official registry retains historical managers and excludes testnets', () => {
  assert.equal(staticManagers.length, 23);
  assert.equal(staticManagers.find(({ chainId }) => chainId === 81457).status, 'historical');
  assert.equal(staticManagers.find(({ chainId }) => chainId === 59144).startBlock, 28974969);
  const next = normalizeManagers({
    records: [
      { protocol: 'v4', contract: 'PoolManager', env: 'mainnet', chainId: 1, chain: 'Ethereum', status: 'active', address: address(999) },
      { protocol: 'v4', contract: 'PoolManager', env: 'testnet', chainId: 11155111, chain: 'Sepolia', status: 'active', address: address(999) },
    ],
  });
  assert.equal(next.find(({ chainId, address: value }) => chainId === 1 && value === address(999)).startBlock, 0);
  assert.equal(next.filter(({ chainId, status }) => chainId === 1 && status === 'historical').length, 1);
  assert.equal(next.some(({ chainId }) => chainId === 11155111), false);
});

test('event decoding keeps hookless pools and exact signed token units', () => {
  const initialize = decodeLog(log('Initialize', 10, 999), manager.address, 'initialize');
  assert.equal(initialize.hookless, true);
  assert.equal(initialize.sqrtPriceX96, (2n ** 159n).toString());
  assert.equal(initialize.tick, -42);
  assert.equal(initialize.dynamicFee, true);
  assert.deepEqual(hookFlags(address(0x2088)), ['beforeInitialize', 'beforeSwap', 'beforeSwapReturnDelta']);
  const swap = decodeLog(log('Swap', 11, 999), manager.address, 'activity');
  assert.equal(swap.amount0, (-(2n ** 127n)).toString());
  assert.equal(swap.amount1, (2n ** 126n).toString());
  assert.equal(swap.liquidity, (2n ** 127n).toString());
  assert.equal(swap.rawTopics[0], eventTopics.Swap);
  assert.equal(swap.tick, -1);
});

test('collector commits bounded independent ranges up to the end of the requested UTC day', async () => {
  const store = fixtureStore();
  const ledger = [log('Initialize', 9, 111), ...[13, 14, 15, 16, 17, 18].map((block) => log('Swap', block, 111))];
  const sourcesFor = () => sources(ledger);
  const result = await runCensus({ ...options, store, sourceFactory: sourcesFor, maxEventsPerRange: 2, initializeWindow: 6, activityWindow: 5 });
  assert.ok(result.ranges > 2);
  assert.equal(result.verifiedRanges, result.ranges);
  assert.equal(store.issues.length, 0);
  assert.ok(store.commits.every(({ toBlock, records }) => toBlock <= 16 && records.length <= 2));
  assert.equal((await store.listManagers())[0].cutoffBlock, 16);
  assert.equal((await store.listManagers())[0].finalizedBlock, 20);
  assert.equal(store.commits.flatMap(({ records }) => records).filter(({ event }) => event === 'Swap').length, 4);
  assert.deepEqual(uncoveredRanges(1, 10, [
    { fromBlock: 8, toBlock: 11 }, { fromBlock: 2, toBlock: 4 }, { fromBlock: 4, toBlock: 6 },
  ]), [[1, 1], [7, 7]]);
});

test('pool-specific initializer proves the exact receipt without certifying historical ranges', async () => {
  const store = fixtureStore({ unresolved: [{ poolId: hash(112) }] });
  const ledger = [log('Initialize', 9, 112, 0, address(0xc0)), log('Swap', 16, 112)];
  const result = await runCensus({ ...options, store, sourceFactory: () => sources(ledger), kinds: ['activity'],
    maxRangesPerManager: 1, activityWindow: 1 });
  assert.equal(result.poolProofs, 1);
  assert.equal(result.initialize, 0);
  assert.equal(store.proofs[0].source, 'source one');
  assert.equal(store.proofs[0].hook, address(0xc0));
  assert.equal(store.proofs[0].blockNumber, 9);
  assert.equal(store.commits.find(({ kind }) => kind === 'initialize'), undefined);
});

test('stratified bootstrap chooses the broadest time gap while preserving contiguous activity coverage', async () => {
  assert.equal(nextSampleDay(new Set([1, 5, 12]), 1, 12), 9);
  assert.equal(nextSampleDay(new Set([1, 2, 3]), 1, 3), undefined);
  const store = fixtureStore();
  const result = await runCensus({
    ...options, store, sourceFactory: () => sources([], undefined, { head: 700, start: nextDay - 70 * 86400, interval: 8640 }),
    kinds: ['activity'], maxRangesPerManager: 1, activityWindow: 1, sampleWindow: 3,
  });
  const [recent, sample] = store.commits;
  assert.equal(recent.toBlock, 699);
  assert.equal(result.samples, 1);
  assert.equal(sample.sample, true);
  assert.equal(sample.sampleDay, '2026-11-01');
  assert.equal(sample.toBlock - sample.fromBlock + 1, 3);
  assert.ok(uncoveredRanges(7, 699, store.commits).length > 0);
});

test('an unavailable archive retains a documented L1 checkpoint without claiming a scan', async () => {
  const store = fixtureStore();
  const archived = staticManagers.find(({ chainId }) => chainId === 81457);
  const result = await runCensus({ ...options, store, managers: [archived],
    sourceFactory: () => ({ chain: [], logs: [] }), kinds: ['initialize'] });
  assert.equal(result.complete, false);
  assert.equal(result.ranges, 0);
  assert.equal((await store.listManagers())[0].cutoffBlock, 42593400);
  assert.match(store.issues[0].message, /Public Blast log archive unavailable/);
});

test('a reorg has to be corroborated before rolling back stored coverage', async () => {
  const ledger = [log('Initialize', 9, 10), log('Initialize', 13, 100, 0, zeroAddress, 500)];
  const state = fixtureStore({
    initialRanges: [
      { kind: 'initialize', fromBlock: 7, toBlock: 10, endHash: hash(10) },
      { kind: 'initialize', fromBlock: 11, toBlock: 14, endHash: hash(14) },
    ],
  });
  const reforked = (number) => hash(number < 11 ? number : number + 500);
  const result = await runCensus({ ...options, store: state, sourceFactory: () => sources(ledger, reforked), kinds: ['initialize'] });
  assert.deepEqual(state.invalidations, [11]);
  assert.equal(result.reorgs, 1);
  assert.equal(state.commits[0].fromBlock, 11);
  assert.equal(state.commits[0].records[0].blockHash, hash(513));
});

test('registry evidence excludes ineligible addresses and skips unchanged imports', async () => {
  const listed = { hook: { chainId: 1, address: address(99), name: 'Launchpad hook', description: 'Token launch' } };
  const data = [null, listed, listed, { hook: { chainId: 2, address: address(100) } }, { hook: { chainId: 1, address: '0x444' } }];
  const rows = hooklistRows(data, new Set([1]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].category, 'launches');
  assert.equal(rows[0].source, 'Registry listing');
  const store = { async putHookMetadata(value) { assert.equal(value.length, 1); } };
  const fetcher = async () => new Response(JSON.stringify(data));
  assert.equal(await importHooklist(store, [manager], { fetcher }), 1);
  assert.equal(await importHooklist(store, [manager], { fetcher }), 0);
});

test('public Retry-After applies to separate requests and restored cooldowns', async () => {
  const origin = 'https://route-throttle.invalid';
  const alternate = 'https://restored-throttle.invalid';
  let attempts = 0;
  const fetcher = async () => {
    attempts++;
    return new Response(null, { status: 429, headers: { 'retry-after': '10' } });
  };
  await assert.rejects(fetchData(origin + '/first', { fetcher }), /429/);
  const previous = providerCooldowns()[origin];
  assert.ok(previous > Date.now() + 8000);
  await assert.rejects(fetchData(origin + '/second', { fetcher }), /honoring a rate limit/);
  restoreProviderCooldowns({ [alternate]: previous });
  await assert.rejects(fetchData(alternate + '/first', { fetcher }), /honoring a rate limit/);
  assert.equal(attempts, 1);
});
