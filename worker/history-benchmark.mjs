// Native local Convex acceptance and load run. No existing workspace is opened.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { startLocalConvex } from './start-local.mjs';
import { expectedHistory, historyFixtures, verificationChange } from './history-fixtures.mjs';

const smoke = process.argv.includes('--smoke');
const projectionOnly = process.argv.includes('--projection-only');
const rawOnly = process.argv.includes('--raw-only');
const batchReceipts = process.argv.includes('--batch-receipts');
assert.ok(!(projectionOnly && rawOnly), 'Choose one benchmark mode.');
const fixtures = historyFixtures(smoke ? { limit: 180 } : {});
const [long, ...uneven] = fixtures;
const marketIds = fixtures.map(({ marketId }) => marketId);
const workspace = 'desk';
const batchSize = 24;
const clientCount = 2;
const tests = [];
const timings = {};
const retries = { raw: 0, projection: 0 };
const scratch = resolve('.daiboon');
await mkdir(scratch, { recursive: true });
const directory = await mkdtemp(join(scratch, 'history-benchmark-'));
const env = { ...process.env, DAIBOON_CONVEX_DATA_DIR: join(directory, 'convex'), DAIBOON_CONVEX_PORT: '0' };
let server, client, index, deskKey, writeKey;

function setConnection() {
  client = new ConvexHttpClient(server.url, { logger: false });
  index = Array.from({ length: clientCount }, () => new ConvexHttpClient(server.url, { logger: false }));
  deskKey = { key: server.deskKey, workspace };
  writeKey = { key: server.workerKey, workspace };
}

async function start() {
  server = await startLocalConvex({ env });
  setConnection();
}

function read(name, args = {}, auth = deskKey) {
  return client.query(makeFunctionReference(name), { ...auth, ...args });
}

function write(name, args, connection = client) {
  return connection.mutation(makeFunctionReference(name), { ...writeKey, ...args });
}

async function batch(items, attempt, type, retriesLeft = 2) {
  try {
    await attempt(items);
  } catch (error) {
    if (!/timed out performing too many system operations/i.test(error.message)) throw error;
    retries[type]++;
    if (items.length > 1) {
      const middle = Math.floor(items.length / 2);
      await batch(items.slice(0, middle), attempt, type);
      await batch(items.slice(middle), attempt, type);
    } else if (retriesLeft > 0) {
      await delay(100);
      await batch(items, attempt, type, retriesLeft - 1);
    } else {
      throw error;
    }
  }
}

function marketScope({ marketId }, fields = {}) {
  return { marketId, ...fields };
}

function ingest(market, records = market.records, fields = {}, connection = client) {
  return write('history:ingest', marketScope(market, { label: market.title, status: 'active',
    latestRevision: market.latestRevision, indexedRevision: market.latestRevision,
    source: 'Generated local workload', events: records.map(({ event }) => event), ...fields }), connection);
}

function exact(market, { key }) {
  return read('history:event', marketScope(market, { event: key }));
}

function evidenceMatches(result, fixture) {
  const record = result.event ?? result;
  const { key, txHash, status, raw, logIndex, entity, kind, revision, amountLabel } = fixture;
  assert.equal(record.key, key);
  assert.equal(record.txHash, txHash);
  assert.equal(record.status, status);
  assert.equal(record.kind, kind);
  assert.equal(record.revision, revision);
  assert.ok(record.relationships.some(({ id }) => id === entity), `Missing relationship ${entity}`);
  assert.equal(record.amounts.find(({ label }) => label === amountLabel)?.raw, raw);
  assert.equal(record.evidence[0].logIndex, logIndex);
}

async function verifyRaw(market) {
  const expected = new Map(market.records.map(({ receipt: item }) => [item.transactionHash, item]));
  let cursor = null;
  do {
    const result = await read('indexer:receipts', marketScope(market, { paginationOpts: { cursor, numItems: 100 } }), writeKey);
    assert.ok(result.page.length > 0 || result.isDone);
    for (const { transactionHash, blockHash, blockNumber, verification } of result.page) {
      const item = expected.get(transactionHash);
      assert.ok(item, `Unexpected or duplicated stored receipt ${transactionHash}`);
      assert.deepEqual({ blockHash, blockNumber, verification }, {
        blockHash: item.blockHash, blockNumber: item.blockNumber, verification: item.verification,
      });
      expected.delete(transactionHash);
    }
    assert.ok(result.isDone || result.continueCursor !== cursor);
    cursor = result.isDone ? null : result.continueCursor;
  } while (cursor !== null);
  assert.equal(expected.size, 0, `${market.title} raw receipt count`);
}

