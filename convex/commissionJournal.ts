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
const historyEntry = v.optional(bytes);
const revised = { state: bytes, response: bytes, status: v.string(), proof, entry: historyEntry };
const summary = { issuer: v.string(), title: v.string(), status: v.string() };
const maximumPayloadChunks = 128;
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
  if (!chunks.length || chunks.length > maximumPayloadChunks || chunks.some((chunk) => !chunk.length || chunk.length > 65_536)) {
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
function revisionCommand(ctx: Context, namespace: string, identifier: string, revision: number) {
  return ctx.db.query('commissionExecutions').withIndex('by_revision', (q) => q.eq('namespace', namespace)
    .eq('identifier', identifier).eq('responseRevision', revision)).unique();
}
function historyRecord(record: Execution) {
  return record.responseRevision === undefined ? {} : { identifier: record.identifier, responseRevision: record.responseRevision };
}
export async function responsePayload(ctx: Context, record: Execution | null) {
  if (!record?.response) return null;
  const response = await unpack(ctx, record.response);
  return record.responseRevision === undefined ? response : { ...historyRecord(record), response };
}
async function challengeResponse(ctx: Context, record: Doc<'commissionProviderChallenges'>) {
  if (record.responseRevision === undefined) return unpack(ctx, record.response);
  const command = await revisionCommand(ctx, record.namespace, record.identifier, record.responseRevision);
  if (!command?.response) fail('CORRUPT', 'The signed offer response is missing.');
  return responsePayload(ctx, command);
}
async function outcome(ctx: Context, record: Execution) {
  return { status: record.status, response: await unpack(ctx, record.response), native: await unpack(ctx, record.native),
    working: await unpack(ctx, record.working), attempt: record.attempt ?? null, ...historyRecord(record) };
}
async function appendEntry(ctx: MutationCtx, namespace: string, identifier: string, revision: number, entry: string[]) {
  await ctx.db.insert('commissionRevisionEntries', { namespace, identifier, revision, entry: await pack(ctx, entry) });
}
async function commitRevision(ctx: MutationCtx, saved: Request, state: string[], status: string, entry?: string[], p?: Proof) {
  if (!entry && saved.historyStart !== undefined) fail('INVALID', 'Supply the commissioning history entry.');
  if (p && !await comparison(ctx, saved.namespace, saved.identifier, p.digest)) {
    await ctx.db.insert('commissionProofs', { namespace: saved.namespace, identifier: saved.identifier, digest: p.digest,
      report: await pack(ctx, p.report) });
  }
  const revision = saved.revision + 1;
  if (entry) await appendEntry(ctx, saved.namespace, saved.identifier, revision, entry);
  const first = entry && saved.historyStart === undefined;
  await ctx.db.patch(saved._id, { state: await pack(ctx, state), status, revision, pending: undefined,
    ...(first ? { historyStart: revision, legacyState: saved.state } : {}) });
  if (!first) await remove(ctx, saved.state);
  return entry ? revision : undefined;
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
    return row ? { state: await unpack(ctx, row.state), pending: row.pending ?? null,
      ...(row.historyStart === undefined ? {} : { historyStart: row.historyStart, revision: row.revision }) } : null;
  },
});
type HistoryRange = { namespace: string; identifier: string; after: number; through?: number };
export async function historyPage(ctx: QueryCtx, a: HistoryRange) {
  if (!Number.isSafeInteger(a.after) || a.after < 0 ||
      a.through !== undefined && (!Number.isSafeInteger(a.through) || a.through < a.after)) {
    fail('INVALID', 'Invalid commissioning revision range.');
  }
  const saved = await request(ctx, a.namespace, a.identifier);
  if (!saved) return null;
  const revision = Math.min(a.through ?? saved.revision, saved.revision);
  const legacyThrough = Math.min(revision, (saved.historyStart ?? saved.revision + 1) - 1);
  const legacy = a.after < legacyThrough ? await unpack(ctx, saved.legacyState ?? saved.state) : null;
  const records = !legacy && saved.historyStart !== undefined && revision > Math.max(a.after, saved.historyStart - 1)
    ? await ctx.db.query('commissionRevisionEntries').withIndex('by_revision', (q) => q.eq('namespace', a.namespace)
      .eq('identifier', a.identifier).gt('revision', Math.max(a.after, legacyThrough)).lte('revision', revision)).take(64)
    : [];
  const entries = [];
  let chunks = 0;
  for (const record of records) {
    chunks += record.entry.length;
    if (chunks > maximumPayloadChunks) break;
    entries.push({ revision: record.revision, entry: unpack(ctx, record.entry) });
  }
  return { revision, legacy, legacyThrough, entries: await Promise.all(entries.map(async ({ revision, entry }) => ({
    revision, entry: await entry,
  }))) };
}
export const readHistory = query({
  args: { ...scope, identifier: v.string(), after: v.number(), through: v.optional(v.number()) },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    return historyPage(ctx, a);
  },
});
export const readRevision = query({
  args: { ...scope, ...identity },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    return responsePayload(ctx, await revisionCommand(ctx, a.namespace, a.identifier, a.revision));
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
    return row?.status === 'done' ? responsePayload(ctx, row) : null;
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
    return row ? { digest: row.digest, payload: await unpack(ctx, row.payload), response: await challengeResponse(ctx, row) } : null;
  },
});

