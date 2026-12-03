import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertReportedQueue, captureReportedQueue } from './reported-queue.mjs';
import { contentHash } from './edition-capture.mjs';

test('a resumed registry capture reuses saved pages, separates row dates and validates overlap', async () => {
  const temp = await realpath(tmpdir());
  const directory = await mkdtemp(join(temp, 'atlas-registry-test-'));
  const cutoff = '2026-12-02T17:09:05.000Z';
  const seconds = Date.parse(cutoff) / 1000;
  const address = '0x' + 'a'.repeat(40);
  const prior = { chainId: 8453, address, asOf: seconds - 1, name: 'Saved report' };
  const otherChain = { ...prior, chainId: 1, asOf: seconds };
  const later = { ...prior, chainId: 130, asOf: seconds + 1 };
  const undated = { ...prior, chainId: 4663, asOf: null };
  const catalog = { hooks: [prior], inventoryHash: contentHash([prior]) };
  const context = { finishedAt: '2026-12-02T17:10:20.000Z', coverage: { external: {
    reportedTotal: 5, reportedTotalAt: seconds - 3600, collected: 4, fetchedAt: seconds + 60,
  } } };
  const calls = [];
  let shouldFail = true;
  const store = { async queryReported(args) {
    assert.deepEqual(args, { chain: null, address: '', q: '', cursor: args.cursor, limit: 500 });
    calls.push(args.cursor);
    if (args.cursor === null) return { hooks: [prior], nextCursor: 'second-page' };
    if (shouldFail) throw new Error('Fixture interruption');
    return { hooks: [otherChain, later, undated], nextCursor: null };
  } };
  try {
    const input = { store, catalog, cutoff, context, directory };
    await assert.rejects(captureReportedQueue(input), /Fixture interruption/);
    shouldFail = false;
    const queue = await captureReportedQueue(input);
    assert.deepEqual(calls, [null, 'second-page', 'second-page']);
    assert.deepEqual(queue.rows, [{ report: prior, inPrimaryCohort: true }, { report: otherChain, inPrimaryCohort: false }]);
    assert.deepEqual(queue.summary, { primary: 1, snapshotted: 2, overlap: 1, externalOnly: 1, remaining: 3,
      localRowsRead: 4, excludedLaterVersions: 1, excludedUndatedVersions: 1 });
    assert.deepEqual(queue.source, context.coverage.external);
    assert.equal(queue.sourceContextAt, context.finishedAt);
    assert.equal(await captureReportedQueue(input).then(contentHash), contentHash(queue));
    assert.deepEqual(calls, [null, 'second-page', 'second-page']);
    assert.throws(() => assertReportedQueue(queue, cutoff, catalog, 'different-digest'), /digest check/);
    queue.rows[1].inPrimaryCohort = true;
    assert.throws(() => assertReportedQueue(queue, cutoff, catalog), /identity check/);
  } finally {
    const checked = await realpath(directory);
    if (dirname(checked) === temp && basename(checked).startsWith('atlas-registry-test-')) await rm(checked, { recursive: true, force: true });
  }
});
