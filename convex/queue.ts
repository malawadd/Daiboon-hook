import { v } from 'convex/values';
import { mutation, type MutationCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { authorizeKey, commandMarket, fail, isMarketId } from './domain';
import { organization } from './workspace';

const workerArgs = { key: v.string(), workspace: v.string() };
const leaseArgs = { ...workerArgs, id: v.id('commands'), worker: v.string(), attempt: v.number() };
const leaseDuration = 30_000;

async function runningLease(ctx: MutationCtx, args: { key: string; workspace: string; id: Id<'commands'>; worker: string; attempt: number }) {
  authorizeKey(args.key, 'DAIBOON_WORKER_KEY');
  const workspace = await organization(ctx, args.workspace);
  const command = await ctx.db.get(args.id);
  if (!command || command.organization !== workspace._id || command.state !== 'running' ||
      command.worker !== args.worker || command.attempts !== args.attempt || (command.leaseUntil ?? 0) <= Date.now()) {
    fail('LEASE_LOST', 'Worker must hold the current command lease.');
  }
  return command;
}

async function addStep(ctx: MutationCtx, command: Doc<'commands'>, stage: string, detail?: string) {
  await ctx.db.insert('steps', { commandId: command._id, stage, attempt: command.attempts, at: Date.now(), worker: command.worker, detail });
}

function marketScan(ctx: MutationCtx, organization: Id<'organizations'>, marketId: string) {
  return ctx.db.query('marketScans').withIndex('by_market', (q) =>
    q.eq('organization', organization).eq('marketId', marketId)).unique();
}

export const claim = mutation({
  args: { ...workerArgs, worker: v.string() },
  handler: async (ctx, args) => {
    authorizeKey(args.key, 'DAIBOON_WORKER_KEY');
    if (!/^[a-zA-Z0-9-]{8,100}$/.test(args.worker)) fail('INVALID', 'Invalid worker identity.');
    const { _id: org } = await organization(ctx, args.workspace);
    const now = Date.now();
    const marketOf = ({ operation, parameters, marketId }: Doc<'commands'>) => commandMarket(operation, parameters, marketId);
    // Older running commands can carry their market only in the request body.
    // Read that partial index only if a candidate actually needs a market.
    let oldMarkets: Promise<Set<string | undefined>> | undefined;
    const available = async (command: Doc<'commands'>) => {
      const marketId = marketOf(command);
      if (!marketId) return true;
      oldMarkets ??= ctx.db.query('commands').withIndex('by_market_state', (q) =>
        q.eq('organization', org).eq('marketId', undefined).eq('state', 'running'))
        .filter((q) => q.gt(q.field('leaseUntil'), now)).collect().then(rows => new Set(rows.map(marketOf)));
      const [other, scan, old] = await Promise.all([
        ctx.db.query('commands').withIndex('by_market_state', (q) =>
          q.eq('organization', org).eq('marketId', marketId).eq('state', 'running'))
          .filter((q) => q.gt(q.field('leaseUntil'), now)).first(),
        marketScan(ctx, org, marketId), oldMarkets,
      ]);
      return !other && !old.has(marketId) && (scan?.leaseUntil ?? 0) <= now;
    };
    let command: Doc<'commands'> | undefined;
    const expired = ctx.db.query('commands').withIndex('by_lease', (q) =>
      q.eq('organization', org).eq('state', 'running').lte('leaseUntil', now));
    for await (const entry of expired) {
      if (await available(entry)) {
        command = entry;
        break;
      }
    }
    if (!command) {
      const next = async (state: 'queued' | 'retrying') => {
        for await (const candidate of ctx.db.query('commands').withIndex('by_state', (q) =>
          q.eq('organization', org).eq('state', state).lte('availableAt', now))) {
          if (await available(candidate)) return candidate;
        }
      };
      const [queued, retrying] = await Promise.all([next('queued'), next('retrying')]);
      command = queued && retrying ? (queued.availableAt <= retrying.availableAt ? queued : retrying) : queued ?? retrying;
    }
    if (!command) return null;
    const marketId = marketOf(command);
    const lease = { state: 'running' as const, attempts: command.attempts + 1, worker: args.worker,
      leaseUntil: now + leaseDuration, updatedAt: now, marketId };
    await ctx.db.patch(command._id, lease);
    await addStep(ctx, { ...command, ...lease }, command.attempts ? 'reconciling' : 'claimed');
    return { id: command._id, operation: command.operation, parameters: command.parameters, marketId, wireToken: command.wireToken,
      expectedRevision: command.expectedRevision, attempt: lease.attempts, leaseUntil: lease.leaseUntil };
  },
});

export const bindMarket = mutation({
  args: { ...leaseArgs, marketId: v.string() },
  handler: async (ctx, args) => {
    const command = await runningLease(ctx, args);
    if (!['trader-order', 'operations-case'].includes(command.operation) || !isMarketId(args.marketId)) fail('INVALID', 'Invalid command market.');
    if (command.marketId && command.marketId !== args.marketId) fail('CONFLICT', 'The command belongs to another market.');
    const active = await ctx.db.query('commands').withIndex('by_market_state', (q) =>
      q.eq('organization', command.organization).eq('marketId', args.marketId).eq('state', 'running')).first();
    if (active && active._id !== command._id) return false;
    if (((await marketScan(ctx, command.organization, args.marketId))?.leaseUntil ?? 0) > Date.now()) return false;
    if (!command.marketId) await ctx.db.patch(command._id, { marketId: args.marketId });
    return true;
  },
});

export const scanLease = mutation({
  args: { ...workerArgs, marketId: v.string(), worker: v.string(),
    phase: v.union(v.literal('acquire'), v.literal('heartbeat'), v.literal('release')) },
  handler: async (ctx, args) => {
    authorizeKey(args.key, 'DAIBOON_WORKER_KEY');
    if (!isMarketId(args.marketId) || !/^[a-zA-Z0-9-]{8,100}$/.test(args.worker)) fail('INVALID', 'Invalid market scan.');
    const { _id: org } = await organization(ctx, args.workspace);
    const scan = await marketScan(ctx, org, args.marketId);
    const now = Date.now();
    if (args.phase !== 'acquire') {
      if (!scan || scan.worker !== args.worker || scan.leaseUntil <= now) return false;
      if (args.phase === 'release') await ctx.db.delete(scan._id);
      else await ctx.db.patch(scan._id, { leaseUntil: now + leaseDuration });
      return true;
    }
    if (scan && scan.leaseUntil > now) return false;
    for (const state of ['running', 'queued', 'retrying'] as const) {
      const command = await ctx.db.query('commands').withIndex('by_market_state', (q) =>
        q.eq('organization', org).eq('marketId', args.marketId).eq('state', state)).first();
      if (command) return false;
    }
    const lease = { worker: args.worker, leaseUntil: now + leaseDuration };
    if (scan) await ctx.db.patch(scan._id, lease);
    else await ctx.db.insert('marketScans', { organization: org, marketId: args.marketId, ...lease });
    return true;
  },
});

export const heartbeat = mutation({
  args: leaseArgs,
  handler: async (ctx, args) => {
    const command = await runningLease(ctx, args);
    await ctx.db.patch(command._id, { leaseUntil: Date.now() + leaseDuration });
  },
});

export const step = mutation({
  args: { ...leaseArgs, stage: v.union(v.literal('dispatching'), v.literal('indexing'), v.literal('reconciled')) },
  handler: async (ctx, args) => addStep(ctx, await runningLease(ctx, args), args.stage),
});

export const settle = mutation({
  args: { ...leaseArgs, outcome: v.union(v.literal('succeeded'), v.literal('failed'), v.literal('uncertain')),
    detail: v.optional(v.string()), httpStatus: v.optional(v.number()), resultText: v.optional(v.string()), marketId: v.optional(v.string()),
    resultRevision: v.optional(v.object({ namespace: v.string(), revision: v.number() })) },
  handler: async (ctx, args) => {
    const command = await runningLease(ctx, args);
    if (args.marketId && (!isMarketId(args.marketId) || (command.marketId && command.marketId !== args.marketId))) {
      fail('CONFLICT', 'The result belongs to another market.');
    }
    const updatedAt = Date.now();
    const detail = args.detail?.slice(0, 1000);
    let state: Doc<'commands'>['state'];
    let availableAt = updatedAt;
    if (args.outcome === 'uncertain') {
      state = command.attempts % 6 === 0 ? 'needs_review' : 'retrying';
      availableAt += Math.min(60_000, 1_000 * (2 ** ((command.attempts - 1) % 6)));
    } else state = args.outcome;
    if (state === 'succeeded' && args.resultText !== undefined) {
      const characters = Array.from(args.resultText);
      for (let offset = 0; offset < characters.length; offset += 150_000) {
        await ctx.db.insert('commandResults', { commandId: command._id, position: offset,
          text: characters.slice(offset, offset + 150_000).join('') });
      }
    }
    let commissionResult;
    if (args.resultRevision) {
      const { namespace, revision } = args.resultRevision;
      if (state !== 'succeeded' || args.resultText !== undefined || !args.marketId ||
          !['commissions', 'commission-action'].includes(command.operation) || !/^[a-zA-Z0-9_.:-]{1,160}$/.test(namespace) ||
          !Number.isSafeInteger(revision) || revision !== (command.expectedRevision ?? 0) + 1) {
        fail('INVALID', 'Invalid saved commissioning result reference.');
      }
      const token = command.wireToken ?? `desk-${command._id}`;
      const execution = await ctx.db.query('commissionExecutions').withIndex('by_token', (q) =>
        q.eq('namespace', namespace).eq('token', token)).unique();
      if (!execution?.response || execution.status !== 'done' || execution.identifier !== args.marketId ||
          execution.responseRevision !== undefined && execution.responseRevision !== revision) {
        fail('CONFLICT', 'The saved commissioning result is unavailable.');
      }
      commissionResult = execution._id;
    }
    await ctx.db.patch(command._id, { state, availableAt, updatedAt, detail, httpStatus: args.httpStatus, leaseUntil: undefined,
      marketId: args.marketId ?? command.marketId, commissionResult });
    await addStep(ctx, command, state, detail);
    if (command.draftId && (state === 'succeeded' || state === 'failed')) {
      const draft = await ctx.db.get(command.draftId);
      if (draft?.commandId === command._id) {
        await ctx.db.patch(draft._id, { updatedAt, revision: draft.revision + 1,
          status: state === 'succeeded' ? 'submitted' : 'draft', marketId: args.marketId });
      }
    }
  },
});
