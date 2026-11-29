import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bindVolume } from './volume.mjs';

const launcher = fileURLToPath(new URL('./launch.py', import.meta.url));
const project = fileURLToPath(new URL('..', import.meta.url));
const readyPrefix = 'Operator desk ready at ';
const rpcPrefix = 'V14 commissioning RPC ready at ';
const directRoles = ['issuer', 'supplier', 'trader'];
const companionRoles = ['base', 'safe'];
const defaultDataDir = resolve(homedir(), '.daiboon', 'v14');

function installedAnvil() {
  const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
  const executable = process.platform === 'win32' ? 'anvil.exe' : 'anvil';
  const binary = resolve(project, 'contracts', 'node_modules', '@foundry-rs',
    `anvil-${process.platform}-${arch}`, 'bin', executable);
  return existsSync(binary) ? binary : undefined;
}

function portNumber(port) {
  const number = Number(port);
  if (!Number.isInteger(number) || number < 0 || number > 65535) {
    throw new Error('Choose a V14 port between 0 and 65535');
  }
  return number;
}

function runtimeOrigin(address) {
  const url = new URL(address);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) {
    throw new Error('V14 runtime endpoints must use an owned loopback listener');
  }
  return url.origin;
}

function runtimePath(origin, path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || /[\\\s]/u.test(path)) {
    throw new Error('Use a V14 route beginning with a single slash');
  }
  const url = new URL(path, origin);
  if (url.origin !== origin || url.hash) throw new Error('Use a path on the selected V14 listener');
  return url;
}

function waitUntilReady(child, timeout) {
  return new Promise((resolveReady, reject) => {
    const log = [];
    const stdout = createInterface({ input: child.stdout });
    const stderr = createInterface({ input: child.stderr });
    let settled = false;
    let rpcUrl;
    const timer = setTimeout(() => fail(new Error('V14 did not become ready before the startup deadline')), timeout);

    function fail(error) {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      const details = log.join('\n').trim();
      reject(details ? new Error(`${error.message}\n${details}`, { cause: error }) : error);
    }

    function retain(line) {
      if (settled) return;
      log.push(line);
      if (log.length > 16) log.shift();
    }

    stdout.on('line', (line) => {
      if (settled) return;
      try {
        if (line.startsWith(rpcPrefix)) {
          rpcUrl = runtimeOrigin(line.slice(rpcPrefix.length));
          return;
        }
        if (!line.startsWith(readyPrefix)) return retain(line);
        const origin = runtimeOrigin(line.slice(readyPrefix.length));
        if (!rpcUrl) throw new Error('V14 did not report its commissioning RPC listener');
        settled = true;
        clearTimeout(timer);
        resolveReady({ origin, rpcUrl });
      } catch (error) {
        fail(error);
      }
    });
    stderr.on('line', retain);
    child.once('error', fail);
    child.once('close', (code, signal) => fail(new Error(`V14 exited during startup (${signal ?? code})`)));
  });
}

function stopRuntime(child, exited) {
  if (child.exitCode !== null || child.signalCode || !child.pid) return exited;
  child.stdin.end();
  const force = setTimeout(() => child.kill(), 45_000);
  force.unref();
  return exited.finally(() => clearTimeout(force));
}

