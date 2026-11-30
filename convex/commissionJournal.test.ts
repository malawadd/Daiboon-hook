import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import { api } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/!(*.test.*)*.*s');
const journal = api.commissionJournal;
const scope = { key: 'journal-key-'.repeat(4), namespace: 'desk' };
const summary = { issuer: 'issuer', title: 'Commissioning fixture', status: 'requested' };
const opaque = ['exact UTF-8 JSON stays opaque: {"amount":18446744073709551631,"signature":"0x00aB"}'];
const request = (identifier: string, token: string) => ({
  ...scope, ...summary, identifier, token, digest: 'create-' + identifier, state: opaque, response: opaque,
});
const native = { native: ['signed bytes'], working: opaque, attempt: 'native-attempt' };
const page = { numItems: 10, cursor: null };

async function setup() {
  const t = convexTest(schema, modules);
  await t.mutation(journal.beginImport, { ...scope, source: 'empty' });
  await t.mutation(journal.finishImport, { ...scope, source: 'empty', count: 0 });
  return t;
}

describe('V14 commissioning journal', () => {
  beforeEach(() => vi.stubEnv('DAIBOON_JOURNAL_KEY', scope.key));
  afterEach(() => vi.unstubAllEnvs());

  it('preserves native bytes and stable responses across concurrent per-market revisions', async () => {
    const t = await setup();
    const first = request('first', 'first-create');
    const second = request('second', 'second-create');
    const payload = ['a'.repeat(65_536), ...Array.from({ length: 16 }, (_, i) => String(i % 10).repeat(65_536))];
    await Promise.all([
      t.mutation(journal.create, { ...first, response: payload }),
      t.mutation(journal.create, second),
    ]);
    await expect(t.mutation(journal.create, first)).resolves.toEqual(payload);
    await expect(t.mutation(journal.create, { ...first, digest: 'different' })).rejects.toThrow('different inputs');
    const action = { ...scope, identifier: first.identifier, revision: 1, token: 'first-action', digest: 'first-action-digest' };
    const other = { ...scope, identifier: second.identifier, revision: 1, token: 'second-action', digest: 'second-action-digest' };
    const [pending, independent] = await Promise.all([
      t.mutation(journal.start, { ...action, prepared: native }),
      t.mutation(journal.start, { ...other, completed: { state: opaque, response: opaque, status: 'selected' } }),
    ]);
    expect(pending).toMatchObject({ native: native.native, working: opaque, attempt: native.attempt, status: 'pending' });
    expect(independent).toMatchObject({ response: opaque, status: 'done' });
    await expect(t.mutation(journal.start, { ...action, token: 'wrong-action', prepared: native }))
      .rejects.toThrow('original token');
    await expect(t.mutation(journal.start, { ...other, token: 'stale-action', prepared: native }))
      .rejects.toThrow('revision changed');
    await expect(t.mutation(journal.start, { ...action, prepared: { ...native, attempt: 'discarded' } }))
      .resolves.toMatchObject({ attempt: native.attempt });
    await expect(t.mutation(journal.finish, { ...action, state: opaque, response: opaque, status: 'selected', attempt: 'wrong' }))
      .rejects.toThrow('preparation changed');
    await t.mutation(journal.finish, { ...action, state: opaque, response: opaque, status: 'selected', attempt: native.attempt });
    await expect(t.mutation(journal.finish, {
      ...action, state: opaque, response: ['must not replace'], status: 'selected', attempt: native.attempt,
    })).resolves.toEqual(opaque);
    const summaries = await t.query(journal.requestSummaries, { ...scope, newest: true, page });
    expect(summaries.page).toHaveLength(2);
    expect(summaries.page.every(({ revision, status }) => revision === 2 && status === 'selected')).toBe(true);
    await expect(t.query(journal.readRequest, { ...scope, identifier: first.identifier }))
      .resolves.toEqual({ state: opaque, pending: null });
    await expect(t.query(journal.readInitialResponse, { ...scope, identifier: first.identifier }))
      .resolves.toEqual(payload);
    await expect(t.query(journal.readInitialResponse, { ...scope, identifier: second.identifier }))
      .resolves.toEqual(opaque);
    await expect(t.query(journal.readInitialResponse, { ...scope, identifier: 'unknown' })).resolves.toBeNull();
    await expect(t.query(journal.status, { ...scope, key: 'another-service-key'.repeat(3) })).rejects.toThrow('credentials');
  });

  it('resumes an interrupted import and preserves comparisons and outstanding preparations', async () => {
    const t = convexTest(schema, modules);
    const source = 'legacy-checksum';
    await t.mutation(journal.beginImport, { ...scope, source });
    await t.mutation(journal.importRow, { ...scope, source, position: 0, row: {
      kind: 'request', identifier: 'legacy', revision: 7, ...summary, pending: 'legacy-token', state: opaque,
    } });
    await expect(t.query(journal.readRequest, { ...scope, identifier: 'legacy' })).rejects.toThrow('finished importing');
    await expect(t.mutation(journal.beginImport, { ...scope, source })).resolves.toEqual({ imported: 1, ready: false });
    await expect(t.mutation(journal.beginImport, { ...scope, source: 'different' })).rejects.toThrow('source changed');
    const positionOne = {
      ...scope, source, position: 1, row: { kind: 'command' as const, identifier: 'legacy',
        token: 'legacy-token', digest: 'legacy-action', status: 'pending' as const, ...native },
    };
    await t.mutation(journal.importRow, positionOne);
    await expect(t.mutation(journal.importRow, positionOne)).resolves.toBe(2);
    await t.mutation(journal.importRow, { ...scope, source, position: 2, row: {
      kind: 'comparison', identifier: 'legacy', digest: 'legacy-comparison', report: opaque,
    } });
    await t.mutation(journal.importRow, { ...scope, source, position: 3, row: {
      kind: 'challenge', identifier: 'legacy', revision: 2, expires: 1, challenge: 'legacy-signed',
      token: 'legacy-challenge-token', digest: 'legacy-challenge', signature: '0x00aB', payload: opaque, response: opaque,
    } });
    await t.mutation(journal.finishImport, { ...scope, source, count: 4 });
    await expect(t.query(journal.status, scope)).resolves.toMatchObject({ ready: true,
      counts: { commissions: 1, commission_commands: 1, commission_preparations: 1, commission_comparisons: 1,
        provider_challenges: 1 } });
    await expect(t.mutation(journal.submitChallenge, { ...scope, identifier: 'legacy', revision: 2,
      challenge: 'legacy-signed', token: 'signed-offer:legacy-signed', digest: 'signed-legacy-challenge', signature: '0x00aB',
      state: opaque, response: ['must not replace'], status: 'requested',
    })).resolves.toEqual(opaque);
    await expect(t.query(journal.readComparison, { ...scope, identifier: 'legacy', digest: 'legacy-comparison' }))
      .resolves.toEqual(opaque);
    const command = { ...scope, identifier: 'legacy', revision: 7, token: 'legacy-token', digest: 'legacy-action' };
    await t.mutation(journal.rollback, { ...scope, token: command.token, digest: command.digest, attempt: native.attempt });
    const retry = { ...native, attempt: 'retry-attempt' };
    await t.mutation(journal.start, { ...command, prepared: retry });
    await t.mutation(journal.rollback, { ...scope, token: command.token, digest: command.digest, attempt: native.attempt });
    await expect(t.query(journal.readCommand, { ...scope, token: command.token }))
      .resolves.toMatchObject({ ...retry, status: 'pending' });
    await t.mutation(journal.finish, { ...command, state: opaque, response: opaque, status: 'closed', attempt: retry.attempt });
    await expect(t.query(journal.readRequest, { ...scope, identifier: 'legacy' }))
      .resolves.toEqual({ state: opaque, pending: null });
    const separate = { ...scope, namespace: 'desk:companions:safe' };
    await t.mutation(journal.beginImport, { ...separate, source: 'empty' });
    await t.mutation(journal.finishImport, { ...separate, source: 'empty', count: 0 });
    await expect(t.query(journal.readRequest, { ...separate, identifier: 'legacy' })).resolves.toBeNull();
  });

  it('commits a signed challenge and its command in one revision', async () => {
    const t = await setup();
    const commission = request('challenge-market', 'challenge-create');
    await t.mutation(journal.create, commission);
    const challenge = { ...scope, challenge: 'challenge', identifier: commission.identifier, revision: 1,
      token: 'challenge-token', digest: 'challenge-digest', payload: opaque, expires: Math.floor(Date.now() / 1000) + 900 };
    await t.mutation(journal.createChallenge, challenge);
    const signed = { ...scope, identifier: commission.identifier, revision: 1, signature: '0xAbC',
      challenge: challenge.challenge, token: 'signed-offer:challenge',
      digest: 'signed-digest', state: opaque, response: opaque, status: 'requested' };
    await t.mutation(journal.submitChallenge, signed);
    await expect(t.mutation(journal.submitChallenge, { ...signed, response: ['unexpected replacement'] }))
      .resolves.toEqual(opaque);
    await expect(t.query(journal.readCommand, { ...scope, token: signed.token })).resolves.toMatchObject({ status: 'done', response: opaque });
    const attempts = await t.query(journal.requestAttempts, { ...scope, identifier: commission.identifier, page });
    expect(attempts.page).toHaveLength(2);
  });

  it('retains one legacy prefix and appends native and signed revisions atomically', async () => {
    const t = await setup();
    const commission = request('mixed', 'mixed-create');
    await t.mutation(journal.create, commission);
    const action = { ...scope, identifier: commission.identifier, revision: 1, token: 'native', digest: 'native-digest' };
    await t.mutation(journal.start, { ...action, prepared: native });
    const second = { state: ['snapshot 2'], response: ['response 2'], status: 'requested', entry: ['entry 2'] };
    const replay = { identifier: commission.identifier, responseRevision: 2, response: second.response };
    await expect(t.mutation(journal.finish, { ...action, ...second, attempt: native.attempt })).resolves.toEqual(replay);
    await expect(t.mutation(journal.finish, { ...action, ...second, attempt: native.attempt })).resolves.toEqual(replay);
    const challenge = { ...scope, challenge: 'mixed-offer', identifier: commission.identifier, revision: 2,
      token: 'mixed-offer-token', digest: 'challenge-digest', payload: opaque, expires: Math.floor(Date.now() / 1000) + 900 };
    await t.mutation(journal.createChallenge, challenge);
    const signed = { ...scope, identifier: commission.identifier, revision: 2, signature: '0xAbC',
      challenge: challenge.challenge, token: 'signed-offer:'+challenge.challenge, digest: 'signed-digest',
      state: ['snapshot 3'], response: ['response 3'], status: 'requested', entry: ['entry 3'] };
    const signedReplay = { identifier: commission.identifier, responseRevision: 3, response: signed.response };
    await expect(t.mutation(journal.submitChallenge, signed)).resolves.toEqual(signedReplay);
    await expect(t.mutation(journal.submitChallenge, signed)).resolves.toEqual(signedReplay);
    await expect(t.query(journal.readChallenge, { ...scope, challenge: signed.challenge })).resolves.toMatchObject({ response: signedReplay });
    await expect(t.query(journal.readRevision, { ...scope, identifier: commission.identifier, revision: 2 })).resolves.toEqual(replay);
    await expect(t.query(journal.readHistory, { ...scope, identifier: commission.identifier, after: 0, through: 2 }))
      .resolves.toEqual({ revision: 2, legacyThrough: 1, legacy: opaque, entries: [] });
    await expect(t.query(journal.readHistory, { ...scope, identifier: commission.identifier, after: 1, through: 2 }))
      .resolves.toEqual({ revision: 2, legacyThrough: 1, legacy: null, entries: [{ revision: 2, entry: second.entry }] });
    await expect(t.query(journal.readHistory, { ...scope, identifier: commission.identifier, after: 2 }))
      .resolves.toEqual({ revision: 3, legacyThrough: 1, legacy: null, entries: [{ revision: 3, entry: signed.entry }] });
    await expect(t.query(journal.readRequest, { ...scope, identifier: commission.identifier }))
      .resolves.toEqual({ revision: 3, historyStart: 2, state: signed.state, pending: null });
  });
});
