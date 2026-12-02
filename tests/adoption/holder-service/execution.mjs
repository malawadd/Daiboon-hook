import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { foundryBinary } from '../../../contracts/scripts/foundry-path.mjs';
import { startLocalConvex } from '../../../worker/start-local.mjs';
import { verify } from './execution-verify.mjs';

const { values: { out } } = parseArgs({ options: { out: { type: 'string' } } });
const root = fileURLToPath(new URL('../../../', import.meta.url));
const driver = fileURLToPath(new URL('./execution.py', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'daiboon-holder-service-'));
const exec = promisify(execFile);
const python = process.env.DAIBOON_V14_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const anvil = process.env.DAIBOON_V14_ANVIL || foundryBinary('anvil');
let convex;
try {
  convex = await startLocalConvex({ cwd: root, env: {
    ...process.env, DAIBOON_CONVEX_DATA_DIR: join(scratch, 'convex'), DAIBOON_CONVEX_PORT: '0',
  } });
  const env = {
    ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1', DAIBOON_MANAGED_RUNTIME: '1',
    DAIBOON_CONVEX_URL: convex.url, DAIBOON_JOURNAL_KEY: convex.journalKey, DAIBOON_JOURNAL_NAMESPACE: 'holder-service-v1',
    DAIBOON_JOURNAL_DATA_DIR: scratch, TMP: scratch, TEMP: scratch, TMPDIR: scratch,
  };
  delete env.DAIBOON_LEGACY_JOURNAL;
  const options = { env, timeout: 300_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true };
  const { stdout } = await exec(python, ['-c',
    'from launch import materialize; from pathlib import Path; import sys; print(materialize(Path(sys.argv[1]), apply_overlays=True))',
    join(scratch, 'release')], { ...options, cwd: join(root, 'runtime-v14') });
  const release = stdout.trim();
  const capture = join(scratch, 'capture.json');
  try {
    await exec(python, [driver, release, scratch, anvil, capture], { ...options, cwd: release });
  } catch (error) {
    throw new Error(error.stderr || error.message, { cause: error });
  }
  const json = await readFile(capture, 'utf8');
  const evidence = JSON.parse(json);
  const result = verify(evidence);
  if (out) await writeFile(resolve(out), json, { flag: 'wx' });
  process.stdout.write(`${JSON.stringify({ ...result, capExecution: evidence.capExecution }, null, 2)}\n`);
} finally {
  try {
    await convex?.stop();
  } finally {
    if (resolve(dirname(scratch)) === resolve(tmpdir()) && basename(scratch).startsWith('daiboon-holder-service-')) {
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
