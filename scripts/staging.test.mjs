import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:https';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { startLocalConvex } from '../worker/start-local.mjs';
import { createWorkspaceClient } from '../worker/client.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const exec = promisify(execFile);
await access(resolve(root, 'web/build/handler.js'));
const data = resolve(root, '.daiboon');
await mkdir(data, { recursive: true, mode: 0o700 });
const scratch = await mkdtemp(resolve(data, 'staging-test-'));
const certificate = join(scratch, 'test-ca.pem');
const privateKey = join(scratch, 'test-tls.key');
const gitOpenSSL = join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git', 'usr', 'bin', 'openssl.exe');
const openssl = process.env.DAIBOON_TEST_OPENSSL ?? (process.platform === 'win32' && existsSync(gitOpenSSL) ? gitOpenSSL : 'openssl');
await exec(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=Daiboon staging test',
  '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', privateKey, '-out', certificate], { windowsHide: true });
const tls = { key: await readFile(privateKey), cert: await readFile(certificate) };
const children = [];
const gateways = [];

async function edge(handler) {
  const server = createServer(tls, handler);
  if (handler.upgrade) server.on('upgrade', handler.upgrade);
  gateways.push(server);
  await new Promise((done, reject) => server.once('error', reject).listen(0, '127.0.0.1', done));
  return `https://127.0.0.1:${server.address().port}`;
}

function proxy(target) {
  const secure = (req, res) => {
    const upstream = httpRequest(target + req.url, { method: req.method, headers: { ...req.headers, host: new URL(target).host } }, (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
  };
  secure.upgrade = (req, socket, head) => {
    const upstream = httpRequest(target + req.url, { headers: { ...req.headers, host: new URL(target).host } });
    upstream.once('error', () => socket.destroy());
    upstream.once('response', () => socket.destroy());
    upstream.once('upgrade', (response, peer, buffered) => {
      socket.write(`HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n`);
      for (let index = 0; index < response.rawHeaders.length; index += 2) {
        socket.write(`${response.rawHeaders[index]}: ${response.rawHeaders[index + 1]}\r\n`);
      }
      socket.write('\r\n');
      socket.write(buffered);
      peer.write(head);
      socket.on('error', () => peer.destroy());
      peer.on('error', () => socket.destroy());
      socket.once('close', () => peer.destroy());
      peer.once('close', () => socket.destroy());
      socket.pipe(peer).pipe(socket);
    });
    upstream.end();
  };
  return secure;
}

function service(script, env, readiness) {
  const child = spawn(process.execPath, [resolve(root, script)], { cwd: root,
    env: { ...env, NODE_EXTRA_CA_CERTS: certificate }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const logs = [];
  const record = (line) => { logs.push(line); if (logs.length > 16) logs.shift(); };
  const stdout = createInterface({ input: child.stdout });
  const stderr = createInterface({ input: child.stderr });
  stdout.on('line', record);
  stderr.on('line', record);
  const ended = new Promise((done) => child.once('close', done));
  children.push({ child, ended, logs });
  if (!readiness) return Promise.resolve();
  return new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error(`${script} failed to start. ${logs.join('\n')}`)), 120_000);
    const settle = (error, port) => {
      clearTimeout(timer);
      if (error) reject(error);
      else done(port);
    };
    stdout.on('line', (line) => {
      if (line.startsWith(readiness)) settle(null, Number(line.slice(readiness.length)));
    });
    child.once('error', (error) => settle(error));
    child.once('close', (code) => settle(new Error(`${script} exited (${code}). ${logs.join('\n')}`)));
  });
}

function portal(port, role, path, { token, body, origin, host } = {}) {
  const headers = { host: host ?? `${role}.staging.test` };
  if (origin) headers.origin = origin;
  if (token) headers['x-daiboon-identity'] = token;
  if (body) headers['content-type'] = 'application/json';
  return new Promise((done, reject) => {
    const request = httpRequest(`http://127.0.0.1:${port}${path}`, { method: body ? 'POST' : 'GET', headers, timeout: 140_000 }, (response) => {
      const chunks = [];
      response.on('error', reject);
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        done({ status: response.statusCode, text, json: () => JSON.parse(text) });
      });
    });
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('Staging portal request timed out.')));
    request.end(body ? JSON.stringify(body) : undefined);
  });
}