export const create = mutation({
  args: { ...scope, ...token, ...summary, identifier: v.string(), state: bytes, response: bytes, entry: historyEntry },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const prior = await command(ctx, a.namespace, a.token);
    checkDigest(prior, a.digest);
    if (prior?.status === 'done') return responsePayload(ctx, prior);
    if (prior || await request(ctx, a.namespace, a.identifier)) fail('CONFLICT', 'Commission command identity already exists.');
    await ctx.db.insert('commissionRequests', { namespace: a.namespace, identifier: a.identifier, revision: 1,
      issuer: a.issuer, title: a.title, status: a.status,
      state: await pack(ctx, a.state), historyStart: a.entry ? 1 : undefined });
    if (a.entry) await appendEntry(ctx, a.namespace, a.identifier, 1, a.entry);
    await ctx.db.insert('commissionExecutions', { namespace: a.namespace, identifier: a.identifier, token: a.token,
      digest: a.digest, status: 'done', response: await pack(ctx, a.response), responseRevision: a.entry ? 1 : undefined });
    return a.entry ? { identifier: a.identifier, responseRevision: 1, response: a.response } : a.response;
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
      const responseRevision = await commitRevision(ctx, saved, a.completed.state, a.completed.status,
        a.completed.entry, a.completed.proof);
      const completed = { status: 'done' as const, response: await pack(ctx, a.completed.response), responseRevision };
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
    if (prior?.status === 'done') return responsePayload(ctx, prior);
    const saved = requireRevision(await request(ctx, a.namespace, a.identifier), a.revision);
    if (!prior || prior.status !== 'pending' || prior.attempt !== a.attempt || saved.pending !== a.token) {
      fail('CONFLICT', 'Commission command preparation changed. Reconcile using its original token.');
    }
    const responseRevision = await commitRevision(ctx, saved, a.state, a.status, a.entry, a.proof);
    await ctx.db.patch(prior._id, { status: 'done', response: await pack(ctx, a.response), responseRevision,
      native: undefined, working: undefined, attempt: undefined });
    await remove(ctx, prior.native);
    await remove(ctx, prior.working);
    return responseRevision === undefined ? a.response : { identifier: a.identifier, responseRevision, response: a.response };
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
    state: bytes, response: bytes, status: v.string(), entry: historyEntry },
  handler: async (ctx, a) => {
    await namespace(ctx, a);
    const entry = await challenge(ctx, a.namespace, a.challenge);
    if (!entry) fail('NOT_FOUND', 'Unknown provider challenge');
    if (entry.identifier !== a.identifier || entry.revision !== a.revision || a.token !== 'signed-offer:' + a.challenge) {
      fail('CONFLICT', 'Provider challenge is bound to a different commissioning command.');
    }
    if (entry.response || entry.responseRevision !== undefined) return challengeResponse(ctx, entry);
    if (Date.now() >= entry.expires * 1000) fail('CONFLICT', 'Provider challenge expired; request a fresh challenge');
    const saved = requireRevision(await request(ctx, a.namespace, a.identifier), a.revision);
    if (saved.pending) fail('CONFLICT', 'Issuer request changed or has a pending operation; request a fresh challenge');
    if (await command(ctx, a.namespace, a.token)) fail('CONFLICT', 'Request token already identifies different inputs');
    const responseRevision = await commitRevision(ctx, saved, a.state, a.status, a.entry);
    const response = await pack(ctx, a.response);
    await ctx.db.insert('commissionExecutions', { namespace: a.namespace, identifier: a.identifier, token: a.token,
      digest: a.digest, status: 'done', response, responseRevision });
    await ctx.db.patch(entry._id, { signature: a.signature,
      ...(responseRevision === undefined ? { response: await pack(ctx, a.response) } : { responseRevision }) });
    return responseRevision === undefined ? a.response : { identifier: a.identifier, responseRevision, response: a.response };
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
