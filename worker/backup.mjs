import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { convexStateDirectory, lockLocalConvex } from './start-local.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const format = 'daiboon.local-checkpoint.v1';
const sections = ['convex', 'v14'];
const legacyTemporaryFiles = new Set(['sources', 'commissioning-chain/workspace.lock', 'commissioning-chain/actions.lock', 'commissioning-chain/anvil.log']);

export function overlaps(a, b) {
  const within = (parent, child) => {
    const difference = relative(parent, child);
    return difference === '' || (!difference.startsWith(`..${sep}`) && difference !== '..' && !isAbsolute(difference));
  };
  return within(a, b) || within(b, a);
}

async function hash(file) {
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(file)) digest.update(bytes);
  return digest.digest('hex');
}

async function files(directory, ignore = new Set(), parents = []) {
  const entries = [];
  for (const name of (await readdir(join(directory, ...parents))).sort()) {
    const parts = [...parents, name];
    const item = parts.join('/');
    if (ignore.has(item)) continue;
    const stats = await lstat(join(directory, ...parts));
    if (stats.isDirectory()) entries.push(...await files(directory, ignore, parts));
    else if (stats.isFile()) entries.push(item);
    else throw new Error(`Backup only accepts regular files and directories (${item}).`);
  }
  return entries;
}

function pythonWorkspaceLock(runtimeDirectory, env) {
  const python = env.DAIBOON_V14_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  const script = [
    'from pathlib import Path', 'import sys', 'sys.path.insert(0, sys.argv[1])',
    'from commission_node import workspace_lock',
    'with workspace_lock(Path(sys.argv[2])):', ' print("ready", flush=True)', ' sys.stdin.buffer.read()',
  ].join('\n');
  const child = spawn(python, ['-u', '-c', script, resolve(project, 'operator-desk'), join(runtimeDirectory, 'commissioning-chain')],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
  child.stdin.on('error', () => {});
  const closed = new Promise((done) => child.once('close', done));
  const readline = createInterface({ input: child.stdout });
  return new Promise((ready, reject) => {
    child.once('error', () => reject(new Error('Could not start the private-chain backup lock.')));
    child.once('close', () => reject(new Error('Close the V14 runtime before creating a backup.')));
    readline.once('line', (line) => {
      if (line === 'ready') ready(async () => { child.stdin.end(); await closed; });
    });
  });
}

async function copyFiles(source, destination, entries) {
  for (const item of entries) {
    const to = join(destination, item.file);
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    await copyFile(join(source, item.file), to);
    if (await hash(to) !== item.sha256) throw new Error(`Checksum mismatch for ${item.file}.`);
  }
}

export async function copyOfflineLegacy(input, output, env = process.env) {
  const source = resolve(input), destination = resolve(output);
  if (overlaps(source, destination)) throw new Error('Use a separate destination for the legacy workspace.');
  if (!(await lstat(join(source, 'desk-commissions.sqlite3'))).isFile()) throw new Error('The legacy workspace has no commissioning database.');
  const release = await pythonWorkspaceLock(source, env);
  try {
    await mkdir(destination, { mode: 0o700 });
    const items = [];
    for (const file of await files(source, legacyTemporaryFiles)) items.push({ file, sha256: await hash(join(source, file)) });
    await copyFiles(source, destination, items);
    return items.length;
  } finally { await release(); }
}

export async function createBackup(output, env = process.env) {
  const destination = resolve(output);
  const convex = convexStateDirectory(project, env);
  const runtime = resolve(env.DAIBOON_V14_DATA_DIR ?? join(homedir(), '.daiboon', 'v14'));
  if (overlaps(destination, runtime) || overlaps(destination, convex) || overlaps(convex, runtime)) {
    throw new Error('Use separate backup, Convex and V14 directories.');
  }
  await lstat(join(convex, 'workspace.sqlite3'));
  const convexLock = await lockLocalConvex(convex);
  let release;
  try {
    release = await pythonWorkspaceLock(runtime, env);
    await mkdir(destination, { mode: 0o700 });
    const manifest = { format, createdAt: new Date().toISOString(), sections: {} };
    const sources = { convex, v14: runtime };
    const omit = { convex: new Set(['desktop.lock', 'cli.env', 'service-keys.env']),
      v14: legacyTemporaryFiles };
    for (const name of sections) {
      const source = sources[name];
      const target = join(destination, name);
      await mkdir(target, { mode: 0o700 });
      const items = [];
      for (const file of await files(source, omit[name])) items.push({ file, sha256: await hash(join(source, file)) });
      await copyFiles(source, target, items);
      manifest.sections[name] = items;
    }
    await writeFile(join(destination, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    return destination;
  } finally {
    try { await release?.(); } finally { await convexLock.release(); }
  }
}

export async function restoreBackup(input, output) {
  const source = resolve(input);
  const destination = resolve(output);
  if (overlaps(source, destination)) throw new Error('Use a separate restore directory.');
  const manifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'));
  if (manifest.format !== format || !manifest.sections) throw new Error('Invalid Daiboon backup manifest.');
  for (const name of sections) {
    const path = join(source, name);
    if (!(await lstat(path)).isDirectory()) throw new Error('Invalid backup section.');
    const expected = manifest.sections[name];
    const actual = await files(path);
    if (!Array.isArray(expected) || actual.length !== expected.length ||
        !actual.every((file, index) => file === expected[index]?.file && /^[0-9a-f]{64}$/.test(expected[index].sha256))) {
      throw new Error(`Unexpected entries in the ${name} backup.`);
    }
    for (const item of expected) if (await hash(join(path, item.file)) !== item.sha256) throw new Error(`Checksum mismatch for ${item.file}.`);
  }
  await mkdir(destination, { mode: 0o700 });
  for (const name of sections) {
    const target = join(destination, name);
    await mkdir(target, { mode: 0o700 });
    await copyFiles(join(source, name), target, manifest.sections[name]);
  }
  return destination;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , operation, from, to] = process.argv;
  try {
    if (operation === 'create' && from && !to) console.log(`Saved local checkpoint at ${await createBackup(from)}.`);
    else if (operation === 'restore' && from && to) console.log(`Restored local checkpoint to ${await restoreBackup(from, to)}.`);
    else throw new Error('Use node worker/backup.mjs create DIRECTORY or node worker/backup.mjs restore BACKUP DIRECTORY.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