function workspaceUpdate(port, token, predicate) {
  return new Promise((done, reject) => {
    const request = httpRequest(`http://127.0.0.1:${port}/api/workspace/live`, {
      headers: { host: 'issuer.staging.test', 'x-daiboon-identity': token }, timeout: 20_000,
    }, (response) => {
      if (response.statusCode !== 200) return request.destroy(new Error(`Workspace stream returned ${response.statusCode}.`));
      let buffer = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        buffer += chunk;
        const frames = buffer.split('\n\n');
        buffer = frames.pop();
        for (const frame of frames) {
          if (!frame.startsWith('data: ')) continue;
          const snapshot = JSON.parse(frame.slice(6));
          if (predicate(snapshot)) { done(snapshot); request.destroy(); return; }
        }
      });
      response.on('error', reject);
    });
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('Shared workspace stream timed out.')));
    request.end();
  });
}

const keyId = 'staging-test-rsa';
const { privateKey: signingKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...await exportJWK(publicKey), kid: keyId, alg: 'RS256', use: 'sig' };
const oidc = await edge((req, res) => {
  if (req.url === '/.well-known/openid-configuration') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ issuer: oidc, jwks_uri: `${oidc}/jwks` }));
  } else if (req.url === '/jwks') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [jwk] }));
  } else res.writeHead(404).end();
});
const audience = 'daiboon-staging';
const signed = (subject, aud = audience, expires = '10m') => new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid: keyId })
  .setIssuer(oidc).setAudience(aud).setSubject(subject).setIssuedAt().setExpirationTime(expires).sign(signingKey);
const issuerToken = await signed('issuer-test');
const supplierToken = await signed('supplier-test');
const traderToken = await signed('trader-test');
const executionKey = randomBytes(32).toString('hex');
let convex;

