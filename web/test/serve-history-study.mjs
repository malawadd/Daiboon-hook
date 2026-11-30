// Reopen a completed, isolated benchmark for the desktop comparison.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { startLocalConvex } from '../../worker/start-local.mjs';
import { issueHistoryStudyInvitation, seedHistoryStudyRoles } from './history-study-roles.mjs';
import { seedHistoryScaleIncident } from './history-scale-incident.mjs';

const [argument, challengePath] = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const noExamples = process.argv.includes('--no-examples');
const withRoles = process.argv.includes('--roles');
const withIncident = process.argv.includes('--incident');
if (!argument || !argument.includes('history-benchmark-')) throw Error('Choose a completed isolated history benchmark directory.');
const data = resolve(argument);
const benchmark = JSON.parse(await readFile(join(data, 'results.json'), 'utf8'));
if (benchmark.rawOnly) throw Error('Choose the benchmark containing indexed history.');
await access(join(data, 'convex', 'workspace.sqlite3'));
const study = join(data, 'browser');
await mkdir(study, { recursive: true });
const roles = ['issuer', 'supplier', 'trader'];
const port = Number(process.env.DAIBOON_HISTORY_STUDY_PORT || 5383);
const ports = Object.fromEntries(roles.map((role, index) => [role, port + index]));
const origins = Object.fromEntries(roles.map((role) => [role, `http://127.0.0.1:${ports[role]}`]));
const env = { ...process.env, DAIBOON_HISTORY_GENERATION: 'legacy-study', DAIBOON_CONVEX_PORT: '0', DAIBOON_CONVEX_DATA_DIR: join(data, 'convex'),
  DAIBOON_V14_DATA_DIR: join(study, 'v14'), DAIBOON_V14_CACHE_DIR: join(study, 'v14', 'sources'), DAIBOON_V14_PORT: '0',
  DAIBOON_JOURNAL_NAMESPACE: 'desk', DAIBOON_WORKER_COUNT: '1' };
for (const role of roles) env[`DAIBOON_${role.toUpperCase()}_PORT`] = String(ports[role]);
const convex = await startLocalConvex({ env });
const client = new ConvexHttpClient(convex.url, { logger: false });
try {
  const write = (name, values) => client.mutation(makeFunctionReference(name), { key: convex.workerKey, workspace: 'desk', ...values });
  const studyMarkets = await client.query(makeFunctionReference('history:overview'), { key: convex.deskKey, workspace: 'desk' });
  for (const market of studyMarkets.markets) {
    if (!['Synthetic benchmark fixture', 'Generated local workload'].includes(market.coverage.source)) continue;
    await write('history:ingest', { marketId: market.id, label: market.label, status: 'archived', source: 'Generated local workload',
      latestRevision: market.coverage.latestRevision, indexedRevision: market.coverage.indexedRevision, events: [] });
  }
  if (withIncident) await seedHistoryScaleIncident(client, convex, benchmark, study);
  if (challengePath) {
    const cases = JSON.parse(await readFile(challengePath, 'utf8'));
    for (const { issuer, receipts, ...scenario } of cases) {
      const { marketId, label, status, latestRevision } = scenario;
      await write('indexer:observe', { marketId, title: label, issuer, status, revision: latestRevision, snapshot: { benchmark: true } });
      await write('indexer:recordReceiptBatch', { marketId, receipts });
      await write('history:ingest', { ...scenario,
        checkpoints: scenario.checkpoints.map(({ blockHash, blockNumber, ...point }) => point) });
    }
  }
} catch (error) {
  await convex.stop();
  throw error;
}
Object.assign(env, { DAIBOON_CONVEX_URL: convex.url, DAIBOON_DESK_KEY: convex.deskKey,
  DAIBOON_WORKER_KEY: convex.workerKey, DAIBOON_JOURNAL_KEY: convex.journalKey });
const desktop = fork(resolve('scripts/desktop.mjs'), ['--production'], {
  env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true,
});
const exited = once(desktop, 'exit');
const shutdown = () => { if (desktop.connected) desktop.send('shutdown'); };
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

async function request(path, body) {
  const origin = origins.issuer;
  const response = await fetch(origin + '/api/' + path, body ? {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : undefined);
  if (!response.ok) throw Error(`${path} returned HTTP ${response.status}`);
  return response.json();
}

try {
  while (desktop.exitCode === null) {
    try { await request('platform-examples'); break; } catch { await delay(1_000); }
  }
  if (desktop.exitCode !== null) throw Error('The history study desktop exited during startup.');
  console.log('History study is ready. Synthetic scale fixtures are visible on the issuer desk.');
  if (withRoles) {
    const started = performance.now();
    const roleScope = await seedHistoryStudyRoles(client, convex, benchmark);
    await issueHistoryStudyInvitation(study, env, origins.supplier, roleScope);
    console.log(`Indexed ${roleScope.supplierRecords} supplier records and ${roleScope.traderRecords} trader records and authenticated the invitation in ${Math.round(performance.now() - started)} ms.`);
    console.log('The scoped supplier and trader views are ready for the generated market.');
  }
  await writeFile(join(study, 'origins.json'), JSON.stringify(origins, null, 2) + '\n');
  if (!noExamples) {
    await request('platform-examples', {});
    const deadline = Date.now() + 480_000;
    while (Date.now() < deadline) {
      const example = await request('platform-examples');
      if (example.state === 'error') throw Error('The example market walkthrough could not be created.');
      if (example.state === 'completed') break;
      await delay(2_500);
    }
    const result = await request('commission-portfolio');
    const former = result.commissions.find(({ investigation }) => investigation?.handover && investigation.payment);
    if (!former) throw Error('The provider continuity example is missing after commissioning.');
    const grant = await request('supplier-invitations', { id: former.id,
      provider_wallet: former.investigation.handover.previous, label: 'History study participant', valid_hours: 1 });
    const invitation = new URL(grant.url);
    if (invitation.origin !== origins.supplier) throw Error('The supplier invitation points outside this study.');
    await writeFile(join(study, 'supplier-invitation.txt'), invitation.href + '\n', { mode: 0o600 });
    console.log('Local private-chain examples are complete. The scoped supplier invitation is in the private study directory.');
  }
  await exited;
} finally {
  shutdown();
  await exited;
  await convex.stop();
}
