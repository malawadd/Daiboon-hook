import { v } from 'convex/values';
import { mutation, query, type MutationCtx, type QueryCtx } from './_generated/server';
import type { Doc, Id } from './_generated/dataModel';
import { authorizeKey, commandMarket, completeTerms, fail, fields, fingerprint, isMarketId,
  marketBodyOperations, operationAccess, roleValidator, tokenCheck } from './domain';
import { historyPage, responsePayload } from './commissionJournal';

const credentials = { key: v.string(), workspace: v.string(), actor: v.string() };
const defaultActors = [
  { actor: 'owner', role: 'owner' }, { actor: 'issuer', role: 'issuer', chainRole: 'issuer' },
  { actor: 'curator', role: 'curator', chainRole: 'curator' }, { actor: 'operator', role: 'operator', chainRole: 'operator' },
  { actor: 'operator3', role: 'operator', chainRole: 'operator3' }, { actor: 'fallback', role: 'operator', chainRole: 'fallback' },
  { actor: 'operations', role: 'operations' }, { actor: 'analyst', role: 'analyst' },
  { actor: 'trader', role: 'trader', chainRole: 'trader' }, { actor: 'viewer', role: 'viewer' },
] as const;

export async function organization(ctx: QueryCtx, slug: string) {
  const workspace = await ctx.db.query('organizations').withIndex('by_slug', (q) => q.eq('slug', slug)).unique();
  if (!workspace) fail('NOT_FOUND', 'Local workspace is unavailable.');
  return workspace;
}

async function membership(ctx: QueryCtx, args: { key: string; workspace: string; actor: string }) {
  authorizeKey(args.key, 'DAIBOON_DESK_KEY');
  const workspace = await organization(ctx, args.workspace);
  const member = await ctx.db.query('members').withIndex('by_actor', (q) =>
    q.eq('organization', workspace._id).eq('actor', args.actor)).unique();
  if (!member) fail('FORBIDDEN', 'This actor has no membership in the workspace.');
  return { workspace, member };
}

export const bootstrap = mutation({
  args: { key: v.string(), workspace: v.string() },
  handler: async (ctx, args) => {
    authorizeKey(args.key, 'DAIBOON_DESK_KEY');
    if (args.workspace !== 'desk') fail('INVALID', 'Choose the local desktop workspace.');
    const prior = await ctx.db.query('organizations').withIndex('by_slug', (q) => q.eq('slug', args.workspace)).unique();
    if (prior) return prior._id;
    const id = await ctx.db.insert('organizations', { slug: args.workspace, name: 'Daiboon', createdAt: Date.now() });
    for (const actor of defaultActors) await ctx.db.insert('members', { organization: id, ...actor });
    return id;
  },
});

export const setMember = mutation({
  args: { ...credentials, subject: v.string(), role: roleValidator, chainRole: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { workspace, member } = await membership(ctx, args);
    if (member.role !== 'owner' || args.subject === 'owner' || args.role === 'owner') fail('FORBIDDEN', 'Only the desktop owner may assign workspace roles.');
    if (!/^[a-z][a-z0-9_-]{1,79}$/.test(args.subject) ||
      (args.chainRole && !/^[a-z][a-z0-9_]{1,79}$/.test(args.chainRole))) fail('INVALID', 'Invalid actor or chain role.');
    const prior = await ctx.db.query('members').withIndex('by_actor', (q) =>
      q.eq('organization', workspace._id).eq('actor', args.subject)).unique();
    const update = { role: args.role, chainRole: args.chainRole };
    if (prior) await ctx.db.patch(prior._id, update);
    else await ctx.db.insert('members', { organization: workspace._id, actor: args.subject, ...update });
  },
});

const draftSummary = ({ _id, actor, title, fields, revision, status, updatedAt, commandId, marketId, mode, step }: Doc<'drafts'>) =>
  ({ id: _id, actor, title, fields, revision, status, updatedAt, commandId, marketId, mode, step });

