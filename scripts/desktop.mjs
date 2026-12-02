import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { getV14Runtime } from '../runtime-v14/bridge.mjs';
import { startLocalConvex } from '../worker/start-local.mjs';
import { budgetPreview } from './budget-preview.mjs';
import { createWorkspaceClient } from '../worker/client.ts';
import { journal, monitor } from '../chain-adapter/indexer.mjs';
import { createDemoHost } from '../demo-network/host.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const web = resolve(root, 'web');
const meeting = process.argv.includes('--meeting');
if (meeting) {
  process.env.DAIBOON_CONVEX_DATA_DIR ??= resolve(root,'.daiboon/meeting-convex');
  process.env.DAIBOON_V14_DATA_DIR ??= resolve(root,'.daiboon/meeting-reference-desk');
}
const roles = ['issuer', 'supplier', 'trader'];
const ports = Object.fromEntries(
  roles.map((role, i) => [role, Number(process.env['DAIBOON_' + role.toUpperCase() + '_PORT'] || (meeting ? 5283 : 5173) + i)]),
);
const origins = Object.fromEntries(roles.map((role) => [role, 'http://127.0.0.1:' + ports[role]]));
const servers = [];
let runtime, convex, vite, release, demo;
const workers = new Set();
let closing = false;
const lifetime = new AbortController();
async function close(code = 0) {
  if (closing) return;
  closing = true;
  lifetime.abort();
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
  await Promise.all([...workers].map(async (child) => {
    const ended = new Promise((done) => child.once('close', done));
    if (child.connected) child.send('shutdown', () => {});
    const timeout = setTimeout(() => child.kill(), 120_000);
    try { await ended; } finally { clearTimeout(timeout); }
  }));
  try {
    await demo?.close();
    await vite?.close();
  } finally {
    try {
      await runtime?.close();
    } finally {
      await convex?.stop?.();
      if (release) await rm(release, { recursive: true, force: true });
    }
  }
  process.exit(code);
}
process.on('SIGINT', () => close());
process.on('SIGTERM', () => close());
if (process.send)
  process.on('message', (message) => {
    if (message === 'shutdown') void close();
  });
