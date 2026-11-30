import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { receiptStatus } from './domain';

export const relation = v.object({ id: v.string(), label: v.string(), role: v.string() });
export const checkpoint = v.object({
  at: v.number(),
  revision: v.number(),
  label: v.string(),
  value: v.string(),
  unit: v.string(),
  metric: v.string(),
  blockHash: v.optional(v.string()),
  blockNumber: v.optional(v.number()),
});
export const historyEvent = v.object({
  key: v.string(),
  at: v.number(),
  revision: v.union(v.number(), v.null()),
  kind: v.string(),
  label: v.string(),
  description: v.string(),
  status: v.string(),
  relationships: v.array(relation),
  txHash: v.optional(v.string()),
  block: v.optional(v.number()),
  evidence: v.array(
    v.object({ label: v.string(), href: v.optional(v.string()), logIndex: v.optional(v.number()) }),
  ),
  amounts: v.array(
    v.object({
      label: v.string(),
      raw: v.string(),
      decimals: v.number(),
      symbol: v.string(),
      assetId: v.optional(v.string()),
      actionId: v.optional(v.string()),
      recipient: v.optional(v.string()),
      agreement: v.optional(v.string()),
      logIndices: v.optional(v.array(v.number())),
    }),
  ),
});
const scope = { workspace: v.string(), marketId: v.string() };
export const historyTables = {
  historyMarkets: defineTable({
    ...scope,
    label: v.string(),
    status: v.string(),
    latestRevision: v.number(),
    indexedRevision: v.number(),
    verifiedRevision: v.optional(v.number()),
    nativeDesk: v.optional(v.boolean()),
    source: v.string(),
    checkpointMetrics: v.array(v.string()),
  }).index('by_market', ['workspace', 'marketId']),
  historyGroups: defineTable({
    ...scope,
    entity: v.string(),
    label: v.string(),
    role: v.string(),
    first: v.number(),
    last: v.number(),
    count: v.number(),
  })
    .index('by_entity', ['workspace', 'marketId', 'entity'])
    .index('by_count', ['workspace', 'marketId', 'count'])
    .searchIndex('labels', { searchField: 'label', filterFields: ['workspace', 'marketId'] }),
  historyDays: defineTable({
    group: v.id('historyGroups'),
    day: v.number(),
    totals: v.array(v.number()),
    lastSlice: v.number(),
  }).index('by_day', ['group', 'day']),
  historySlices: defineTable({
    dayId: v.id('historyDays'),
    seq: v.number(),
    points: v.array(v.array(v.number())),
  }).index('by_day', ['dayId', 'seq']),
  historyEvents: defineTable({
    ...scope,
    key: v.string(),
    event: historyEvent,
    verification: v.optional(receiptStatus),
    verificationWorkspace: v.optional(v.string()),
    proofHash: v.optional(v.string()),
  })
    .index('by_key', ['workspace', 'marketId', 'key'])
    .index('by_proof', ['verificationWorkspace', 'marketId', 'proofHash']),
  historyLinks: defineTable({
    group: v.id('historyGroups'),
    slice: v.id('historySlices'),
    event: v.id('historyEvents'),
    at: v.number(),
    kind: v.string(),
  })
    .index('by_time', ['group', 'at'])
    .index('by_kind', ['group', 'kind', 'at'])
    .index('by_event', ['event']),
  historyCheckpoints: defineTable({
    ...scope,
    ...checkpoint.fields,
    verificationWorkspace: v.optional(v.string()),
  })
    .index('by_point', ['workspace', 'marketId', 'metric', 'revision'])
    .index('by_at', ['workspace', 'marketId', 'at'])
    .index('by_metric_time', ['workspace', 'marketId', 'metric', 'at']),
  historyProofBlocks: defineTable({
    ...scope,
    blockHash: v.string(),
    blockNumber: v.number(),
    verified: v.boolean(),
  }).index('by_block', ['workspace', 'marketId', 'blockHash']),
};
