import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';
import { roleValidator, commandState, receiptStatus } from './domain';
import {chainTables} from './chainTables';
import { historyTables } from './historyTables';
import { commissionTables } from './commissionTables';
import { productJournalTables } from './productJournalTables';

export default defineSchema({
  demoForkOwners: defineTable({ instance: v.string(), session: v.string(), capability: v.string() })
    .index('by_instance', ['instance']).index('by_session', ['session']).index('by_capability', ['capability']),
  demoIntents: defineTable({ session: v.string(), environment: v.string(), request: v.any(), prepared: v.any(),
    role: v.string(), mode: v.string(), stage: v.string(), created: v.number(), hash: v.optional(v.string()),
    raw: v.optional(v.string()), result: v.optional(v.any()), failure: v.optional(v.string()) })
      .index('by_session', ['session', 'created']).index('by_env', ['environment', 'created'])
      .index('by_session_environment', ['session','environment','created']),
  demoGasWindows: defineTable({ bucket: v.string(), reserved: v.string() }).index('by_bucket', ['bucket']),
  demoIssuedMarkets: defineTable({ environment: v.string(), market: v.string(), origin: v.string(), entry:v.any() })
    .index('by_market',['environment','market']),
  ...historyTables,
  ...chainTables,
  ...commissionTables,
  ...productJournalTables,
  executionVolumes: defineTable({ namespace: v.string(), volume: v.string() })
    .index('by_namespace', ['namespace']).index('by_volume', ['volume']),
  organizations: defineTable({ slug: v.string(), name: v.string(), createdAt: v.number() })
    .index('by_slug', ['slug']),
  members: defineTable({ organization: v.id('organizations'), actor: v.string(), role: roleValidator,
    chainRole: v.optional(v.string()) })
    .index('by_actor', ['organization', 'actor']),
  drafts: defineTable({
    organization: v.id('organizations'), actor: v.string(), title: v.string(), fields: v.any(),
    mode: v.optional(v.union(v.literal('guided'), v.literal('self-serve'))), step: v.optional(v.number()),
    revision: v.number(), status: v.union(v.literal('draft'), v.literal('submitted'), v.literal('deleted')), updatedAt: v.number(),
    commandId: v.optional(v.id('commands')), marketId: v.optional(v.string()),
  }).index('by_updated', ['organization', 'updatedAt'])
    .index('by_actor', ['organization', 'actor', 'updatedAt']),
  draftWrites: defineTable({ organization: v.id('organizations'), token: v.string(), fingerprint: v.string(), draft: v.any() })
    .index('by_token', ['organization', 'token']),
  commands: defineTable({
    organization: v.id('organizations'), actor: v.string(), token: v.optional(v.string()), wireToken: v.optional(v.string()), fingerprint: v.string(),
    operation: v.string(), parameters: v.any(), marketId: v.optional(v.string()),
    expectedRevision: v.optional(v.number()), draftId: v.optional(v.id('drafts')),
    state: commandState, attempts: v.number(), availableAt: v.number(), updatedAt: v.number(),
    worker: v.optional(v.string()), leaseUntil: v.optional(v.number()),
    detail: v.optional(v.string()), httpStatus: v.optional(v.number()),
    commissionResult: v.optional(v.id('commissionExecutions')),
  }).index('by_token', ['organization', 'token'])
    .index('by_updated', ['organization', 'updatedAt'])
    .index('by_state', ['organization', 'state', 'availableAt'])
    .index('by_lease', ['organization', 'state', 'leaseUntil'])
    .index('by_market_state', ['organization', 'marketId', 'state']),
  steps: defineTable({
    commandId: v.id('commands'), stage: v.string(), attempt: v.number(), at: v.number(),
    worker: v.optional(v.string()), detail: v.optional(v.string()),
  }).index('by_command', ['commandId', 'at']),
  commandResults: defineTable({ commandId: v.id('commands'), position: v.number(), text: v.string() })
    .index('by_command', ['commandId', 'position']),
  marketScans: defineTable({ organization: v.id('organizations'), marketId: v.string(), worker: v.string(), leaseUntil: v.number() })
    .index('by_market', ['organization', 'marketId']),
  markets: defineTable({
    organization: v.id('organizations'), marketId: v.string(), issuer: v.string(),
    title: v.string(), status: v.string(), revision: v.number(), indexedRevision: v.number(),
    observedAt: v.number(), snapshot: v.any(), networkIdentity: v.optional(v.string()),
  }).index('by_market', ['organization', 'marketId'])
    .index('by_updated', ['organization', 'observedAt']),
  journal: defineTable({
    market: v.id('markets'), revision: v.number(), entry: v.any(),
  }).index('by_revision', ['market', 'revision']),
  receipts: defineTable({
    market: v.id('markets'), revision: v.number(), transactionHash: v.string(),
    blockHash: v.string(), blockNumber: v.number(), verification: receiptStatus,
    observedAt: v.number(), receipt: v.any(),
  }).index('by_hash', ['market', 'transactionHash'])
    .index('by_status', ['market', 'verification'])
    .index('by_status_checked', ['market', 'verification', 'observedAt'])
    .index('by_block_hash_status', ['market', 'blockHash', 'verification'])
    .index('by_block', ['market', 'blockNumber']),
  chainEvents: defineTable({
    receipt: v.id('receipts'), market: v.id('markets'), blockNumber: v.number(),
    logIndex: v.number(), address: v.string(), topics: v.array(v.string()), data: v.string(),
  }).index('by_receipt', ['receipt', 'logIndex']).index('by_block', ['market', 'blockNumber']),
});
