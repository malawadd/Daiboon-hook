import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { copyOfflineLegacy, overlaps } from './backup.mjs';
import { createWorkerClient, createWorkspaceClient } from './client.ts';
import { reconcileSavedMarket } from './main.ts';
import { startLocalConvex } from './start-local.mjs';
import { startV14Runtime } from '../runtime-v14/bridge.mjs';

const exec = promisify(execFile);
const project = fileURLToPath(new URL('../', import.meta.url));
const describeDatabase = `
import json, sqlite3, sys
from pathlib import Path

database = Path(sys.argv[1]).resolve()
with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as connection:
    if connection.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
        raise RuntimeError('Legacy commissioning database failed its integrity check.')
    tables = {name for (name,) in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    counts = {}
    for name in sorted(tables):
        if name != 'sqlite_sequence':
            quoted = '"' + name.replace('"', '""') + '"'
            counts[name] = connection.execute('SELECT COUNT(*) FROM ' + quoted).fetchone()[0]
    markets = []
    for (state,) in connection.execute('SELECT state FROM commissions ORDER BY id'):
        commission = json.loads(state)
        market = commission.get('market') or {}
        receipts = {}
        for entry in commission['history']:
            for receipt in entry.get('receipts', []):
                if receipt.get('mined') and not receipt.get('ephemeral') and receipt.get('canonical') is not False:
                    tx = receipt['transactionHash'].lower()
                    receipts[tx] = {'blockHash': receipt['blockHash'].lower(), 'blockNumber': receipt['blockNumber']}
        markets.append({'id': commission['id'], 'issuer': commission['request']['issuer'], 'status': commission['status'],
                        'revision': commission['revision'], 'poolId': market.get('poolId'),
                        'networkIdentity': market.get('networkIdentity'), 'receipts': receipts})
    pending = connection.execute("SELECT COUNT(*) FROM commission_commands WHERE status = 'pending'").fetchone()[0] if 'commission_commands' in tables else 0
    inflight = (database.parent / 'commissioning-chain' / 'inflight.json').is_file()
    print(json.dumps({'counts': counts, 'markets': markets, 'pending': pending, 'inflight': inflight}))
`;

async function readLegacyState(legacy, env) {
  const python = env.DAIBOON_V14_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  try {
    const { stdout } = await exec(python, ['-c', describeDatabase, join(legacy, 'desk-commissions.sqlite3')],
      { env, windowsHide: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
    return JSON.parse(stdout);
  } catch (error) {
    const lines = error.stderr?.trim().split(/\r?\n/);
    throw new Error(`Could not read the legacy commissioning journal. ${lines?.at(-1) ?? error.message}`, { cause: error });
  }
}

async function verifyMarket(desk, worker, expected) {
  const current = await desk.market(expected.id);
  const market = current?.snapshot?.market;
  if (current?.revision !== expected.revision || current.indexedRevision !== expected.revision ||
      current.snapshot?.request?.issuer !== expected.issuer || current.snapshot.status !== expected.status ||
      (market?.poolId ?? null) !== expected.poolId || (market?.networkIdentity ?? null) !== expected.networkIdentity) {
    throw new Error(`Copied commission ${expected.id} disagrees with the original market, issuer or revision.`);
  }
  let cursor = null;
  let indexed = 0;
  for (;;) {
    const result = await worker.receipts(expected.id, cursor);
    for (const receipt of result.page) {
      const previous = expected.receipts[receipt.transactionHash];
      if (!previous || receipt.verification !== 'canonical' || receipt.blockHash !== previous.blockHash || receipt.blockNumber !== previous.blockNumber) {
        throw new Error(`Saved receipt ${receipt.transactionHash} did not verify on the resumed chain.`);
      }
      indexed += 1;
    }
    if (result.isDone) break;
    cursor = result.continueCursor;
  }
  if (indexed !== Object.keys(expected.receipts).length) throw new Error(`Incomplete canonical receipt history for ${expected.id}.`);
  return { id: expected.id, issuer: expected.issuer, status: expected.status, revision: expected.revision,
    poolId: expected.poolId, networkIdentity: expected.networkIdentity, canonicalReceipts: indexed };
}

export async function migrateLegacy(input, output, env = process.env) {
  const source = resolve(input);
  const destination = resolve(output);
  if (overlaps(source, destination)) throw new Error('Use a fresh migration directory outside the legacy workspace.');
  const legacy = join(destination, 'v14');
  await mkdir(destination, { mode: 0o700 });
  const copiedFiles = await copyOfflineLegacy(source, legacy, env);
  const saved = await readLegacyState(legacy, env);
  if (saved.pending || saved.inflight) throw new Error('The legacy workspace has an interrupted command. Reconcile it in the old desk before migrating.');
  const runtimeOptions = { dataDir: legacy, cacheDir: join(legacy, 'sources'), port: 0, python: env.DAIBOON_V14_PYTHON, anvil: env.DAIBOON_V14_ANVIL };
  let runtime;
  let convex;
  try {
    convex = await startLocalConvex({ cwd: project, env: { ...env, DAIBOON_CONVEX_DATA_DIR: join(destination, 'convex') } });
    runtime = await startV14Runtime({ ...runtimeOptions, journal: { ...convex, namespace: env.DAIBOON_JOURNAL_NAMESPACE ?? 'desk' } });
    const health = await runtime.request('issuer', '/api/commission-runtime');
    const status = await health.json();
    if (!health.ok || !status.connected || status.chain_id !== 31337) throw new Error('Could not verify the copied private chain.');
    const desk = createWorkspaceClient({ url: convex.url, key: convex.deskKey });
    const worker = createWorkerClient({ url: convex.url, key: convex.workerKey, worker: `migration-${randomUUID()}` });
    const result = [];
    for (const expected of saved.markets) {
      await reconcileSavedMarket(worker, runtime.urls.issuer, expected.id);
      result.push(await verifyMarket(desk, worker, expected));
    }
    const journal = new ConvexHttpClient(convex.url, { logger: false });
    const scope = { key: convex.journalKey, namespace: env.DAIBOON_JOURNAL_NAMESPACE ?? 'desk' };
    const core = await journal.query(makeFunctionReference('commissionJournal:status'), scope);
    if (!core?.ready) throw Error('The commissioned market journal import did not finish.');
    const counts = { ...core.counts };
    const collections = Object.keys(saved.counts).filter(name => !(name in counts));
    if (collections.length) {
      const products = await journal.query(makeFunctionReference('productJournal:headers'), { ...scope, collections });
      for (const row of products) counts[row.collection] = row.importedCount;
    }
    for (const [table, count] of Object.entries(saved.counts)) {
      if (counts[table] !== count) throw new Error(`Convex import count differs for ${table}.`);
    }
    const evidence = { format: 'daiboon.legacy-migration.v1', migratedAt: new Date().toISOString(), chainId: 31337,
      copiedFiles, savedRows: saved.counts, markets: result };
    await writeFile(join(destination, 'migration.json'), `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    return evidence;
  } finally {
    try { await runtime?.close(); } finally { await convex?.stop(); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , from, to, extra] = process.argv;
  try {
    if (!from || !to || extra) throw new Error('Use node worker/migrate.mjs LEGACY_DATA_DIR NEW_WORKSPACE_DIR.');
    const result = await migrateLegacy(from, to);
    const receipts = result.markets.reduce((total, market) => total + market.canonicalReceipts, 0);
    console.log(`Migrated the workspace to ${resolve(to)}.`);
    console.log(`Markets ${result.markets.length} · canonical receipts ${receipts}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