const commandSummary = ({ _id, actor, operation, marketId, draftId, state, attempts, updatedAt, detail, httpStatus, worker }: Doc<'commands'>) =>
  ({ id: _id, actor, operation, marketId, draftId, state, attempts, updatedAt, detail, httpStatus, worker });

export const read = query({
  args: credentials,
  handler: async (ctx, args) => {
    const { workspace, member } = await membership(ctx, args);
    const org = workspace._id;
    const drafts = member.role === 'owner'
      ? await ctx.db.query('drafts').withIndex('by_updated', (q) => q.eq('organization', org)).filter((q) => q.neq(q.field('status'), 'deleted')).order('desc').take(50)
      : await ctx.db.query('drafts').withIndex('by_actor', (q) => q.eq('organization', org).eq('actor', member.actor)).filter((q) => q.neq(q.field('status'), 'deleted')).order('desc').take(50);
    const [commands, markets] = await Promise.all([
      ctx.db.query('commands').withIndex('by_updated', (q) => q.eq('organization', org)).order('desc').take(50),
      ctx.db.query('markets').withIndex('by_updated', (q) => q.eq('organization', org)).order('desc').take(100),
    ]);
    return { workspace: { slug: workspace.slug, name: workspace.name }, actor: member.actor, role: member.role,
      drafts: drafts.map(draftSummary), commands: commands.map(commandSummary),
      markets: markets.map(({ marketId, title, issuer, status, revision, indexedRevision, networkIdentity }) =>
        ({ id: marketId, title, issuer, status, revision, indexedRevision, networkIdentity })),
    };
  },
});

export const marketCoverage = query({
  args: { ...credentials, marketId: v.string() },
  handler: async (ctx, args) => {
    const { workspace } = await membership(ctx, args);
    const market = await ctx.db.query('markets').withIndex('by_market', (q) =>
      q.eq('organization', workspace._id).eq('marketId', args.marketId)).unique();
    return market ? market.indexedRevision : null;
  },
});

export const market = query({
  args: { ...credentials, marketId: v.string(), beforeRevision: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { workspace } = await membership(ctx, args);
    const market = await ctx.db.query('markets').withIndex('by_market', (q) =>
      q.eq('organization', workspace._id).eq('marketId', args.marketId)).unique();
    if (!market) return null;
    const history = await ctx.db.query('journal').withIndex('by_revision', (q) =>
      q.eq('market', market._id).lt('revision', args.beforeRevision ?? Number.MAX_SAFE_INTEGER)).order('desc').take(25);
    const receipts = await ctx.db.query('receipts').withIndex('by_block', (q) =>
      q.eq('market', market._id)).order('desc').take(50);
    const events = await ctx.db.query('chainEvents').withIndex('by_block', (q) =>
      q.eq('market', market._id)).order('desc').take(100);
    return { snapshot: market.snapshot, revision: market.revision, indexedRevision: market.indexedRevision,
      history: history.map(({ revision, entry }) => ({ revision, entry })),
      receipts: receipts.map(({ transactionHash, blockHash, blockNumber, verification }) =>
        ({ transactionHash, blockHash, blockNumber, verification })),
      events: events.map(({ _id, receipt, blockNumber, logIndex, address, topics, data }) =>
        ({ id: _id, receiptId: receipt, blockNumber, logIndex, address, topics, data })),
    };
  },
});

export const command = query({
  args: { ...credentials, id: v.id('commands') },
  handler: async (ctx, args) => {
    const { workspace, member } = await membership(ctx, args);
    const command = await ctx.db.get(args.id);
    if (!command || command.organization !== workspace._id) return null;
    const steps = await ctx.db.query('steps').withIndex('by_command', (q) => q.eq('commandId', command._id)).order('desc').take(100);
    const allowed = member.role === 'owner' || member.actor === command.actor;
    const hasResult = allowed && command.state === 'succeeded';
    const chunks = hasResult && !command.commissionResult ? await ctx.db.query('commandResults')
      .withIndex('by_command', (q) => q.eq('commandId', command._id)).order('asc').collect() : [];
    return { ...commandSummary(command), steps: steps.reverse().map(({ stage, attempt, at, detail, worker }) => ({ stage, attempt, at, detail, worker })),
      resultStored: hasResult && command.commissionResult ? true : undefined,
      result: chunks.length ? JSON.parse(chunks.map(({ text }) => text).join('')) : undefined };
  },
});

