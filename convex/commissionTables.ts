import { defineTable } from 'convex/server';
import { v } from 'convex/values';

export const payloadRef = v.array(v.id('commissionPayloads'));
export const executionStatus = v.union(v.literal('pending'), v.literal('done'), v.literal('rolled_back'));
const importCounts = v.object({ commissions: v.number(), commission_commands: v.number(),
  commission_preparations: v.number(), commission_comparisons: v.number(), provider_challenges: v.number() });

export const commissionTables = {
  commissionNamespaces: defineTable({ namespace: v.string(), source: v.string(), imported: v.number(), ready: v.boolean(),
    counts: importCounts })
    .index('by_namespace', ['namespace']),
  commissionPayloads: defineTable({ bytes: v.string() }),
  commissionRequests: defineTable({
    namespace: v.string(), identifier: v.string(), revision: v.number(),
    issuer: v.string(), title: v.string(), status: v.string(),
    state: payloadRef, pending: v.optional(v.string()),
    historyStart: v.optional(v.number()), legacyState: v.optional(payloadRef),
  }).index('by_identifier', ['namespace', 'identifier']).index('by_namespace', ['namespace']),
  commissionExecutions: defineTable({
    namespace: v.string(), identifier: v.string(), token: v.string(), digest: v.string(), status: executionStatus,
    response: v.optional(payloadRef), native: v.optional(payloadRef), working: v.optional(payloadRef),
    attempt: v.optional(v.string()), responseRevision: v.optional(v.number()),
  }).index('by_token', ['namespace', 'token']).index('by_request', ['namespace', 'identifier'])
    .index('by_revision', ['namespace', 'identifier', 'responseRevision']),
  commissionRevisionEntries: defineTable({
    namespace: v.string(), identifier: v.string(), revision: v.number(), entry: payloadRef,
  }).index('by_revision', ['namespace', 'identifier', 'revision']),
  commissionProofs: defineTable({
    namespace: v.string(), identifier: v.string(), digest: v.string(), report: payloadRef,
  }).index('by_digest', ['namespace', 'identifier', 'digest']),
  commissionProviderChallenges: defineTable({
    namespace: v.string(), challenge: v.string(), token: v.string(), digest: v.string(), payload: payloadRef,
    identifier: v.string(), revision: v.number(), expires: v.number(),
    signature: v.optional(v.string()), response: v.optional(payloadRef), responseRevision: v.optional(v.number()),
  }).index('by_challenge', ['namespace', 'challenge']).index('by_token', ['namespace', 'token']),
};
