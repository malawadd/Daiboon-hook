// Add the optional incident only to a derivative with both joined benchmark stores.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { makeFunctionReference } from 'convex/server';
import { historyFixtures } from '../../worker/history-fixtures.mjs';

const execute = promisify(execFile);
const source = 'Generated local workload';
const replaceable = new Set(['capital', 'lifecycle', 'policy', 'unknown']);

function slotSpecs(market, start) {
  return [0, 29, 58, 163, 259, 344, 485, 543].map((offset) => {
    const base = start + offset;
    const item = market.records.slice(base, base + 27).find(({ truth }, index) =>
      truth.status === 'canonical' && truth.logIndex === 0 && replaceable.has(truth.kind) && (base + index) % 313 >= 10);
    assert.ok(item, 'Choose an unused, canonical benchmark receipt slot.');
    const { truth, receipt } = item;
    return { key: truth.key, at: truth.at, revision: truth.revision, txHash: truth.txHash,
      block: receipt.blockNumber, blockHash: receipt.blockHash, original: receipt.logs };
  });
}

function normalized(logs) {
  return logs.map(({ logIndex, address, topics, data }) => [logIndex, address, topics, data]);
}

export async function seedHistoryScaleIncident(client, convex, benchmark, study) {
  assert.ok(benchmark.projectedFrom && benchmark.receiptsFrom && benchmark.mergedReceipts >= 10_000,
    'The sparse incident requires a joined full benchmark derivative.');
  const [market] = historyFixtures();
  const seed = createHash('sha256').update(`daiboon-alder-study-incident-v1/${benchmark.proofDigest}`).digest('hex');
  const slots = slotSpecs(market, 6_900 + (Number.parseInt(seed.slice(0, 8), 16) % 410));
  assert.equal(new Set(slots.map(({ revision }) => revision)).size, slots.length);
  const input = { seed, slots, market: { marketId: market.marketId, title: market.title, issuer: market.issuer,
    quote: market.records[0].receipt.logs[0].address } };
  const specification = join(study, 'scale-incident-slots.json');
  await writeFile(specification, JSON.stringify(input), { mode: 0o600 });
  const python = process.env.DAIBOON_V14_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const { stdout } = await execute(python, [resolve('operator-desk/tests/history_scale_incident.py'), specification], {
    env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' }, windowsHide: true, timeout: 30_000,
  });
  const { events, checkpoints, receipts, manifest } = JSON.parse(stdout);
  const query = (name, fields) => client.query(makeFunctionReference(name), {
    key: convex.deskKey, workspace: 'desk', ...fields,
  });
  const write = (name, fields) => client.mutation(makeFunctionReference(name), {
    key: convex.workerKey, workspace: 'desk', marketId: market.marketId, ...fields,
  });
  const prove = (event) => query('history:proof', { marketId: market.marketId, receiptWorkspace: 'desk',
    event, restricted: false });
  const { markets: [before] } = await query('history:overview', { marketIds: [market.marketId] });
  assert.equal(before?.receipts, market.records.length);
  assert.equal(before.nativeDesk, false);
  const pending = [];
  for (const [index, slot] of slots.entries()) {
    const proof = await prove(slot.key);
    assert.equal(proof?.transactionHash, slot.txHash);
    assert.equal(proof.blockHash, slot.blockHash);
    assert.equal(proof.block, slot.block);
    assert.equal(proof.revision, slot.revision);
    if (proof.verification === 'unverified') {
      assert.deepEqual(normalized(proof.logs), normalized(receipts[index].logs), 'Different retained incident at this slot.');
    } else {
      assert.equal(proof.verification, 'canonical');
      assert.deepEqual(normalized(proof.logs), normalized(slot.original));
      pending.push(receipts[index]);
    }
  }
  if (pending.length) await write('indexer:recordReceiptBatch', { receipts: pending });
  const { changed } = await write('history:ingest', { label: market.title, status: 'archived', source,
    latestRevision: market.latestRevision, indexedRevision: before.coverage.indexedRevision, events, checkpoints });
  const { markets: [after] } = await query('history:overview', { marketIds: [market.marketId] });
  assert.equal(after.receipts, before.receipts);
  assert.equal(after.nativeDesk, false);
  if (pending.length) {
    const remaining = new Set(market.records.map(({ receipt }) => receipt.transactionHash));
    let cursor = null;
    do {
      const page = await query('indexer:receipts', { key: convex.workerKey, marketId: market.marketId,
        paginationOpts: { cursor, numItems: 100 } });
      for (const { transactionHash } of page.page) assert.ok(remaining.delete(transactionHash), 'Unexpected source receipt.');
      cursor = page.isDone ? null : page.continueCursor;
    } while (cursor !== null);
    assert.equal(remaining.size, 0, 'The raw source still contains exactly the baseline hash set.');
  }
  await writeFile(join(study, 'scale-incident.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  console.log(`Study incident: ${changed} indexed records updated within ${after.receipts} retained source receipts.`);
}
