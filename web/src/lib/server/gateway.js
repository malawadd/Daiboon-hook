import { json } from '@sveltejs/kit';
import { desktop, mapLinks } from './host.js';
import { runCommissionCommand } from './workspace.js';
const roles = {
  supplier: new Set([
    'supplier-request',
    'supplier-service-check',
    'supplier-receipt',
    'provider-offer-challenge',
    'provider-offer-submit',
    'commission/provider-prepare',
    'commission/provider-submit',
    'supplier-kit.zip',
  ]),
  trader: new Set([
    'trader-markets',
    'trader-market',
    'service-check',
    'trader-quote',
    'trader-order',
    'customer-wallet/state',
    'customer-wallet/fund',
    'customer-wallet/prepare',
    'customer-wallet/submit',
    'customer-wallet.zip',
  ]),
};
const durableOperations = new Set([
  'commissions',
  'commission-action',
  'issuer-accounts',
  'issuer-template-save',
  'issuer-template-revise',
  'issuer-template-duplicate',
  'issuer-template-instantiate',
  'operations-case',
  'operations-review',
  'operations-outage',
  'operations-refresh',
  'evaluations',
  'buyer-trials',
  'buyer-trial-observation',
  'trader-order',
]);
export async function gateway({ request, url, locals, params }) {
  const { runtime, origins } = desktop();
  let path = params.path;
  if (['history-index','history-archive','history-observations','commission-index','commission-index-command','supplier-scope'].includes(path))
    return json({error:'Unknown portal endpoint'},{status:404});
  if (!path || !/^[a-zA-Z0-9_-]+(?:[/.][a-zA-Z0-9_-]+)*$/.test(path))
    return json({ error: 'Invalid endpoint' }, { status: 400 });
  if (path === 'trader-quote-market') return json({ error: 'Unknown portal endpoint' }, { status: 404 });
  let target = locals.surface;
  if (target !== 'issuer' && !roles[target].has(path))
    return json({ error: 'Unknown portal endpoint' }, { status: 404 });
  if (target === 'issuer') {
    if (path.startsWith('lab/base/') || path.startsWith('lab/safe/')) {
      const [, role, ...rest] = path.split('/');
      target = role;
      path = rest.join('/');
    } else if (roles.supplier.has(path) || path.startsWith('customer-wallet')) {
      return json({ error: 'Open the matching wallet portal for this request.' }, { status: 403 });
    }
  }
  const headers = new Headers();
  for (const name of ['authorization', 'content-type', 'x-omo-csrf']) {
    if (request.headers.has(name)) headers.set(name, request.headers.get(name));
  }
  let body;
  if (request.method === 'POST') {
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json')
      return json({ error: 'Send application/json' }, { status: 415 });
    body = await request.text();
    if (Buffer.byteLength(body) > (path === 'statement/restore' ? 16 * 1024 * 1024 : 512_000))
      return json({ error: 'Request exceeds the allowed size' }, { status: 413 });
  }
  try {
    let response;
    if (target === 'trader' && request.method === 'POST' && path === 'trader-order') {
      if (url.search) return json({ error: 'Unknown portal endpoint' }, { status: 404 });
      if (Buffer.byteLength(body) > 12_000) return json({ error: 'Send a bounded JSON order or quote request' }, { status: 400 });
      response = await runCommissionCommand(path, body, 'trader');
    } else if (target === 'issuer' && body && durableOperations.has(path)) {
      response = await runCommissionCommand(path, body);
    } else {
      const upstreamPath =
        path === 'supplier-kit.zip' || path === 'customer-wallet.zip' ? '/' + path : '/api/' + path;
      response = await runtime.request(target, upstreamPath + url.search, {
        method: request.method,
        headers,
        body,
      });
    }
    if (target === 'issuer' && ['supplier-invitations', 'trader-markets'].includes(path) && response.ok) {
      return json(mapLinks(await response.json(), runtime, origins), { status: response.status });
    }
    if (target === 'issuer' && path === 'market-graph' && response.ok) {
      const graph = await response.json();
      graph.coverage.indexedRevision = await desktop().workspace.marketCoverage(graph.marketId).catch(() => null);
      return json(graph, { status: response.status });
    }
    return new Response(response.body, { status: response.status, headers: copyHeaders(response) });
  } catch (cause) {
    return json({ error: cause.message || 'The local runtime is unavailable.' }, { status: 503 });
  }
}
export function copyHeaders(response) {
  const headers = new Headers();
  for (const key of ['content-type', 'content-disposition', 'cache-control', 'content-security-policy'])
    if (response.headers.has(key)) headers.set(key, response.headers.get(key));
  return headers;
}
