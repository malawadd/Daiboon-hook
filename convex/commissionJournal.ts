import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import type { Doc, Id } from './_generated/dataModel';
import { mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import { executionStatus } from './commissionTables';
import { authorizeKey, fail } from './domain';

const scope = { key: v.string(), namespace: v.string() };
const bytes = v.array(v.string());
const identity = { identifier: v.string(), revision: v.number() };
const token = { token: v.string(), digest: v.string() };
const proof = v.optional(v.object({ digest: v.string(), report: bytes }));
const revised = { state: bytes, response: bytes, status: v.string(), proof };
const summary = { issuer: v.string(), title: v.string(), status: v.string() };
const emptyCounts = { commissions: 0, commission_commands: 0, commission_preparations: 0,
  commission_comparisons: 0, provider_challenges: 0 };
type Scope = { key: string; namespace: string };
type Context = QueryCtx | MutationCtx;
type Request = Doc<'commissionRequests'>;
type Execution = Doc<'commissionExecutions'>;
type PayloadRef = Id<'commissionPayloads'>[];
type Proof = { digest: string; report: string[] };

function authorize(a: Scope) {
  authorizeKey(a.key, 'DAIBOON_JOURNAL_KEY');
  if (!/^[a-zA-Z0-9_.:-]{1,160}$/.test(a.namespace)) fail('INVALID', 'Invalid commissioning journal namespace.');
}
async function namespace(ctx: Context, a: Scope, ready = true) {
  authorize(a);
  const record = await ctx.db.query('commissionNamespaces')
    .withIndex('by_namespace', (q) => q.eq('namespace', a.namespace)).unique();
  if (ready && !record?.ready) fail('UNAVAILABLE', 'The commissioning journal has not finished importing.');
  return record;
}
function request(ctx: Context, ns: string, id: string) {
  return ctx.db.query('commissionRequests')
    .withIndex('by_identifier', (q) => q.eq('namespace', ns).eq('identifier', id)).unique();
}
function command(ctx: Context, ns: string, id: string) {
  return ctx.db.query('commissionExecutions').withIndex('by_token', (q) => q.eq('namespace', ns).eq('token', id)).unique();
}
function comparison(ctx: Context, ns: string, id: string, digest: string) {
  return ctx.db.query('commissionProofs')
    .withIndex('by_digest', (q) => q.eq('namespace', ns).eq('identifier', id).eq('digest', digest)).unique();
}
function challenge(ctx: Context, ns: string, id: string) {
  return ctx.db.query('commissionProviderChallenges')
    .withIndex('by_challenge', (q) => q.eq('namespace', ns).eq('challenge', id)).unique();
}
function challengeToken(ctx: Context, ns: string, id: string) {
  return ctx.db.query('commissionProviderChallenges')
    .withIndex('by_token', (q) => q.eq('namespace', ns).eq('token', id)).unique();
}
function checkDigest(prior: Execution | null, digest: string) {
  if (prior && prior.digest !== digest) fail('CONFLICT', 'Request token already identifies different inputs');
}
function requireRevision(saved: Request | null, revision: number) {
  if (!saved) fail('NOT_FOUND', 'Unknown commission');
  if (saved.revision !== revision) fail('CONFLICT', 'Commission revision changed. Refresh before proceeding.');
  return saved;
}
async function pack(ctx: MutationCtx, chunks: string[]) {
  if (!chunks.length || chunks.length > 128 || chunks.some((chunk) => !chunk.length || chunk.length > 65_536)) {
    fail('INVALID', 'Commissioning payload exceeds the journal chunk limit.');
  }
  return Promise.all(chunks.map((chunk) => ctx.db.insert('commissionPayloads', { bytes: chunk })));
}
async function unpack(ctx: Context, refs?: PayloadRef) {
  if (!refs) return null;
  return Promise.all(refs.map(async (id) => {
    const chunk = await ctx.db.get(id);
    if (!chunk) fail('CORRUPT', 'Commissioning payload chunk is missing.');
    return chunk.bytes;
  }));
}
async function remove(ctx: MutationCtx, refs?: PayloadRef) {
  if (refs) await Promise.all(refs.map((id) => ctx.db.delete(id)));
}
async function outcome(ctx: Context, record: Execution) {
  return { status: record.status, response: await unpack(ctx, record.response), native: await unpack(ctx, record.native),
    working: await unpack(ctx, record.working), attempt: record.attempt ?? null };
}
async function commitRevision(ctx: MutationCtx, saved: Request, state: string[], status: string, p?: Proof) {
  if (p && !await comparison(ctx, saved.namespace, saved.identifier, p.digest)) {
    await ctx.db.insert('commissionProofs', { namespace: saved.namespace, identifier: saved.identifier, digest: p.digest,
      report: await pack(ctx, p.report) });
  }
  await ctx.db.patch(saved._id, { state: await pack(ctx, state), status, revision: saved.revision + 1, pending: undefined });
  await remove(ctx, saved.state);
}

export const status = query({
  args: scope,
  handler: async (ctx, a) => {
    const row = await namespace(ctx, a, false);
    return row ? { source: row.source, imported: row.imported, ready: row.ready, counts: row.counts } : null;
  },
});
export const requestSummaries = query({
  args: { ...scope, newest: v.boolean(), page: paginationOptsValidator },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const results = await ctx.db.query('commissionRequests').withIndex('by_namespace', (q) => q.eq('namespace', a.namespace))
      .order(a.newest ? 'desc' : 'asc').paginate(a.page);
    return { ...results, page: results.page.map(({ identifier, revision, issuer, title, status }) => ({
      id: identifier, revision, issuer, title, status,
    })) };
  },
});
export const readRequest = query({
  args: { ...scope, identifier: v.string() },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const row = await request(ctx, a.namespace, a.identifier);
    return row ? { state: await unpack(ctx, row.state), pending: row.pending ?? null } : null;
  },
});
export const readCommand = query({
  args: { ...scope, token: v.string() },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const row = await command(ctx, a.namespace, a.token);
    return row ? { identifier: row.identifier, digest: row.digest, ...await outcome(ctx, row) } : null;
  },
});
export const readInitialResponse = query({
  args: { ...scope, identifier: v.string() },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    // Import and creation both write the request's create response before later attempts.
    const row = await ctx.db.query('commissionExecutions')
      .withIndex('by_request', (q) => q.eq('namespace', a.namespace).eq('identifier', a.identifier)).first();
    return row?.status === 'done' ? unpack(ctx, row.response) : null;
  },
});
export const readOperation = query({
  args: { ...scope, identifier: v.string(), ...token },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const prior = await command(ctx, a.namespace, a.token);
    checkDigest(prior, a.digest);
    const saved = prior?.status === 'done' ? null : await request(ctx, a.namespace, a.identifier);
    return { prior: prior ? await outcome(ctx, prior) : null, state: await unpack(ctx, saved?.state),
      pending: saved?.pending ?? null };
  },
});
export const requestAttempts = query({
  args: { ...scope, identifier: v.string(), page: paginationOptsValidator },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const results = await ctx.db.query('commissionExecutions')
      .withIndex('by_request', (q) => q.eq('namespace', a.namespace).eq('identifier', a.identifier)).paginate(a.page);
    return { ...results, page: await Promise.all(results.page.map(async (row) => ({
      identifier: row.identifier, digest: row.digest, status: row.status, native: await unpack(ctx, row.native),
    }))) };
  },
});
export const readComparison = query({
  args: { ...scope, identifier: v.string(), digest: v.string() },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    return unpack(ctx, (await comparison(ctx, a.namespace, a.identifier, a.digest))?.report);
  },
});
export const readChallenge = query({
  args: { ...scope, challenge: v.optional(v.string()), token: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const row = a.challenge ? await challenge(ctx, a.namespace, a.challenge) : await challengeToken(ctx, a.namespace, a.token!);
    return row ? { digest: row.digest, payload: await unpack(ctx, row.payload), response: await unpack(ctx, row.response) } : null;
  },
});