export async function startV14Runtime(options = {}) {
  const dataDir = resolve(options.dataDir ?? process.env.DAIBOON_V14_DATA_DIR ?? defaultDataDir);
  const cacheDir = resolve(options.cacheDir ?? process.env.DAIBOON_V14_CACHE_DIR ?? resolve(dataDir, 'sources'));
  const port = portNumber(options.port ?? process.env.DAIBOON_V14_PORT ?? 0);
  const python = options.python ?? process.env.DAIBOON_V14_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  const anvil = options.anvil ?? process.env.DAIBOON_V14_ANVIL ?? installedAnvil();
  const args = ['-u', launcher, '--managed', '--cache-dir', cacheDir, '--data-dir', dataDir, '--port', String(port)];
  if (anvil) args.push('--anvil', resolve(anvil));
  const env = { ...process.env, PYTHONUTF8: '1', PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1' };
  for (const name of ['DAIBOON_DESK_KEY', 'DAIBOON_WORKER_KEY', 'DAIBOON_EXECUTION_KEY',
    'CONVEX_DEPLOY_KEY', 'CONVEX_SELF_HOSTED_ADMIN_KEY', 'DAIBOON_LEGACY_JOURNAL']) delete env[name];
  if (options.legacyJournal === true) {
    // Only the migration fixture starts the original SQLite-backed application.
    env.DAIBOON_LEGACY_JOURNAL = '1';
    delete env.DAIBOON_CONVEX_URL;
    delete env.DAIBOON_JOURNAL_KEY;
  } else {
    const journal = options.journal ?? { url: env.DAIBOON_CONVEX_URL, journalKey: env.DAIBOON_JOURNAL_KEY };
    if (!journal.url || !journal.journalKey || journal.journalKey.length < 32)
      throw new Error('Configure the shared Convex URL and private journal key before starting V14.');
    const url = new URL(journal.url);
    if (url.username || url.password || url.origin !== journal.url.replace(/\/$/, '') ||
        (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))))
      throw new Error('Configure a loopback or HTTPS Convex journal origin.');
    Object.assign(env, { DAIBOON_CONVEX_URL: url.origin, DAIBOON_JOURNAL_KEY: journal.journalKey,
      DAIBOON_JOURNAL_NAMESPACE: journal.namespace ?? env.DAIBOON_JOURNAL_NAMESPACE ?? 'desk', DAIBOON_JOURNAL_DATA_DIR: dataDir });
    await bindVolume(dataDir, url.origin, journal.journalKey, env.DAIBOON_JOURNAL_NAMESPACE);
  }
  const child = spawn(python, args, {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  child.stdin.on('error', () => {});
  const exited = new Promise((done) => child.once('close', () => done()));

  let urls;
  let rpcUrl;
  try {
    const ready = await waitUntilReady(child, options.startupTimeout ?? 900_000);
    rpcUrl = ready.rpcUrl;
    const [supplierPort, traderPort] = await Promise.all([
      readFile(resolve(dataDir, 'supplier-port.txt'), 'utf8'),
      readFile(resolve(dataDir, 'trader-port.txt'), 'utf8')
    ]);
    urls = Object.freeze({
      issuer: ready.origin,
      supplier: runtimeOrigin(`http://127.0.0.1:${portNumber(supplierPort)}`),
      trader: runtimeOrigin(`http://127.0.0.1:${portNumber(traderPort)}`)
    });
  } catch (error) {
    await stopRuntime(child, exited);
    throw error;
  }

  let closing;
  const runtime = {
    urls,
    rpcUrl,
    exited,
    close() {
      closing ??= stopRuntime(child, exited);
      return closing;
    },
    async request(role, path, options = {}) {
      if (closing || child.exitCode !== null || child.signalCode) throw new Error('The V14 runtime is stopped');
      if (!directRoles.includes(role) && !companionRoles.includes(role)) throw new Error('Unknown V14 runtime role');
      let origin = urls[role];
      if (!origin) {
        const status = await fetch(`${urls.issuer}/api/integrations`, { redirect: 'error', signal: options.signal });
        if (!status.ok) throw new Error('Unable to read V14 companion status');
        const workspace = (await status.json()).companions[role];
        if (workspace?.state !== 'ready') throw new Error(`The V14 ${role} companion is not ready`);
        origin = runtimeOrigin(workspace.url);
      }
      const method = (options.method ?? 'GET').toUpperCase();
      if (!['GET', 'POST'].includes(method)) throw new Error('V14 routes support GET and POST');
      const suppliedHeaders = new Headers(options.headers);
      const headers = new Headers();
      const forwarded = ['accept', 'authorization', 'content-type'];
      if (role === 'base') forwarded.push('x-omo-csrf');
      for (const header of forwarded) {
        if (suppliedHeaders.has(header)) headers.set(header, suppliedHeaders.get(header));
      }
      return fetch(runtimePath(origin, path), { method, headers, body: options.body, signal: options.signal, redirect: 'manual' });
    }
  };
  return Object.freeze(runtime);
}

const singletonKey = Symbol.for('daiboon.v14.runtime');

export function getV14Runtime(options) {
  if (!globalThis[singletonKey]) {
    const started = startV14Runtime(options);
    globalThis[singletonKey] = started;
    function clear() {
      if (globalThis[singletonKey] === started) delete globalThis[singletonKey];
    }
    started.then((runtime) => runtime.exited.then(clear), clear);
  }
  return globalThis[singletonKey];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const runtime = await getV14Runtime();
    process.once('SIGINT', () => void runtime.close());
    process.once('SIGTERM', () => void runtime.close());
    console.log(JSON.stringify({ ...runtime.urls, rpcUrl: runtime.rpcUrl }));
    await runtime.exited;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
