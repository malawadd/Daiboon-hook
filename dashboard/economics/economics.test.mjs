import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { backfillEconomics, decodeEconomics, economicsCoverage, evidenceFile, loadEconomics, refreshEconomics } from './index.mjs';
import { BASE_POOL_MANAGER, CLANKER_FACTORY, CLANKER_V5_ESCROW, CLANKER_V5_HOOK, ZERO_ADDRESS } from './profiles.mjs';
import { captureEconomics } from './refresh.mjs';
import { topic } from './events.mjs';

const dataset = JSON.parse(await readFile(evidenceFile, 'utf8'));
const loaded = await loadEconomics();
const projectPayee = '0x7a2e54e3aa9c4d02f6c9b950dcd33054d2043829';
const v4Claim = '0x0021987f472530c248404508dae667eeea8d3003f8b96ceaad6019695ef87f3c';
const v5Claim = '0x1ca1ca7144220aeab51bbca78ef269b3a4a38d96eb6fa55d98c4ccc8dce7b940';
const v5Credit = '0x12a37aa37048e76be05fae85fa636f297ac43631b3e036871314680fbbf385ff';
const flaunchDistribution = '0x68c46786ada4948f4db890589d733d26396de28d90ba8e48280fe756fbf38198';
const txFacts = hash => loaded.facts.filter(fact => fact.txHash === hash);

test('Clanker v4 direct paid hook fees use the exact factory transfer and exclude LP locker transfers', () => {
  const [payment, extra] = txFacts(v4Claim);
  assert.equal(extra, undefined);
  assert.equal(payment.amountRaw, '1996007984035712');
  assert.equal(payment.symbol, 'WETH');
  assert.equal(payment.decimals, 18);
  assert.equal(payment.scope, 'hook-aggregate');
  assert.equal(payment.poolId, null);
  assert.equal(payment.from, BASE_POOL_MANAGER);
  assert.equal(payment.beneficiary, CLANKER_FACTORY);
  assert.deepEqual(payment.logs.map(({ logIndex }) => logIndex), [13, 14]);
});

test('Clanker v5 covers real pool-specific credits and an asset-by-asset recipient payout', () => {
  const credits = txFacts(v5Credit);
  assert.equal(credits.length, 2);
  const hookFee = credits.find(fact => fact.kind === 'hook-fee-accrued');
  const creator = credits.find(fact => fact.kind === 'creator-accrued');
  assert.equal(hookFee.amountRaw, '242966376141514');
  assert.equal(hookFee.poolId, '0xd3c4860f249e8a9fa4692f631a1ddb9af624e55eb68b300ae55946077840095a');
  assert.equal(hookFee.to, CLANKER_V5_ESCROW);
  assert.equal(creator.amountRaw, '728899128424544');
  assert.notEqual(hookFee.beneficiary, creator.beneficiary);

  const payouts = txFacts(v5Claim);
  assert.equal(payouts.length, 7);
  const eth = payouts.find(fact => fact.asset === ZERO_ADDRESS);
  const usdc = payouts.find(fact => fact.symbol === 'USDC');
  assert.equal(eth.scope, 'recipient-aggregate');
  assert.equal(eth.poolId, null);
  assert.equal(eth.beneficiary, projectPayee);
  assert.equal(eth.amountRaw, '1941072659712668317');
  assert.equal(usdc.amountRaw, '334286487');
  assert.equal(usdc.decimals, 6);
  assert.deepEqual(usdc.logs.map(({ logIndex }) => logIndex), [29, 30, 31]);
  assert.ok(payouts.every(fact => fact.kind === 'hook-fee-paid' && fact.stage === 'paid' && fact.hook === CLANKER_V5_HOOK));
  assert.ok(payouts.every(fact => fact.attribution.includes('may include other credits')));
  assert.equal(eth.estimatedUsdMicros, '3244755531');
  assert.equal(eth.valuation.observedAtBlock, eth.blockNumber - 1);
  assert.equal(eth.valuation.roundId, '18446744073709570799');
  assert.equal(usdc.estimatedUsdMicros, '334217777');
  assert.equal(payouts.find(fact => fact.symbol === 'CLANKER').priceStatus, 'unpriced');
});

test('Flaunch keeps disjoint creator, treasury and platform distributions and their deposit evidence', () => {
  const rows = txFacts(flaunchDistribution);
  assert.equal(rows.length, 3);
  assert.equal(rows.reduce((total, flow) => total + BigInt(flow.amountRaw), 0n), 1004375567328018n);
  assert.ok(rows.every(fact => fact.stage === 'distributed' && fact.scope === 'pool' && fact.symbol === 'flETH'));
  const platform = rows.find(fact => fact.kind === 'hook-fee-distributed');
  assert.equal(platform.amountRaw, '100437556732801');
  assert.equal(platform.beneficiary, '0x673a039f6a959fa9db65d16781e6defde30375d9');
  assert.deepEqual(platform.logs.map(({ logIndex }) => logIndex), [42, 43]);
});

