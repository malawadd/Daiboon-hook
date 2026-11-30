import { v } from 'convex/values';
import { mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { authorizeKey, fail, receiptStatus } from './domain';
import { checkpoint, historyEvent } from './historyTables';
import { countObject, DAY, emptyCounts, kinds, slotFor, timeBins } from './historyMath';

const scope = { key: v.string(), workspace: v.string() };
const marketScope = { ...scope, marketId: v.string() };
type Scope = { workspace: string; marketId: string };
type Event = typeof historyEvent.type;
type Reader = QueryCtx | MutationCtx;
type Verification = typeof receiptStatus.type;
type StoredEvent = Pick<
  Doc<'historyEvents'>,
  'event' | 'verification' | 'verificationWorkspace' | 'proofHash'
>;

function market(ctx: Reader, s: Scope) {
  return ctx.db
    .query('historyMarkets')
    .withIndex('by_market', (q) => q.eq('workspace', s.workspace).eq('marketId', s.marketId))
    .unique();
}
function group(ctx: Reader, s: Scope, entity: string) {
  return ctx.db
    .query('historyGroups')
    .withIndex('by_entity', (q) =>
      q.eq('workspace', s.workspace).eq('marketId', s.marketId).eq('entity', entity),
    )
    .unique();
}
function eventByKey(ctx: Reader, s: Scope, key: string) {
  return ctx.db
    .query('historyEvents')
    .withIndex('by_key', (q) => q.eq('workspace', s.workspace).eq('marketId', s.marketId).eq('key', key))
    .unique();
}
function coordinates(at: number) {
  if (!Number.isSafeInteger(at) || at < 0 || at > 8.64e15) fail('INVALID', 'Invalid record time.');
}
const boundedString = (s: string, n: number) => s.length <= n;
function checkEvent(e: Event) {
  coordinates(e.at);
  if (
    !e.key ||
    e.key.length > 420 ||
    !kinds.some((k) => k === e.kind) ||
    e.relationships.length > 32 ||
    e.relationships.some((r) => !r.id || !boundedString(r.id, 300)) ||
    JSON.stringify(e).length > 65000 ||
    (e.txHash && !/^0x[0-9a-f]{64}$/i.test(e.txHash))
  )
    fail('INVALID', 'Invalid history event.');
}
function identity(e: Event) {
  // Object field order is not a stable part of a Convex value.
  return JSON.stringify(
    e,
    [
      ...new Set([
        'key',
        'at',
        'revision',
        'kind',
        'label',
        'description',
        'status',
        'relationships',
        'id',
        'role',
        'txHash',
        'block',
        'evidence',
        'href',
        'logIndex',
        'amounts',
        'raw',
        'decimals',
        'symbol',
        'assetId',
        'actionId',
        'recipient',
        'agreement',
        'logIndices',
      ]),
    ].sort(),
  );
}
function displayed({ event, verification }: StoredEvent): Event {
  if (verification === undefined) return event;
  if (verification === 'canonical')
    return { ...event, status: event.status === 'reverted' ? 'reverted' : 'canonical' };
  const mismatch = verification === 'mismatch';
  return {
    ...event,
    kind: 'unknown',
    status: mismatch ? 'mismatch' : 'unavailable',
    label: mismatch ? 'Receipt mismatch' : 'Receipt verification unavailable',
    description: mismatch
      ? 'The retained receipt disagrees with the current private chain.'
      : 'The retained receipt is awaiting verification.',
    amounts: [],
    relationships: [],
    evidence: event.evidence
      .filter((proof) => proof.href && proof.logIndex === undefined)
      .map((proof) => ({ ...proof, label: 'Retained receipt record' })),
  };
}
const tuple = (stored: StoredEvent) => {
  const event = displayed(stored);
  const unresolved = stored.verification !== undefined && stored.verification !== 'canonical';
  return [
    event.at,
    kinds.findIndex((kind) => kind === event.kind),
    event.txHash && !unresolved ? 1 : 0,
    unresolved ? 1 : 0,
  ];
};
const blankEntity = { id: '', label: 'All activity', role: 'market' };

export const progress = query({
  args: { ...marketScope, verified: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_WORKER_KEY');
    const saved = await market(ctx, a);
    return (a.verified ? saved?.verifiedRevision : saved?.indexedRevision) ?? 0;
  },
});

async function sourceMarket(ctx: Reader, workspace: string, marketId: string) {
  const org = await ctx.db
    .query('organizations')
    .withIndex('by_slug', (q) => q.eq('slug', workspace))
    .unique();
  if (!org) return null;
  return ctx.db
    .query('markets')
    .withIndex('by_market', (q) => q.eq('organization', org._id).eq('marketId', marketId))
    .unique();
}

async function blockVerified(ctx: Reader, marketId: Id<'markets'>, hash: string, blockNumber: number) {
  const proof = (status: Verification) =>
    ctx.db
      .query('receipts')
      .withIndex('by_block_hash_status', (q) =>
        q.eq('market', marketId).eq('blockHash', hash).eq('verification', status),
      )
      .first();
  const [canonical, pending, mismatch] = await Promise.all([
    proof('canonical'),
    proof('unverified'),
    proof('mismatch'),
  ]);
  return Boolean(canonical?.blockNumber === blockNumber && !pending && !mismatch);
}

function proofBlock(ctx: Reader, s: Scope, blockHash: string) {
  return ctx.db
    .query('historyProofBlocks')
    .withIndex('by_block', (q) =>
      q.eq('workspace', s.workspace).eq('marketId', s.marketId).eq('blockHash', blockHash),
    )
    .unique();
}

export const ingest = mutation({
  args: {
    ...marketScope,
    label: v.string(),
    status: v.string(),
    source: v.optional(v.string()),
    nativeDesk: v.optional(v.boolean()),
    latestRevision: v.number(),
    indexedRevision: v.number(),
    events: v.array(historyEvent),
    checkpoints: v.optional(v.array(checkpoint)),
    verificationWorkspace: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_WORKER_KEY');
    if (
      a.events.length > 150 ||
      (a.checkpoints?.length || 0) > 256 ||
      a.indexedRevision > a.latestRevision ||
      (a.verificationWorkspace &&
        a.workspace !== a.verificationWorkspace &&
        !a.workspace.startsWith(a.verificationWorkspace + ':'))
    )
      fail('INVALID', 'Invalid history batch or revision.');
    const s = { workspace: a.workspace, marketId: a.marketId };
    const meta = await market(ctx, s);
    const metrics = Array.from(
      new Set([...(meta?.checkpointMetrics || []), ...(a.checkpoints || []).map((p) => p.metric)]),
    );
    if (metrics.length > 32) fail('INVALID', 'Too many checkpoint measures.');
    const latest = Math.max(a.latestRevision, meta?.latestRevision ?? 0);
    const header = {
      nativeDesk: a.nativeDesk || meta?.nativeDesk || false,
      label: meta && a.latestRevision < meta.latestRevision ? meta.label : a.label,
      status: meta && a.latestRevision < meta.latestRevision ? meta.status : a.status,
      latestRevision: latest,
      indexedRevision: Math.max(a.indexedRevision, meta?.indexedRevision ?? 0),
      verifiedRevision: a.verificationWorkspace
        ? Math.max(a.indexedRevision, meta?.verifiedRevision ?? 0)
        : meta?.verifiedRevision,
      source: a.source || meta?.source || 'Local commission journal',
      checkpointMetrics: metrics,
    };
    if (!meta) await ctx.db.insert('historyMarkets', { ...s, ...header });
    else if (
      Object.entries(header).some(
        ([key, value]) => JSON.stringify(value) !== JSON.stringify(meta[key as keyof typeof meta]),
      )
    )
      await ctx.db.patch(meta._id, header);

    const authoritative = a.verificationWorkspace
      ? await sourceMarket(ctx, a.verificationWorkspace, a.marketId)
      : null;
    const records = await Promise.all(
      a.events.map(async (event): Promise<StoredEvent> => {
        checkEvent(event);
        if (!a.verificationWorkspace || !event.txHash) return { event };
        const proofHash = event.txHash.toLowerCase();
        const receipt =
          authoritative &&
          (await ctx.db
            .query('receipts')
            .withIndex('by_hash', (q) => q.eq('market', authoritative._id).eq('transactionHash', proofHash))
            .unique());
        const verification =
          receipt && receipt.revision === event.revision && receipt.blockNumber === event.block
            ? receipt.verification
            : receipt
              ? 'mismatch'
              : 'unverified';
        return { event, proofHash, verification, verificationWorkspace: a.verificationWorkspace };
      }),
    );
    const changed = await applyEvents(ctx, s, records);
    const checked = new Set<string>();
    for (const p of a.checkpoints || []) {
      coordinates(p.at);
      if (a.verificationWorkspace) {
        if (
          !p.blockHash ||
          !/^0x[0-9a-f]{64}$/.test(p.blockHash) ||
          p.blockNumber === undefined ||
          !Number.isSafeInteger(p.blockNumber) ||
          p.blockNumber < 0
        ) {
          fail('INVALID', 'Missing historical checkpoint block coordinates.');
        }
        if (!checked.has(p.blockHash)) {
          checked.add(p.blockHash);
          const origin = { workspace: a.verificationWorkspace, marketId: a.marketId };
          if (!(await proofBlock(ctx, origin, p.blockHash))) {
            const verified = authoritative
              ? await blockVerified(ctx, authoritative._id, p.blockHash, p.blockNumber)
              : false;
            await ctx.db.insert('historyProofBlocks', {
              ...origin,
              blockHash: p.blockHash,
              blockNumber: p.blockNumber,
              verified,
            });
          }
        }
      }
      const proof = { ...p, verificationWorkspace: a.verificationWorkspace };
      const prev = await ctx.db
        .query('historyCheckpoints')
        .withIndex('by_point', (q) =>
          q
            .eq('workspace', s.workspace)
            .eq('marketId', s.marketId)
            .eq('metric', p.metric)
            .eq('revision', p.revision),
        )
        .unique();
      if (prev) await ctx.db.patch(prev._id, proof);
      else await ctx.db.insert('historyCheckpoints', { ...s, ...proof });
    }
    return { changed };
  },
});

async function applyEvents(ctx: MutationCtx, s: Scope, records: StoredEvent[]) {
  const groups = new Map<string, Doc<'historyGroups'>>();
  const days = new Map<string, Doc<'historyDays'>>();
  const slices = new Map<Id<'historySlices'>, Doc<'historySlices'>>();
  async function getGroup(r: typeof blankEntity, at: number) {
    let g = groups.get(r.id);
    if (!g) {
      g = (await group(ctx, s, r.id)) ?? undefined;
      if (!g) {
        const data = { ...s, entity: r.id, label: r.label, role: r.role, first: at, last: at, count: 0 };
        const id = await ctx.db.insert('historyGroups', data);
        g = { ...data, _id: id, _creationTime: 0 };
      }
      groups.set(r.id, g);
    }
    return g;
  }
  async function getDay(g: Doc<'historyGroups'>, at: number) {
    const day = Math.floor(at / DAY),
      key = g._id + ':' + day;
    let d = days.get(key);
    if (!d) {
      d =
        (await ctx.db
          .query('historyDays')
          .withIndex('by_day', (q) => q.eq('group', g._id).eq('day', day))
          .unique()) ?? undefined;
      if (!d) {
        const data = { group: g._id, day, totals: emptyCounts(), lastSlice: 0 };
        const id = await ctx.db.insert('historyDays', data);
        d = { ...data, _id: id, _creationTime: 0 };
      }
      days.set(key, d);
    }
    return d;
  }
  const tails = new Map<Id<'historyDays'>, Doc<'historySlices'>>();
  async function tail(d: Doc<'historyDays'>) {
    let slice = tails.get(d._id);
    if (!slice) {
      const saved = await ctx.db
        .query('historySlices')
        .withIndex('by_day', (q) => q.eq('dayId', d._id).eq('seq', d.lastSlice))
        .unique();
      slice = saved ? slices.get(saved._id) || saved : undefined;
    }
    if (!slice || slice.points.length >= 128) {
      const seq = slice ? ++d.lastSlice : d.lastSlice;
      const data = { dayId: d._id, seq, points: [] as number[][] };
      const id = await ctx.db.insert('historySlices', data);
      slice = { ...data, _id: id, _creationTime: 0 };
    }
    tails.set(d._id, slice);
    slices.set(slice._id, slice);
    return slice;
  }
  let changed = 0;
  for (const record of records) {
    const e = displayed(record);
    const prior = await eventByKey(ctx, s, e.key);
    if (
      prior &&
      record.verification === prior.verification &&
      record.verificationWorkspace === prior.verificationWorkspace &&
      identity(record.event) === identity(prior.event)
    )
      continue;
    if (prior) {
      if (prior.event.at !== e.at || prior.event.txHash !== e.txHash)
        fail('CONFLICT', 'Event identity changed its timestamp or transaction.');
      for (const link of await ctx.db
        .query('historyLinks')
        .withIndex('by_event', (q) => q.eq('event', prior._id))
        .collect()) {
        const stored = await ctx.db.get(link.group);
        if (!stored) fail('CONFLICT', 'Missing history relationship.');
        const g = await getGroup({ id: stored.entity, label: stored.label, role: stored.role }, e.at);
        const d = await getDay(g, e.at);
        const slice = slices.get(link.slice) || (await ctx.db.get(link.slice));
        if (!slice) fail('CONFLICT', 'Missing history period.');
        const [at, k, t, u] = tuple(prior);
        const pos = slice.points.findIndex(
          (p) => p[0] === at && p[1] === k && p[2] === t && (p[3] ?? 0) === u,
        );
        if (pos < 0) fail('CONFLICT', 'Missing historical contribution.');
        slice.points.splice(pos, 1);
        slices.set(slice._id, slice);
        g.count--;
        d.totals[k]--;
        d.totals[kinds.length] -= t;
        d.totals[kinds.length + 1] = (d.totals[kinds.length + 1] ?? 0) - u;
        await ctx.db.delete(link._id);
      }
      await ctx.db.patch(prior._id, {
        event: record.event,
        verification: record.verification,
        verificationWorkspace: record.verificationWorkspace,
        proofHash: record.proofHash,
      });
    }
    const eventId = prior?._id ?? (await ctx.db.insert('historyEvents', { ...s, key: e.key, ...record }));
    const refs = new Map([blankEntity, ...e.relationships].map((r) => [r.id, r]));
    const point = tuple(record);
    for (const r of refs.values()) {
      const g = await getGroup(r, e.at),
        d = await getDay(g, e.at),
        slice = await tail(d);
      slice.points.push(point);
      d.totals[point[1]]++;
      d.totals[kinds.length] += point[2];
      d.totals[kinds.length + 1] = (d.totals[kinds.length + 1] ?? 0) + point[3];
      g.count++;
      g.first = Math.min(g.first, e.at);
      g.last = Math.max(g.last, e.at);
      await ctx.db.insert('historyLinks', {
        group: g._id,
        slice: slice._id,
        event: eventId,
        at: e.at,
        kind: e.kind,
      });
    }
    changed++;
  }
  await Promise.all(
    [...groups.values()].map((g) => ctx.db.patch(g._id, { count: g.count, first: g.first, last: g.last })),
  );
  await Promise.all(
    [...days.values()].map((d) => ctx.db.patch(d._id, { totals: d.totals, lastSlice: d.lastSlice })),
  );
  await Promise.all([...slices.values()].map((s) => ctx.db.patch(s._id, { points: s.points })));
  return changed;
}

export async function reconcileHistoryReceipt(
  ctx: MutationCtx,
  s: Scope,
  receipt: Omit<Doc<'receipts'>, '_id' | '_creationTime'>,
) {
  const [matches, block] = await Promise.all([
    ctx.db
      .query('historyEvents')
      .withIndex('by_proof', (q) =>
        q
          .eq('verificationWorkspace', s.workspace)
          .eq('marketId', s.marketId)
          .eq('proofHash', receipt.transactionHash),
      )
      .collect(),
    proofBlock(ctx, s, receipt.blockHash),
  ]);
  for (const record of matches) {
    const verification =
      record.event.revision === receipt.revision && record.event.block === receipt.blockNumber
        ? receipt.verification
        : 'mismatch';
    if (record.verification === verification) continue;
    await applyEvents(ctx, { workspace: record.workspace, marketId: record.marketId }, [
      {
        event: record.event,
        proofHash: record.proofHash,
        verificationWorkspace: record.verificationWorkspace,
        verification,
      },
    ]);
  }
  if (block) {
    const verified = await blockVerified(ctx, receipt.market, receipt.blockHash, block.blockNumber);
    if (block.verified !== verified) await ctx.db.patch(block._id, { verified });
  }
}

const opts = { from: v.optional(v.number()), to: v.optional(v.number()), entity: v.optional(v.string()) };
export const records = query({
  args: {
    ...marketScope,
    ...opts,
    kind: v.optional(v.string()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_DESK_KEY');
    const g = await group(ctx, a, a.entity || '');
    if (!g) return { events: [], nextCursor: null };
    const lo = a.from ?? 0,
      hi = a.to ?? 8.64e15;
    const q = a.kind
      ? ctx.db
          .query('historyLinks')
          .withIndex('by_kind', (q) => q.eq('group', g._id).eq('kind', a.kind!).gte('at', lo).lte('at', hi))
      : ctx.db
          .query('historyLinks')
          .withIndex('by_time', (q) => q.eq('group', g._id).gte('at', lo).lte('at', hi));
    const page = await q.order('desc').paginate({ numItems: 40, cursor: a.cursor || null });
    return {
      events: await Promise.all(
        page.page.map(async (l) => ({ ...displayed((await ctx.db.get(l.event))!), marketId: a.marketId })),
      ),
      nextCursor: page.isDone ? null : page.continueCursor,
    };
  },
});
export const event = query({
  args: { ...marketScope, event: v.string() },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_DESK_KEY');
    const e = await eventByKey(ctx, a, a.event);
    return { event: e ? { ...displayed(e), marketId: a.marketId } : null };
  },
});
const asRel = (r: Doc<'historyGroups'>) => ({ id: r.entity, label: r.label, role: r.role, count: r.count });
export const proof = query({
  args: {
    ...marketScope,
    receiptWorkspace: v.string(),
    event: v.string(),
    logIndex: v.optional(v.number()),
    restricted: v.boolean(),
  },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_DESK_KEY');
    const saved = await eventByKey(ctx, a, a.event);
    if (
      !saved?.event.txHash ||
      (saved.verificationWorkspace && saved.verificationWorkspace !== a.receiptWorkspace)
    )
      return null;
    const source = await sourceMarket(ctx, a.receiptWorkspace, a.marketId);
    if (!source) return null;
    const hash = saved.event.txHash.toLowerCase();
    const r = await ctx.db
      .query('receipts')
      .withIndex('by_hash', (q) => q.eq('market', source._id).eq('transactionHash', hash))
      .unique();
    if (!r || r.revision !== saved.event.revision) return null;
    const allowed = new Set(saved.event.evidence.map((e) => e.logIndex).filter((i) => i !== undefined));
    const logs = await ctx.db
      .query('chainEvents')
      .withIndex('by_receipt', (q) => q.eq('receipt', r._id))
      .collect();
    const stored = r.receipt as {
      logs?: {
        logIndex?: number | string;
        index?: number;
        address: string;
        topics: string[];
        data: string;
      }[];
      syntheticBenchmark?: boolean;
    };
    const rawLogs =
      r.verification === 'unverified' && Array.isArray(stored.logs)
        ? stored.logs
            .map((l) => ({
              logIndex: Number(l.logIndex ?? l.index),
              address: l.address,
              topics: l.topics,
              data: l.data,
            }))
            .filter((l) => Number.isSafeInteger(l.logIndex) && l.logIndex >= 0)
        : [];
    const visible = (r.verification === 'canonical' ? logs : rawLogs)
      .filter((l) => !a.restricted || allowed.has(l.logIndex))
      .map(({ logIndex, address, topics, data }) => ({ logIndex, address, topics, data }));
    const selected = a.logIndex === undefined ? null : visible.find((l) => l.logIndex === a.logIndex);
    if (a.logIndex !== undefined && !selected) return null;
    return {
      marketId: a.marketId,
      event: a.event,
      revision: r.revision,
      verification: r.verification,
      observedAt: r.observedAt,
      source: stored.syntheticBenchmark
        ? 'Generated local workload'
        : r.verification === 'canonical'
          ? 'Indexed chain receipt'
          : 'Retained receipt',
      block: r.blockNumber,
      blockHash: r.blockHash,
      transactionHash: r.transactionHash,
      logs: visible,
      selectedLog: selected,
    };
  },
});
export const relationships = query({
  args: { ...marketScope, search: v.optional(v.string()), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_DESK_KEY');
    const term = a.search?.trim();
    let direct = term && (await group(ctx, a, term));
    if (!direct && term && /^0x[0-9a-f]{40}$/i.test(term)) {
      // Production wallet identities include the deployment. The caller has already selected the market.
      const m = await sourceMarket(ctx, 'desk', a.marketId);
      if (m?.networkIdentity)
        direct = await group(ctx, a, m.networkIdentity + ':wallet:' + term.toLowerCase());
    }
    if (direct && direct.count > 0) return { relationships: [asRel(direct)], nextCursor: null };
    const q = term
      ? ctx.db
          .query('historyGroups')
          .withSearchIndex('labels', (q) =>
            q.search('label', term).eq('workspace', a.workspace).eq('marketId', a.marketId),
          )
      : ctx.db
          .query('historyGroups')
          .withIndex('by_count', (q) =>
            q.eq('workspace', a.workspace).eq('marketId', a.marketId).gt('count', 0),
          )
          .order('desc');
    const p = await q.paginate({ cursor: a.cursor || null, numItems: 50 });
    return {
      relationships: p.page.filter((r) => r.entity && r.count > 0).map(asRel),
      nextCursor: p.isDone ? null : p.continueCursor,
    };
  },
});
export const overview = query({
  args: {
    ...scope,
    ...opts,
    marketIds: v.optional(v.array(v.string())),
    progressWorkspace: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    authorizeKey(a.key, 'DAIBOON_DESK_KEY');
    if (a.progressWorkspace && !a.workspace.startsWith(a.progressWorkspace + ':'))
      fail('INVALID', 'Invalid history scope.');
    const all = a.marketIds
      ? (
          await Promise.all(
            [...new Set(a.marketIds)].map((marketId) => market(ctx, { workspace: a.workspace, marketId })),
          )
        ).filter((m) => m !== null)
      : await ctx.db
          .query('historyMarkets')
          .withIndex('by_market', (q) => q.eq('workspace', a.workspace))
          .collect();
    const gs = await Promise.all(all.map((m) => group(ctx, m, a.entity || '')));
    const present = gs.filter((g) => g && g.count > 0);
    const from = a.from ?? (present.length ? Math.min(...present.map((g) => g!.first)) : 0);
    const to = a.to ?? (present.length ? Math.max(from, ...present.map((g) => g!.last)) : from);
    coordinates(from);
    coordinates(to);
    if (to < from) fail('INVALID', 'The end precedes the start.');
    const bins = timeBins(from, to);
    const markets = await Promise.all(
      all.map(async (m, i) => {
        const g = gs[i],
          vectors = bins.map(emptyCounts);
        const observed = a.entity ? await group(ctx, m, '') : g;
        const lookups = Promise.all([
          ctx.db
            .query('historyGroups')
            .withIndex('by_count', (q) =>
              q.eq('workspace', a.workspace).eq('marketId', m.marketId).gt('count', 0),
            )
            .order('desc')
            .take(81),
          a.entity
            ? []
            : ctx.db
                .query('historyCheckpoints')
                .withIndex('by_at', (q) =>
                  q.eq('workspace', a.workspace).eq('marketId', m.marketId).gte('at', from).lte('at', to),
                )
                .take(161),
        ]);
        if (g) {
          const days = await ctx.db
            .query('historyDays')
            .withIndex('by_day', (q) =>
              q
                .eq('group', g._id)
                .gte('day', Math.floor(from / DAY))
                .lte('day', Math.floor(to / DAY)),
            )
            .collect();
          const boundary = [];
          for (const d of days) {
            const left = slotFor(d.day * DAY, bins),
              right = slotFor((d.day + 1) * DAY - 1, bins);
            if (left >= 0 && left === right) {
              d.totals.forEach((n, j) => (vectors[left][j] += n));
              continue;
            }
            boundary.push(d._id);
          }
          for (const day of await Promise.all(
            boundary.map((dayId) =>
              ctx.db
                .query('historySlices')
                .withIndex('by_day', (q) => q.eq('dayId', dayId))
                .collect(),
            ),
          )) {
            for (const slice of day) {
              for (const [at, k, t, u] of slice.points) {
                const ix = slotFor(at, bins);
                if (ix >= 0) {
                  vectors[ix][k]++;
                  vectors[ix][kinds.length] += t;
                  vectors[ix][kinds.length + 1] += u ?? 0;
                }
              }
            }
          }
        }
        const total = emptyCounts();
        for (const vec of vectors) vec.forEach((v, j) => (total[j] += v));
        let [rels, points] = await lookups;
        if (points.length > 160) {
          // A frequently sampled reserve must not erase a short series of vested obligations.
          const series = await Promise.all(
            m.checkpointMetrics.map(async (metric) => {
              const within = (begin: number, end: number) =>
                ctx.db
                  .query('historyCheckpoints')
                  .withIndex('by_metric_time', (q) =>
                    q
                      .eq('workspace', a.workspace)
                      .eq('marketId', m.marketId)
                      .eq('metric', metric)
                      .gte('at', begin)
                      .lte('at', end),
                  );
              const sparse = await within(from, to).take(65);
              if (sparse.length <= 64) return sparse;
              const samples = await Promise.all(
                bins.map((bin) => within(bin.from, bin.to).order('desc').first()),
              );
              return samples.filter((p) => p !== null);
            }),
          );
          points = series.flat();
        }
        const proofs = new Map<string, Promise<Doc<'historyProofBlocks'> | null>>();
        const visible = await Promise.all(
          points.map(async (point) => {
            if (!point.verificationWorkspace || !point.blockHash) return point;
            const key = point.verificationWorkspace + ':' + point.blockHash;
            if (!proofs.has(key))
              proofs.set(
                key,
                proofBlock(
                  ctx,
                  { workspace: point.verificationWorkspace, marketId: m.marketId },
                  point.blockHash,
                ),
              );
            const proof = await proofs.get(key);
            return proof?.verified && proof.blockNumber === point.blockNumber ? point : null;
          }),
        );
        // Role projections contain only relevant events. A later unrelated command still advances the source cursor.
        const cursor =
          (a.progressWorkspace &&
            (await market(ctx, { workspace: a.progressWorkspace, marketId: m.marketId }))) ||
          m;
        const indexedRevision = cursor.verifiedRevision ?? cursor.indexedRevision;
        const gaps = points.flatMap((p, i) =>
          visible[i] === null ? [{ metric: p.metric, at: p.at, revision: p.revision }] : [],
        );
        const unverifiedReceipts = total[kinds.length + 1];
        const unresolved = unverifiedReceipts > 0 || gaps.length > 0;
        return {
          id: m.marketId,
          label: m.label,
          status: m.status,
          nativeDesk: !!m.nativeDesk,
          coverage: {
            latestRevision: cursor.latestRevision,
            indexedRevision,
            unverifiedReceipts,
            checkpointGaps: gaps,
            status:
              cursor.latestRevision !== indexedRevision ? 'partial' : unresolved ? 'unavailable' : 'complete',
            source: m.source,
            firstObserved: observed?.first ?? null,
            lastObserved: observed?.last ?? null,
          },
          totals: countObject(total),
          receipts: total[kinds.length],
          series: vectors.map((v, i) => ({
            counts: countObject(v),
            receipts: v[kinds.length],
            ...(!observed || bins[i].to < observed.first || bins[i].from > observed.last
              ? { status: 'unavailable', reason: 'outside recorded history' }
              : v[kinds.length + 1]
                ? { status: 'unavailable', reason: 'unverified receipt' }
                : {}),
          })),
          relationships: rels.filter((r) => r.entity).map(asRel),
          checkpoints: visible
            .filter((p) => p !== null)
            .map(({ at, revision, label, value, unit, metric }) => ({
              at,
              revision,
              label,
              value,
              unit,
              metric,
            })),
        };
      }),
    );
    return { surface: 'issuer', scopeLabel: 'Issuer markets', from, to, bins, markets };
  },
});
