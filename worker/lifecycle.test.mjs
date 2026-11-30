import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { startV14Runtime } from '../runtime-v14/bridge.mjs';
import { startLocalConvex } from './start-local.mjs';
import { createWorkspaceClient } from './client.ts';
import { runWorker } from './main.ts';
import { createBackup, restoreBackup } from './backup.mjs';

async function dropProvisionResponse(runtime) {
  let dropped = false;
  const proxy = createServer(async (req, res) => {
    try {
      let body;
      if (req.method === 'POST') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        body = Buffer.concat(chunks).toString('utf8');
      }
      const response = await runtime.request('issuer', req.url, { method: req.method, body,
        headers: body ? { 'content-type': 'application/json' } : undefined });
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!dropped && req.url === '/api/commission-index-command' && JSON.parse(body).parameters.action === 'provision' && response.ok) {
        dropped = true;
        return res.destroy();
      }
      res.writeHead(response.status, { 'content-type': 'application/json' }).end(bytes);
    } catch (error) {
      res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise((done, reject) => proxy.once('error', reject).listen(0, '127.0.0.1', done));
  return { legacy: `http://127.0.0.1:${proxy.address().port}`, close: () => { proxy.close(); proxy.closeAllConnections(); },
    dropped: () => dropped };
}

const scratch = resolve('.daiboon');
await mkdir(scratch, { recursive: true });
const directory = await mkdtemp(resolve(scratch, 'convex-worker-test-'));
const env = { ...process.env, DAIBOON_CONVEX_DATA_DIR: resolve(directory, 'convex'), DAIBOON_V14_DATA_DIR: resolve(directory, 'v14') };
const runtimeOptions = { dataDir: resolve(directory, 'v14') };
const terms = { title: 'Worker lifecycle market', issuer: 'issuer', objective: 'Settle a synthetic conversion using private issuer funds.',
  asset_inventory: '100000000000', quote_inventory: '100000000000', flow_budget: '20000000000', service_budget: '1000000000',
  term_seconds: 86400, trade_size: '1000000000', direction: 'asset_to_quote', max_deploy_bps: 9500, fee_rights: 'issuer',
  exit_right: 'issuer_recall', reference: 'Declared one test quote unit per asset.' };
let runtime, convex, abort, worker, proxy, desk, market;
let commandCount = 0;
async function start(fault = false) {
  convex = await startLocalConvex({ env });
  runtime = await startV14Runtime({ ...runtimeOptions, journal: convex });
  if (fault) proxy = await dropProvisionResponse(runtime);
  desk = createWorkspaceClient({ url: convex.url, key: convex.deskKey });
  abort = new AbortController();
  worker = runWorker({ url: convex.url, key: convex.workerKey, legacy: proxy?.legacy ?? runtime.urls.issuer, signal: abort.signal });
}
async function stop() {
  abort?.abort();
  proxy?.close();
  proxy = undefined;
  try { await worker; } finally {
    try { await runtime?.close(); } finally { await convex?.stop(); }
  }
}
async function settled(command) {
  const done = await desk.waitForCommand(command.id, { timeoutMs: 150_000 });
  assert.equal(done?.state, 'succeeded', `${command.operation}: ${done?.detail ?? 'command unfinished'}`);
  commandCount += 1;
  return done;
}
async function act(action, role, parameters = {}) {
  const command = await desk.enqueue({ token: `worker-commission-${commandCount}`, operation: 'commission-action',
    marketId: market.id, expectedRevision: market.revision, parameters: { action, role, ...parameters } });
  const done = await settled(command);
  market = done.result;
  return done;
}

try {
  await start(true);
  await assert.rejects(startV14Runtime({ dataDir: resolve(directory, 'different-wallets'), journal: convex }), /matching.*checkpoint/i);
  const { title, ...fields } = terms;
  const draft = await desk.saveDraft({ title, fields, revision: 0, token: 'worker-draft-1', mode: 'guided', step: 5 });
  const create = await settled(await desk.submitDraft({ id: draft.id, revision: draft.revision, token: 'worker-submit-1' }));
  market = create.result;
  const direct = await runtime.request('issuer', '/api/commission-action', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: market.id, revision: market.revision, token: 'direct-provider-proposal',
      action: 'propose', role: 'operator3', offer_id: 'inventory', fee_claim: 'retainer' }) });
  assert.equal(direct.status, 200);
  market = await direct.json();
  await act('review', 'curator', { offer_id: 'range', decision: 'approve', rationale: 'The operating retainer fits the mandate.' });
  await act('select', 'issuer', { offer_id: 'range' });
  const funded = await act('provision', 'issuer');
  assert.equal(funded.attempts, 2);
  assert.equal(proxy.dropped(), true);
  assert.equal(market.history.filter(({ action }) => action === 'provision').length, 1);
  await act('accept', 'operator');
  await act('accept', 'fallback');
  await act('launch', 'issuer');
  await act('operate', 'operator');
  await act('quote', 'trader');
  await act('trade', 'trader', { minimum_out: market.last_quote.amountOut });
  const pair = { network: market.market.networkIdentity, token_in: market.market.contracts.asset.address,
    token_out: market.market.contracts.quote.address };
  const discovery = await runtime.request('trader', `/api/trader-markets?${new URLSearchParams(pair)}`);
  assert.equal(discovery.status, 200);
  const { markets: matches } = await discovery.json();
  assert.deepEqual(matches.map(({ id, customer_direction }) => [id, customer_direction]), [[market.id, 'asset_to_quote']]);
  const customerQuote = await runtime.request('trader', '/api/trader-quote', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...pair, amount: '1000000000' }) });
  assert.equal(customerQuote.status, 200);
  const ticket = await customerQuote.json();
  assert.equal(ticket.status, 'quoted');
  assert.equal(ticket.commission_id, market.id);
  assert.equal(ticket.customer_direction, 'asset_to_quote');
  const trader = createWorkspaceClient({ url: convex.url, key: convex.deskKey, actor: 'trader' });
  const trade = await settled(await trader.enqueue({ operation: 'trader-order', marketId: ticket.commission_id,
    token: `trader-quote-${ticket.id}`, parameters: { quote_id: ticket.id, minimum_out: ticket.amount_out } }));
  assert.equal(trade.actor, 'trader');
  assert.equal(trade.marketId, market.id);
  assert.equal(trade.result.verified_at_execution, true);
  const afterOrder = await runtime.request('issuer', `/api/commission?id=${market.id}`);
  assert.equal(afterOrder.status, 200);
  market = await afterOrder.json();
  const indexPage = await runtime.request('issuer', `/api/commission-index?id=${market.id}&after=0`);
  assert.equal(indexPage.status, 200);
  const { snapshot, history } = await indexPage.json();
  assert.equal(snapshot.revision, market.revision);
  assert.equal(Object.hasOwn(snapshot, 'history'), false);
  assert.deepEqual(history, market.history.slice(0, 8));
  const indexTail = await runtime.request('issuer', `/api/commission-index?id=${market.id}&after=8&through=${market.revision}`);
  assert.equal(indexTail.status, 200);
  assert.deepEqual((await indexTail.json()).history, market.history.slice(8));
  const checkpoint = await desk.market(market.id);
  assert.equal(checkpoint.indexedRevision, market.revision);
  assert(checkpoint.events.length > 0 && checkpoint.receipts.every(({ verification }) => verification === 'canonical'));
  const backup = resolve(directory, 'backup');
  await assert.rejects(createBackup(backup, env), /already open/);
  await stop();
  await createBackup(backup, env);
  const restored = await restoreBackup(backup, resolve(directory, 'restored'));
  env.DAIBOON_CONVEX_DATA_DIR = resolve(restored, 'convex');
  runtimeOptions.dataDir = resolve(restored, 'v14');
  await start();
  assert.equal((await desk.command(funded.id)).result.market.poolId, market.market.poolId);
  assert.deepEqual(await desk.market(market.id), checkpoint);
  const operator = market.market.vault.operator;
  const pool = market.market.poolId;
  await act('outage', 'issuer', { rationale: 'The primary operator is unavailable.' });
  await act('replace', 'issuer');
  assert.notEqual(market.market.vault.operator, operator);
  assert.equal(market.market.poolId, pool);
  await act('end', 'issuer');
  await act('close', 'issuer');
  assert.equal(market.market.balances.vault.asset, '0');
  assert.equal(market.market.balances.vault.quote, '0');
  const owed = market.service.agreements.filter(({ claimable }) => BigInt(claimable) > 0n);
  assert(owed.length > 0);
  assert.equal(market.status, 'recovered');
  for (const agreement of owed) await act('claim', agreement.role, { agreement_id: String(agreement.id) });
  assert.equal(market.status, 'closed');
  assert.equal(market.service.escrow_balance, '0');
  assert.equal(market.service.unpaid, '0');
  console.log(`Passed ${commandCount} durable commands, one dropped response, and a verified backup restore with canonical events.`);
} finally {
  await stop();
}