test('the public archive fixture reconciles a Flaunch community allocation to the BidWall', () => {
  const hash = '0x76c432a89a5fb41849bf7170e268bf176b427356da06ea0b3a0c2ff4e8628f66';
  const [pool, creator] = txFacts(hash);
  assert.equal(pool.kind, 'community-distributed');
  assert.equal(pool.amountRaw, '1361079543245847');
  assert.equal(pool.beneficiary, '0x7f22353d1634223a802d1c1ea5308ddf5dd0ef9c');
  assert.equal(pool.blockNumber, 44999181);
  assert.equal(pool.timestamp, 1776787709);
  assert.deepEqual(pool.logs.map(({ event, logIndex }) => [event, logIndex]), [['BidWallDeposit', 30], ['PoolFeesDistributed', 39]]);
  assert.equal(pool.priceStatus, 'unpriced');
  assert.equal(creator.kind, 'creator-distributed');
  assert.equal(txFacts(hash).some(row => row.kind === 'hook-fee-paid'), false);
});

test('merging observations deduplicates receipts and detects conflicting log payloads', () => {
  assert.deepEqual(decodeEconomics([dataset, dataset]).facts, loaded.facts);
  const changed = structuredClone(dataset);
  changed.proofs[0].receipt.logs[0].data += '00';
  assert.throws(() => decodeEconomics([dataset, changed]), /Conflicting observations/);
});

test('the same address on another chain cannot corroborate a Base receipt or identify a payout', () => {
  const changed = structuredClone(dataset);
  for (const proof of changed.proofs) {
    if ([v5Claim, v4Claim].includes(proof.receipt.transactionHash)) continue;
    proof.chainId = 1;
  }
  const rows = decodeEconomics([changed]).facts;
  assert.equal(rows.filter(fact => fact.txHash === v5Claim && fact.kind === 'unallocated-payout').length, 7);
  assert.equal(rows.filter(fact => fact.txHash === v4Claim).length, 1);
  assert.ok(rows.every(fact => fact.chainId === 8453));
  assert.ok(loaded.profiles.some(profile => profile.revenueCoverage === 'unsupported'));
  assert.ok(loaded.profiles.some(profile => profile.revenueCoverage === 'fee-free-by-design'));
  const elysium = loaded.profiles.find(profile => profile.chainId === 99901 && profile.address === '0x6b1216a40b65c83e9c9e18a562c446697b8cf8ec');
  assert.equal(elysium.category, 'Launch');
  assert.equal(elysium.revenueCoverage, 'unsupported');
});

test('the refresh reports selected scans and provider gaps without paid calls', async () => {
  const proof = dataset.proofs.find(item => item.receipt.transactionHash === v4Claim);
  const header = { ...proof.header, number: `0x${(Number(proof.header.number) + 1).toString(16)}` };
  const token = dataset.assets.find(asset => asset.symbol === 'WETH');
  const fetchImpl = async (_url, options) => {
    const { method, params } = JSON.parse(options.body);
    let result;
    switch (method) {
      case 'eth_chainId': result = '0x2105'; break;
      case 'eth_getBlockByNumber': result = params[0] === 'finalized' ? header : proof.header; break;
      case 'eth_getLogs': {
        const filter = params[0];
        if (filter.topics[0][0] === topic.flaunchDistributed) return Response.json({ error: { message: 'rate limit' } });
        result = filter.topics[0][0] === topic.v4Claim ? [{ transactionHash: v5Claim }, { transactionHash: v4Claim }] : [];
        break;
      }
      case 'eth_getTransactionReceipt': result = proof.receipt; break;
      case 'eth_call': result = params[0].data === '0x313ce567' ? token.rawDecimals : token.rawSymbol; break;
      default: assert.fail(`Unexpected RPC method ${method}`);
    }
    return Response.json({ result });
  };
  const output = await captureEconomics({ fetchImpl, transactionHashes: [], scanBlocks: 2, receiptLimit: 1 });
  assert.equal(output.proofs.length, 1);
  assert.equal(output.assets[0].symbol, 'WETH');
  assert.equal(output.coverage.find(item => item.stream === 'clanker-v4-settlement').status, 'sampled');
  assert.equal(output.coverage.find(item => item.stream === 'flaunch-distribution').status, 'incomplete');
  assert.equal(output.coverage.find(item => item.stream === 'clanker-v5-credits').status, 'complete');
});

