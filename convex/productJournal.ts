import { v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import { authorizeKey, fail, tokenCheck } from './domain';
import { productSequence, productValue } from './productJournalTables';

const scope = { key: v.string(), namespace: v.string() };
const collectionScope = { ...scope, collection: v.string() };
const sourceScope = { ...scope, source: v.union(v.literal('commission'), v.literal('desk'), v.literal('ledger'), v.literal('base')) };
const collections = new Set([
  'issuer_accounts', 'issuer_approvals', 'issuer_template_commands', 'issuer_template_requests', 'issuer_template_versions',
  'operator_case_commands', 'operator_cases', 'buyer_trial_commands', 'buyer_trials', 'evaluation_reports', 'evaluation_tokens',
  'supplier_invitations', 'supplier_challenge_handles', 'supplier_latest_transaction', 'trader_quotes', 'trader_quote_refusals',
  'customer_wallet_intents', 'revisions', 'observations', 'operations', 'sponsor_reviews', 'operating_statements', 'journey_records',
  'ledger_blocks', 'ledger_scopes', 'jobs', 'meta', 'proposals', 'records',
]);
const inlineLimit = 12_000;
const historyCollections = new Set(['trader_quotes','customer_wallet_intents','operator_cases','trader_quote_refusals','evaluation_reports']);
export const historyChanges = query({
  args:{...collectionScope,after:v.number(),through:v.number(),page:paginationOptsValidator},
  handler:async(ctx,a)=>{
    checkScope(a);
    if(!historyCollections.has(a.collection))fail('INVALID','Unknown history source.');
    const stream=ctx.db.query('productJournalRows').withIndex('by_change',q=>{
      const base=q.eq('namespace',a.namespace).eq('collection',a.collection);
      return a.after===0?base.lte('changedRevision',a.through):base.gt('changedRevision',a.after).lte('changedRevision',a.through);
    });
    const page=await stream.paginate(a.page);
    return {...page,page:page.page.map(r=>r.value)};
  },
});
const chunkLimit = 48_000;
const maxParts = 2048;
const hexDigest = /^[a-f0-9]{64}$/;
const decimal = /^-?(0|[1-9][0-9]{0,18})$/;
type Context = QueryCtx | MutationCtx;
type Scope = { key: string; namespace: string };

function checkScope(args: Scope) {
  authorizeKey(args.key, 'DAIBOON_JOURNAL_KEY');
  if (!/^[a-zA-Z0-9_.:-]{1,240}$/.test(args.namespace)) fail('INVALID', 'Invalid product journal namespace.');
}

function checkCollection(name: string) {
  if (!collections.has(name)) fail('INVALID', 'Unknown product journal collection.');
}

function collection(ctx: Context, namespace: string, name: string) {
  checkCollection(name);
  return ctx.db.query('productJournalCollections').withIndex('by_collection', (q) =>
    q.eq('namespace', namespace).eq('collection', name)).unique();
}

function payload(ctx: Context, namespace: string, digest: string) {
  return ctx.db.query('productJournalPayloads').withIndex('by_digest', (q) =>
    q.eq('namespace', namespace).eq('digest', digest)).unique();
}

function databaseImport(ctx: Context, namespace: string, source: string) {
  return ctx.db.query('productJournalImports').withIndex('by_source', (q) =>
    q.eq('namespace', namespace).eq('source', source)).unique();
}

function snapshotsChanged(): never {
  return fail('CONFLICT', 'Product journal records changed. Read the current record before continuing with the original request identity.');
}

export const headers = query({
  args: { ...scope, collections: v.array(v.string()) },
  handler: async (ctx, args) => {
    checkScope(args);
    if (args.collections.length > collections.size) fail('INVALID', 'Too many journal collections.');
    return Promise.all(args.collections.map(async (name) => {
      const table = await collection(ctx, args.namespace, name);
      if (table?.importing && !table.importing.complete) fail('UNAVAILABLE', 'The product journal import is incomplete.');
      return { collection: name, revision: table?.revision ?? 0, sequence: table?.sequence ?? null,
        count: table?.count ?? 0, importedCount: table?.importing?.originalCount ?? null };
    }));
  },
});

export const rows = query({
  args: { ...collectionScope, revision: v.number(), after: v.union(v.null(), v.string()) },
  handler: async (ctx, args) => {
    checkScope(args);
    const table = await collection(ctx, args.namespace, args.collection);
    if ((table?.revision ?? 0) !== args.revision) snapshotsChanged();
    if (table?.importing && !table.importing.complete) fail('UNAVAILABLE', 'The product journal import is incomplete.');
    const result = await ctx.db.query('productJournalRows').withIndex('by_identity', (q) => {
      const scope = q.eq('namespace', args.namespace).eq('collection', args.collection);
      return args.after === null ? scope : scope.gt('identity', args.after);
    }).take(33);
    return { rows: result.slice(0, 32).map(({ identity, rowOrder, value }) => ({ identity, rowOrder, value })),
      after: result.length === 33 ? result[31].identity : null };
  },
});

export const stage = mutation({
  args: { ...scope, digest: v.string(), parts: v.number(), position: v.number(), text: v.string() },
  handler: async (ctx, args) => {
    checkScope(args);
    if (!hexDigest.test(args.digest) || !Number.isInteger(args.parts) || args.parts < 1 || args.parts > maxParts ||
        !Number.isInteger(args.position) || args.position < 0 || args.position >= args.parts ||
        !args.text.length || args.text.length > chunkLimit) fail('INVALID', 'Invalid product journal payload chunk.');
    const saved = await payload(ctx, args.namespace, args.digest);
    if (saved && saved.parts !== args.parts) fail('CONFLICT', 'A product journal payload already has a different length.');
    const id = saved?._id ?? await ctx.db.insert('productJournalPayloads', {
      namespace: args.namespace, digest: args.digest, parts: args.parts, staged: 0,
    });
    const previous = await ctx.db.query('productJournalChunks').withIndex('by_position', (q) =>
      q.eq('payload', id).eq('position', args.position)).unique();
    if (previous) {
      if (previous.text !== args.text) fail('CONFLICT', 'A product journal chunk already has different bytes.');
      return null;
    }
    await ctx.db.insert('productJournalChunks', { payload: id, position: args.position, text: args.text });
    await ctx.db.patch(id, { staged: (saved?.staged ?? 0) + 1 });
    return null;
  },
});

export const chunks = query({
  args: { ...scope, digest: v.string(), start: v.number() },
  handler: async (ctx, args) => {
    checkScope(args);
    if (!hexDigest.test(args.digest) || !Number.isInteger(args.start) || args.start < 0) fail('INVALID', 'Invalid journal payload cursor.');
    const saved = await payload(ctx, args.namespace, args.digest);
    if (!saved || saved.staged !== saved.parts || args.start >= saved.parts) fail('CORRUPT', 'The product journal payload is incomplete.');
    const result = await ctx.db.query('productJournalChunks').withIndex('by_position', (q) =>
      q.eq('payload', saved._id).gte('position', args.start)).take(8);
    if (!result.length || result.some((part, i) => part.position !== args.start + i)) fail('CORRUPT', 'A product journal payload chunk is missing.');
    return { parts: result.map((part) => part.text), next: args.start + result.length < saved.parts ? args.start + result.length : null };
  },
});

export const commit = mutation({
  args: { ...scope, token: v.string(), fingerprint: v.string(), importDigest: v.optional(v.string()),
    reads: v.array(v.object({ collection: v.string(), revision: v.number() })),
    commissionReads: v.optional(v.array(v.object({ identifier: v.string(), revision: v.number() }))),
    updates: v.array(v.object({ collection: v.string(), sequence: productSequence,
      changes: v.array(v.object({ identity: v.string(), rowOrder: v.string(), value: v.union(v.null(), productValue) })),
    })),
  },
  handler: async (ctx, args) => {
    checkScope(args);
    tokenCheck(args.token);
    if (!hexDigest.test(args.fingerprint) || (args.importDigest !== undefined && !hexDigest.test(args.importDigest))) {
      fail('INVALID', 'Invalid product journal commit fingerprint.');
    }
    const prior = await ctx.db.query('productJournalCommits').withIndex('by_token', (q) =>
      q.eq('namespace', args.namespace).eq('token', args.token)).unique();
    if (prior) {
      if (prior.fingerprint !== args.fingerprint) fail('CONFLICT', 'A product journal commit token already identifies different inputs.');
      return null;
    }
    if (!args.updates.length || args.reads.length > collections.size || args.updates.length > args.reads.length ||
        new Set(args.updates.map((update) => update.collection)).size !== args.updates.length) fail('INVALID', 'Invalid product journal transaction.');
    const versions = new Map(await Promise.all(args.reads.map(async (read) => {
      const current = await collection(ctx, args.namespace, read.collection);
      if ((current?.revision ?? 0) !== read.revision) snapshotsChanged();
      if (args.importDigest ? current?.importing?.digest !== args.importDigest || current?.importing?.complete :
          current?.importing && !current.importing.complete) fail('UNAVAILABLE', 'The product journal import is incomplete.');
      return [read.collection, current] as const;
    })));
    if (versions.size !== args.reads.length) fail('INVALID', 'Duplicate product journal read scope.');
    if ((args.commissionReads?.length ?? 0) > 8) fail('INVALID', 'Too many commissioning records in a product transaction.');
    for (const read of args.commissionReads ?? []) {
      const saved = await ctx.db.query('commissionRequests').withIndex('by_identifier', (q) =>
        q.eq('namespace', args.namespace).eq('identifier', read.identifier)).unique();
      if (!saved || saved.revision !== read.revision) snapshotsChanged();
    }
    for (const update of args.updates) {
      if (!versions.has(update.collection) || (update.sequence !== null && !decimal.test(update.sequence))) {
        fail('INVALID', 'Invalid product journal write scope.');
      }
      const current = versions.get(update.collection);
      const identities = new Set<string>();
      let count = current?.count ?? 0;
      for (const entry of update.changes) {
        if (!entry.identity.length || entry.identity.length > 1024 || !decimal.test(entry.rowOrder) || identities.has(entry.identity)) {
          fail('INVALID', 'Invalid product journal row identity.');
        }
        identities.add(entry.identity);
        const saved = await ctx.db.query('productJournalRows').withIndex('by_identity', (q) =>
          q.eq('namespace', args.namespace).eq('collection', update.collection).eq('identity', entry.identity)).unique();
        if (!entry.value) {
          if (saved) { await ctx.db.delete(saved._id); count -= 1; }
          continue;
        }
        if ('text' in entry.value) {
          if (!entry.value.text.length || entry.value.text.length > inlineLimit) fail('INVALID', 'Invalid inline product journal row.');
        } else {
          const body = hexDigest.test(entry.value.digest) ? await payload(ctx, args.namespace, entry.value.digest) : null;
          if (!body || body.staged !== body.parts) fail('INVALID', 'The product journal row payload has not been staged.');
        }
        const row = { rowOrder: entry.rowOrder, value: entry.value,
          ...(historyCollections.has(update.collection)?{changedRevision:(current?.revision??0)+1}:{}) };
        if (saved) {
          if (args.importDigest) fail('CONFLICT', 'The original product journal contains a duplicate row identity.');
          await ctx.db.patch(saved._id, row);
        } else {
          await ctx.db.insert('productJournalRows', { ...row, namespace: args.namespace, collection: update.collection, identity: entry.identity });
          count += 1;
        }
      }
      const table = { count, revision: (current?.revision ?? 0) + 1, sequence: update.sequence };
      if (current) await ctx.db.patch(current._id, table);
      else await ctx.db.insert('productJournalCollections', { ...table, namespace: args.namespace, collection: update.collection });
    }
    await ctx.db.insert('productJournalCommits', { namespace: args.namespace, token: args.token, fingerprint: args.fingerprint });
    return null;
  },
});

export const beginImport = mutation({
  args: { ...collectionScope, digest: v.string() },
  handler: async (ctx, args) => {
    checkScope(args);
    if (!hexDigest.test(args.digest)) fail('INVALID', 'Invalid product journal import digest.');
    const table = await collection(ctx, args.namespace, args.collection);
    if (table) {
      if (table.importing?.digest !== args.digest) fail('CONFLICT', 'A different product journal is already present.');
      return { revision: table.revision, count: table.count, complete: table.importing.complete };
    }
    await ctx.db.insert('productJournalCollections', { namespace: args.namespace, collection: args.collection,
      revision: 0, count: 0, sequence: null, importing: { digest: args.digest, complete: false } });
    return { revision: 0, count: 0, complete: false };
  },
});

export const finishImport = mutation({
  args: { ...collectionScope, digest: v.string(), count: v.number(), sequence: productSequence },
  handler: async (ctx, args) => {
    checkScope(args);
    const table = await collection(ctx, args.namespace, args.collection);
    if (!table || table.importing?.digest !== args.digest) fail('CONFLICT', 'The original product journal import does not match.');
    if (table.importing.complete) return null;
    if (table.count !== args.count || (args.sequence !== null && !decimal.test(args.sequence))) fail('CONFLICT', 'The original product journal import is incomplete.');
    await ctx.db.patch(table._id, { sequence: args.sequence,
      importing: { digest: args.digest, complete: true, originalCount: args.count } });
    return null;
  },
});

export const importStatus = query({
  args: sourceScope,
  handler: async (ctx, args) => {
    checkScope(args);
    return (await databaseImport(ctx, args.namespace, args.source))?.counts ?? null;
  },
});

export const finishDatabaseImport = mutation({
  args: { ...sourceScope, counts: v.record(v.string(), v.number()) },
  handler: async (ctx, args) => {
    checkScope(args);
    const prior = await databaseImport(ctx, args.namespace, args.source);
    if (prior) return prior.counts;
    for (const [name, count] of Object.entries(args.counts)) {
      const table = await collection(ctx, args.namespace, name);
      if (!table?.importing?.complete || table.importing.originalCount !== count) {
        fail('CONFLICT', 'The product journal database has an unfinished collection import.');
      }
    }
    await ctx.db.insert('productJournalImports', { namespace: args.namespace, source: args.source, counts: args.counts });
    return args.counts;
  },
});
