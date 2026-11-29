import { v } from 'convex/values';
import { mutation } from './_generated/server';
import { authorizeKey, fail } from './domain';

export const bind = mutation({
  args: { key: v.string(), namespace: v.string(), volume: v.string(), initializing: v.boolean() },
  handler: async (ctx, { key, namespace, volume, initializing }) => {
    authorizeKey(key, 'DAIBOON_JOURNAL_KEY');
    if (!namespace || namespace.length > 128 || !/^[0-9a-f-]{36}$/.test(volume))
      fail('INVALID', 'Invalid execution volume identity.');
    const existing = await ctx.db.query('executionVolumes').withIndex('by_namespace', q => q.eq('namespace', namespace)).unique();
    if (existing?.volume === volume) return;
    if (existing || !initializing) fail('CONFLICT', 'Restore this execution volume and its matching Convex checkpoint together.');
    const elsewhere = await ctx.db.query('executionVolumes').withIndex('by_volume', q => q.eq('volume', volume)).unique();
    if (elsewhere) fail('CONFLICT', 'This execution volume belongs to another journal namespace.');
    await ctx.db.insert('executionVolumes', { namespace, volume });
  },
});
