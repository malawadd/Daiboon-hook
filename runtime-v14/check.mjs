import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startV14Runtime } from './bridge.mjs';
import { startLocalConvex } from '../worker/start-local.mjs';

const folder = await mkdtemp(join(tmpdir(), 'daiboon-v14-check-'));
let runtime, convex;

async function json(role, path, body, additionalHeaders = {}) {
  const response = await runtime.request(role, `/api/${path}`, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...additionalHeaders },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
  const text = await response.text();
  assert.ok(response.ok, `${role}/${path}: ${response.status} ${text}`);
  return { value: JSON.parse(text), text };
}

async function rpc(method, params = []) {
  const response = await fetch(runtime.rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const result = await response.json();
  assert.ok(!result.error, `${method}: ${JSON.stringify(result.error)}`);
  return result.result;
}

async function launchCompanions() {
  for (const workspace of ['base', 'safe']) {
    const { value } = await json('issuer', 'integration-launch', { workspace });
    assert.ok(['starting', 'ready'].includes(value.state));
  }
  for (let attempt = 0; attempt < 90; attempt += 1) {
    const { value } = await json('issuer', 'integrations');
    assert.equal(value.steps.length, 57);
    assert.equal(value.capture.retained_transactions, 74);
    if (Object.values(value.companions).every(({ state }) => state === 'ready')) return value;
    for (const companion of Object.values(value.companions)) assert.notEqual(companion.state, 'failed', companion.detail);
    await delay(1000);
  }
  throw new Error('Companion desks did not become ready');
}

try {
  convex = await startLocalConvex({ env: { ...process.env, DAIBOON_CONVEX_DATA_DIR: join(folder, 'convex') } });
  runtime = await startV14Runtime({ dataDir: folder, journal: convex });
  const { value: chain } = await json('issuer', 'commission-runtime');
  assert.deepEqual(chain, { connected: true, chain_id: 31337 });
  const { value: rights } = await json('issuer', 'commission-adapters');
  assert.deepEqual(rights.profiles.map(({ id }) => id), ['flaunch', 'doppler', 'managed-v11']);
  for (const path of ['primary-sample', 'incumbent-sample', 'incumbent-adjacent']) await json('issuer', path);
  for (const [role, path] of [['issuer', '/downloads/fork-receipts.zip'], ['supplier', '/supplier-kit.zip'], ['trader', '/customer-wallet.zip']]) {
    const response = await runtime.request(role, path);
    assert.ok(response.ok, `${role}${path}: ${response.status}`);
    assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 2).toString(), 'PK');
  }
  const unauthorized = await runtime.request('supplier', '/api/supplier-request');
  assert.equal(unauthorized.status, 403);

  const integrated = await launchCompanions();
  const { value: sample } = await json('issuer', `integration-step?id=${integrated.steps[0].id}`);
  assert.equal(sample.id, integrated.steps[0].id);
  const { value: base } = await json('base', 'status');
  assert.equal(base.forkBlock, 61216337);
  assert.equal(base.setup.available, true);
  const malformedJob = await runtime.request('base', '/api/jobs', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-omo-csrf': base.csrfToken }, body: '{}'
  });
  assert.equal((await malformedJob.json()).error.code, 'REQUEST_ID');
  const observation = { requestId: 'base-offline-journal-check', action: 'state', params: {} };
  const baseHeaders = { 'x-omo-csrf': base.csrfToken };
  const submitted = (await json('base', 'jobs', observation, baseHeaders)).value.job;
  const replayed = (await json('base', 'jobs', observation, baseHeaders)).value.job;
  assert.equal(replayed.id, submitted.id);
  assert.equal(replayed.replayed, true);
  const retained = (await json('base', 'jobs/' + submitted.id)).value.job;
  assert.deepEqual(retained.payload, observation);

  const { value: safe } = await json('safe', 'status');
  assert.equal(safe.chain.chain_id, 31337);
  assert.match(safe.safe_sponsor, /^0x[\da-f]{40}$/);
  const { value: card } = await json('safe', `market-card?id=${safe.journey_demo.offer_id}`);
  const { direction, amount_in, quote } = card.payload.service;
  const minimum_out = card.payload.service.minimum_out ?? (BigInt(quote.amount_out) * 9950n / 10000n).toString();
  const sender = safe.roles.customer;
  const { value: order } = await json('safe', 'customer-order', {
    offer_id: card.id, sender, direction, amount_in, minimum_out,
    valid_for_seconds: 1200, require_onchain_expiry: true
  });
  assert.ok(order.payload.venues.hook.eligible);
  const { value: plan } = await json('safe', 'customer-plan', { order_id: order.id, venue: 'hook' });
  assert.deepEqual(plan.payload.preflight.blockers, []);
  const { value: execution } = await json('safe', 'execute-local', { plan_id: plan.id });
  const end = Math.max(...execution.payload.receipts.map(({ receipt }) => Number(receipt.blockNumber)));
  const start = safe.journey_demo.start_block;
  const wallets = [sender];
  await json('safe', 'ledger/sync', { start_block: start, end_block: end, wallets });
  const provenance = { mandate_id: safe.journey_demo.mandate_id, revision: safe.journey_demo.revision,
    start_block: start, end_block: end, wallets, venue: 'hook' };
  const statement = await json('safe', 'statement', provenance);
  assert.equal(statement.value.statement.reconciliation.endpoint_checks_pass, true);
  const restore = JSON.stringify(provenance).slice(0, -1) + ',"envelope":' + statement.text + '}';
  assert.equal((await json('safe', 'statement/restore', restore)).value.sha256, statement.value.sha256);
  const { value: outcome } = await json('safe', 'journey-outcome', { order_id: order.id, plan_id: plan.id,
    execution_id: execution.id, statement_sha256: statement.value.sha256 });
  assert.ok(BigInt(outcome.payload.outcome.customer.delivered_raw) >= BigInt(minimum_out));

  const { value: withdrawal } = await json('safe', 'actions', { action: 'withdraw_all', venue: 'hook', sender: safe.safe_sponsor });
  assert.deepEqual(withdrawal.payload.preflight.blockers, []);
  await json('safe', 'safe-batch', { plan_id: withdrawal.id, safe_address: safe.safe_sponsor });
  const { value: closed } = await json('safe', 'execute-local', { plan_id: withdrawal.id });
  assert.equal(closed.payload.receipts[0].receipt.status, '0x1');
  assert.equal(BigInt(closed.payload.after.market.ledger.owner0), 0n);
  assert.equal(BigInt(closed.payload.after.market.ledger.owner1), 0n);

  const current = await rpc('eth_getBlockByNumber', ['latest', false]);
  await rpc('evm_setNextBlockTimestamp', [Math.floor(Date.now() / 1000) + 3600]);
  await rpc('evm_mine');
  const token = 'bundle-restart-owner';
  const { value: owner } = await json('issuer', 'issuer-accounts', { name: 'Bundle restart issuer', token });
  const before = await rpc('eth_getBlockByNumber', ['latest', false]);
  assert.ok(Number(before.timestamp) > Number(current.timestamp));
  await runtime.close();
  runtime = await startV14Runtime({ dataDir: folder, journal: convex });
  const restored = await rpc('eth_getBlockByNumber', ['latest', false]);
  assert.equal(restored.hash, before.hash);
  const pending = await rpc('eth_getBlockByNumber', ['pending', false]);
  assert.ok(Number(pending.timestamp) > Number(restored.timestamp));
  const { value: owners } = await json('issuer', 'issuer-accounts');
  assert.ok(owners.accounts.some((candidate) => candidate.address === owner.address));
  const files = await readdir(folder, { recursive: true });
  const businessFiles = files.filter(file => !/^(sources|convex)[\\/]/.test(file) && /\.sqlite3(?:$|-)/.test(file));
  assert.deepEqual(businessFiles, [], 'Managed issuer, Safe and Base journals must persist exclusively in Convex.');
  console.log('V14 bundle verified: role isolation, rights and captures, Base HTTP, Safe settlement, statement restore, Safe recovery and issuer restart.');
} finally {
  await runtime?.close();
  await convex?.stop();
  await rm(folder, { recursive: true, force: true, maxRetries: 3 });
}
