import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startLocalConvex } from './start-local.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'daiboon-product-test-'));
const dataDir = join(scratch, 'execution');
let backend;
try {
  backend = await startLocalConvex({ cwd: root, env: { ...process.env, DAIBOON_CONVEX_DATA_DIR: join(scratch, 'convex') } });
  const env = { ...process.env, DAIBOON_CONVEX_URL: backend.url, DAIBOON_JOURNAL_KEY: backend.journalKey,
    DAIBOON_JOURNAL_NAMESPACE: 'product-test', DAIBOON_JOURNAL_DATA_DIR: dataDir };
  delete env.DAIBOON_LEGACY_JOURNAL;
  const python = process.env.DAIBOON_V14_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
  const { stdout } = await promisify(execFile)(python,
    [resolve(root, 'worker/product_journal_check.py'), dataDir], { cwd: root, env, timeout: 100_000, windowsHide: true });
  assert.match(stdout, /Product journal checks passed/);
  process.stdout.write(stdout);
} finally {
  await backend?.stop();
  await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
}
