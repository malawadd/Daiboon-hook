import { createHash, randomUUID } from 'node:crypto';
import { writeFile, rename } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const limit = 100;

export const hookIdentity = row => `${row.chainId}/${row.address.toLowerCase()}`;
export const contentHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function writeArtifact(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value) + '\n', { flag: 'wx' });
  await rename(temporary, path);
}

export function httpDashboardRead(origin) {
  return async params => {
    const url = new URL('/api/dashboard', origin);
    url.search = params.toString();
    const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    const value = await response.json();
    if (!response.ok) throw Object.assign(new Error(value.error || `Dashboard returned HTTP ${response.status}.`), { status: response.status });
    return value;
  };
}

export async function captureCatalog(read, { cutoff = new Date().toISOString().slice(0, 10), signal } = {}) {
  const params = new URLSearchParams({ view: 'directory', scope: 'all', to: cutoff, limit: String(limit) });
  for (let attempt = 0; attempt < 8; attempt++) {
    signal?.throwIfAborted();
    const startedAt = new Date().toISOString();
    const first = await read(params);
    const { range, asOf, projectionAsOf, total } = first;
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(projectionAsOf)) throw new Error('Local directory did not return a pinned projection timestamp and total.');
    const hooks = [...first.hooks];
    let changed = first.nextCursor !== (total > limit ? String(limit) : null);
    for (let offset = limit; offset < total && !changed;) {
      signal?.throwIfAborted();
      const group = [];
      for (let index = 0; index < 18 && offset < total; index++, offset += limit) {
        const cursor = offset;
        const pageParams = new URLSearchParams(params);
        pageParams.set('cursor', String(cursor));
        group.push(read(pageParams).then(page => ({ page, cursor })));
      }
      for (const { page, cursor } of await Promise.all(group)) {
        const expectedNext = cursor + limit < total ? String(cursor + limit) : null;
        if (page.projectionAsOf !== projectionAsOf || page.total !== total || page.asOf !== asOf || page.nextCursor !== expectedNext) changed = true;
        hooks.push(...page.hooks);
      }
    }
    const identities = new Set(hooks.filter(hook => Number.isSafeInteger(hook.chainId) && hook.chainId > 0 &&
      /^0x[0-9a-f]{40}$/i.test(hook.address)).map(hookIdentity));
    if (!changed && hooks.length === total && identities.size === total) {
      return {
        schema: 1, cutoff, capturedAt: new Date(projectionAsOf * 1000).toISOString(), startedAt,
        finishedAt: new Date().toISOString(), range, asOf, projectionAsOf, total,
        scope: 'local-documented-directory', inventoryHash: contentHash(hooks), hooks,
      };
    }
    await delay(300, undefined, { signal });
  }
  throw new Error('The local projection changed during every capture attempt. The existing frozen inventory is intact.');
}

export async function captureContext(read, cutoff) {
  const startedAt = new Date().toISOString();
  const results = await Promise.allSettled(['overview', 'coverage'].map(view => read(new URLSearchParams({ view, to: cutoff }))));
  const [overview, coverage] = results.map(entry => entry.status === 'fulfilled' ? entry.value : null);
  return { schema: 1, cutoff, startedAt, finishedAt: new Date().toISOString(), overview, coverage,
    errors: results.flatMap(entry => entry.status === 'rejected' ? [entry.reason.message] : []) };
}

export async function captureDetails(read, catalog, { signal, checkpoint, onCheckpoint } = {}) {
  const details = checkpoint?.details ?? {};
  const errors = [];
  const startedAt = checkpoint?.startedAt ?? new Date().toISOString();
  const selected = catalog.hooks.filter(hook => (hook.attached || hook.evidenceCount || hook.profileSource === 'Project documentation') &&
    !Object.hasOwn(details, hookIdentity(hook)));
  for (let index = 0; index < selected.length; index += 12) {
    signal?.throwIfAborted();
    await Promise.all(selected.slice(index, index + 12).map(async hook => {
      const id = hookIdentity(hook);
      try {
        const detail = await read(new URLSearchParams({ view: 'hook', to: catalog.cutoff, chain: String(hook.chainId),
          address: hook.address, comparison: '0', limit: hook.evidenceCount || hook.profileSource === 'Project documentation' ? '6' : '2' }));
        details[id] = detail;
      } catch (error) { errors.push({ id, error: error.message }); }
    }));
    if ((index / 12) % 5 === 4) await onCheckpoint?.({ schema: 1, cutoff: catalog.cutoff, startedAt, details });
  }
  return { schema: 1, cutoff: catalog.cutoff, startedAt, finishedAt: new Date().toISOString(), details, errors };
}