export const commandResult = query({
  args: { ...credentials, id: v.id('commands') },
  handler: async (ctx, args) => responsePayload(ctx, await storedExecution(ctx, args)),
});

export const commandResultHistory = query({
  args: { ...credentials, id: v.id('commands'), after: v.number() },
  handler: async (ctx, args) => {
    const execution = await storedExecution(ctx, args);
    if (execution?.responseRevision === undefined) return null;
    return historyPage(ctx, { namespace: execution.namespace, identifier: execution.identifier,
      after: args.after, through: execution.responseRevision });
  },
});

async function storedExecution(ctx: QueryCtx, args: { key: string; workspace: string; actor: string; id: Id<'commands'> }) {
  const { workspace, member } = await membership(ctx, args);
  const command = await ctx.db.get(args.id);
  if (!command?.commissionResult || command.organization !== workspace._id || command.state !== 'succeeded' ||
      member.role !== 'owner' && member.actor !== command.actor) return null;
  const execution = await ctx.db.get(command.commissionResult);
  if (!execution?.response || execution.status !== 'done' || execution.identifier !== command.marketId) {
    fail('CORRUPT', 'The saved commissioning result is unavailable.');
  }
  return execution;
}

function draftPermission(member: Doc<'members'>, draft?: Doc<'drafts'>) {
  if (member.role !== 'owner' && (member.role !== 'issuer' || (draft && draft.actor !== member.actor))) {
    fail('FORBIDDEN', 'Your workspace role cannot edit this draft.');
  }
}

export const saveDraft = mutation({
  args: { ...credentials, id: v.optional(v.id('drafts')), revision: v.number(), token: v.string(), title: v.string(), fields: v.any(),
    mode: v.optional(v.union(v.literal('guided'), v.literal('self-serve'))), step: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { workspace, member } = await membership(ctx, args);
    tokenCheck(args.token);
    draftPermission(member);
    const clean = fields(args.fields, 16_000);
    const title = args.title.trim();
    if (title.length < 2 || title.length > 80) fail('INVALID', 'Enter a market title of 2–80 characters.');
    if (args.step !== undefined && (!Number.isSafeInteger(args.step) || args.step < 0 || args.step > 100)) fail('INVALID', 'Invalid draft step.');
    const key = fingerprint([member.actor, args.id ?? null, args.revision, title, clean, args.mode ?? null, args.step ?? null]);
    const org = workspace._id;
    const saved = await ctx.db.query('draftWrites').withIndex('by_token', (q) => q.eq('organization', org).eq('token', args.token)).unique();
    if (saved) {
      if (saved.fingerprint !== key) fail('CONFLICT', 'This draft token already identifies different inputs.');
      return saved.draft;
    }
    const data = { title, fields: clean, revision: args.revision + 1, updatedAt: Date.now(), mode: args.mode, step: args.step };
    let id = args.id;
    if (id) {
      const prior = await ctx.db.get(id);
      if (!prior || prior.organization !== org) fail('NOT_FOUND', 'Draft unavailable.');
      draftPermission(member, prior);
      if (prior.revision !== args.revision || prior.status !== 'draft') fail('CONFLICT', 'Draft changed. Refresh and try again.');
      await ctx.db.patch(id, data);
    } else {
      if (args.revision !== 0) fail('CONFLICT', 'A new draft starts at revision zero.');
      id = await ctx.db.insert('drafts', { organization: org, actor: member.actor, status: 'draft', ...data });
    }
    const draft = draftSummary((await ctx.db.get(id))!);
    await ctx.db.insert('draftWrites', { organization: org, token: args.token, fingerprint: key, draft });
    return draft;
  },
});