export const create = mutation({
  args: { ...scope, ...token, ...summary, identifier: v.string(), state: bytes, response: bytes },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const prior = await command(ctx, a.namespace, a.token);
    checkDigest(prior, a.digest);
    if (prior?.status === 'done') return unpack(ctx, prior.response);
    if (prior || await request(ctx, a.namespace, a.identifier)) fail('CONFLICT', 'Commission command identity already exists.');
    await ctx.db.insert('commissionRequests', { namespace: a.namespace, identifier: a.identifier, revision: 1,
      issuer: a.issuer, title: a.title, status: a.status,
      state: await pack(ctx, a.state) });
    await ctx.db.insert('commissionExecutions', { namespace: a.namespace, identifier: a.identifier, token: a.token,
      digest: a.digest, status: 'done', response: await pack(ctx, a.response) });
    return a.response;
  },
});
export const start = mutation({
  args: {
    ...scope, ...identity, ...token,
    prepared: v.optional(v.object({ native: bytes, working: bytes, attempt: v.string() })),
    completed: v.optional(v.object(revised)),
  },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const prior = await command(ctx, a.namespace, a.token);
    checkDigest(prior, a.digest);
    if (prior?.status === 'done') return outcome(ctx, prior);
    const saved = requireRevision(await request(ctx, a.namespace, a.identifier), a.revision);
    if (saved.pending && saved.pending !== a.token) {
      fail('CONFLICT', 'Reconcile the outstanding command with its original token before another action');
    }
    if (prior?.status === 'pending') {
      if (!prior.native || !prior.working || !prior.attempt || saved.pending !== a.token) {
        fail('CORRUPT', 'Missing persisted command preparation');
      }
      return outcome(ctx, prior);
    }
    if (Boolean(a.completed) === Boolean(a.prepared)) fail('INVALID', 'Supply one commission command outcome.');
    const fields = { namespace: a.namespace, identifier: a.identifier, token: a.token, digest: a.digest };
    let id;
    if (a.completed) {
      await commitRevision(ctx, saved, a.completed.state, a.completed.status, a.completed.proof);
      const completed = { status: 'done' as const, response: await pack(ctx, a.completed.response) };
      if (prior) {
        id = prior._id;
        await ctx.db.patch(id, completed);
      } else id = await ctx.db.insert('commissionExecutions', { ...fields, ...completed });
    } else {
      const p = a.prepared!;
      const pending = { status: 'pending' as const, native: await pack(ctx, p.native),
        working: await pack(ctx, p.working), attempt: p.attempt };
      await ctx.db.patch(saved._id, { pending: a.token });
      if (prior) {
        id = prior._id;
        await ctx.db.patch(id, pending);
      } else id = await ctx.db.insert('commissionExecutions', { ...fields, ...pending });
    }
    return outcome(ctx, (await ctx.db.get(id))!);
  },
});
export const finish = mutation({
  args: { ...scope, ...identity, ...token, ...revised, attempt: v.string() },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const prior = await command(ctx, a.namespace, a.token);
    checkDigest(prior, a.digest);
    if (prior?.status === 'done') return unpack(ctx, prior.response);
    const saved = requireRevision(await request(ctx, a.namespace, a.identifier), a.revision);
    if (!prior || prior.status !== 'pending' || prior.attempt !== a.attempt || saved.pending !== a.token) {
      fail('CONFLICT', 'Commission command preparation changed. Reconcile using its original token.');
    }
    await commitRevision(ctx, saved, a.state, a.status, a.proof);
    await ctx.db.patch(prior._id, { status: 'done', response: await pack(ctx, a.response),
      native: undefined, working: undefined, attempt: undefined });
    await remove(ctx, prior.native);
    await remove(ctx, prior.working);
    return a.response;
  },
});
export const rollback = mutation({
  args: { ...scope, ...token, attempt: v.string() },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const prior = await command(ctx, a.namespace, a.token);
    checkDigest(prior, a.digest);
    if (!prior || prior.status !== 'pending' || prior.attempt !== a.attempt) return null;
    const saved = await request(ctx, a.namespace, prior.identifier);
    if (!saved || saved.pending !== a.token) fail('CORRUPT', 'Commissioning request does not own its pending command.');
    await ctx.db.patch(saved._id, { pending: undefined });
    await ctx.db.patch(prior._id, { status: 'rolled_back', native: undefined, working: undefined, attempt: undefined });
    await remove(ctx, prior.native);
    await remove(ctx, prior.working);
    return null;
  },
});
export const createChallenge = mutation({
  args: { ...scope, ...identity, ...token, challenge: v.string(), expires: v.number(), payload: bytes },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const prior = await challengeToken(ctx, a.namespace, a.token);
    if (prior) {
      if (prior.digest !== a.digest) fail('CONFLICT', 'Challenge token already identifies different terms');
      return unpack(ctx, prior.payload);
    }
    requireRevision(await request(ctx, a.namespace, a.identifier), a.revision);
    if (await challenge(ctx, a.namespace, a.challenge)) fail('CONFLICT', 'Provider challenge identity already exists.');
    await ctx.db.insert('commissionProviderChallenges', { namespace: a.namespace, challenge: a.challenge,
      identifier: a.identifier, revision: a.revision, expires: a.expires,
      token: a.token, digest: a.digest, payload: await pack(ctx, a.payload) });
    return a.payload;
  },
});
export const submitChallenge = mutation({
  args: { ...scope, ...identity, ...token, challenge: v.string(), signature: v.string(),
    state: bytes, response: bytes, status: v.string() },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const entry = await challenge(ctx, a.namespace, a.challenge);
    if (!entry) fail('NOT_FOUND', 'Unknown provider challenge');
    if (entry.identifier !== a.identifier || entry.revision !== a.revision || a.token !== 'signed-offer:' + a.challenge) {
      fail('CONFLICT', 'Provider challenge is bound to a different commissioning command.');
    }
    if (entry.response) return unpack(ctx, entry.response);
    if (Date.now() >= entry.expires * 1000) fail('CONFLICT', 'Provider challenge expired; request a fresh challenge');
    const saved = requireRevision(await request(ctx, a.namespace, a.identifier), a.revision);
    if (saved.pending) fail('CONFLICT', 'Issuer request changed or has a pending operation; request a fresh challenge');
    if (await command(ctx, a.namespace, a.token)) fail('CONFLICT', 'Request token already identifies different inputs');
    await commitRevision(ctx, saved, a.state, a.status);
    const response = await pack(ctx, a.response);
    await ctx.db.insert('commissionExecutions', { namespace: a.namespace, identifier: a.identifier, token: a.token,
      digest: a.digest, status: 'done', response });
    // Each owning row has independent payload lifetimes.
    await ctx.db.patch(entry._id, { signature: a.signature, response: await pack(ctx, a.response) });
    return a.response;
  },
});

