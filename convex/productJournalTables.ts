import { defineTable } from 'convex/server';
import { v } from 'convex/values';

export const productValue = v.union(v.object({ text: v.string() }), v.object({ digest: v.string() }));
export const productSequence = v.union(v.null(), v.string());

export const productJournalTables = {
  productJournalCollections: defineTable({
    namespace: v.string(), collection: v.string(), revision: v.number(), count: v.number(),
    sequence: productSequence, importing: v.optional(v.object({
      digest: v.string(), complete: v.boolean(), originalCount: v.optional(v.number()),
    })),
  }).index('by_collection', ['namespace', 'collection']),
  productJournalRows: defineTable({
    namespace: v.string(), collection: v.string(), identity: v.string(), rowOrder: v.string(), value: productValue,
    changedRevision: v.optional(v.number()),
  }).index('by_identity', ['namespace', 'collection', 'identity'])
    .index('by_change',['namespace','collection','changedRevision']),
  historySourceCursors: defineTable({workspace:v.string(),collection:v.string(),revision:v.number(),
    worker:v.optional(v.string()),leaseUntil:v.optional(v.number())})
    .index('by_collection',['workspace','collection']),
  productJournalPayloads: defineTable({
    namespace: v.string(), digest: v.string(), parts: v.number(), staged: v.number(),
  }).index('by_digest', ['namespace', 'digest']),
  productJournalChunks: defineTable({
    payload: v.id('productJournalPayloads'), position: v.number(), text: v.string(),
  }).index('by_position', ['payload', 'position']),
  productJournalCommits: defineTable({
    namespace: v.string(), token: v.string(), fingerprint: v.string(),
  }).index('by_token', ['namespace', 'token']),
  productJournalImports: defineTable({
    namespace: v.string(), source: v.string(), counts: v.record(v.string(), v.number()),
  }).index('by_source', ['namespace', 'source']),
};