export const deleteDraft = mutation({
  args: { ...credentials, id: v.id('drafts'), revision: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { workspace, member } = await membership(ctx, args);
    const prior = await ctx.db.get(args.id);
    if (!prior || prior.organization !== workspace._id) fail('NOT_FOUND', 'Draft unavailable.');
    draftPermission(member, prior);
    if (prior.status === 'deleted') return;
    if (prior.status !== 'draft' || (args.revision !== undefined && args.revision !== prior.revision)) {
      fail('CONFLICT', 'Draft changed. Refresh and try again.');
    }
    await ctx.db.patch(args.id, { status: 'deleted', fields: {}, revision: prior.revision + 1, updatedAt: Date.now() });
  },
});

async function priorCommand(ctx: MutationCtx, org: Id<'organizations'>, token: string, match: string) {
  tokenCheck(token);
  const existing = await ctx.db.query('commands').withIndex('by_token', (q) => q.eq('organization', org).eq('token', token)).unique();
  if (existing && existing.fingerprint !== match) {
    if (existing.state === 'failed' && existing.httpStatus === 409 && existing.detail === 'Request token already identifies different inputs') {
      // The legacy desk already reserved this token for its original inputs. Keep the refused attempt in the journal.
      await ctx.db.patch(existing._id, { token: undefined });
      return null;
    }
    fail('CONFLICT', 'This command token already identifies different inputs.');
  }
  return existing;
}

type CommandInput = Omit<Doc<'commands'>, '_id' | '_creationTime' | 'state' | 'attempts' | 'updatedAt' | 'availableAt' | 'token' | 'wireToken'> & { token: string };

async function insertCommand(ctx: MutationCtx, input: CommandInput) {
  const at = Date.now();
  const id = await ctx.db.insert('commands', { ...input, wireToken: input.token, state: 'queued', attempts: 0, availableAt: at, updatedAt: at });
  await ctx.db.insert('steps', { commandId: id, stage: 'queued', attempt: 0, at });
  return commandSummary((await ctx.db.get(id))!);
}

export const submitDraft = mutation({
  args: { ...credentials, id: v.id('drafts'), revision: v.number(), token: v.string(), terms: v.optional(v.any()) },
  handler: async (ctx, args) => {
    const { workspace, member } = await membership(ctx, args);
    const org = workspace._id;
    const terms = args.terms === undefined ? undefined : completeTerms(fields(args.terms, 16_000));
    const identity = [member.actor, 'submitDraft', args.id, args.revision];
    const key = fingerprint(terms ? [...identity, terms] : identity);
    const prior = await priorCommand(ctx, org, args.token, key);
    if (prior) return commandSummary(prior);
    const draft = await ctx.db.get(args.id);
    if (!draft || draft.organization !== org) fail('NOT_FOUND', 'Draft unavailable.');
    draftPermission(member, draft);
    if (draft.revision !== args.revision || draft.status !== 'draft') fail('CONFLICT', 'Draft changed. Refresh and try again.');
    const { draftAmountsInBaseUnits: _displayFlag, ...savedTerms } = draft.fields;
    const parameters = terms ?? completeTerms({ ...savedTerms, title: draft.title });
    const title = parameters.title;
    if (typeof title !== 'string' || title.trim().length < 2 || title.trim().length > 80) {
      fail('INVALID', 'Enter a market title of 2–80 characters.');
    }
    if (member.role !== 'owner' && parameters.issuer !== member.chainRole) fail('FORBIDDEN', 'This issuer role does not control the specified capital account.');
    const command = await insertCommand(ctx, { organization: org, actor: member.actor, token: args.token,
      fingerprint: key, operation: 'commissions', draftId: draft._id, parameters });
    await ctx.db.patch(draft._id, { status: 'submitted', revision: args.revision + 1, commandId: command.id, updatedAt: Date.now(),
      ...(terms ? { title: title.trim(), fields: { ...terms, draftAmountsInBaseUnits: true } } : {}) });
    return command;
  },
});

