import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdtemp, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { startV14Runtime } from '../runtime-v14/bridge.mjs';
import { createWorkspaceClient } from './client.ts';
import { startLocalConvex } from './start-local.mjs';

const scratch = resolve('.daiboon');
await mkdir(scratch, { recursive: true });
const directory = await mkdtemp(resolve(scratch, 'concurrent-worker-test-'));
const traceFile = resolve(directory, 'native-timing.ndjson');
const traceModule = resolve(directory, 'native-timing.mjs');
const holdWriter = resolve(directory, 'hold-first-transaction');
const broadcast = resolve(directory, 'first-transaction-broadcast');
await writeFile(traceModule, `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
if (process.argv[1]?.endsWith('chain.mjs')) {
  const emit = (phase) => appendFileSync(${JSON.stringify(traceFile)}, JSON.stringify({
    phase, pid: process.pid, readonly: process.argv.includes('--read-only')
  }) + '\\n');
  emit('start');
  process.on('exit', () => emit('end'));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    const result = await originalFetch(input, options);
    const hold = ${JSON.stringify(holdWriter)};
    if (existsSync(hold) && options?.body) {
      const request = JSON.parse(Buffer.from(options.body).toString());
      if ([request].flat().some(({ method }) => method === 'eth_sendRawTransaction')) {
        writeFileSync(${JSON.stringify(broadcast)}, 'broadcast');
        while (existsSync(hold)) await delay(25);
      }
    }
    return result;
  };
}
`);
await writeFile(traceFile, '');

const terms = {
  objective: 'Settle a synthetic conversion from an isolated issuer inventory.',
  asset_inventory: '100000000000', quote_inventory: '100000000000', flow_budget: '20000000000',
  service_budget: '1000000000', term_seconds: 86400, trade_size: '1000000000',
  direction: 'asset_to_quote', max_deploy_bps: 9500, fee_rights: 'issuer', exit_right: 'issuer_recall',
  reference: 'One synthetic quote unit per test asset.',
};
const sessions = [];
let runtime, convex, proxy, desk, experiment;

function parallelDispatch(action, wait = true) {
  let release;
  const gate = new Promise((done) => { release = done; });
  const requests = new Set();
  experiment = { action, gate, requests, release, wait };
  return experiment;
}

async function startProxy() {
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      const stage = experiment;
      if (stage && request.url === '/api/commission-index-command') {
        const { parameters: command } = JSON.parse(body);
        if (command.action === stage.action) {
          stage.requests.add(command.id);
          if (stage.wait) await stage.gate;
        }
      }
      const upstream = await runtime.request('issuer', request.url, { method: request.method,
        body: body || undefined, headers: body ? { 'content-type': 'application/json' } : undefined });
      response.writeHead(upstream.status, { 'Content-Type': 'application/json' });
      response.end(await upstream.text());
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: error.message }));
    }
  });
  await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
  return server;
}

function startWorker() {
  const child = spawn(process.execPath, ['--experimental-strip-types', resolve('worker/main.ts')], {
    env: { ...process.env, DAIBOON_CONVEX_URL: convex.url, DAIBOON_WORKER_KEY: convex.workerKey,
      DAIBOON_LEGACY_URL: `http://127.0.0.1:${proxy.address().port}` },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true,
  });
  const done = new Promise((complete) => child.once('exit', complete));
  sessions.push({ child, done });
}

