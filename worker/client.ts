import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';

type State = 'queued' | 'running' | 'retrying' | 'succeeded' | 'failed' | 'needs_review';

export interface Command {
  id: string;
  actor: string;
  operation: string;
  marketId?: string;
  draftId?: string;
  state: State;
  attempts: number;
  worker?: string;
  updatedAt: number;
  detail?: string;
  httpStatus?: number;
  steps?: { stage: string; attempt: number; at: number; detail?: string; worker?: string }[];
  result?: unknown;
}

export interface Draft {
  id: string;
  actor: string;
  title: string;
  fields: Record<string, unknown>;
  revision: number;
  status: 'draft' | 'submitted';
  updatedAt: number;
  mode?: 'guided' | 'self-serve';
  step?: number;
  commandId?: string;
  marketId?: string;
}

export interface WorkspaceSnapshot {
  workspace: { slug: string; name: string };
  actor: string;
  role: string;
  drafts: Draft[];
  commands: Command[];
  markets: { id: string; title: string; issuer: string; status: string; revision: number; indexedRevision: number; networkIdentity?: string }[];
}

function query(name: string) { return makeFunctionReference<'query'>(name); }
function mutation(name: string) { return makeFunctionReference<'mutation'>(name); }

export function serviceOrigin(input: string, allowHttps = false): string {
  const url = new URL(input);
  const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((!local && !(allowHttps && url.protocol === 'https:')) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(allowHttps ? 'Expected a loopback HTTP or explicitly configured HTTPS origin.' : 'Expected a loopback HTTP origin.');
  }
  return url.origin;
}

export function loopbackOrigin(input: string): string {
  return serviceOrigin(input);
}

export function commandMarketLookup(operation: string, parameters: Record<string, unknown>) {
  const id = operation === 'trader-order' ? parameters.quote_id : parameters.case_id;
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return;
  if (operation === 'trader-order') {
    return { path: `/api/trader-quote-market?${new URLSearchParams({ quote_id: id })}`, field: 'marketId' };
  }
  if (operation === 'operations-case' && parameters.action !== 'create') {
    return { path: `/api/operations-case?${new URLSearchParams({ id })}`, field: 'commission_id' };
  }
}

function convexClient(url: string, allowHttps: boolean) {
  return new ConvexHttpClient(serviceOrigin(url, allowHttps), { logger: false,
    fetch: (input, init) => fetch(input, { ...init, redirect: 'error', signal: init?.signal ?? AbortSignal.timeout(30_000) }) });
}

export function createWorkspaceClient({ url, key, workspace = 'desk', actor = 'owner', allowHttps = false }:
  { url: string; key: string; workspace?: string; actor?: string; allowHttps?: boolean }) {
  const client = convexClient(url, allowHttps);
  const identity = { key, workspace, actor };
  const getCommand = (id: string): Promise<Command | null> => client.query(query('workspace:command'), { ...identity, id });
  return {
    bootstrap: () => client.mutation(mutation('workspace:bootstrap'), { key, workspace }),
    read: (): Promise<WorkspaceSnapshot> => client.query(query('workspace:read'), identity),
    marketCoverage: (marketId: string): Promise<number | null> =>
      client.query(query('workspace:marketCoverage'), { ...identity, marketId }),
    market: (marketId: string, beforeRevision?: number) =>
      client.query(query('workspace:market'), { ...identity, marketId, beforeRevision }),
    command: getCommand,
    resumeCommand: (id: string): Promise<Command> => client.mutation(mutation('workspace:resumeCommand'), { ...identity, id }),
    enqueue: (data: { operation: string; token: string; parameters: Record<string, unknown>; marketId?: string; expectedRevision?: number }): Promise<Command> =>
      client.mutation(mutation('workspace:enqueue'), { ...identity, ...data }),
    saveDraft: (data: { id?: string; revision: number; token: string; title: string; fields: Record<string, unknown>;
      mode?: Draft['mode']; step?: number }): Promise<Draft> =>
      client.mutation(mutation('workspace:saveDraft'), { ...identity, ...data }),
    deleteDraft: (data: { id: string; revision?: number }) => client.mutation(mutation('workspace:deleteDraft'), { ...identity, ...data }),
    submitDraft: (data: { id: string; revision: number; token: string; terms?: Record<string, unknown> }): Promise<Command> =>
      client.mutation(mutation('workspace:submitDraft'), { ...identity, ...data }),
    async waitForCommand(id: string, { timeoutMs = 20_000 }: { timeoutMs?: number } = {}) {
      const until = Date.now() + timeoutMs;
      let result = await getCommand(id);
      while (result && !['succeeded', 'failed', 'needs_review'].includes(result.state) && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        result = await getCommand(id);
      }
      return result;
    },
  };
}

