import { defineTable } from 'convex/server';
import { v } from 'convex/values';

export const atlasTables = {
  atlasBlobs: defineTable({sha:v.string(),storage:v.id('_storage'),bytes:v.number()}).index('sha',['sha']),
  atlasBlobPackBuckets: defineTable({prefix:v.string(),entries:v.array(v.object({
    sha:v.string(),storage:v.id('_storage'),offset:v.number(),bytes:v.number(),
  }))}).index('prefix',['prefix']),
  atlasEditions: defineTable({
    id: v.string(), cutoff: v.string(), status: v.string(), createdAt: v.string(), seed: v.optional(v.string()),reviewsOnly:v.optional(v.boolean()),
    progress: v.object({ batches: v.number(), hooks: v.number(), phase:v.optional(v.string()),files:v.optional(v.number()),totalFiles:v.optional(v.number()) }),
    manifest: v.optional(v.any()), lastError: v.optional(v.string()), evidenceEdition: v.optional(v.string()),
    completedAt: v.optional(v.string()), publishedAt: v.optional(v.string()),
  }).index('id', ['id']).index('status', ['status']),
  atlasContext: defineTable({ id: v.string(), value: v.any() }).index('id', ['id']),
  atlasParts: defineTable({
    edition: v.string(), sequence: v.number(), hash: v.string(), rows: v.array(v.any()),
  }).index('editionSequence', ['edition', 'sequence']),
  atlasHooks: defineTable({ edition: v.string(), id: v.string(), address: v.optional(v.string()), family: v.optional(v.string()),
    summary: v.optional(v.any()), value: v.any() })
    .index('editionId', ['edition', 'id']).index('editionAddress', ['edition', 'address']).index('editionFamily', ['edition', 'family']),
  atlasEvidence: defineTable({ edition: v.string(), id: v.string(), value: v.any() })
    .index('editionId', ['edition', 'id']),
  atlasEvidenceIndexes: defineTable({ id: v.string(), hashes: v.array(v.string()), offset: v.number() }).index('id', ['id']),
  atlasEvidenceParts: defineTable({ edition: v.string(), bucket: v.string(), records: v.array(v.any()),
    packet:v.optional(v.object({sequence:v.number(),hash:v.string(),ids:v.array(v.string())})) })
    .index('editionBucket', ['edition', 'bucket']),
  atlasPointer: defineTable({ id: v.string(), edition: v.string() }).index('id', ['id']),
};