async function stopWorkers() {
  experiment?.release();
  for (const { child } of sessions) if (child.connected) child.send('shutdown');
  for (const { child, done } of sessions.splice(0)) {
    await Promise.race([done, delay(15_000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

async function completed(entry) {
  const command = await desk.waitForCommand(entry.id, { timeoutMs: 120_000, intervalMs: 100 });
  assert.equal(command?.state, 'succeeded', command?.detail ?? entry.id);
  assert.equal(command.attempts, 1);
  return command.result;
}

async function action(market, name, role, parameters = {}) {
  return desk.enqueue({ token: `concurrent-${name}-${market.id}-${market.revision}`, operation: 'commission-action',
    marketId: market.id, expectedRevision: market.revision, parameters: { action: name, role, ...parameters } });
}

async function audit(stage, markets) {
  const expires = Date.now() + 15_000;
  while (stage.requests.size < markets.length && Date.now() < expires) await delay(25);
  assert.deepEqual(stage.requests, new Set(markets.map(({ id }) => id)));
  const view = await desk.read();
  assert.deepEqual(new Set(view.commands.filter(({ state }) => state === 'running').map(({ marketId }) => marketId)), stage.requests);
}

async function waitForBroadcast() {
  const expires = Date.now() + 20_000;
  while (Date.now() < expires) {
    try { await access(broadcast); return; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await delay(25);
  }
  throw new Error('The first commissioning transaction did not reach private Anvil.');
}

async function traces() {
  const records = (await readFile(traceFile, 'utf8')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  await writeFile(traceFile, '');
  return records;
}

async function rpc(method, params = []) {
  const response = await fetch(runtime.rpcUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  assert.equal(response.status, 200);
  const packet = await response.json();
  assert.equal(packet.error, undefined);
  return packet.result;
}

try {
  convex = await startLocalConvex({ env: { ...process.env, DAIBOON_CONVEX_DATA_DIR: resolve(directory, 'convex'),
    DAIBOON_CONVEX_PORT: '0' } });
  desk = createWorkspaceClient({ url: convex.url, key: convex.deskKey });
  const priorNodeOptions = process.env.NODE_OPTIONS;
  try {
    process.env.NODE_OPTIONS = [priorNodeOptions, `--import=${pathToFileURL(traceModule).href}`].filter(Boolean).join(' ');
    runtime = await startV14Runtime({ dataDir: resolve(directory, 'v14'), journal: convex });
  } finally {
    if (priorNodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = priorNodeOptions;
  }
  proxy = await startProxy();
  startWorker();
  startWorker();

  const requested = await Promise.all(['issuer', 'issuer2'].map(async (issuer) => completed(await desk.enqueue({
    operation: 'commissions', token: `concurrent-create-${issuer}`,
    parameters: { ...terms, title: `Concurrent market for ${issuer}`, issuer },
  }))));
  async function select(market) {
    const reviewed = await completed(await action(market, 'review', 'curator', { offer_id: 'range', decision: 'approve',
      rationale: 'The funded reserve and retainer meet the mandate.' }));
    return completed(await action(reviewed, 'select', reviewed.request.issuer, { offer_id: 'range' }));
  }

  const firstSelected = await select(requested[0]);
  await writeFile(holdWriter, '');
  const provisioning = parallelDispatch('provision', false);
  const firstFunding = await action(firstSelected, 'provision', firstSelected.request.issuer);
  await waitForBroadcast();
  let readFinished = false;
  const committedHead = rpc('eth_getBlockByNumber', ['latest', false]).then((block) => {
    readFinished = true;
    return block;
  });
  const secondSelected = await select(requested[1]);
  const secondFunding = await action(secondSelected, 'provision', secondSelected.request.issuer);
  await audit(provisioning, [firstSelected, secondSelected]);
  await assert.rejects(desk.enqueue({ operation: 'operations-refresh', token: 'same-market-conflict',
    parameters: { id: firstSelected.id, revision: firstSelected.revision } }), /awaiting reconciliation/);
  const replay = await action(firstSelected, 'provision', firstSelected.request.issuer);
  assert.equal(replay.id, firstFunding.id);
  assert.equal(readFinished, false, 'Published RPC must wait for the committed head');
  await unlink(holdWriter);
  const funded = await Promise.all([firstFunding, secondFunding].map(completed));
  const guarded = await committedHead;
  assert(funded.some(({ market }) => market.blockHash === guarded.hash));
  experiment = undefined;
  const writes = await traces();
  assert.deepEqual(writes.map(({ phase, readonly }) => [phase, readonly]),
    [['start', false], ['end', false], ['start', false], ['end', false]]);
  assert.equal(funded[0].market.networkIdentity, funded[1].market.networkIdentity);
  assert.notEqual(funded[0].market.poolId, funded[1].market.poolId);
  assert.notEqual(funded[0].market.balances.vault.address, funded[1].market.balances.vault.address);
  assert(funded.every(({ market }) => market.flags.funded));

  const refreshing = parallelDispatch('refresh');
  const refreshingCommands = await Promise.all(funded.map((market) => action(market, 'refresh', market.request.issuer)));
  await audit(refreshing, funded);
  refreshing.release();
  const refreshed = await Promise.all(refreshingCommands.map(completed));
  experiment = undefined;
  const reads = await traces();
  assert.deepEqual(reads.map(({ phase, readonly }) => [phase, readonly]),
    [['start', true], ['start', true], ['end', true], ['end', true]]);
  const head = await rpc('eth_getBlockByNumber', ['latest', false]);
  for (const [index, market] of refreshed.entries()) {
    assert.equal(market.revision, funded[index].revision + 1);
    assert.equal(market.market.blockHash, head.hash);
    const indexed = await desk.market(market.id);
    assert.equal(indexed.indexedRevision, market.revision);
    assert(indexed.receipts.length > 0 && indexed.receipts.every(({ verification }) => verification === 'canonical'),
      `Market ${market.id} has receipt states ${indexed.receipts.map(({ verification }) => verification).join(', ')}`);
  }
  await stopWorkers();
  await runtime.close();
  runtime = await startV14Runtime({ dataDir: resolve(directory, 'v14'), journal: convex });
  assert.equal((await rpc('eth_getBlockByNumber', ['latest', false])).hash, head.hash);
  for (const market of refreshed) {
    const response = await runtime.request('issuer', `/api/commission?id=${market.id}`);
    assert.equal(response.status, 200);
    const persisted = await response.json();
    assert.equal(persisted.revision, market.revision);
    const provision = persisted.history.find(({ action }) => action === 'provision');
    assert.equal(persisted.history.filter(({ action }) => action === 'provision').length, 1);
    for (const saved of provision.receipts) {
      assert.equal((await rpc('eth_getTransactionReceipt', [saved.transactionHash])).blockHash, saved.blockHash);
    }
  }
  console.log('Two workers processed distinct markets on one private chain. Review and selection committed during provisioning. Both funded pools and their receipts survived restart, same-market overlap was rejected, and native refreshes ran simultaneously.');
} finally {
  await unlink(holdWriter).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  await stopWorkers();
  proxy?.close();
  proxy?.closeAllConnections();
  await runtime?.close();
  await convex?.stop();
}
