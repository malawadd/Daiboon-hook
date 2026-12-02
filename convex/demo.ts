import { v } from 'convex/values';
import { mutation, query } from './_generated/server';
import { authorizeKey } from './domain';

const key = v.string();
const session = v.string();
const auth = (secret: string) => authorizeKey(secret, 'DAIBOON_DESK_KEY');

export const attach = mutation({
  args: { key, session, instance: v.string(), capability: v.string() },
  handler: async (ctx, a) => {
    auth(a.key);
    const prior = await ctx.db
      .query('demoForkOwners')
      .withIndex('by_instance', (q) => q.eq('instance', a.instance))
      .unique();
    if (prior) {
      if (prior.session !== a.session) throw Error('Fork belongs to another visitor.');
      return;
    }
    await ctx.db.insert('demoForkOwners', {
      session: a.session,
      instance: a.instance,
      capability: a.capability,
    });
  },
});
export const forks = query({
  args: { key, session },
  handler: async (ctx, a) => {
    auth(a.key);
    return ctx.db
      .query('demoForkOwners')
      .withIndex('by_session', (q) => q.eq('session', a.session))
      .collect();
  },
});
export const walletFork = query({
  args: { key, capability: v.string() },
  handler: async (ctx, a) => {
    auth(a.key);
    return (
      (
        await ctx.db
          .query('demoForkOwners')
          .withIndex('by_capability', (q) => q.eq('capability', a.capability))
          .unique()
      )?.instance ?? null
    );
  },
});
export const prepare = mutation({
  args: {
    key,
    session,
    environment: v.string(),
    mode: v.string(),
    role: v.string(),
    request: v.any(),
    prepared: v.any(),
  },
  handler: async (ctx, { key: secret, ...row }) => {
    auth(secret);
    return ctx.db.insert('demoIntents', { ...row, stage: 'prepared', created: Date.now() });
  },
});
export const intent = query({
  args: { key, session, id: v.id('demoIntents') },
  handler: async (ctx, a) => {
    auth(a.key);
    const row = await ctx.db.get(a.id);
    if (!row || row.session !== a.session) throw Error('This action is unavailable in this browser.');
    return row;
  },
});
export const recent = query({
  args: { key, session, environment: v.string() },
  handler: async (ctx, a) => {
    auth(a.key);
    const rows = await ctx.db
      .query('demoIntents')
      .withIndex('by_session_environment', (q) => q.eq('session', a.session).eq('environment', a.environment))
      .filter((q) => q.neq(q.field('stage'), 'prepared'))
      .order('desc')
      .take(96);
    return rows.map((r) => ({
      id: r._id,
      action: r.request.action,
      market: r.request.market ?? null,
      stage: r.stage,
      hash: r.hash ?? null,
      created: r.created,
      label: r.prepared.label,
      role: r.role,
      actor: r.request.actor,
      failure: r.failure ?? null,
      blockNumber: r.result?.receipt?.blockNumber ?? null,
      phase: r.prepared?.phase ?? null,
      canContinue:
        r.stage === 'confirmed' &&
        !r.result?.market &&
        (['issue', 'accept', 'fund', 'proposeStandby', 'recover'].includes(r.request.action) ||
          r.prepared?.phase === 'approve'),
    }));
  },
});
export const markets = query({
  args: { key, environment: v.string() },
  handler: async (ctx, a) => {
    auth(a.key);
    return ctx.db
      .query('demoIssuedMarkets')
      .withIndex('by_market', (q) => q.eq('environment', a.environment))
      .collect();
  },
});
// Reserve a worst-case fee once per signed action, before broadcast. This cap is shared across visitors.
export const submit = mutation({
  args: {
    key,
    session,
    id: v.id('demoIntents'),
    hash: v.string(),
    raw: v.optional(v.string()),
    reserve: v.string(),
    limit: v.string(),
  },
  handler: async (ctx, a) => {
    auth(a.key);
    const row = await ctx.db.get(a.id);
    if (!row || row.session !== a.session) throw Error('Unknown action.');
    if (row.hash) {
      if (row.hash !== a.hash) throw Error('A different transaction is already recorded.');
      return;
    }
    if (row.stage !== 'prepared') throw Error('Action unavailable.');
    if (BigInt(a.reserve) > 0n) {
      const bucket = row.environment + '/' + new Date(Date.now()).toISOString().slice(0, 10);
      const current = await ctx.db
        .query('demoGasWindows')
        .withIndex('by_bucket', (q) => q.eq('bucket', bucket))
        .unique();
      const reserved = BigInt(current?.reserved ?? 0) + BigInt(a.reserve);
      if (reserved > BigInt(a.limit))
        throw Error('The shared demo reached its daily test gas allocation. Use your wallet or a fork.');
      if (current) await ctx.db.patch(current._id, { reserved: String(reserved) });
      else await ctx.db.insert('demoGasWindows', { bucket, reserved: String(reserved) });
    }
    await ctx.db.patch(a.id, { hash: a.hash, ...(a.raw ? { raw: a.raw } : {}), stage: 'submitted' });
  },
});
export const settle = mutation({
  args: {
    key,
    session,
    id: v.id('demoIntents'),
    hash: v.string(),
    result: v.optional(v.any()),
    failure: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    auth(a.key);
    const row = await ctx.db.get(a.id);
    if (!row || row.session !== a.session || row.hash !== a.hash)
      throw Error('Receipt does not match the submission.');
    if (row.stage !== 'submitted') return;
    if (row.request.action === 'issue' && a.result?.market?.id && !a.failure) {
      const market = String(a.result.market.id);
      const prior = await ctx.db
        .query('demoIssuedMarkets')
        .withIndex('by_market', (q) => q.eq('environment', row.environment).eq('market', market))
        .unique();
      if (!prior)
        await ctx.db.insert('demoIssuedMarkets', {
          environment: row.environment,
          market,
          origin: row.request.market ?? '',
          entry: a.result.market,
        });
    }
    await ctx.db.patch(a.id, {
      stage: a.failure ? 'reverted' : 'confirmed',
      raw: undefined,
      ...(a.failure ? { failure: a.failure } : { result: a.result }),
    });
  },
});