export interface Claim {
  id: string;
  operation: string;
  parameters: Record<string, unknown>;
  wireToken?: string;
  marketId?: string;
  expectedRevision?: number;
  attempt: number;
  leaseUntil: number;
}

export function createWorkerClient({ url, key, worker, workspace = 'desk', allowHttps = false }:
  { url: string; key: string; worker: string; workspace?: string; allowHttps?: boolean }) {
  const client = convexClient(url, allowHttps);
  const scope = { key, workspace };
  const lease = ({ id, attempt }: Claim) => ({ ...scope, id, attempt, worker });
  return {
    claim: (): Promise<Claim | null> => client.mutation(mutation('queue:claim'), { ...scope, worker }),
    bindMarket: (claim: Claim, marketId: string): Promise<boolean> =>
      client.mutation(mutation('queue:bindMarket'), { ...lease(claim), marketId }),
    scanLease: (marketId: string, phase: 'acquire' | 'heartbeat' | 'release'): Promise<boolean> =>
      client.mutation(mutation('queue:scanLease'), { ...scope, worker, marketId, phase }),
    heartbeat: (claim: Claim) => client.mutation(mutation('queue:heartbeat'), lease(claim)),
    step: (claim: Claim, stage: 'dispatching' | 'indexing' | 'reconciled') =>
      client.mutation(mutation('queue:step'), { ...lease(claim), stage }),
    settle: (claim: Claim, outcome: 'succeeded' | 'failed' | 'uncertain', data: { detail?: string; httpStatus?: number; resultText?: string; marketId?: string } = {}) =>
      client.mutation(mutation('queue:settle'), { ...lease(claim), outcome, ...data }),
    cursor: (marketId: string): Promise<{ revision: number; indexedRevision: number;
      recheck: { transactionHash: string; revision: number }[]; anchor: { transactionHash: string; revision: number; observedAt: number } | null }> =>
      client.query(query('indexer:cursor'), { ...scope, marketId }),
    receipts: (marketId: string, cursor: string | null): Promise<{ isDone: boolean; continueCursor: string;
      page: { transactionHash: string; blockHash: string; blockNumber: number; verification: string }[] }> =>
      client.query(query('indexer:receipts'), { ...scope, marketId, paginationOpts: { numItems: 64, cursor } }),
    observe: (data: { marketId: string; title: string; issuer: string; status: string; revision: number; networkIdentity?: string; snapshot: unknown }) =>
      client.mutation(mutation('indexer:observe'), { ...scope, ...data }),
    recordReceipt: (data: { marketId: string; revision: number; transactionHash: string; blockHash: string;
      blockNumber: number; verification: 'canonical' | 'mismatch' | 'unverified'; receipt: unknown;
      logs: { logIndex: number; address: string; topics: string[]; data: string }[] }) =>
      client.mutation(mutation('indexer:recordReceipt'), { ...scope, ...data }),
    commitRevision: (data: { marketId: string; revision: number; entry: unknown; expectedReceipts: string[] }) =>
      client.mutation(mutation('indexer:commitRevision'), { ...scope, ...data }),
  };
}