const importedRow = v.union(
  v.object({ kind: v.literal('request'), ...identity, ...summary, state: bytes, pending: v.optional(v.string()) }),
  v.object({ kind: v.literal('command'), identifier: v.string(), ...token, status: executionStatus,
    response: v.optional(bytes), native: v.optional(bytes), working: v.optional(bytes), attempt: v.optional(v.string()) }),
  v.object({ kind: v.literal('comparison'), identifier: v.string(), digest: v.string(), report: bytes }),
  v.object({ kind: v.literal('challenge'), challenge: v.string(), ...token, ...identity, expires: v.number(), payload: bytes,
    signature: v.optional(v.string()), response: v.optional(bytes) }),
);
export const beginImport = mutation({
  args: { ...scope, source: v.string() },
  handler: async (ctx, a) => {
    const prior = await namespace(ctx, a, false);
    if (prior) {
      if (!prior.ready && prior.source !== a.source) fail('CONFLICT', 'Legacy source changed during commissioning journal import.');
      return { imported: prior.imported, ready: prior.ready };
    }
    await ctx.db.insert('commissionNamespaces', { namespace: a.namespace, source: a.source, ready: false,
      imported: 0, counts: emptyCounts });
    return { imported: 0, ready: false };
  },
});
export const importRow = mutation({
  args: { ...scope, source: v.string(), position: v.number(), row: importedRow },
  handler: async (ctx, a) => {
    const prior = await namespace(ctx, a, false);
    if (!prior || prior.source !== a.source) fail('CONFLICT', 'Commissioning journal import identity changed.');
    if (prior.imported > a.position) return prior.imported;
    if (prior.ready || a.position !== prior.imported) fail('CONFLICT', 'Commissioning journal import is out of sequence.');
    const namespaceName = a.namespace;
    const counts = { ...prior.counts };
    switch (a.row.kind) {
      case 'request': {
        const { kind: _, state, ...rest } = a.row;
        await ctx.db.insert('commissionRequests', { namespace: namespaceName, ...rest, state: await pack(ctx, state) });
        counts.commissions += 1;
        break;
      }
      case 'command': {
        const { kind: _, response, native, working, ...rest } = a.row;
        await ctx.db.insert('commissionExecutions', { namespace: namespaceName, ...rest,
          response: response ? await pack(ctx, response) : undefined,
          native: native ? await pack(ctx, native) : undefined,
          working: working ? await pack(ctx, working) : undefined });
        counts.commission_commands += 1;
        if (native && working) counts.commission_preparations += 1;
        break;
      }
      case 'comparison': {
        const { kind: _, report, ...rest } = a.row;
        await ctx.db.insert('commissionProofs', { namespace: namespaceName, ...rest, report: await pack(ctx, report) });
        counts.commission_comparisons += 1;
        break;
      }
      case 'challenge': {
        const { kind: _, payload, response, ...rest } = a.row;
        await ctx.db.insert('commissionProviderChallenges', { namespace: namespaceName, ...rest, payload: await pack(ctx, payload),
          response: response ? await pack(ctx, response) : undefined });
        counts.provider_challenges += 1;
        break;
      }
    }
    await ctx.db.patch(prior._id, { imported: prior.imported + 1, counts });
    return prior.imported + 1;
  },
});
export const finishImport = mutation({
  args: { ...scope, source: v.string(), count: v.number() },
  handler: async (ctx, a) => {
    const prior = await namespace(ctx, a, false);
    if (!prior || prior.source !== a.source || prior.imported !== a.count) fail('CONFLICT', 'Incomplete commissioning journal import.');
    await ctx.db.patch(prior._id, { ready: true });
    return null;
  },
});
