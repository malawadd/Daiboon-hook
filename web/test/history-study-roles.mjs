import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { makeFunctionReference } from 'convex/server';
import { historyFixtures } from '../../worker/history-fixtures.mjs';

const execute = promisify(execFile);
const source = 'Generated local workload';
const workspace = 'desk';
const threeHours = 3 * 60 * 60 * 1_000;

export async function seedHistoryStudyRoles(client, convex, benchmark) {
  if (benchmark.projectionOnly || benchmark.rawOnly) throw Error('The role study requires both fixture stores.');
  const [{ marketId }] = historyFixtures({ limit: 1 });
  const read = (operation, values, scope = workspace) => client.query(makeFunctionReference(operation), {
    key: convex.deskKey, workspace: scope, ...values,
  });
  const write = (scope, events, market) => client.mutation(makeFunctionReference('history:ingest'), {
    key: convex.workerKey, workspace: scope, verificationWorkspace: workspace, marketId,
    label: market.label, status: 'archived', source,
    latestRevision: market.coverage.latestRevision, indexedRevision: market.coverage.indexedRevision, events,
  });
  const { markets: [market] } = await read('history:overview', { marketIds: [marketId] });
  assert.ok(market?.coverage.source === source && !market.nativeDesk);
  const { firstObserved, lastObserved } = market.coverage;
  const anchor = firstObserved + Math.round((lastObserved - firstObserved) / (3 * threeHours)) * threeHours;
  const from = anchor - threeHours;
  const to = anchor + 16 * threeHours;
  const { events: candidates } = await read('history:records', { marketId, from, to, kind: 'compensation' });
  const payment = candidates.find((record) => record.status === 'canonical');
  const wallet = payment?.relationships.find(({ role }) => role === 'former operator')?.id;
  assert.match(wallet || '', /^0x[0-9a-f]{40}$/);
  // A combined store is required. Verify a paid fixture log before deriving any role views.
  const paymentProof = await read('history:proof', { marketId, receiptWorkspace: workspace,
    event: payment.key, logIndex: payment.evidence[0].logIndex, restricted: false });
  assert.equal(paymentProof?.source, source);
  assert.equal(paymentProof.verification, 'canonical');

  async function project(scope, filter, derive) {
    let cursor = null;
    let count = 0;
    do {
      const page = await read('history:records', { marketId, ...filter, cursor });
      const events = page.events.flatMap(({ marketId: _, ...event }) => derive(event) || []);
      for (let offset = 0; offset < events.length; offset += 24) {
        await write(scope, events.slice(offset, offset + 24), market);
      }
      count += events.length;
      cursor = page.nextCursor;
    } while (cursor);
    assert.ok(count > 0, `The generated fixture has no records for ${scope}.`);
    return count;
  }

  function scopedRecord(event, relation, description, paymentOrSettlement) {
    const visible = event.status === 'canonical' && paymentOrSettlement;
    return { ...event, description, relationships: [relation], amounts: visible ? event.amounts : [],
      evidence: visible ? event.evidence.map(({ label, logIndex }) => ({ label, logIndex })) : [] };
  }

  const supplierScope = `${workspace}:supplier:${wallet}`;
  const traderScope = `${workspace}:trader`;
  const [supplierRecords, traderRecords] = await Promise.all([
    project(supplierScope, { entity: wallet }, (event) => {
      const role = event.relationships.find(({ id }) => id === wallet)?.role;
      const relevant = (event.kind === 'compensation' && role === 'former operator') ||
        (event.kind === 'authority' && role === 'standby operator') ||
        (event.kind === 'failure' && role === 'active operator');
      if (!relevant) return null;
      return scopedRecord(event, { id: wallet, label: wallet, role: 'invited supplier' },
        'Generated service activity for the invited supplier wallet.', event.kind === 'compensation');
    }),
    project(traderScope, { kind: 'trade' }, (event) => scopedRecord(event,
      { id: `market:${marketId}:orders`, label: 'Customer orders', role: 'order activity' },
      'Generated customer settlement from the same fixture period.', true)),
  ]);
  return { marketId, label: market.label, wallet, from, to, issuerRecords: market.receipts, supplierRecords, traderRecords };
}

export async function issueHistoryStudyInvitation(study, env, supplierOrigin, scope) {
  const path = join(study, 'role-supplier-invitation.txt');
  const { port } = new URL(supplierOrigin);
  const python = env.DAIBOON_V14_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const invitationEnv = { ...env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' };
  for (const name of ['DAIBOON_DESK_KEY', 'DAIBOON_WORKER_KEY', 'CONVEX_DEPLOY_KEY', 'CONVEX_SELF_HOSTED_ADMIN_KEY']) {
    delete invitationEnv[name];
  }
  await execute(python, [resolve('operator-desk/tests/history_study_invitation.py'),
    study, scope.marketId, scope.wallet, port], { env: invitationEnv, windowsHide: true, timeout: 60_000 });
  const invitation = new URL((await readFile(path, 'utf8')).trim());
  assert.ok(invitation.origin === supplierOrigin, 'The role invitation must point within the study.');
  const response = await fetch(new URL('/api/market-history', supplierOrigin), {
    headers: { Authorization: `Bearer ${invitation.hash.slice(1)}` },
  });
  assert.equal(response.status, 200, 'The study invitation must be authenticated by the running role portal.');
  const { markets } = await response.json();
  assert.deepEqual(markets.map(({ id }) => id), [scope.marketId]);
  await writeFile(join(study, 'role-study.json'), JSON.stringify(scope, null, 2) + '\n');
}
