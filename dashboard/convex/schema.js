import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';
import { storageTables } from './storageSchema.js';
import { atlasTables } from './atlasSchema.js';

const keyed = () => defineTable({ key: v.string(), value: v.any() }).index('key', ['key']);
export default defineSchema({
  managers: keyed(), profiles: keyed(), facts: keyed(), poolProofs: keyed(), state: keyed(),
  reportedHooks: defineTable({key:v.string(),chain:v.number(),address:v.string(),search:v.string(),value:v.any()})
    .index('key',['key']).index('chainAddress',['chain','address']).searchIndex('names',{searchField:'search',filterFields:['chain']}),
  leases: defineTable({ resource: v.string(), owner: v.string(), until: v.number() }).index('resource', ['resource']),
  spans: defineTable({
    scope: v.string(), fromBlock: v.number(), toBlock: v.number(), endHash: v.string(), meta: v.any(),
  }).index('start', ['scope','fromBlock']).index('end', ['scope','toBlock']),
  // Compact contributions are independently pageable and disappear with their canonical range.
  pieces: defineTable({ span: v.id('spans'), value: v.any() }).index('span', ['span']),
  ...storageTables,
  ...atlasTables,
});