async function superviseWorker(env) {
  let backoff = 1_000;
  while (!closing) {
    const started = Date.now();
    const child = spawn(process.execPath, ['--experimental-strip-types', resolve(root, 'worker/main.ts')], {
      cwd: root, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true,
    });
    workers.add(child);
    child.once('error', (error) => console.error('Transaction worker:', error.message));
    const code = await new Promise((done) => child.once('close', done));
    workers.delete(child);
    if (closing) return;
    console.error('Restarting transaction worker after exit', code);
    if (Date.now() - started > 30_000) backoff = 1_000;
    await delay(backoff, undefined, { signal: lifetime.signal }).catch(() => {});
    backoff = Math.min(30_000, backoff * 2);
  }
}
try {
  const workerCount = Number(process.env.DAIBOON_WORKER_COUNT ?? 2);
  if (!Number.isSafeInteger(workerCount) || workerCount < 1)
    throw Error('DAIBOON_WORKER_COUNT must be a positive integer.');
  if (
    new Set(Object.values(ports)).size !== roles.length ||
    Object.values(ports).some((p) => !Number.isInteger(p) || p < 1 || p > 65535)
  )
    throw Error('Choose three distinct valid desktop listener ports.');
  // Reserve the three trust boundaries before starting any stateful services.
  let handle;
  for (const role of roles) {
    const server = createServer((request, response) => {
      if (!['127.0.0.1:' + ports[role], 'localhost:' + ports[role]].includes(request.headers.host)) {
        response.writeHead(403);
        return response.end('Unknown workspace host');
      }
      if (!handle) {
        response.writeHead(503, { 'retry-after': '2' });
        return response.end('Daiboon is starting.');
      }
      request.headers['x-daiboon-protocol'] = 'http';
      handle(request, response);
    });
    await new Promise((ok, fail) => server.once('error', fail).listen(ports[role], '127.0.0.1', ok));
    servers.push(server);
  }
  const credentials = ['DAIBOON_CONVEX_URL', 'DAIBOON_DESK_KEY', 'DAIBOON_WORKER_KEY', 'DAIBOON_JOURNAL_KEY'];
  if (credentials.some((name) => process.env[name])) {
    if (!credentials.every((name) => process.env[name])) throw Error('Supply the Convex URL, desk key, worker key and journal key together.');
    convex = {
      url: process.env.DAIBOON_CONVEX_URL,
      deskKey: process.env.DAIBOON_DESK_KEY,
      workerKey: process.env.DAIBOON_WORKER_KEY,
      journalKey: process.env.DAIBOON_JOURNAL_KEY,
    };
  } else {
    convex = await startLocalConvex({ cwd: root, env: process.env });
  }
  runtime = await getV14Runtime({ journal: convex });
  runtime.exited.then(() => {
    if (!closing) {
      console.error('The V14 runtime exited.');
      void close(1);
    }
  });
  Object.assign(process.env, {
    DAIBOON_LEGACY_URL: runtime.urls.issuer,
    DAIBOON_CONVEX_URL: convex.url,
    DAIBOON_DESK_KEY: convex.deskKey,
    PROTOCOL_HEADER: 'x-daiboon-protocol',
  });
  process.env.BODY_SIZE_LIMIT = '17M';
  const workspace = createWorkspaceClient({ url: convex.url, key: convex.deskKey });
  await workspace.bootstrap();
  void monitor({
    rpcUrl: runtime.rpcUrl,
    store: journal(convex.url, convex.workerKey),
    signal: lifetime.signal,
  });
  const workerEnv = { ...process.env, DAIBOON_WORKER_KEY: convex.workerKey };
  for (const name of ['DAIBOON_DESK_KEY', 'DAIBOON_JOURNAL_KEY', 'CONVEX_DEPLOY_KEY', 'CONVEX_SELF_HOSTED_ADMIN_KEY']) delete workerEnv[name];
  for (let slot = 0; slot < workerCount; slot++) void superviseWorker(workerEnv);
  demo = createDemoHost({root,convex});
  globalThis[Symbol.for('daiboon.desktop')] = { runtime, origins, ports, root, budgetPreview, convex: { url: convex.url, deskKey: convex.deskKey }, workspace, demo, meeting };
  process.chdir(web);
  if (process.argv.includes('--production')) {
    // Keep this server's HTML and hashed assets together while another rehearsal builds the app.
    const releases = resolve(root, '.daiboon', 'desktop-releases');
    await mkdir(releases, { recursive: true });
    release = await mkdtemp(resolve(releases, 'run-'));
    await cp(resolve(web, 'build'), release, { recursive: true });
    handle = (await import(pathToFileURL(resolve(release, 'handler.js')).href)).handler;
  } else {
    const webRequire = createRequire(resolve(web, 'package.json'));
    const { createServer: createVite } = await import(pathToFileURL(webRequire.resolve('vite')).href);
    vite = await createVite({
      root: web,
      server: {
        middlewareMode: true,
        ws: { server: servers[0], host: '127.0.0.1', clientPort: ports.issuer },
        fs: {
          allow: [web, resolve(root, 'node_modules')],
          deny: [
            '.env',
            '.env.*',
            '**/*.{crt,pem,key}',
            '**/.git/**',
            '**/.daiboon/**',
            '**/commissioning-chain/**',
          ],
        },
      },
    });
    handle = vite.middlewares;
  }
  console.log('Daiboon desktop ready at ' + origins.issuer);
  console.log('Interactive network demo ' + origins.issuer + '/demo');
  console.log('Supplier portal ' + origins.supplier + '  ·  Trader portal ' + origins.trader);
} catch (error) {
  console.error(error.message);
  await close(1);
}