async function verifyRecords(market, filters = {}) {
  const truth = expectedHistory(market, filters);
  const expected = new Map(truth.map((record) => [record.key, record]));
  const cursors = new Set();
  let cursor, previous;
  do {
    const result = await read('history:records', marketScope(market, { ...filters, ...(cursor ? { cursor } : {}) }));
    for (const record of result.events) {
      const answer = expected.get(record.key);
      assert.ok(answer, `Unexpected, unscoped or duplicated history record ${record.key}`);
      if (previous !== undefined) assert.ok(record.at <= previous, `Record ${record.key} is out of time order`);
      previous = record.at;
      evidenceMatches(record, answer);
      expected.delete(record.key);
    }
    cursor = result.nextCursor;
    assert.ok(!cursor || !cursors.has(cursor), 'Pagination repeated a cursor');
    if (cursor) cursors.add(cursor);
  } while (cursor);
  assert.equal(expected.size, 0, `${market.title} missing records for ${JSON.stringify(filters)}`);
  return { records: truth.length, pages: cursors.size + 1 };
}

function verifyCounts(counts, records) {
  assert.equal(Object.values(counts).reduce((total, n) => total + n, 0), records.length);
  for (const [kind, number] of Object.entries(counts)) {
    assert.equal(number, records.filter((record) => record.kind === kind).length, `${kind} count`);
  }
}

async function verifyOverview(markets, filters = {}) {
  const result = await read('history:overview', { marketIds: markets.map(({ marketId }) => marketId), ...filters });
  assert.equal(result.markets.length, markets.length);
  assert.ok(result.bins.length > 0 && result.bins.length <= 36);
  assert.equal(result.bins[0].from, result.from);
  assert.equal(result.bins.at(-1).to, result.to);
  for (const [i, bin] of result.bins.entries()) {
    assert.ok(bin.from <= bin.to);
    if (i > 0) assert.equal(result.bins[i - 1].to + 1, bin.from);
  }
  for (const market of markets) {
    const summary = result.markets.find(({ id }) => id === market.marketId);
    assert.ok(summary);
    const { from, to } = result;
    const records = expectedHistory(market, { from, to, entity: filters.entity });
    assert.equal(summary.receipts, records.length);
    verifyCounts(summary.totals, records);
    assert.equal(summary.series.length, result.bins.length);
    for (const [i, bin] of result.bins.entries()) {
      const bucket = records.filter(({ at }) => at >= bin.from && at <= bin.to);
      assert.equal(summary.series[i].receipts, bucket.length);
      verifyCounts(summary.series[i].counts, bucket);
    }
    const inRange = filters.entity ? [] : market.checkpoints.filter(({ at }) => at >= from && at <= to);
    const samples = inRange.length <= 160 ? inRange : result.bins.flatMap((bin) => ['reserve', 'escrow'].flatMap((metric) => {
      const checkpoint = inRange.findLast((point) => point.metric === metric && point.at >= bin.from && point.at <= bin.to);
      return checkpoint ? [checkpoint] : [];
    }));
    const sortPoint = (a, b) => a.revision - b.revision || a.metric.localeCompare(b.metric);
    assert.deepEqual(summary.checkpoints.toSorted(sortPoint), samples.toSorted(sortPoint));
  }
  return { markets: result.markets.length, bins: result.bins.length };
}

async function phase(name, body) {
  const started = performance.now();
  const result = await body();
  const details = { name, elapsedMs: Math.round(performance.now() - started), ...(result || {}) };
  tests.push(details);
  console.log(JSON.stringify(details));
}

function distribution(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  const percentile = (value) => Number(sorted[Math.ceil(sorted.length * value) - 1].toFixed(2));
  return { samples: sorted.length, min: percentile(0.001), median: percentile(0.50), p95: percentile(0.95), max: percentile(1) };
}

async function measure(name, sample, iterations = smoke ? 5 : 30) {
  const first = performance.now();
  const loaded = await sample();
  const firstMs = Number((performance.now() - first).toFixed(2));
  const time = [], bytes = [];
  for (let i = 0; i < iterations; i++) {
    const started = performance.now();
    const data = await sample();
    time.push(performance.now() - started);
    bytes.push(Buffer.byteLength(JSON.stringify(data)));
  }
  timings[name] = { firstMs, firstBytes: Buffer.byteLength(JSON.stringify(loaded)), ms: distribution(time), bytes: distribution(bytes) };
  console.log(JSON.stringify({ query: name, ...timings[name] }));
}

