import { defineTable } from 'convex/server';
import { v } from 'convex/values';

const keyed = fields => defineTable({key:v.string(),...fields}).index('key',['key']);

export const storageTables = {
  dashboardProjection: defineTable({phase:v.string(),cursor:v.union(v.string(),v.null()),stamp:v.number(),work:v.optional(v.any()),activityScopes:v.optional(v.array(v.string()))}),
  dashboardProjectionQueue: defineTable({type:v.string(),items:v.array(v.string()),meta:v.optional(v.any())}),
  dashboardProjectedPieces: keyed({}),
  dashboardInvalidFacts: keyed({}),
  dashboardRewinds: keyed({chainId:v.number(),manager:v.string(),fromBlock:v.number()}),
  dashboardPools: keyed({
    chainId:v.number(), manager:v.string(), poolId:v.string(), hook:v.union(v.string(),v.null()),
    timestamp:v.number(), known:v.boolean(), swaps:v.number(), proof:v.optional(v.any()), init:v.optional(v.any()),
    evidence:v.optional(v.string()), proofBlock:v.optional(v.number()),
  }).index('hookTime',['chainId','hook','timestamp'])
    .index('missing',['chainId','manager','known','swaps']).index('evidence',['evidence'])
    .index('proofBlock',['chainId','manager','proofBlock']),
  dashboardPoolDays: keyed({
    pool:v.string(), chainId:v.number(), day:v.number(), hook:v.union(v.string(),v.null()), pair:v.string(),
    swaps:v.number(), liquidityChanges:v.number(), donations:v.number(), lastSample:v.number(),
  }).index('poolDay',['pool','day']).index('hookSample',['chainId','hook','day','lastSample'])
    .index('hooklessPair',['chainId','pair','hook','day']),
  dashboardLogs: keyed({pool:v.string(),day:v.number(),timestamp:v.number(),value:v.any()})
    .index('sample',['pool','day','timestamp']),
  dashboardNetworks: keyed({chainId:v.number(),day:v.number(),counts:v.any()})
    .index('chainDay',['chainId','day']).index('day',['day']),
  dashboardHookTotals: keyed({chainId:v.number(),hook:v.string(),pools:v.number(),undated:v.optional(v.number()),first:v.number(),last:v.number()})
    .index('chain',['chainId','hook']),
  dashboardHookDays: keyed({chainId:v.number(),hook:v.string(),day:v.number(),counts:v.any()})
    .index('chainDay',['chainId','day']).index('day',['day']).index('hookDay',['chainId','hook','day']),
  dashboardFeeRefs: keyed({
    chainId:v.number(),hook:v.string(),timestamp:v.number(),day:v.number(), group:v.string(), receipt:v.string(), value:v.any(),
    blockNumber:v.number(),manager:v.optional(v.string()),
  }).index('hookTime',['chainId','hook','timestamp','key']).index('group',['group']).index('chainBlock',['chainId','blockNumber'])
    .index('chainTime',['chainId','timestamp']),
  dashboardFeeAmounts: keyed({chainId:v.number(),hook:v.string(),day:v.number(),amountRaw:v.string(),count:v.number(),reference:v.any()})
    .index('chainDay',['chainId','day']).index('day',['day']).index('hookDay',['chainId','hook','day']),
  dashboardFeeReceipts: keyed({chainId:v.number(),day:v.number(),hooks:v.any(),shared:v.boolean()})
    .index('sharedDay',['shared','day']),
};
