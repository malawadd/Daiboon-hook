// Run the production Python commission journal against an owned native backend.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { historyFixtures } from './history-fixtures.mjs';
import { startLocalConvex } from './start-local.mjs';

const scratch = resolve('.daiboon');
const smoke = process.argv.includes('--smoke');
await mkdir(scratch, { recursive: true });
const directory = await mkdtemp(join(scratch, 'commission-history-benchmark-'));
const convexDirectory = join(directory, 'convex');
const database = join(convexDirectory, 'workspace.sqlite3');
const source = join(directory, 'fixture.json');
const resultPath = join(directory, 'results.json');
const markets = historyFixtures(smoke ? { limit: 100 } : {});
const dataset = markets.map(({ marketId, title, issuer, records }) => ({ marketId, title, issuer,
  receipts: records.map(({ truth, receipt }) => ({ at: truth.at, revision: truth.revision,
    receipt: { ...receipt.receipt, logs: receipt.logs.map(({ logIndex, ...log }) => ({ ...log, index: logIndex })) },
  })),
}));
const hashes = dataset.flatMap(({ receipts }) => receipts.map(({ receipt }) => receipt.transactionHash));
if (!smoke) {
  assert.equal(dataset[0].receipts.length, 10_000);
  assert.equal(dataset.slice(1).reduce((sum, market) => sum + market.receipts.length, 0), 10_000);
}
const receiptIdentitySha256 = createHash('sha256').update(hashes.join('\n') + '\n').digest('hex');
await writeFile(source, JSON.stringify(dataset), { mode: 0o600 });
console.log(JSON.stringify({ directory, smoke, receiptIdentitySha256, receiptCount: hashes.length }));

const env = { ...process.env, DAIBOON_CONVEX_DATA_DIR: convexDirectory, DAIBOON_CONVEX_PORT: '0',
  DAIBOON_JOURNAL_NAMESPACE: 'commission-history-benchmark', DAIBOON_JOURNAL_DATA_DIR: directory,
  PYTHONUTF8: '1', PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1' };
delete env.DAIBOON_LEGACY_JOURNAL;
const starting = performance.now();
const convex = await startLocalConvex({ env });
const startupMs = Math.round(performance.now() - starting);
const beforeBytes = (await stat(database)).size;
try {
  Object.assign(env, { DAIBOON_CONVEX_URL: convex.url, DAIBOON_JOURNAL_KEY: convex.journalKey });
  const python = env.DAIBOON_V14_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const child = spawn(python, [resolve('worker/commission_history_benchmark.py'), source, resultPath], {
    env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true,
  });
  const [code] = await once(child, 'close');
  if (code !== 0) throw Error(`Commission history benchmark exited with code ${code}. Evidence remains at ${directory}`);
} finally {
  await convex.stop();
}
const result = JSON.parse(await readFile(resultPath, 'utf8'));
Object.assign(result, { receiptIdentitySha256, startupMs, sqliteBeforeBytes: beforeBytes,
  sqliteAfterBytes: (await stat(database)).size, smoke });
await writeFile(resultPath, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
