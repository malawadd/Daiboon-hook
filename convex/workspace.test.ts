import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import { api } from './_generated/api';
import schema from './schema';
import { serviceOrigin } from '../worker/client';
import { runWorker } from '../worker/main';

const modules = import.meta.glob('./**/!(*.test.*)*.*s');
const desk = { key: 'desk'.repeat(16), workspace: 'desk', actor: 'owner' };
const worker = { key: 'worker'.repeat(10), workspace: 'desk', worker: 'worker-original' };
const marketId = '1'.repeat(32);
const terms = { issuer: 'issuer', objective: 'Market mandate', asset_inventory: '1000000', quote_inventory: '1000000',
  flow_budget: '750000', trade_size: '100000', service_budget: '100000', term_seconds: 600,
  direction: 'asset_to_quote', max_deploy_bps: 8000, fee_rights: 'issuer', exit_right: 'issuer_recall', reference: 'Opening midpoint' };

async function setup() {
  const t = convexTest(schema, modules);
  await t.mutation(api.workspace.bootstrap, { key: desk.key, workspace: desk.workspace });
  return t;
}

describe('Daiboon Convex workspace', () => {
  beforeEach(() => {
    vi.stubEnv('DAIBOON_DESK_KEY', desk.key);
    vi.stubEnv('DAIBOON_WORKER_KEY', worker.key);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('enforces separate service credentials and desk membership', async () => {
    const t = await setup();
    await expect(t.query(api.workspace.read, { ...desk, key: worker.key })).rejects.toThrow('credentials');
    await expect(t.query(api.workspace.read, { ...desk, actor: 'other' })).rejects.toThrow('membership');
    await expect(t.mutation(api.queue.claim, { ...worker, key: desk.key })).rejects.toThrow('credentials');
    await expect(t.mutation(api.workspace.saveDraft, { ...desk, actor: 'viewer', revision: 0,
      token: 'viewer-token', title: 'Market draft', fields: terms })).rejects.toThrow('cannot edit');
    await expect(t.mutation(api.workspace.enqueue, { ...desk, actor: 'curator', token: 'wrong-role', operation: 'commissions',
      parameters: { title: 'Market draft', ...terms } })).rejects.toThrow('cannot perform');
  });

  it('replays saves and submissions, rejects stale edits, and reopens a refused draft', async () => {
    const t = await setup();
    const payload = { ...desk, revision: 0, token: 'draft-save-a', title: 'Market draft', fields: terms, mode: 'guided' as const, step: 2 };
    const initial = await t.mutation(api.workspace.saveDraft, payload);
    const replay = await t.mutation(api.workspace.saveDraft, payload);
    expect(replay).toEqual(initial);
    await expect(t.mutation(api.workspace.saveDraft, { ...payload, title: 'Different title' })).rejects.toThrow('different inputs');
    await expect(t.mutation(api.workspace.saveDraft, { ...payload, id: initial.id, token: 'stale-save' })).rejects.toThrow('changed');
    const submission = { ...desk, id: initial.id, revision: initial.revision, token: 'submit-draft' };
    const submitted = await t.mutation(api.workspace.submitDraft, submission);
    expect(await t.mutation(api.workspace.submitDraft, submission)).toEqual(submitted);
    expect(await t.mutation(api.workspace.submitDraft, { ...submission, token: 'duplicate-draft' }).catch(() => null)).toBeNull();
    const claim = (await t.mutation(api.queue.claim, worker))!;
    await t.mutation(api.queue.settle, { ...worker, id: claim.id, attempt: claim.attempt,
      outcome: 'failed', detail: 'Invalid local terms' });
    const refreshed = await t.query(api.workspace.read, desk);
    expect(refreshed.drafts[0]).toMatchObject({ status: 'draft', revision: 3, mode: 'guided', step: 2 });
    expect(refreshed.commands[0]).toMatchObject({ id: submitted.id, state: 'failed' });
  });

  it('atomically submits the current normalized terms for a self-serve draft', async () => {
    const t = await setup();
    const draft = await t.mutation(api.workspace.saveDraft, { ...desk, revision: 0, token: 'save-display',
      title: 'Saved display terms', fields: { title: 'Saved display terms', asset_inventory: '1' }, mode: 'self-serve', step: 0 });
    const submission = { ...desk, id: draft.id, revision: draft.revision, token: 'submit-normalized',
      terms: { ...terms, title: 'Updated market terms', asset_inventory: '1250000', lp_fee_terms: { minimum: 0, opening: 200, maximum: 500 } } };
    const accepted = await t.mutation(api.workspace.submitDraft, submission);
    expect(await t.mutation(api.workspace.submitDraft, submission)).toEqual(accepted);
    await expect(t.mutation(api.workspace.submitDraft, { ...submission, terms: { ...submission.terms, asset_inventory: '2000000' } }))
      .rejects.toThrow('different inputs');
    const claim = (await t.mutation(api.queue.claim, worker))!;
    expect(claim.parameters).toEqual(submission.terms);
    await t.mutation(api.queue.settle, { ...worker, id: claim.id, attempt: claim.attempt, outcome: 'failed' });
    const reopened = (await t.query(api.workspace.read, desk)).drafts[0];
    expect(reopened).toMatchObject({ status: 'draft', title: 'Updated market terms',
      fields: { ...submission.terms, draftAmountsInBaseUnits: true } });
    await expect(t.mutation(api.workspace.submitDraft, { ...submission, token: 'new-stale-token' })).rejects.toThrow('changed');
    const retry = await t.mutation(api.workspace.submitDraft, { ...desk, id: draft.id, revision: reopened.revision, token: 'submit-after-failure' });
    const acceptedRetry = (await t.mutation(api.queue.claim, worker))!;
    expect(acceptedRetry.parameters).toEqual(submission.terms);
    await t.mutation(api.queue.settle, { ...worker, id: retry.id, attempt: acceptedRetry.attempt, outcome: 'succeeded', marketId });
    expect((await t.query(api.workspace.read, desk)).drafts[0]).toMatchObject({ status: 'submitted', marketId });
  });

  it('leases commands exclusively, fences an expired worker, and stores original command results', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const t = await setup();
    const input = { ...desk, token: 'create-001', operation: 'commissions', parameters: { title: 'Market draft', ...terms } };
    const results = await Promise.all([t.mutation(api.workspace.enqueue, input), t.mutation(api.workspace.enqueue, input)]);
    expect(results[0].id).toBe(results[1].id);
    const claim = (await t.mutation(api.queue.claim, worker))!;
    const replacement = { ...worker, worker: 'worker-replacement' };
    expect(await t.mutation(api.queue.claim, replacement)).toBeNull();
    vi.setSystemTime(1_030_001);
    const takeover = (await t.mutation(api.queue.claim, replacement))!;
    expect(takeover).toMatchObject({ id: claim.id, attempt: 2 });
    await expect(t.mutation(api.queue.heartbeat, { ...worker, id: claim.id, attempt: claim.attempt })).rejects.toThrow('lease');
    await expect(t.mutation(api.queue.settle, { ...worker, id: claim.id, attempt: claim.attempt, outcome: 'failed' })).rejects.toThrow('lease');
    const result = { receipt: { tokenAmount: '1000000', description: 'تفاصيل' } };
    await t.mutation(api.queue.settle, { ...replacement, id: claim.id, attempt: takeover.attempt, outcome: 'succeeded',
      marketId, resultText: JSON.stringify(result) });
    const command = await t.query(api.workspace.command, { ...desk, id: claim.id });
    expect(command).toMatchObject({ state: 'succeeded', attempts: 2, marketId, result });
    expect(command?.steps.map(({ stage }) => stage)).toEqual(['queued', 'claimed', 'reconciling', 'succeeded']);
  });

  it('keeps commissioned queue results as authorized journal references', async () => {
    const t = await setup();
    const journal = api.commissionJournal;
    const scope = { key: 'journal-key'.repeat(4), namespace: 'commission-history' };
    vi.stubEnv('DAIBOON_JOURNAL_KEY', scope.key);
    await t.mutation(journal.beginImport, { ...scope, source: 'empty' });
    await t.mutation(journal.finishImport, { ...scope, source: 'empty', count: 0 });
    const token = 'reference-create';
    const title = 'Saved commission';
    const queued = await t.mutation(api.workspace.enqueue, { ...desk, actor: 'issuer', token, operation: 'commissions',
      parameters: { ...terms, title } });
    const claim = (await t.mutation(api.queue.claim, worker))!;
    const payload = { ...worker, id: claim.id, attempt: claim.attempt, outcome: 'succeeded' as const,
      marketId, resultRevision: { namespace: scope.namespace, revision: 1 } };
    await expect(t.mutation(api.queue.settle, payload)).rejects.toThrow('saved commissioning result');
    await t.mutation(journal.create, { ...scope, identifier: marketId, issuer: terms.issuer, title,
      status: 'requested', token, digest: 'saved', state: ['compact state'], response: ['compact response'], entry: ['first entry'] });
    await t.mutation(api.queue.settle, payload);
    expect(queued.id).toBe(claim.id);
    await expect(t.run((ctx) => ctx.db.query('commandResults').collect())).resolves.toEqual([]);
    await expect(t.query(api.workspace.command, { ...desk, id: claim.id })).resolves.toMatchObject({ resultStored: true });
    await expect(t.query(api.workspace.commandResult, { ...desk, id: claim.id }))
      .resolves.toEqual({ identifier: marketId, responseRevision: 1, response: ['compact response'] });
    await expect(t.query(api.workspace.commandResultHistory, { ...desk, actor: 'issuer', id: claim.id, after: 0 }))
      .resolves.toMatchObject({ revision: 1, entries: [{ revision: 1, entry: ['first entry'] }] });
    await expect(t.query(api.workspace.commandResult, { ...desk, actor: 'viewer', id: claim.id })).resolves.toBeNull();
    await expect(t.query(api.workspace.commandResultHistory, { ...desk, actor: 'viewer', id: claim.id, after: 0 })).resolves.toBeNull();
  });

  it('passes blocked historical jobs, preserves market conflicts, and reclaims an expired lane', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const t = await setup();
    const marketB = '2'.repeat(32);
    const refresh = (id: string, token: string) => t.mutation(api.workspace.enqueue, {
      ...desk, operation: 'operations-refresh', token, parameters: { id, revision: 1 },
    });
    const first = await refresh(marketId, 'first-refresh');
    const firstLease = (await t.mutation(api.queue.claim, worker))!;
    expect(firstLease).toMatchObject({ id: first.id, marketId });
    await expect(refresh(marketId, 'same-market')).rejects.toThrow('awaiting reconciliation');
    await t.run(async (ctx) => {
      const organization = (await ctx.db.query('organizations').first())!._id;
      // These jobs predate the persisted market target.
      for (let i = 0; i < 128; i += 1) {
        await ctx.db.insert('commands', { organization, actor: desk.actor, operation: 'operations-refresh',
          parameters: { id: marketId, revision: 1 }, state: 'queued', fingerprint: `previous-${i}`,
          attempts: 0, availableAt: 999_999, updatedAt: 999_999 });
      }
    });
    const second = await refresh(marketB, 'second-refresh');
    const secondWorker = { ...worker, worker: 'worker-alternate' };
    expect(await t.mutation(api.queue.claim, secondWorker)).toMatchObject({ id: second.id, marketId: marketB });
    vi.setSystemTime(1_025_000);
    await t.mutation(api.queue.heartbeat, { ...secondWorker, id: second.id, attempt: 1 });
    vi.setSystemTime(1_030_001);
    const replacement = { ...worker, worker: 'worker-takeover' };
    expect(await t.mutation(api.queue.claim, replacement)).toMatchObject({ id: first.id, marketId, attempt: 2 });
    await expect(t.mutation(api.queue.settle, { ...worker, id: first.id, attempt: 1, outcome: 'succeeded' }))
      .rejects.toThrow('current command lease');
    expect((await t.query(api.workspace.command, { ...desk, id: second.id }))?.state).toBe('running');
  });

  it('binds a saved trader order to its market before the worker can dispatch it', async () => {
    const t = await setup();
    const refresh = await t.mutation(api.workspace.enqueue, {
      ...desk, operation: 'operations-refresh', token: 'held-market', parameters: { id: marketId, revision: 1 },
    });
    const running = (await t.mutation(api.queue.claim, worker))!;
    expect(running.id).toBe(refresh.id);
    const order = { ...desk, operation: 'trader-order', token: 'previous-order',
      parameters: { quote_id: 'a'.repeat(32), minimum_out: '10' } };
    const accepted = await t.mutation(api.workspace.enqueue, order);
    const otherWorker = { ...worker, worker: 'worker-trader' };
    const claim = (await t.mutation(api.queue.claim, otherWorker))!;
    expect(claim.id).toBe(accepted.id);
    const binding = { ...otherWorker, id: claim.id, attempt: claim.attempt, marketId };
    expect(await t.mutation(api.queue.bindMarket, binding)).toBe(false);
    await t.mutation(api.queue.settle, { ...worker, id: running.id, attempt: running.attempt, outcome: 'succeeded' });
    expect(await t.mutation(api.queue.bindMarket, binding)).toBe(true);
    expect(await t.mutation(api.workspace.enqueue, { ...order, marketId })).toMatchObject({ id: claim.id, marketId });
  });

  it('keeps background indexing and command indexing exclusive on the same market', async () => {
    const t = await setup();
    const scanner = { ...worker, marketId };
    const executor = { ...worker, worker: 'worker-executor' };
    expect(await t.mutation(api.queue.scanLease, { ...scanner, phase: 'acquire' })).toBe(true);
    expect(await t.mutation(api.queue.scanLease, { ...executor, marketId, phase: 'acquire' })).toBe(false);
    const refresh = (id: string) => t.mutation(api.workspace.enqueue, {
      ...desk, operation: 'operations-refresh', token: `scan-refresh-${id}`, parameters: { id, revision: 1 },
    });
    const scanned = await refresh(marketId);
    const other = await refresh('2'.repeat(32));
    expect((await t.mutation(api.queue.claim, executor))?.id).toBe(other.id);
    expect(await t.mutation(api.queue.scanLease, { ...scanner, phase: 'release' })).toBe(true);
    expect((await t.mutation(api.queue.claim, executor))?.id).toBe(scanned.id);
    expect(await t.mutation(api.queue.scanLease, { ...scanner, phase: 'acquire' })).toBe(false);
  });

  it('indexes only verified event logs and removes them if the chain checkpoint diverges', async () => {
    const t = await setup();
    const scope = { workspace: 'desk', key: worker.key, marketId };
    const snapshot = { market: { id: 'private-market' } };
    await t.mutation(api.indexer.observe, { ...scope, title: 'Market draft', issuer: 'issuer', status: 'active', revision: 2,
      networkIdentity: 'private-workspace-a', snapshot });
    await expect(t.mutation(api.indexer.observe, { ...scope, title: 'Market draft', issuer: 'issuer', status: 'active', revision: 3,
      networkIdentity: 'private-workspace-b', snapshot })).rejects.toThrow('different chain');
    await expect(t.mutation(api.indexer.commitRevision, { ...scope, revision: 2, entry: {}, expectedReceipts: [] })).rejects.toThrow('earlier');
    const tx = `0x${'a'.repeat(64)}`;
    const evidence = { ...scope, revision: 1, transactionHash: tx, blockHash: `0x${'b'.repeat(64)}`, blockNumber: 42,
      receipt: { transactionHash: tx }, logs: [{ logIndex: 0, address: `0x${'c'.repeat(40)}`, topics: [], data: '0x' }] };
    await t.mutation(api.indexer.recordReceipt, { ...evidence, verification: 'unverified' });
    await t.mutation(api.indexer.commitRevision, { ...scope, revision: 1, entry: { action: 'test' }, expectedReceipts: [tx] });
    expect((await t.query(api.workspace.market, { ...desk, marketId }))?.events).toEqual([]);
    await t.mutation(api.indexer.recordReceipt, { ...evidence, verification: 'canonical' });
    await t.mutation(api.indexer.recordReceipt, { ...evidence, verification: 'canonical' });
    expect((await t.query(api.workspace.market, { ...desk, marketId }))?.events).toHaveLength(1);
    await t.mutation(api.indexer.recordReceipt, { ...evidence, verification: 'mismatch' });
    const current = await t.query(api.workspace.market, { ...desk, marketId });
    expect(current).toMatchObject({ indexedRevision: 1, events: [], receipts: [{ verification: 'mismatch' }] });
  });

  it('preserves the V14 revision for recent supplier activity and historical retries', async () => {
    const t = await setup();
    await t.mutation(api.indexer.observe, { workspace: 'desk', key: worker.key, marketId, title: 'Market draft',
      issuer: 'issuer', status: 'requested', revision: 2, snapshot: { market: null } });
    const command = { ...desk, operation: 'commission-action', marketId,
      parameters: { action: 'review', role: 'curator', offer_id: 'supplier-offer', decision: 'approve', rationale: 'Reviewed the signed terms.' } };
    const stale = await t.mutation(api.workspace.enqueue, { ...command, token: 'legacy-review', expectedRevision: 1 });
    const claimed = (await t.mutation(api.queue.claim, worker))!;
    expect(claimed).toMatchObject({ id: stale.id, expectedRevision: 1, wireToken: 'legacy-review' });
    await t.mutation(api.queue.settle, { ...worker, id: claimed.id, attempt: claimed.attempt, outcome: 'failed', httpStatus: 409 });
    await expect(t.mutation(api.workspace.enqueue, { ...command, token: 'current-supplier-review', expectedRevision: 3 })).resolves
      .toMatchObject({ state: 'queued' });
    const claim = await t.mutation(api.queue.claim, worker);
    expect(claim?.expectedRevision).toBe(3);
  });

  it('requires HTTPS opt-in and sends separate credentials to the configured services', async () => {
    const controller = new AbortController();
    const convexUrl = 'https://convex-staging.invalid';
    const executionUrl = 'https://execution-staging.invalid';
    const executionKey = 'execution'.repeat(6);
    const config = { url: convexUrl, key: worker.key, legacy: executionUrl, signal: controller.signal,
      allowConvexHttps: true, allowExecutionHttps: true };
    expect(() => serviceOrigin(convexUrl)).toThrow('loopback');
    expect(() => serviceOrigin('http://convex-staging.invalid', true)).toThrow('HTTPS');
    expect(() => serviceOrigin(`${convexUrl}/api`, true)).toThrow('origin');
    await expect(runWorker(config)).rejects.toThrow('service token');
    await expect(runWorker({ ...config, executionKey: worker.key })).rejects.toThrow('separate credentials');
    const calls: { url: string; headers: Headers; payload?: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, options?: RequestInit) => {
      const url = String(input);
      calls.push({ url, headers: new Headers(options?.headers), payload: options?.body?.toString() });
      if (url.startsWith(convexUrl)) return Response.json({ status: 'success', value: null, logLines: [] });
      controller.abort();
      return Response.json({ requests: [] });
    }));
    await runWorker({ ...config, executionKey });
    expect(calls.map(({ url }) => url)).toEqual([`${convexUrl}/api/mutation`, `${executionUrl}/api/commissions`]);
    expect(calls[0].payload).toContain(worker.key);
    expect(calls[0].payload).not.toContain(executionKey);
    expect(calls[1].headers.get('authorization')).toBe(`Bearer ${executionKey}`);
    expect(calls[1].payload).toBeUndefined();
  });
});
