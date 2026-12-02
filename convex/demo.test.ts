import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import { api } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/!(*.test.*)*.*s');
const key = 'meeting-key'.repeat(6);
const session = 'first visitor';
const sample = {
  key,
  session,
  environment: 'sepolia',
  mode: 'demo',
  role: 'trader',
  request: { market: 'shared', action: 'trade', actor: 'trader' },
  prepared: { label: 'Settle order', phase: 'swap' },
};
beforeEach(() => vi.stubEnv('DAIBOON_DESK_KEY', key));
afterEach(() => vi.unstubAllEnvs());

it('reserves the shared daily budget across visitors exactly once per signed transaction', async () => {
  const t = convexTest(schema, modules);
  const first = await t.mutation(api.demo.prepare, sample);
  const second = await t.mutation(api.demo.prepare, { ...sample, session: 'another visitor' });
  const signed = { key, session, id: first, hash: 'hash-a', raw: 'signed-a', reserve: '60', limit: '100' };
  await t.mutation(api.demo.submit, signed);
  await t.mutation(api.demo.submit, signed);
  await expect(
    t.mutation(api.demo.submit, { ...signed, id: second, session: 'another visitor', hash: 'hash-b' }),
  ).rejects.toThrow(/gas allocation/);
  await expect(t.query(api.demo.intent, { key, session: 'elsewhere', id: first })).rejects.toThrow(
    /unavailable/,
  );
  await t.mutation(api.demo.settle, {
    key,
    session,
    id: first,
    hash: 'hash-a',
    result: { receipt: { blockNumber: 12 } },
  });
  const rows = await t.query(api.demo.recent, { key, session, environment: 'sepolia' });
  expect(rows).toMatchObject([{ stage: 'confirmed', blockNumber: 12, canContinue: false }]);
  expect(rows[0]).not.toHaveProperty('raw');
  expect(await t.query(api.demo.recent, { key, session, environment: 'fork' })).toEqual([]);
});

it('registers a confirmed independent issue once and scopes fork ownership to the visitor', async () => {
  const t = convexTest(schema, modules);
  await t.mutation(api.demo.attach, { key, session, instance: 'base-instance', capability: 'rpc-scope' });
  await expect(
    t.mutation(api.demo.attach, {
      key,
      session: 'other',
      instance: 'base-instance',
      capability: 'new-scope',
    }),
  ).rejects.toThrow(/another visitor/);
  expect(await t.query(api.demo.forks, { key, session: 'other' })).toEqual([]);
  const id = await t.mutation(api.demo.prepare, {
    ...sample,
    mode: 'wallet',
    role: 'issuer',
    request: { actor: 'issuer', action: 'issue', market: 'shared' },
  });
  await t.mutation(api.demo.submit, { key, session, id, hash: 'issued', reserve: '0', limit: '0' });
  const settlement = {
    key,
    session,
    id,
    hash: 'issued',
    result: { market: { id: 'new-pool' }, receipt: { blockNumber: 17 } },
  };
  await t.mutation(api.demo.settle, settlement);
  await t.mutation(api.demo.settle, settlement);
  expect(await t.query(api.demo.markets, { key, environment: 'sepolia' })).toMatchObject([
    { market: 'new-pool', origin: 'shared' },
  ]);
  expect(await t.query(api.demo.markets, { key, environment: 'base-instance' })).toEqual([]);
});