test('daily refresh resumes from a finalized checkpoint and surfaces provider disagreement', async () => {
  const state = new Map();
  const seenRanges = [];
  let changedBlock;
  const day = '2026-12-02';
  const start = Date.parse(`${day}T00:00:00Z`) / 1000;
  const hash = number => `0x${number.toString(16).padStart(64, '0')}`;
  const hex = number => `0x${number.toString(16)}`;
  const block = number => ({ number: hex(number), hash: hash(number + Number(number === changedBlock)), timestamp: hex(start - 100 + number * 10) });
  const store = {
    getState: key => state.get(key),
    setState: (key, value) => state.set(key, structuredClone(value)),
    putEconomics: async () => {},
  };
  const fetchImpl = async (_url, options) => {
    const { method, params } = JSON.parse(options.body);
    if (method === 'eth_chainId') return Response.json({ result: '0x2105' });
    if (method === 'eth_getBlockByNumber') return Response.json({ result: block(params[0] === 'finalized' ? 9000 : Number(params[0])) });
    if (method === 'eth_getLogs') {
      seenRanges.push([Number(params[0].fromBlock), Number(params[0].toBlock)]);
      return Response.json({ result: [] });
    }
    assert.fail(`Unexpected RPC method ${method}`);
  };
  const options = { targetDay: day, rangesPerPass: 1, fetchImpl };
  const first = await refreshEconomics(store, options);
  assert.equal(first.complete, false);
  const dayKey = `economics/base-day/${day}`;
  assert.equal(state.get(dayKey).progress.nextBlock, 5010);
  assert.deepEqual(seenRanges, Array(4).fill([10, 5009]));

  changedBlock = 5009;
  const disputed = await refreshEconomics(store, options);
  assert.equal(disputed.status, 'needs-reconciliation');
  assert.ok(economicsCoverage(state).some(record => record.status === 'needs-reconciliation'));
  assert.equal(seenRanges.length, 4);

  changedBlock = undefined;
  const resumed = await refreshEconomics(store, options);
  assert.equal(resumed.complete, true);
  assert.equal(resumed.status, 'complete');
  assert.deepEqual(seenRanges.slice(4), Array(4).fill([5010, 8649]));
  assert.equal(state.get(dayKey).progress.nextBlock, 8650);
  await refreshEconomics(store, options);
  assert.equal(seenRanges.length, 8);
});

test('nightly takes the latest day after downtime while history fairly alternates missed days and older archive work', async () => {
  const state = new Map();
  const dayKey = day => `economics/base-day/${day}`;
  const store = {
    getState: key => state.get(key),
    setState: (key, value) => state.set(key, structuredClone(value)),
    putEconomics: async () => {},
  };
  const start = Date.parse('2026-11-29T00:00:00Z') / 1000;
  const hash = n => `0x${n.toString(16).padStart(64, '0')}`;
  const hex = n => `0x${n.toString(16)}`;
  const block = number => ({ number: hex(number), hash: hash(number), timestamp: hex(start + number * 120) });
  const archive = 'https://archive.example';
  const pruned = 'https://pruned.example';
  let rejected = 0;
  const fetchImpl = async (url, options) => {
    const { method, params } = JSON.parse(options.body);
    if (method === 'eth_chainId') return Response.json({ result: '0x2105' });
    if (method === 'eth_getBlockByNumber') return Response.json({ result: block(params[0] === 'finalized' ? 6000 : Number(params[0])) });
    if (method === 'eth_getLogs' && url === pruned) {
      rejected++;
      return Response.json({ error: { message: 'Archive access requires a token' } }, { status: 403 });
    }
    if (method === 'eth_getLogs' && url === archive) return Response.json({ result: [] });
    assert.fail(`Unexpected RPC method ${method}`);
  };
  const options = { targetDay: '2026-12-03', fromDay: '2026-11-29', rpcUrl: pruned, fallbackRpcUrls: [archive], fetchImpl };
  state.set('economics/base-daily', { progress: { day: '2026-12-01', status: 'complete', fromBlock: 1440, toBlock: 2159 } });
  const [night, first] = await Promise.all([refreshEconomics(store, options), backfillEconomics(store, options)]);
  assert.equal(night.complete, true);
  assert.equal(first.lane, 'catchup');
  assert.equal(first.day, '2026-12-01');
  assert.equal(state.get(dayKey('2026-12-03')).progress.status, 'complete');

  const historic = await backfillEconomics(store, options);
  assert.equal(historic.lane, 'historical');
  assert.equal(historic.day, '2026-11-30');
  assert.equal(historic.dayComplete, true);
  const missed = await backfillEconomics(store, options);
  assert.equal(missed.lane, 'catchup');
  assert.equal(missed.day, '2026-12-02');
  assert.equal(missed.dayComplete, true);
  assert.ok(rejected > 0);

  const days = new Set(economicsCoverage(state).filter(r => r.mode === 'utc-day-scan').map(r => r.day));
  assert.deepEqual([...days], ['2026-12-03', '2026-12-02', '2026-11-30']);
  const scoped = economicsCoverage(state, { chainId: 8453, from: Date.parse('2026-12-02') / 1000, to: Date.parse('2026-12-03') / 1000 - 1 });
  assert.equal(scoped.length, 5);
  assert.ok(scoped.filter(row => row.mode === 'utc-day-scan').every(row => row.sources.includes(archive)));
  assert.equal(state.has('feeCoverage'), false);
});