try {
  convex = await startLocalConvex({ cwd: root, env: { ...process.env, DAIBOON_CONVEX_DATA_DIR: join(scratch, 'convex') } });
  const convexEdge = await edge(proxy(convex.url));
  const executionPort = await service('scripts/execution-service.mjs', {
    ...process.env, DAIBOON_EXECUTION_KEY: executionKey, DAIBOON_EXECUTION_PORT: '0', DAIBOON_V14_PORT: '0',
    DAIBOON_V14_DATA_DIR: join(scratch, 'v14'), DAIBOON_CONVEX_URL: convexEdge, DAIBOON_JOURNAL_KEY: convex.journalKey,
    SSL_CERT_FILE: certificate,
  }, 'Private execution ready on port ');
  const execution = `http://127.0.0.1:${executionPort}`;
  assert.equal((await fetch(`${execution}/internal/roles`)).status, 403);
  const executionEdge = await edge(proxy(execution));
  const stage = {
    ...process.env, PORT: '0', HOST: '127.0.0.1', DAIBOON_CONVEX_URL: convexEdge, DAIBOON_DESK_KEY: convex.deskKey,
    DAIBOON_EXECUTION_ORIGIN: executionEdge, DAIBOON_EXECUTION_KEY: executionKey, DAIBOON_OIDC_AUDIENCE: audience,
    DAIBOON_OIDC_ISSUER: oidc, DAIBOON_JWKS_URL: `${oidc}/jwks`,
    DAIBOON_OIDC_SUBJECTS: JSON.stringify({ issuer: ['issuer-test'], supplier: ['supplier-test'], trader: ['trader-test'] }),
    DAIBOON_ISSUER_ORIGIN: 'https://issuer.staging.test', DAIBOON_SUPPLIER_ORIGIN: 'https://supplier.staging.test',
    DAIBOON_TRADER_ORIGIN: 'https://trader.staging.test',
  };
  delete stage.DAIBOON_WORKER_KEY;
  const executor = { ...process.env, DAIBOON_CONVEX_URL: convexEdge, DAIBOON_WORKER_KEY: convex.workerKey,
    DAIBOON_CONVEX_ALLOW_HTTPS: '1', DAIBOON_EXECUTION_ALLOW_HTTPS: '1', DAIBOON_LEGACY_URL: executionEdge,
    DAIBOON_EXECUTION_KEY: executionKey };
  delete executor.DAIBOON_DESK_KEY;
  await service('worker/main.ts', executor);
  const [first, second] = await Promise.all([service('scripts/staging.mjs', stage, 'Staging web ready on port '),
    service('scripts/staging.mjs', stage, 'Staging web ready on port ')]);
  const get = (replica, role, path, token) => portal(replica, role, path, { token });
  const post = (replica, path, body) => portal(replica, 'issuer', path, { token: issuerToken, body, origin: stage.DAIBOON_ISSUER_ORIGIN });
  assert.equal((await get(first, 'issuer', '/api/workspace/drafts')).status, 401);
  assert.equal((await get(first, 'issuer', '/api/workspace/drafts', await signed('issuer-test', 'wrong-audience'))).status, 401);
  assert.equal((await get(first, 'issuer', '/api/workspace/drafts', await signed('issuer-test', audience, 1))).status, 401);
  assert.equal((await get(second, 'issuer', '/api/workspace/drafts', supplierToken)).status, 403);
  assert.equal((await get(first, 'trader', '/api/workspace/drafts', traderToken)).status, 404);
  assert.equal((await get(first, 'supplier', '/desk/supplier', supplierToken)).status, 200);
  assert.equal((await get(first, 'issuer', '/desk/portfolio', issuerToken)).status, 200);
  assert.equal((await portal(first, 'issuer', '/api/workspace/drafts', { token: issuerToken, origin: 'https://wrong.staging.test' })).status, 403);

  const title = 'Shared private staging market';
  const draft = await post(first, '/api/workspace/drafts', { id: 'staging-initial-draft', mode: 'guided', step: 2, values: { title } });
  assert.equal(draft.status, 200, draft.text);
  const drafts = await get(second, 'issuer', '/api/workspace/drafts', issuerToken);
  assert.deepEqual(drafts.json().drafts, [draft.json()]);
  const terms = { title, issuer: 'issuer', objective: 'Verify a sole private staging workspace.', asset_inventory: '100000000000',
    quote_inventory: '100000000000', flow_budget: '20000000000', service_budget: '1000000000', term_seconds: 86400,
    trade_size: '1000000000', direction: 'asset_to_quote', max_deploy_bps: 9500, fee_rights: 'issuer', exit_right: 'issuer_recall',
    reference: 'Synthetic one-to-one opening price', token: 'staging-shared-create' };
  const creates = await Promise.all([post(first, '/api/commissions', terms), post(second, '/api/commissions', terms)]);
  assert(creates.every((result) => result.status === 200), creates.map(({ text }) => text).join('\n'));
  assert.deepEqual(creates[0].json(), creates[1].json());
  let market = creates[0].json();
  const act = async (replica, action, role, fields = {}) => {
    const result = await post(replica, '/api/commission-action', { id: market.id, revision: market.revision,
      token: `staging-${action}`, action, role, ...fields });
    assert.equal(result.status, 200, result.text);
    market = result.json();
  };
  await act(second, 'review', 'curator', { offer_id: 'range', decision: 'approve', rationale: 'Approved local fixture.' });
  await act(first, 'select', 'issuer', { offer_id: 'range' });
  await act(second, 'provision', 'issuer');
  assert.equal(market.status, 'awaiting_acceptance');
  const snapshot = await createWorkspaceClient({ url: convex.url, key: convex.deskKey }).market(market.id);
  assert(snapshot.receipts.length > 0 && snapshot.receipts.every(({ verification }) => verification === 'canonical'));
  const observed = await workspaceUpdate(first, issuerToken, (value) => value.markets.some(({ id, revision }) => id === market.id && revision === market.revision));
  assert.equal(observed.markets.find(({ id }) => id === market.id).indexedRevision, market.revision);
  const firstCommands = (await get(first, 'issuer', '/api/workspace/commands', issuerToken)).json();
  const secondCommands = (await get(second, 'issuer', '/api/workspace/commands', issuerToken)).json();
  assert.deepEqual(firstCommands, secondCommands);
  assert.equal(firstCommands.filter(({ operation }) => operation === 'commissions').length, 1);
  console.log(`Private staging passed for two authenticated web replicas, one shared market and ${snapshot.receipts.length} canonical receipts.`);
} catch (error) {
  for (const { logs } of children) if (logs.length) console.error(logs.join('\n'));
  throw error;
} finally {
  for (const { child } of children) if (child.exitCode === null && child.signalCode === null) child.kill();
  for (const gateway of gateways) { gateway.close(); gateway.closeAllConnections(); }
  await Promise.all(children.map(({ ended }) => ended));
  await convex?.stop();
}
