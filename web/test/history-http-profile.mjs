// Measure varying local HTTP queries against the separate fixture answer key.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const [url, answerKey, destination] = process.argv.slice(2);
assert.ok(url && answerKey && destination, 'Supply the issuer origin, benchmark answer key and results path.');
const origin = new URL(url);
assert.ok(['127.0.0.1', 'localhost'].includes(origin.hostname));
const truth = JSON.parse(await readFile(answerKey, 'utf8'));
const long = truth[0];
assert.equal(long.records.length, 10_000, 'Open a completed full-scale benchmark for this measurement.');

async function get(params) {
  const target = new URL('/api/market-history?' + new URLSearchParams(params), origin);
  const start = performance.now();
  const response = await fetch(target, { signal: AbortSignal.timeout(20_000) });
  assert.equal(response.status, 200, `Request failed for ${params.view || 'overview'}`);
  const body = Buffer.from(await response.arrayBuffer());
  return { ms: performance.now() - start, bytes: body.length, data: JSON.parse(body) };
}

function summarize(samples, key) {
  const ordered = samples.map((sample) => sample[key]).sort((a, b) => a - b);
  const at = (fraction) => Math.round(ordered[Math.ceil(ordered.length * fraction) - 1] * 100) / 100;
  return { median: at(0.5), p95: at(0.95), max: at(1) };
}

const summary = {};
async function profile(name, examples, check) {
  const samples = [];
  for (const args of examples) {
    const sample = await get(args);
    check(sample.data, args);
    samples.push(sample);
  }
  summary[name] = { samples: samples.length, elapsedMs: summarize(samples, 'ms'), bodyBytes: summarize(samples, 'bytes') };
}

await profile('portfolioOverview', Array.from({ length: 15 }, () => ({})), ({ markets }) => {
  const actual = new Map(markets.map(({ id, receipts }) => [id, receipts]));
  for (const { marketId, records } of truth) assert.equal(actual.get(marketId), records.length);
});
const examples = Array.from({ length: 30 }, (_, index) => {
  const start = index * 313;
  return { market: long.marketId, from: long.records[start].at, to: long.records[start + 239].at };
});
await profile('varyingTimelineRanges', examples, ({ markets }, range) => {
  assert.equal(markets[0].receipts, long.records.filter(({ at }) => at >= range.from && at <= range.to).length);
});
const relationshipExamples = examples.map((range, index) => ({ ...range, entity: long.records[index * 313].entity }));
await profile('varyingRelationships', relationshipExamples, ({ markets }, range) => {
  assert.equal(markets[0].receipts, long.records.filter(({ at, entities }) => entities.includes(range.entity) && at >= range.from && at <= range.to).length);
});
const proofExamples = Array.from({ length: 30 }, (_, index) => long.records.slice(index * 313, index * 313 + 10)
  .find(({ status, logIndex }) => status === 'canonical' && logIndex === 0));
const answers = new Map(proofExamples.map((receipt) => [receipt.key, receipt]));
await profile('varyingExactLogZeroProofs', proofExamples.map(({ key }) => ({ market: long.marketId, view: 'proof', event: key, log: '0' })), (result, args) => {
  const expected = answers.get(args.event);
  assert.equal(result.transactionHash, expected.txHash);
  assert.equal(result.selectedLog.logIndex, expected.logIndex);
  assert.equal(BigInt(result.selectedLog.data).toString(), expected.raw);
  assert.equal(result.source, 'Generated local workload');
});
await writeFile(destination, JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
