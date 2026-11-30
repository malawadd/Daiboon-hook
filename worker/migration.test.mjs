import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startV14Runtime } from '../runtime-v14/bridge.mjs';
import { startLocalConvex } from './start-local.mjs';
import { createWorkspaceClient } from './client.ts';
import { runWorker } from './main.ts';
import { migrateLegacy } from './migrate.mjs';

const scratch = resolve('.daiboon');
await mkdir(scratch, { recursive: true });
const directory = await mkdtemp(resolve(scratch, 'legacy-migration-test-'));
const source = join(directory, 'legacy');
const destination = join(directory, 'desktop');
const cacheDir = join(directory, 'verified-sources');
const body = {
  title: 'Legacy issuer market', objective: 'Private migration fixture', asset_inventory: '100000000000',
  quote_inventory: '100000000000', flow_budget: '20000000000', service_budget: '1000000000',
  term_seconds: 86400, trade_size: '1000000000', direction: 'asset_to_quote', max_deploy_bps: 9500,
  fee_rights: 'issuer', exit_right: 'issuer_recall', reference: 'One quote unit per asset', token: 'legacy-market-request',
};

let runtime, convex, worker, stop;
let market;
const checksum = async (file) => createHash('sha256').update(await readFile(join(source, file))).digest('hex');

async function call(role, path, body, authorization) {
  const headers = new Headers(body ? { 'content-type': 'application/json' } : undefined);
  if (authorization) headers.set('authorization', `Bearer ${authorization}`);
  const response = await runtime.request(role, `/api/${path}`, { method: body ? 'POST' : 'GET', headers,
    body: body ? JSON.stringify(body) : undefined });
  const result = await response.json();
  assert(response.ok, `${path}: ${result.error ?? response.status}`);
  return result;
}

async function act(action, role, parameters = {}) {
  market = await call('issuer', 'commission-action', { id: market.id, revision: market.revision, token: `legacy-${market.revision}`,
    action, role, ...parameters });
}

try {
  runtime = await startV14Runtime({ dataDir: source, cacheDir, legacyJournal: true });
  const owner = await call('issuer', 'issuer-accounts', { name: 'Migration Test Capital Owner', token: 'legacy-owner-enrollment' });
  market = await call('issuer', 'commissions', { ...body, issuer: owner.role });
  const initial = market;
  await act('review', 'curator', { offer_id: 'range', decision: 'approve', rationale: 'Retainer and risk terms match the request.' });
  const originalReview = market;
  await act('select', owner.role, { offer_id: 'range' });
  await act('provision', owner.role);
  const invite = await call('issuer', 'supplier-invitations', { id: market.id, provider_wallet: market.market.roles.operator,
    label: 'Migration supplier' });
  const beforeSupplier = await call('supplier', 'supplier-request', undefined, invite.token);
  const supplierOrigin = runtime.urls.supplier;
  const pool = market.market.poolId;
  const savedReceipts = market.history.flatMap(({ receipts }) => receipts ?? []).filter(({ mined, ephemeral }) => mined && !ephemeral);
  await runtime.close();
  runtime = undefined;
  const sourceDb = await checksum('desk-commissions.sqlite3');
  const sourceChain = await checksum('commissioning-chain/chain.json');
  const evidence = await migrateLegacy(source, destination);
  assert.equal(evidence.savedRows.issuer_accounts, 1);
  assert.equal(evidence.savedRows.supplier_invitations, 1);
  assert.equal(evidence.markets[0].canonicalReceipts, savedReceipts.length);
  assert.equal(evidence.markets[0].poolId, pool);
  assert.equal(await checksum('desk-commissions.sqlite3'), sourceDb);
  assert.equal(await checksum('commissioning-chain/chain.json'), sourceChain);

  const restored = join(destination, 'v14');
  for (const file of await readdir(restored)) {
    if (/\.sqlite3(?:-(?:shm|wal|journal))?$/.test(file)) await rename(join(restored, file), join(restored, file + '.imported'));
  }
  convex = await startLocalConvex({ env: { ...process.env, DAIBOON_CONVEX_DATA_DIR: join(destination, 'convex') } });
  runtime = await startV14Runtime({ dataDir: restored, journal: convex });
  assert.equal(runtime.urls.supplier, supplierOrigin);
  assert.deepEqual(await call('supplier', 'supplier-request', undefined, invite.token), { ...beforeSupplier, signed_receipts: [] });
  assert.deepEqual((await call('issuer', 'issuer-accounts')).accounts.find(({ role }) => role === owner.role), owner);
  const desk = createWorkspaceClient({ url: convex.url, key: convex.deskKey });
  stop = new AbortController();
  worker = runWorker({ url: convex.url, key: convex.workerKey, legacy: runtime.urls.issuer, signal: stop.signal });
  const { token, ...parameters } = { ...body, issuer: owner.role };
  const reused = await desk.enqueue({ token, operation: 'commissions', parameters: { ...parameters, title: 'Modified before replay' } });
  const rejected = await desk.waitForCommand(reused.id, { timeoutMs: 30_000 });
  assert.equal(rejected?.state, 'failed');
  assert.equal(rejected.httpStatus, 409);
  const queued = await desk.enqueue({ token, operation: 'commissions', parameters });
  const replay = await desk.waitForCommand(queued.id, { timeoutMs: 30_000 });
  assert.equal(replay?.state, 'succeeded');
  assert.deepEqual(replay.result, initial);
  await assert.rejects(desk.enqueue({ token, operation: 'commissions', parameters: { ...parameters, title: 'Changed legacy terms' } }), /identifies different inputs/);
  assert.equal((await call('issuer', 'commissions')).requests.length, 1);
  const oldReview = { operation: 'commission-action', marketId: market.id, expectedRevision: 1,
    parameters: { action: 'review', role: 'curator', offer_id: 'range', decision: 'approve', rationale: 'Retainer and risk terms match the request.' } };
  const duplicateReview = await desk.enqueue({ ...oldReview, token: 'legacy-1' });
  const replayedReview = await desk.waitForCommand(duplicateReview.id, { timeoutMs: 30_000 });
  assert.equal(replayedReview?.state, 'succeeded');
  assert.deepEqual(replayedReview.result, originalReview);
  const staleReview = await desk.enqueue({ ...oldReview, token: 'fresh-stale-review' });
  const refused = await desk.waitForCommand(staleReview.id, { timeoutMs: 30_000 });
  assert.equal(refused?.state, 'failed');
  assert.equal(refused.httpStatus, 409);
  market = await call('issuer', `commission?id=${market.id}`);
  await act('accept', 'operator');
  await act('accept', 'fallback');
  await act('launch', owner.role);
  assert.equal(market.status, 'active');
  assert.equal(market.market.poolId, pool);
  assert.equal(market.market.policy.issuer.toLowerCase(), owner.address.toLowerCase());
  assert.deepEqual((await desk.command(duplicateReview.id)).result, originalReview);
  assert(!(await readdir(restored)).some((file) => file.endsWith('.sqlite3')), 'Live execution recreated a business SQLite file.');
  console.log(`Migrated a named issuer, its existing supplier invitation and ${savedReceipts.length} canonical receipts. The restored issuer launched the same pool.`);
} finally {
  stop?.abort();
  try { await worker; } finally {
    try { await runtime?.close(); } finally { await convex?.stop(); }
  }
}
