import { mutation, query } from './_generated/server';
import { v } from 'convex/values';
import { authorizeKey, fail } from './domain';

const scope = { key: v.string(), stream: v.string() };
const hash = (s: string) => /^0x[0-9a-f]{64}$/.test(s);
const address = (s: string) => /^0x[0-9a-f]{40}$/.test(s);
const natural = (n: number) => Number.isSafeInteger(n) && n >= 0;

export const open = mutation({
  args: {
    ...scope,
    chainId: v.number(),
    anchor: v.string(),
    start: v.number(),
    parent: v.string(),
    manifest: v.string(),
  },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_WORKER_KEY');
    if (
      ![31337, 84532, 8453].includes(a.chainId) ||
      !hash(a.anchor) ||
      !hash(a.parent) ||
      !hash(a.manifest) ||
      !natural(a.start) ||
      !a.stream.length ||
      a.stream.length > 160
    )
      fail('INVALID', 'Invalid chain manifest.');
    const prior = await ctx.db
      .query('chainDeployments')
      .withIndex('by_stream', (q) => q.eq('stream', a.stream))
      .unique();
    if (prior) {
      if (
        prior.chainId !== a.chainId ||
        prior.anchor !== a.anchor ||
        prior.start !== a.start ||
        (prior.manifest !== undefined && prior.manifest !== a.manifest)
      )
        fail('IDENTITY', 'Deployment identity changed.');
      if (prior.manifest === undefined) await ctx.db.patch(prior._id, { manifest: a.manifest });
      return prior;
    }
    const id = await ctx.db.insert('chainDeployments', {
      stream: a.stream,
      chainId: a.chainId,
      anchor: a.anchor,
      start: a.start,
      manifest: a.manifest,
      height: a.start - 1,
      hash: a.parent,
      reorgs: 0,
      updated: Date.now(),
    });
    return (await ctx.db.get(id))!;
  },
});

const entry = {
  transaction: v.string(),
  index: v.number(),
  address: v.string(),
  topics: v.array(v.string()),
  data: v.string(),
};
export const append = mutation({
  args: {
    key: v.string(),
    deployment: v.id('chainDeployments'),
    number: v.number(),
    hash: v.string(),
    parent: v.string(),
    logs: v.array(v.object(entry)),
  },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_WORKER_KEY');
    const tip = await ctx.db.get(a.deployment);
    if (!tip || a.parent !== tip.hash || a.number !== tip.height + 1)
      fail('CONFLICT', 'The index tip moved.');
    if (
      !hash(a.hash) ||
      !natural(a.number) ||
      a.logs.length > 4000 ||
      new Set(a.logs.map((l) => l.index)).size !== a.logs.length
    )
      fail('INVALID', 'Invalid block.');
    await ctx.db.insert('chainBlocks', {
      deployment: tip._id,
      number: a.number,
      hash: a.hash,
      parent: a.parent,
    });
    for (const l of a.logs) {
      if (
        !hash(l.transaction) ||
        !natural(l.index) ||
        !address(l.address) ||
        l.topics.length > 4 ||
        l.topics.some((t) => !hash(t)) ||
        !/^0x(?:[0-9a-f]{2})*$/.test(l.data)
      )
        fail('INVALID', 'Invalid EVM log.');
      await ctx.db.insert('chainLogs', { deployment: tip._id, number: a.number, hash: a.hash, ...l });
    }
    await ctx.db.patch(tip._id, { height: a.number, hash: a.hash, updated: Date.now() });
  },
});

export const rewind = mutation({
  args: { key: v.string(), deployment: v.id('chainDeployments'), expected: v.string() },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_WORKER_KEY');
    const tip = await ctx.db.get(a.deployment);
    if (!tip || tip.hash !== a.expected || tip.height < tip.start)
      fail('CONFLICT', 'Cannot rewind this index tip.');
    const block = await ctx.db
      .query('chainBlocks')
      .withIndex('by_height', (q) => q.eq('deployment', tip._id).eq('number', tip.height))
      .unique();
    if (!block || block.hash !== tip.hash) fail('CORRUPT', 'Canonical block checkpoint missing.');
    const logs = await ctx.db
      .query('chainLogs')
      .withIndex('by_height', (q) => q.eq('deployment', tip._id).eq('number', tip.height))
      .collect();
    for (const log of logs) await ctx.db.delete(log._id);
    await ctx.db.delete(block._id);
    await ctx.db.patch(tip._id, {
      height: tip.height - 1,
      hash: block.parent,
      reorgs: tip.reorgs + 1,
      updated: Date.now(),
    });
  },
});

export const status = query({
  args: { key: v.string(), stream: v.optional(v.string()) },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_DESK_KEY');
    if (!a.stream)
      return { deployments: await ctx.db.query('chainDeployments').order('desc').take(100), logs: [] };
    const d = await ctx.db
      .query('chainDeployments')
      .withIndex('by_stream', (q) => q.eq('stream', a.stream!))
      .unique();
    return {
      deployments: d ? [d] : [],
      logs: d
        ? await ctx.db
            .query('chainLogs')
            .withIndex('by_height', (q) => q.eq('deployment', d._id))
            .order('desc')
            .take(100)
        : [],
    };
  },
});

export const prepare = mutation({
  args: {
    key: v.string(),
    deployment: v.id('chainDeployments'),
    hash: v.string(),
    actor: v.string(),
    nonce: v.number(),
    raw: v.string(),
  },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_WORKER_KEY');
    const d = await ctx.db.get(a.deployment);
    if (
      d?.chainId !== 31337 ||
      !hash(a.hash) ||
      !address(a.actor) ||
      !natural(a.nonce) ||
      !/^0x(?:[0-9a-f]{2}){1,120000}$/.test(a.raw)
    )
      fail('INVALID', 'Invalid signed private-chain intent.');
    const prior = await ctx.db
      .query('chainIntents')
      .withIndex('by_nonce', (q) =>
        q.eq('deployment', a.deployment).eq('actor', a.actor).eq('nonce', a.nonce),
      )
      .unique();
    if (prior) {
      if (prior.hash !== a.hash || prior.raw !== a.raw)
        fail('NONCE_CONFLICT', 'Different signed bytes already reserve this nonce.');
      return prior._id;
    }
    return ctx.db.insert('chainIntents', {
      deployment: a.deployment,
      hash: a.hash,
      actor: a.actor,
      nonce: a.nonce,
      raw: a.raw,
      state: 'prepared',
      updated: Date.now(),
    });
  },
});
export const record = mutation({
  args: {
    key: v.string(),
    id: v.id('chainIntents'),
    state: v.union(
      v.literal('broadcast'),
      v.literal('confirmed'),
      v.literal('reverted'),
      v.literal('needs_review'),
    ),
    receiptBlock: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_WORKER_KEY');
    if (a.receiptBlock && !hash(a.receiptBlock)) fail('INVALID', 'Invalid receipt block.');
    await ctx.db.patch(a.id, { state: a.state, receiptBlock: a.receiptBlock, updated: Date.now() });
  },
});
