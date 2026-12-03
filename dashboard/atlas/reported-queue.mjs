import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { contentHash, hookIdentity, writeArtifact } from './edition-capture.mjs';

export const reportedQueueName = 'reported-queue';
const now = () => new Date().toISOString();
const read = file => readFile(file, 'utf8').then(JSON.parse).catch(error => {
  if (error.code === 'ENOENT') return null;
  throw error;
});

export function preparedReportedQueuePath(root, cutoff, catalog) {
  return join(root, 'reported-queues', `${Date.parse(cutoff)}-${catalog.inventoryHash}`);
}

export function assertReportedQueue(queue, cutoff, catalog, digest) {
  if (queue?.version !== 1 || queue.cutoff !== cutoff || queue.inventoryHash !== catalog.inventoryHash ||
    !Array.isArray(queue.rows) || queue.rows.length !== queue.summary?.snapshotted || digest && contentHash(queue) !== digest) {
    throw new Error('The external registry queue failed its cutoff, count or digest check.');
  }
  const primary = new Set(catalog.hooks.map(hookIdentity));
  const ids = new Set();
  let overlap = 0;
  const until = Date.parse(cutoff) / 1000;
  for (const { report, inPrimaryCohort } of queue.rows) {
    if (!report || !Number.isSafeInteger(report.chainId) || report.chainId < 1 || !/^0x[\da-f]{40}$/i.test(report.address) ||
      !Number.isSafeInteger(report.asOf) || report.asOf <= 0 || report.asOf > until) {
      throw new Error('The external registry queue includes an invalid identity or observation time.');
    }
    const id = hookIdentity(report);
    if (ids.has(id) || inPrimaryCohort !== primary.has(id)) throw new Error('The external registry queue failed its deployment identity check.');
    ids.add(id);
    if (inPrimaryCohort) overlap++;
  }
  const { primary: count, snapshotted, externalOnly, localRowsRead, excludedLaterVersions, excludedUndatedVersions } = queue.summary;
  if (count !== primary.size || overlap !== queue.summary.overlap || externalOnly !== snapshotted - overlap ||
    localRowsRead !== snapshotted + excludedLaterVersions + excludedUndatedVersions) {
    throw new Error('The external registry queue failed its reconciliation count check.');
  }
  return queue;
}

export async function captureReportedQueue({ store, catalog, cutoff, context, directory, signal }) {
  const target = join(directory, `${reportedQueueName}.json`);
  const finished = await read(target);
  if (finished) return assertReportedQueue(finished, cutoff, catalog);
  const until = Date.parse(cutoff) / 1000;
  if (!Number.isFinite(until)) throw new Error('The external registry queue requires a UTC cutoff.');
  const work = join(directory, `${reportedQueueName}-work`);
  await mkdir(work, { recursive: true });
  const headerFile = join(work, 'capture.json');
  const header = await read(headerFile) ?? {
    cutoff, inventoryHash: catalog.inventoryHash, startedAt: now(),
    source: context?.coverage?.external ?? context?.overview?.external ?? null,
    sourceContextAt: context?.finishedAt ?? null,
  };
  if (header.cutoff !== cutoff || header.inventoryHash !== catalog.inventoryHash) {
    throw new Error('The external registry checkpoint belongs to a different inventory or cutoff.');
  }
  await writeArtifact(headerFile, header);
  const primary = new Set(catalog.hooks.map(hookIdentity));
  const seen = new Set(), rows = [];
  let cursor = null, later = 0, undated = 0, overlap = 0;
  for (let index = 0; ; index++) {
    signal?.throwIfAborted();
    const path = join(work, `${index}.json`);
    const checkpoint = await read(path);
    const result = checkpoint?.result ?? await store.queryReported({ chain: null, address: '', q: '', cursor, limit: 500 });
    if ((checkpoint && (checkpoint.cursor !== cursor || checkpoint.hash !== contentHash(result))) ||
      !Array.isArray(result?.hooks) || (result.nextCursor !== null && (typeof result.nextCursor !== 'string' || result.nextCursor === cursor))) {
      throw new Error('The external registry page failed its checkpoint or cursor check.');
    }
    for (const report of result.hooks) {
      if (!Number.isSafeInteger(report.chainId) || report.chainId < 1 || !/^0x[\da-f]{40}$/i.test(report.address)) {
        throw new Error('The local external registry returned an invalid deployment identity.');
      }
      const id = hookIdentity(report);
      if (seen.has(id)) throw new Error('The local external registry returned a duplicate deployment identity.');
      seen.add(id);
      if (!Number.isSafeInteger(report.asOf) || report.asOf <= 0) undated++;
      else if (report.asOf > until) later++;
      else {
        const inPrimaryCohort = primary.has(id);
        if (inPrimaryCohort) overlap++;
        rows.push({ report, inPrimaryCohort });
      }
    }
    if (!checkpoint) await writeArtifact(path, { cursor, result, hash: contentHash(result) });
    cursor = result.nextCursor;
    if (cursor === null) break;
  }
  const sourceTotal = header.source?.reportedTotal;
  const queue = { version: 1, ...header, finishedAt: now(), summary: {
    primary: primary.size, snapshotted: rows.length, overlap, externalOnly: rows.length - overlap,
    remaining: Number.isSafeInteger(sourceTotal) && sourceTotal >= rows.length ? sourceTotal - rows.length : null,
    localRowsRead: seen.size, excludedLaterVersions: later, excludedUndatedVersions: undated,
  }, rows };
  await writeArtifact(target, queue);
  return queue;
}

export function reportedHook({ report, inPrimaryCohort }) {
  return { chainId: report.chainId, chainName: report.chain, address: report.address.toLowerCase(), name: report.name,
    sourceStatus: 'Reported by UniHooks', inPrimaryCohort, external: report };
}

export function filterReportedQueue(queue, chain, search) {
  const term = search?.trim().slice(0, 160).toLowerCase();
  return queue.rows.filter(({ report }) => (!chain || report.chainId === chain) &&
    (!term || [report.name, report.address, report.chain].some(value => String(value ?? '').toLowerCase().includes(term))));
}