const fixtureLabel = directory.replaceAll('\\', '/');
const overrides = [];
const rawTruth = fixtures.map(({ marketId, title, records, checkpoints }) => ({ marketId, title, records: records.map(({ truth }) => truth), checkpoints }));
const fixtureBytes = JSON.stringify(rawTruth);
const proofDigest = createHash('sha256').update(fixtureBytes).digest('hex');
await writeFile(join(directory, 'answer-key.json'), fixtureBytes + '\n');
console.log(JSON.stringify({ benchmark: fixtureLabel, proofDigest, distribution: fixtures.map(({ records }) => records.length) }));

try {
  await phase('start isolated native Convex', start);
  const count = fixtures.reduce((sum, { records }) => sum + records.length, 0);
  assert.equal(new Set(rawTruth.flatMap(({ records }) => records.map(({ txHash }) => txHash))).size, count);
  if (!smoke) {
    assert.equal(long.records.length, 10_000);
    assert.equal(uneven.reduce((sum, { records }) => sum + records.length, 0), 10_000);
  }
  if (!projectionOnly) await phase('write source receipts through worker-authorized validation', async () => {
    const jobs = [];
    for (const market of fixtures) {
      await write('indexer:observe', marketScope(market, { title: market.title, issuer: market.issuer,
        status: 'active', revision: market.latestRevision, snapshot: { benchmark: true } }));
      if (batchReceipts) {
        for (let start = 0; start < market.records.length; start += batchSize) {
          const receipts = market.records.slice(start, start + batchSize).map(({ receipt }) => receipt);
          jobs.push(marketScope(market, { receipts }));
        }
      } else {
        for (const { receipt } of market.records) jobs.push(marketScope(market, receipt));
      }
    }
    const operation = batchReceipts ? 'indexer:recordReceiptBatch' : 'indexer:recordReceipt';
    let next = 0;
    await Promise.all(index.map(async (connection) => {
      while (next < jobs.length) {
        const job = jobs[next++];
        if (batchReceipts) {
          await batch(job.receipts, (receipts) => write(operation, { marketId: job.marketId, receipts }, connection), 'raw');
        } else {
          await batch([job], ([receipt]) => write(operation, receipt, connection), 'raw');
        }
      }
    }));
    return { receipts: count, initialRequests: jobs.length, concurrentClients: index.length, operation, timedOutAttempts: retries.raw };
  });
  if (rawOnly) await phase('enumerate every source receipt against independent labels', async () => {
    await Promise.all(fixtures.map(verifyRaw));
    return { receipts: count };
  });
  if (!rawOnly) {
    await phase('index labeled history records through bounded ingestion', async () => {
      let batches = 0;
      async function addMarket(market, connection) {
        for (let offset = 0; offset < market.records.length; offset += batchSize) {
          // Alternate in-batch arrival order and retain timestamp ties.
          const records = market.records.slice(offset, offset + batchSize);
          const [first, last] = [records[0].truth, records.at(-1).truth];
          const checkpoints = market.checkpoints.filter((point) => point.at >= first.at && point.at <= last.at);
          await batch(batches % 2 === 0 ? records.toReversed() : records, async (items) => {
            const result = await ingest(market, items, { checkpoints }, connection);
            assert.equal(result.changed, items.length);
          }, 'projection');
          batches++;
        }
        console.log(JSON.stringify({ indexedMarket: market.title, receipts: market.records.length }));
      }
      let next = 0;
      await Promise.all(index.map(async (connection) => {
        while (next < fixtures.length) await addMarket(fixtures[next++], connection);
      }));
      return { batches, batchSize, concurrentClients: index.length, timedOutAttempts: retries.projection };
    });
    await phase('enumerate every source receipt and projected record against independent labels', async () => {
      if (!projectionOnly) await Promise.all(fixtures.map(verifyRaw));
      const coverage = await Promise.all(fixtures.map((market) => verifyRecords(market)));
      return { perMarket: coverage };
    });

    const anchor = long.records.at(Math.floor(long.records.length / 3)).truth;
    const [windowStart, windowEnd] = [anchor.at - 10_800_000, anchor.at + 2 * 86_400_000];
    const interval = { from: windowStart, to: windowEnd };
    await phase('verify overall totals, exact time bins, relationships, and sampled measurements', async () => {
      const overall = await verifyOverview(fixtures);
      const time = await verifyOverview(fixtures, interval);
      const related = await verifyOverview(fixtures, { ...interval, entity: anchor.entity });
      const { relationships } = await read('history:relationships', marketScope(long, { search: anchor.entity }));
      assert.deepEqual(relationships.map(({ id, count }) => ({ id, count })),
        [{ id: anchor.entity, count: expectedHistory(long, { entity: anchor.entity }).length }]);
      return { overall, time, related };
    });
    await phase('exact oldest, newest and log-zero proof, scoped range and relationship results', async () => {
      const examples = [long.records[0], long.records.at(-1), long.records.find(({ truth }) => truth.logIndex === 0 && truth.status === 'canonical')];
      for (const { truth } of examples) evidenceMatches(await exact(long, truth), truth);
      const missing = await exact(uneven[0], examples[0].truth).catch((error) => {
        assert.match(error.message, /NOT_FOUND|unavailable|not found/i);
        return null;
      });
      assert.ok(missing === null || missing.event === null);
      const restricted = await verifyRecords(long, { ...interval, entity: anchor.entity, kind: anchor.kind });
      assert.ok(restricted.records > 0 && restricted.records < long.records.length);
      const tied = await verifyRecords(long, { from: anchor.at, to: anchor.at });
      assert.equal(tied.records, 3);
      return { restricted, tied };
    });
    await phase('reject history access with a worker key and ingest with a desk key', async () => {
      await assert.rejects(read('history:overview', {}, writeKey), /FORBIDDEN|credentials/i);
      await assert.rejects(write('history:ingest', marketScope(long, { ...deskKey, label: long.title,
        status: 'active', latestRevision: long.latestRevision, indexedRevision: long.latestRevision, events: [] })), /FORBIDDEN|credentials/i);
    });

    await phase('read unaffected receipt while replay and verification change write concurrently', async () => {
      const position = long.records.findIndex(({ truth }) => truth.status === 'canonical' && truth.logIndex === 0);
      const before = long.records[position];
      const after = verificationChange(before, 'mismatch');
      const unaffected = long.records.at(-1);
      const reader = Promise.all(Array.from({ length: 12 }, async () => evidenceMatches(await exact(long, unaffected.truth), unaffected.truth)));
      await Promise.all([
        reader,
        projectionOnly ? undefined : write('indexer:recordReceipt', marketScope(long, after.receipt), index[0]),
        ingest(long, [after]),
        ingest(uneven[1], uneven[1].records.slice(0, 20)),
      ]);
      verifyVerificationChange(long, position, after);
      evidenceMatches(await exact(long, after.truth), after.truth);
      evidenceMatches(await exact(uneven[1], uneven[1].records[0].truth), uneven[1].records[0].truth);
    });

    await phase('restart native backend and reindex replayed rows without duplicates', async () => {
      await server.stop();
      await start();
      const after = long.records.find(({ truth }) => truth.key === overrides[0].key);
      evidenceMatches(await exact(long, after.truth), after.truth);
      const restored = verificationChange(after, 'canonical');
      await Promise.all([projectionOnly ? undefined : write('indexer:recordReceipt', marketScope(long, restored.receipt), index[0]), ingest(long, [restored])]);
      verifyVerificationChange(long, long.records.indexOf(after), restored);
      evidenceMatches(await exact(long, restored.truth), restored.truth);
      assert.equal((await ingest(long, long.records.slice(0, batchSize))).changed, 0);
      if (!projectionOnly) await verifyRaw(long);
      return verifyRecords(long);
    });

    await measure('all-market overview', () => read('history:overview', { marketIds }));
    await measure('long-market overview', () => read('history:overview', { marketIds: [long.marketId] }));
    await measure('long-market restricted overview', () => read('history:overview', { marketIds: [long.marketId], ...interval }));
    await measure('long-market first page', () => read('history:records', marketScope(long)));
    await measure('time-range filter', () => read('history:records', marketScope(long, interval)));
    await measure('relationship filter', () => read('history:records', marketScope(long, { ...interval, entity: anchor.entity })));
    await measure('oldest exact proof', () => exact(long, long.records[0].truth));
    await measure('newest exact proof', () => exact(long, long.records.at(-1).truth));
  }
} finally {
  await server?.stop();
  await writeFile(join(directory, 'results.json'), JSON.stringify({ fixtureLabel, proofDigest, smoke, projectionOnly, rawOnly, batchReceipts, tests, timings, retries, overrides }, null, 2) + '\n');
  console.log(`Evidence saved at ${fixtureLabel}`);
}

function verifyVerificationChange(market, position, replacement) {
  assert.ok(position >= 0);
  market.records[position] = replacement;
  overrides.push({ key: replacement.truth.key, status: replacement.truth.status });
}
