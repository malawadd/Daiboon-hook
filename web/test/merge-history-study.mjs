// Combine independently written receipt and projection benchmark stores for a read-only browser study.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { startLocalConvex } from '../../worker/start-local.mjs';

const [projectionPath, rawPath] = process.argv.slice(2);
const execute = promisify(execFile);
const cli = resolve('node_modules/convex/bin/main.js');
const tableNames = ['historyMarkets', 'historyGroups', 'historyDays', 'historySlices',
  'historyEvents', 'historyLinks', 'historyCheckpoints'];
assert.ok(projectionPath && rawPath, 'Supply completed projection and source receipt benchmark directories.');
const results = (path) => readFile(join(path, 'results.json'), 'utf8').then(JSON.parse);
const [projection, raw] = await Promise.all([results(projectionPath), results(rawPath)]);
assert.equal(projection.proofDigest, raw.proofDigest, 'The two stores must have identical labeled input.');
assert.ok(projection.tests.some(({ name }) => name.startsWith('enumerate every')));
assert.ok(raw.tests.some(({ name, receipts }) => name.startsWith('write source receipts') && receipts > 0));

const scratch = resolve('.daiboon');
await mkdir(scratch, { recursive: true });
const study = await mkdtemp(join(scratch, 'history-benchmark-combined-'));
const source = join(study, 'projection.zip');
const filtered = join(study, 'projection-tables.zip');
const rawDirectory = resolve(rawPath, 'convex');
const projectionDirectory = resolve(projectionPath, 'convex');
const destination = join(study, 'convex');
await cp(rawDirectory, destination, { recursive: true, errorOnExist: true });

async function withConvex(directory, run) {
  const server = await startLocalConvex({ env: { ...process.env, DAIBOON_CONVEX_DATA_DIR: directory, DAIBOON_CONVEX_PORT: '0' } });
  try {
    const access = JSON.parse(await readFile(join(directory, 'access.json'), 'utf8'));
    const env = { ...process.env, CI: '1', CONVEX_SELF_HOSTED_URL: server.url, CONVEX_SELF_HOSTED_ADMIN_KEY: access.adminKey };
    for (const key of ['CONVEX_DEPLOYMENT', 'CONVEX_DEPLOY_KEY']) delete env[key];
    const command = (...args) => execute(process.execPath, [cli, ...args], { env, windowsHide: true, timeout: 360_000 });
    await run(command, server);
  } finally {
    await server.stop();
  }
}

await withConvex(projectionDirectory, (command) => command('export', '--path', source));
const filterZip = `
import sys, zipfile
source, target, *tables = sys.argv[1:]
with zipfile.ZipFile(source) as original, zipfile.ZipFile(target, 'w', compression=zipfile.ZIP_DEFLATED) as scoped:
    for info in original.infolist():
        if info.filename.split('/')[0] in tables:
            scoped.writestr(info.filename, original.read(info.filename))
    paths = {name for name in scoped.namelist() if name.endswith('/documents.jsonl')}
    assert paths == {f'{table}/documents.jsonl' for table in tables}, paths
`;
await execute(process.env.DAIBOON_V14_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
  ['-c', filterZip, source, filtered, ...tableNames], { windowsHide: true, timeout: 120_000 });

await withConvex(destination, async (command, server) => {
  await command('import', '--replace', '--yes', filtered);
  const client = new ConvexHttpClient(server.url, { logger: false });
  const answerKey = await readFile(join(projectionPath, 'answer-key.json'), 'utf8');
  const key = JSON.parse(answerKey);
  const expected = key.reduce((n, market) => n + market.records.length, 0);
  const overview = await client.query(makeFunctionReference('history:overview'), { key: server.deskKey, workspace: 'desk',
    marketIds: key.map(({ marketId }) => marketId) });
  assert.equal(overview.markets.reduce((n, market) => n + market.receipts, 0), expected);
  for (const expectedMarket of key) {
    const { marketId, records } = expectedMarket;
    const receipt = records.find(({ status }) => status === 'canonical');
    const event = await client.query(makeFunctionReference('history:event'), {
      key: server.deskKey, workspace: 'desk', marketId, event: receipt.key,
    });
    assert.equal(event.event.txHash, receipt.txHash);
    const rawPage = await client.query(makeFunctionReference('indexer:receipts'), {
      key: server.workerKey, workspace: 'desk', marketId, paginationOpts: { cursor: null, numItems: 64 },
    });
    assert.ok(rawPage.page.some(({ transactionHash }) => transactionHash === receipt.txHash));
  }
  await writeFile(join(study, 'results.json'), JSON.stringify({ ...projection, projectedFrom: resolve(projectionPath),
    receiptsFrom: resolve(rawPath), mergedReceipts: expected, projectionOnly: false, rawOnly: false }, null, 2) + '\n');
  await writeFile(join(study, 'answer-key.json'), answerKey, { mode: 0o600 });
  console.log(`Verified ${expected} projected receipts with their corresponding source store in ${study}`);
});
