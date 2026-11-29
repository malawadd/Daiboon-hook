import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// The private chain and its journal can be relocated together. A fresh store
// or signing volume must never accidentally take over a populated workspace.
export async function bindVolume(directory, url, key, namespace) {
  if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(namespace)) throw Error('Use a stable journal namespace of 1–128 letters, digits, dots, underscores, colons or hyphens.');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'journal-volume.json');
  const temporary = file + '.' + randomUUID();
  try {
    let identity;
    try { identity = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await writeFile(temporary, JSON.stringify({ volume: randomUUID(), namespace, initializing: true }), { flag: 'wx', mode: 0o600 });
      try { await link(temporary, file); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      await rm(temporary);
      identity = JSON.parse(await readFile(file, 'utf8'));
    }
    if (identity.namespace !== namespace || !/^[0-9a-f-]{36}$/.test(identity.volume) || typeof identity.initializing !== 'boolean')
      throw Error('Use this volume with its original journal namespace.');
    const response = await fetch(url + '/api/mutation', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'executionVolume:bind', format: 'json', args: { key, ...identity } }) });
    const result = await response.json();
    if (!response.ok || result.status !== 'success')
      throw Error('Could not bind the V14 volume to Convex. Verify the journal credential, deployed functions and matching checkpoint. ' + (result.errorData?.message ?? ''));
    if (identity.initializing) {
      await writeFile(temporary, JSON.stringify({ ...identity, initializing: false }), { flag: 'wx', mode: 0o600 });
      await rename(temporary, file);
    }
  } finally { await rm(temporary, { force: true }); }
}
