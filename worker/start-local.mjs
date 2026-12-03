import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { access, chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';

const exec = promisify(execFile);
const release = 'precompiled-2026-11-21-cf39368';
const artifacts = {
  'win32-x64': ['x86_64-pc-windows-msvc', '466f1544fcde500ca6f23ba7558ccf99fc2d10ec9cc533b1c02b215d35783080'],
  'linux-x64': ['x86_64-unknown-linux-gnu', 'a7bf39daa91535b93a4c59943bcf5c963c3852b021f02be132145500904b5f1d'],
  'linux-arm64': ['aarch64-unknown-linux-gnu', '309cab736b37e5af742cf002732d920d453681cc721934c31ff0962a0806a1d7'],
  'darwin-x64': ['x86_64-apple-darwin', '7e6342aa9fba2d633fbc1f08c282d7b2adaf6dade20683b76292adba65b0c7b5'],
  'darwin-arm64': ['aarch64-apple-darwin', '32530173dcd215b16e296a09f07e17e71f41f3b261136c8469fcb76af6445119'],
};

function secret() { return randomBytes(32).toString('hex'); }

export function convexStateDirectory(cwd, env = process.env) {
  return resolve(cwd, env.DAIBOON_CONVEX_DATA_DIR || '.daiboon/convex');
}

function isAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
}

