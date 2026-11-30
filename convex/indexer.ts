import { v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { query, mutation, type MutationCtx, type QueryCtx } from './_generated/server';
import type { Doc } from './_generated/dataModel';
import { authorizeKey, fail, fields, receiptStatus } from './domain';
import { organization } from './workspace';
import { reconcileHistoryReceipt } from './history';

const scope = { key: v.string(), workspace: v.string(), marketId: v.string() };

async function marketRecord(ctx: QueryCtx, args: { key: string; workspace: string; marketId: string }) {
  authorizeKey(args.key, 'DAIBOON_WORKER_KEY');
  const { _id: org } = await organization(ctx, args.workspace);
  const market = await ctx.db.query('markets').withIndex('by_market', (q) =>
    q.eq('organization', org).eq('marketId', args.marketId)).unique();
  return { org, market };
}

export const cursor = query({
  args: scope,
  handler: async (ctx, args) => {
    const { market } = await marketRecord(ctx, args);
    if (!market) return { revision: 0, indexedRevision: 0, recheck: [], anchor: null };
    const receipts = ctx.db.query('receipts');
    const [unverified, mismatched, anchor] = await Promise.all([
      receipts.withIndex('by_status_checked', (q) => q.eq('market', market._id).eq('verification', 'unverified')).take(20),
      receipts.withIndex('by_status_checked', (q) => q.eq('market', market._id).eq('verification', 'mismatch')).take(20),
      receipts.withIndex('by_block', (q) => q.eq('market', market._id)).order('desc').first(),
    ]);
    return { revision: market.revision, indexedRevision: market.indexedRevision,
      recheck: [...unverified, ...mismatched].sort((a, b) => a.observedAt - b.observedAt).slice(0, 20)
        .map(({ transactionHash, revision }) => ({ transactionHash, revision })),
      anchor: anchor ? { transactionHash: anchor.transactionHash, revision: anchor.revision, observedAt: anchor.observedAt } : null,
    };
  },
});

export const receipts = query({
  args: { ...scope, paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const { market } = await marketRecord(ctx, args);
    if (!market) fail('NOT_FOUND', 'Market projection unavailable.');
    const result = await ctx.db.query('receipts').withIndex('by_block', (q) => q.eq('market', market._id)).paginate(args.paginationOpts);
    return { ...result, page: result.page.map(({ transactionHash, blockHash, blockNumber, verification }) =>
      ({ transactionHash, blockHash, blockNumber, verification })) };
  },
});

export const observe = mutation({
  args: { ...scope, title: v.string(), issuer: v.string(), status: v.string(), revision: v.number(),
    networkIdentity: v.optional(v.string()), snapshot: v.any() },
  handler: async (ctx, args) => {
    const { org, market } = await marketRecord(ctx, args);
    if (!/^[0-9a-f]{32}$/.test(args.marketId) || !Number.isSafeInteger(args.revision) || args.revision < 1) fail('INVALID', 'Invalid commission projection.');
    if (market && market.revision > args.revision) return;
    if (market?.networkIdentity && args.networkIdentity !== market.networkIdentity) fail('NETWORK_MISMATCH', 'Market projection belongs to a different chain checkpoint.');
    const data = { title: args.title, issuer: args.issuer, status: args.status, revision: args.revision,
      networkIdentity: args.networkIdentity, snapshot: fields(args.snapshot, 800_000), observedAt: Date.now() };
    if (!market) await ctx.db.insert('markets', { organization: org, marketId: args.marketId, indexedRevision: 0, ...data });
    else if (market.revision !== args.revision) await ctx.db.patch(market._id, data);
  },
});

const receiptInput = v.object({ revision: v.number(), transactionHash: v.string(), blockHash: v.string(),
  blockNumber: v.number(), verification: receiptStatus, receipt: v.any(),
  logs: v.array(v.object({ logIndex: v.number(), address: v.string(), topics: v.array(v.string()), data: v.string() })) });

async function writeReceipt(ctx: MutationCtx, market: Doc<'markets'> | null, workspace: string, args: typeof receiptInput.type) {
  if (!market || args.revision > market.revision) fail('CONFLICT', 'The receipt lacks an observed commission revision.');
  if (!/^0x[0-9a-f]{64}$/.test(args.transactionHash) || !/^0x[0-9a-f]{64}$/.test(args.blockHash) ||
      !Number.isSafeInteger(args.blockNumber) || args.blockNumber < 0) fail('INVALID', 'Invalid private-chain receipt coordinates.');
  const logs = args.verification === 'canonical' ? args.logs : [];
  if (logs.length > 150 || new Set(logs.map(({ logIndex }) => logIndex)).size !== logs.length) fail('INVALID', 'Invalid receipt log set.');
  const prior = await ctx.db.query('receipts').withIndex('by_hash', (q) =>
    q.eq('market', market._id).eq('transactionHash', args.transactionHash)).unique();
  if (prior && (prior.blockHash !== args.blockHash || prior.revision !== args.revision)) fail('CONFLICT', 'The transaction already has different saved coordinates.');
  const observedAt = Date.now();
  if (prior && prior.verification === args.verification) {
    await ctx.db.patch(prior._id, { observedAt });
    return;
  }
  const data = { market: market._id, revision: args.revision, transactionHash: args.transactionHash,
    blockHash: args.blockHash, blockNumber: args.blockNumber, verification: args.verification, observedAt,
    receipt: fields(args.receipt, 420_000) };
  const receipt = prior ? prior._id : await ctx.db.insert('receipts', data);
  if (prior) {
    const old = await ctx.db.query('chainEvents').withIndex('by_receipt', (q) => q.eq('receipt', receipt)).collect();
    for (const log of old) await ctx.db.delete(log._id);
    await ctx.db.patch(receipt, data);
  }
  for (const log of logs) await ctx.db.insert('chainEvents', { ...log, receipt, market: market._id, blockNumber: args.blockNumber });
  await reconcileHistoryReceipt(ctx, { workspace, marketId: market.marketId }, data);
}

export const recordReceipt = mutation({
  args: { ...scope, ...receiptInput.fields },
  handler: async (ctx, args) => {
    const { market } = await marketRecord(ctx, args);
    await writeReceipt(ctx, market, args.workspace, args);
  },
});

export const recordReceiptBatch = mutation({
  args: { ...scope, receipts: v.array(receiptInput) },
  handler: async (ctx, args) => {
    const { market } = await marketRecord(ctx, args);
    const logCount = args.receipts.reduce((total, { logs }) => total + logs.length, 0);
    if (args.receipts.length > 50 || logCount > 500 || JSON.stringify(args.receipts).length > 900_000) {
      fail('INVALID', 'Receipt batch exceeds the storage limits.');
    }
    for (const receipt of args.receipts) await writeReceipt(ctx, market, args.workspace, receipt);
  },
});

export const commitRevision = mutation({
  args: { ...scope, revision: v.number(), entry: v.any(), expectedReceipts: v.array(v.string()) },
  handler: async (ctx, args) => {
    const { market } = await marketRecord(ctx, args);
    if (!market || args.revision > market.revision) fail('CONFLICT', 'Market revision has not been observed.');
    if (market.indexedRevision >= args.revision) return;
    if (market.indexedRevision + 1 !== args.revision) fail('CONFLICT', 'Index earlier market revisions before advancing.');
    if (args.expectedReceipts.length > 150) fail('INVALID', 'Too many receipts in one commission revision.');
    for (const hash of args.expectedReceipts) {
      const found = await ctx.db.query('receipts').withIndex('by_hash', (q) =>
        q.eq('market', market._id).eq('transactionHash', hash)).unique();
      if (!found || found.revision > args.revision) fail('CONFLICT', 'Save recorded receipts before advancing the index.');
    }
    await ctx.db.insert('journal', { market: market._id, revision: args.revision, entry: fields(args.entry, 300_000) });
    await ctx.db.patch(market._id, { indexedRevision: args.revision });
  },
});
