import { defineTable } from 'convex/server';
import { v } from 'convex/values';

export const chainTables = {
  chainDeployments: defineTable({
    stream: v.string(),
    chainId: v.number(),
    anchor: v.string(),
    start: v.number(),
    manifest: v.optional(v.string()),
    height: v.number(),
    hash: v.string(),
    reorgs: v.number(),
    updated: v.number(),
  }).index('by_stream', ['stream']),
  chainBlocks: defineTable({
    deployment: v.id('chainDeployments'),
    number: v.number(),
    hash: v.string(),
    parent: v.string(),
  }).index('by_height', ['deployment', 'number']),
  chainLogs: defineTable({
    deployment: v.id('chainDeployments'),
    number: v.number(),
    hash: v.string(),
    transaction: v.string(),
    index: v.number(),
    address: v.string(),
    topics: v.array(v.string()),
    data: v.string(),
  }).index('by_height', ['deployment', 'number', 'index']),
  chainIntents: defineTable({
    deployment: v.id('chainDeployments'),
    hash: v.string(),
    actor: v.string(),
    nonce: v.number(),
    raw: v.string(),
    state: v.union(
      v.literal('prepared'),
      v.literal('broadcast'),
      v.literal('confirmed'),
      v.literal('reverted'),
      v.literal('needs_review'),
    ),
    receiptBlock: v.optional(v.string()),
    updated: v.number(),
  })
    .index('by_hash', ['deployment', 'hash'])
    .index('by_nonce', ['deployment', 'actor', 'nonce']),
};