export async function lockLocalConvex(directory) {
  const file = join(directory, 'desktop.lock');
  let handle;
  try { handle = await open(file, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pidText = (await readFile(file, 'utf8')).trim();
    if (!pidText || pidText.split(/\s+/).some((pid) => isAlive(Number(pid)))) {
      throw new Error('This local Convex workspace is already open.');
    }
    await rm(file);
    handle = await open(file, 'wx', 0o600);
  }
  await handle.writeFile(`${process.pid}\n`);
  return { async backend(pid) { await handle.writeFile(`${pid}\n`); }, async release() { await handle.close(); await rm(file, { force: true }); } };
}

async function binaryFor(cwd, env) {
  if (env.DAIBOON_CONVEX_BINARY) return resolve(cwd, env.DAIBOON_CONVEX_BINARY);
  const platform = `${process.platform}-${process.arch}`;
  const artifact = artifacts[platform] ?? (platform === 'win32-arm64' ? artifacts['win32-x64'] : undefined);
  if (!artifact) throw new Error(`Convex does not publish a local binary for ${platform}.`);
  const [target, digest] = artifact;
  const archive = `convex-local-backend-${target}.zip`;
  const executable = process.platform === 'win32' ? 'convex-local-backend.exe' : 'convex-local-backend';
  const directory = resolve(cwd, '.daiboon', 'convex-binaries', release, target);
  const binary = join(directory, executable);
  try { await access(binary); return binary; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const zip = join(directory, `${process.pid}-${archive}`);
  console.log(`Downloading local Convex backend ${release}.`);
  const response = await fetch(`https://github.com/convex/convex-backend/releases/download/${release}/${archive}`, {
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Could not download the local Convex backend (HTTP ${response.status}).`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Convex download failed its SHA-256 check.');
  await writeFile(zip, bytes, { flag: 'wx', mode: 0o600 });
  try {
    if (process.platform === 'win32') await exec('tar.exe', ['-xf', zip, '-C', directory, executable], { windowsHide: true });
    else await exec('unzip', ['-o', zip, executable, '-d', directory]);
    await chmod(binary, 0o700);
  } finally {
    await rm(zip, { force: true });
  }
  return binary;
}

async function localKeys(directory, binary, instance = 'daiboon-local') {
  const config = join(directory, 'access.json');
  async function save(keys) {
    const temporary = `${config}.${secret()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(keys), { flag: 'wx', mode: 0o600 });
      await rename(temporary, config);
    } finally { await rm(temporary, { force: true }); }
    return keys;
  }
  try {
    const keys = JSON.parse(await readFile(config, 'utf8'));
    if (![keys.instanceSecret, keys.deskKey, keys.workerKey].every((key) => /^[0-9a-f]{64}$/.test(key)) ||
        !keys.adminKey?.startsWith(instance + '|')) throw new Error('Invalid local Convex access file.');
    if (keys.journalKey === undefined) return save({ ...keys, journalKey: secret() });
    if (!/^[0-9a-f]{64}$/.test(keys.journalKey)) throw new Error('Invalid local Convex journal credential.');
    return keys;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const instanceSecret = secret();
  let adminKey;
  try {
    const output = await exec(binary, ['keygen', 'admin-key', '--instance-name', instance, '--instance-secret', instanceSecret], { windowsHide: true });
    adminKey = output.stdout.trim();
  } catch {
    throw new Error('Could not generate the local Convex admin key.');
  }
  return save({ instanceSecret, adminKey, deskKey: secret(), workerKey: secret(), journalKey: secret() });
}

async function availablePort(port = 0) {
  const server = createServer();
  await new Promise((resolvePort, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolvePort));
  const selected = server.address().port;
  await new Promise((resolveClose) => server.close(resolveClose));
  return selected;
}

function isolatedEnv(env) {
  const local = { ...env, CI: '1' };
  for (const name of ['CONVEX_DEPLOYMENT', 'CONVEX_DEPLOY_KEY', 'CONVEX_SELF_HOSTED_URL', 'CONVEX_SELF_HOSTED_ADMIN_KEY']) delete local[name];
  return local;
}

async function ready(child, url, timeoutMs, signal) {
  let error;
  child.on('error', (failure) => { error = failure; });
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){
    signal?.throwIfAborted();
    if (error) throw error;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error('The native Convex backend exited while starting.');
    try {
      const response = await fetch(`${url}/version`, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch { /* The native backend is initializing its SQLite store. */ }
    await delay(250);
  }
  throw new Error('The native Convex backend did not become ready.');
}

export async function startLocalConvex({ cwd = process.cwd(), env = process.env, project = 'desk', signal } = {}) {
  const dashboard = project === 'dashboard';
  const instance = dashboard ? 'daiboon-dashboard' : 'daiboon-local';
  const directory = dashboard ? resolve(cwd, env.DAIBOON_DASHBOARD_DATA_DIR || '.daiboon/dashboard') : convexStateDirectory(cwd, env);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const lock = await lockLocalConvex(directory);
  let child;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    try {
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((done) => child.once('exit', done));
        if (child.kill('SIGTERM')) {
          await Promise.race([exited, delay(5_000, undefined, { ref: false })]);
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }
      }
    } finally { await lock.release(); }
  };
  try {
    const binary = await binaryFor(cwd, env);
    const { instanceSecret, adminKey, deskKey, workerKey, journalKey } = await localKeys(directory, binary, instance);
    const port = await availablePort(Number((dashboard ? env.DAIBOON_DASHBOARD_CONVEX_PORT : env.DAIBOON_CONVEX_PORT) || 0));
    let sitePort;
    do { sitePort = await availablePort(); } while (sitePort === port);
    const url = `http://127.0.0.1:${port}`;
    const childEnv = isolatedEnv(env);
    const storage = join(directory, 'storage');
    await mkdir(storage, { recursive: true, mode: 0o700 });
    child = spawn(binary, ['--interface', '127.0.0.1', '--port', String(port), '--site-proxy-port', String(sitePort),
      '--instance-name', instance, '--instance-secret', instanceSecret, '--disable-beacon',
      '--local-storage', storage, join(directory, 'workspace.sqlite3')], { cwd, env: childEnv, stdio: 'ignore', windowsHide: true });
    // The native process rebuilds its in-memory indexes before opening the port.
    // A retained database can legitimately take longer than a fixed timeout.
    // Let the dashboard's shutdown signal cancel that replay.
    let startupMs = 60_000;
    if (dashboard) {
      const database = join(directory, 'workspace.sqlite3');
      const info = await stat(database).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      const size = info?.size ?? 0;
      startupMs = size > 0 && signal ? Infinity : Math.max(240_000, 60_000 + Math.ceil(size / (6 * 1024 * 1024)) * 1000);
    }
    const starting = ready(child, url, startupMs, signal);
    if (child.pid) await lock.backend(child.pid);
    await starting;
    const configured = await fetch(`${url}/api/update_environment_variables`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(dashboard ? 120_000 : 20_000),
      headers: { Authorization: `Convex ${adminKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ changes: dashboard ? [{ name: 'DASHBOARD_COLLECTOR_KEY', value: workerKey }] : [{ name: 'DAIBOON_DESK_KEY', value: deskKey }, { name: 'DAIBOON_WORKER_KEY', value: workerKey },
        { name: 'DAIBOON_JOURNAL_KEY', value: journalKey }] }),
    });
    if (!configured.ok) throw new Error(`Could not configure local Convex credentials (HTTP ${configured.status}).`);
    const cli = resolve(cwd, 'node_modules/convex/bin/main.js');
    const cliEnvFile = join(directory, 'cli.env');
    await writeFile(cliEnvFile, `CONVEX_SELF_HOSTED_URL=${url}\nCONVEX_SELF_HOSTED_ADMIN_KEY=${adminKey}\n`, { mode: 0o600 });
    try {
      await exec(process.execPath, [cli, 'dev', '--once', '--typecheck', 'disable', '--tail-logs', 'disable', ...(dashboard ? ['--codegen','disable'] : []), '--env-file', cliEnvFile],
        { cwd: dashboard ? resolve(cwd, 'dashboard') : cwd, env: childEnv, windowsHide: true, timeout: dashboard ? 240_000 : 120_000 });
    } finally { await rm(cliEnvFile, { force: true }); }
    if (dashboard) return { url, workerKey, child, stop };
    const client = new ConvexHttpClient(url, { logger: false });
    await client.mutation(makeFunctionReference('workspace:bootstrap'), { key: deskKey, workspace: 'desk' });
    return { url, deskKey, workerKey, journalKey, child, stop };
  } catch (error) {
    await stop();
    throw new Error(error.stderr ? `Local Convex setup failed. ${error.stderr.trim().split(/\r?\n/).slice(-5).join(' ')}` : error.message);
  }
}
