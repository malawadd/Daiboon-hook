import { json } from '@sveltejs/kit';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { desktop } from '#lib/server/host.js';
import { archiveHistory, archiveProof } from '#lib/server/archive-history.js';
import { historyWorkspace } from '../../../../../worker/history-version.ts';

const idPattern = /^[0-9a-f]{32}$/;
const walletPattern = /^0x[0-9a-f]{40}$/i;
const bad = (message, status = 400) => json({ error: message }, { status });

export async function GET({ locals, url, request }) {
  const { runtime, convex } = desktop();
  const p = url.searchParams,
    surface = locals.surface,
    view = p.get('view') || 'overview';
  if (!['overview', 'records', 'event', 'relationships', 'proof'].includes(view))
    return bad('Unknown history view.');
  const source = p.get('source');
  if (source && (surface !== 'issuer' || !['base', 'safe', 'routes'].includes(source)))
    return bad('Unknown history source.', 404);
  if (view === 'proof' && source) {
    if (source !== 'safe' || !p.get('event') || p.get('event').length > 420)
      return bad('Unknown archived proof.', 404);
    return archiveProof(runtime, p.get('event'));
  }
  const number = (key) => (p.has(key) ? Number(p.get(key)) : undefined);
  const from = number('from'),
    to = number('to');
  if (
    [from, to].some((n) => n !== undefined && (!Number.isSafeInteger(n) || n < 0 || n > 8.64e15)) ||
    (from != null && to != null && from > to)
  )
    return bad('Choose a valid time range.');
  const marketId = p.get('market') || p.get('id');
  if (!source && marketId && !idPattern.test(marketId)) return bad('Invalid market.');
  if (view !== 'overview' && !marketId) return bad('Select a market.');
  if (view === 'event' && !p.get('event')) return bad('Select a record.');
  const wallet = p.get('wallet');
  if (wallet && (surface !== 'trader' || !walletPattern.test(wallet))) return bad('Invalid wallet.');
  let workspace = historyWorkspace('desk'),
    permitted = marketId,
    scopeLabel = 'Issuer markets';
  try {
    if (source) return json(await archiveHistory(runtime, source, view, p));
    if (surface === 'supplier') {
      const response = await runtime.request('supplier', '/api/supplier-scope', {
        headers: { authorization: request.headers.get('authorization') || '' },
      });
      if (!response.ok) return bad('Open a valid invitation in the supplier workspace.', response.status);
      const grant = await response.json();
      if (
        !idPattern.test(grant.id) ||
        !walletPattern.test(grant.wallet) ||
        (marketId && marketId !== grant.id)
      )
        return bad('Market unavailable.', 404);
      permitted = grant.id;
      workspace += ':supplier:' + grant.wallet.toLowerCase();
      scopeLabel = 'Invited supplier';
    } else if (surface === 'trader') {
      workspace += wallet ? ':wallet:' + wallet.toLowerCase() : ':trader';
      scopeLabel = wallet ? 'Selected wallet' : 'Customer orders';
    } else if (surface !== 'issuer') return bad('Unknown workspace.', 404);
    const client = new ConvexHttpClient(convex.url, { logger: false });
    const common = { workspace, key: convex.deskKey };
    if (view === 'proof') {
      const log = p.get('log');
      if (!p.get('event') || (log !== null && !/^(0|[1-9][0-9]{0,8})$/.test(log)))
        return bad('Choose a record and an existing log.');
      const result = await client.query(makeFunctionReference('history:proof'), {
        ...common,
        receiptWorkspace: 'desk',
        marketId: permitted,
        event: p.get('event'),
        ...(log === null ? {} : { logIndex: Number(log) }),
        restricted: surface !== 'issuer',
      });
      return result ? json(result) : bad('This receipt or log is unavailable in this workspace.', 404);
    }
    const args =
      view === 'overview'
        ? {
            ...common,
            ...(permitted ? { marketIds: [permitted] } : {}),
            ...(surface === 'issuer' ? {} : { progressWorkspace: historyWorkspace('desk') }),
            from,
            to,
            entity: p.get('entity') || undefined,
          }
        : view === 'relationships'
          ? { ...common, marketId: permitted, search: p.get('search') || undefined, cursor: p.get('cursor') }
          : view === 'event'
            ? { ...common, marketId: permitted, event: p.get('event') }
            : {
                ...common,
                marketId: permitted,
                from,
                to,
                kind: p.get('kind') || undefined,
                entity: p.get('entity') || undefined,
                cursor: p.get('cursor'),
              };
    const result = await client.query(makeFunctionReference('history:' + view), args);
    if (view === 'event' && !result.event) return bad('This record is unavailable in this workspace.', 404);
    return json(view === 'overview' ? { ...result, surface, scopeLabel } : result);
  } catch (e) {
    return bad(
      e.message?.includes('cursor') ? 'That page cursor is invalid.' : 'History is currently unavailable.',
      503,
    );
  }
}