export const enqueue = mutation({
  args: { ...credentials, operation: v.string(), token: v.string(), parameters: v.any(),
    marketId: v.optional(v.string()), expectedRevision: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { workspace, member } = await membership(ctx, args);
    const parameters = fields(args.parameters);
    operationAccess(member.role, args.operation, parameters);
    if (member.role !== 'owner' && args.operation === 'commission-action' && parameters.role !== member.chainRole) {
      fail('FORBIDDEN', 'This actor does not hold the selected chain role.');
    }
    if (args.operation === 'commissions') {
      completeTerms(parameters);
      if (member.role !== 'owner' && parameters.issuer !== member.chainRole) fail('FORBIDDEN', 'This issuer role does not control the specified capital account.');
    }
    const commissionAction = args.operation === 'commission-action';
    if (commissionAction && (!args.marketId || args.expectedRevision === undefined || parameters.id !== undefined || parameters.revision !== undefined)) {
      fail('INVALID', 'Choose a market and its current revision.');
    }
    if ((args.marketId !== undefined && !isMarketId(args.marketId)) ||
        (args.expectedRevision !== undefined && (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 1))) {
      fail('INVALID', 'Enter a valid market and revision.');
    }
    const bodyMarket = commandMarket(args.operation, parameters);
    const marketId = bodyMarket ?? args.marketId;
    if ((marketBodyOperations.some((operation) => operation === args.operation) ||
        (args.operation === 'operations-case' && parameters.action === 'create')) &&
        (!bodyMarket || (args.marketId !== undefined && args.marketId !== bodyMarket))) {
      fail('INVALID', 'The command must identify one market.');
    }
    const org = workspace._id;
    const identityMarket = ['trader-order', 'operations-case'].includes(args.operation) ? null : args.marketId ?? null;
    const key = fingerprint([member.actor, args.operation, identityMarket, args.expectedRevision ?? null, parameters]);
    const prior = await priorCommand(ctx, org, args.token, key);
    if (prior) return commandSummary(prior);
    if (marketId) {
      // V14 resolves historical idempotency tokens before it checks the exact market revision.
      // The projection can also lag direct supplier and trader actions.
      for (const state of ['queued', 'running', 'retrying', 'needs_review'] as const) {
        const pending = await ctx.db.query('commands').withIndex('by_market_state', (q) =>
          q.eq('organization', org).eq('marketId', marketId).eq('state', state)).first();
        if (pending) fail('CONFLICT', 'This market has a command awaiting reconciliation.');
        // Commands saved before market routing may still identify their market only in the body.
        const historical = await ctx.db.query('commands').withIndex('by_market_state', (q) =>
          q.eq('organization', org).eq('marketId', undefined).eq('state', state)).filter((q) =>
          q.or(q.and(q.eq(q.field('parameters.id'), marketId),
            q.or(...marketBodyOperations.map((operation) => q.eq(q.field('operation'), operation)))),
          q.and(q.eq(q.field('operation'), 'operations-case'), q.eq(q.field('parameters.action'), 'create'),
            q.eq(q.field('parameters.commission_id'), marketId)))).first();
        if (historical) fail('CONFLICT', 'This market has a command awaiting reconciliation.');
      }
    }
    return insertCommand(ctx, { organization: org, actor: member.actor, token: args.token, fingerprint: key,
      operation: args.operation, parameters, marketId, expectedRevision: args.expectedRevision });
  },
});

export const resumeCommand = mutation({
  args: { ...credentials, id: v.id('commands') },
  handler: async (ctx, args) => {
    const { workspace, member } = await membership(ctx, args);
    const command = await ctx.db.get(args.id);
    if (!command || command.organization !== workspace._id) fail('NOT_FOUND', 'Command unavailable.');
    if (member.role !== 'owner' && command.actor !== member.actor) fail('FORBIDDEN', 'This actor cannot reconcile the command.');
    if (command.state !== 'needs_review') fail('CONFLICT', 'This command is not awaiting a recovery decision.');
    const at = Date.now();
    await ctx.db.patch(command._id, { state: 'retrying', availableAt: at, updatedAt: at });
    await ctx.db.insert('steps', { commandId: command._id, stage: 'reconciliation_requested', attempt: command.attempts, at });
    return commandSummary((await ctx.db.get(command._id))!);
  },
});
