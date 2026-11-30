import { v } from 'convex/values';
import { query, mutation, type QueryCtx } from './_generated/server';
import { authorizeKey } from './domain';
const scope = { key: v.string(), workspace: v.string(), collection: v.string() };
function lookup(ctx: QueryCtx, a: { key: string; workspace: string; collection: string }) {
  authorizeKey(a.key, 'DAIBOON_WORKER_KEY');
  return ctx.db
    .query('historySourceCursors')
    .withIndex('by_collection', (q) => q.eq('workspace', a.workspace).eq('collection', a.collection))
    .unique();
}
export const cursor = query({
  args: scope,
  handler: async (ctx, a) => (await lookup(ctx, a))?.revision || 0,
});
// Isolate catch-up from execution leases so an old market cannot hold up a command.
export const lease = mutation({
  args: { ...scope, worker: v.string(), release: v.boolean() },
  handler: async (ctx, a) => {
    const saved = await lookup(ctx, a);
    if (a.release) {
      if (saved?.worker === a.worker)
        await ctx.db.patch(saved._id, { worker: undefined, leaseUntil: undefined });
      return true;
    }
    if (saved?.worker && saved.worker !== a.worker && (saved.leaseUntil ?? 0) > Date.now()) return false;
    const fields = { worker: a.worker, leaseUntil: Date.now() + 60_000 };
    if (saved) await ctx.db.patch(saved._id, fields);
    else
      await ctx.db.insert('historySourceCursors', {
        workspace: a.workspace,
        collection: a.collection,
        revision: 0,
        ...fields,
      });
    return true;
  },
});
export const advance = mutation({
  args: { ...scope, revision: v.number() },
  handler: async (ctx, a) => {
    const saved = await lookup(ctx, a);
    if (!saved)
      await ctx.db.insert('historySourceCursors', {
        workspace: a.workspace,
        collection: a.collection,
        revision: a.revision,
      });
    else if (saved.revision < a.revision) await ctx.db.patch(saved._id, { revision: a.revision });
  },
});
