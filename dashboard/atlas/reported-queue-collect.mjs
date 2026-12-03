import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { openDashboardStore } from '../store.mjs';
import { captureReportedQueue, preparedReportedQueuePath } from './reported-queue.mjs';
import { contentHash } from './edition-capture.mjs';

const [edition, portArgument] = process.argv.slice(2);
const port = Number(portArgument || process.env.DAIBOON_DASHBOARD_CONVEX_PORT);
const read = file => readFile(file, 'utf8').then(JSON.parse);

async function main() {
  if (!/^\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/.test(edition ?? '') || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('Usage: node dashboard/atlas/reported-queue-collect.mjs EDITION LOCAL_CONVEX_PORT');
  }
  const dataDir = resolve(process.env.DAIBOON_DASHBOARD_DATA_DIR || '.daiboon/dashboard');
  const root = join(dataDir, 'atlas');
  const source = join(root, 'editions', edition);
  const [{ workerKey }, manifest, catalog, context] = await Promise.all([
    read(join(dataDir, 'access.json')), read(join(source, 'manifest.json')),
    read(join(source, 'catalog.json')), read(join(source, 'context.json')),
  ]);
  const cutoff = manifest.cutoff.length === 10 ? manifest.capturedAt : manifest.cutoff;
  const store = await openDashboardStore(`http://127.0.0.1:${port}`, workerKey, { prepareProjection: false });
  try {
    const directory = preparedReportedQueuePath(root, cutoff, catalog);
    const queue = await captureReportedQueue({ store, catalog, cutoff, context, directory });
    console.log(JSON.stringify({ cutoff, directory, sha256: contentHash(queue), source: queue.source, ...queue.summary }, null, 2));
  } finally {
    store.storage.stop();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
