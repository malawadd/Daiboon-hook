import { json, redirect } from '@sveltejs/kit';
import { desktop, surfaceFor } from '#lib/server/host.js';
const legacy = {
  'guide.html': 'guide',
  'integrate.html': 'api-guide',
  'platform.html': 'portfolio',
  'welcome.html': 'portfolio',
  'commissioning.html': 'commission',
  'operations.html': 'operations',
  'providers.html': 'providers',
  'templates.html': 'templates',
  'evaluation.html': 'evaluation',
  'activity.html': 'activity',
  'finance.html': 'finance',
  'buyer-trial.html': 'trials',
  'issuer-wallet.html': 'issuer-wallet',
  'trade.html': 'trade',
  'wallet-trade.html': 'wallet',
  'supplier.html': 'supplier',
  'market-rights.html': 'rights',
  'integrations.html': 'integrations',
  'resources.html': 'resources',
  'index.html': 'conversion',
};
export async function handle({ event, resolve }) {
  const { url, request } = event;
  const surface = surfaceFor(url.host);
  event.locals.surface = surface;
  const path = url.pathname;
  const site = request.headers.get('sec-fetch-site');
  const origin = request.headers.get('origin');
  if (
    (path.startsWith('/api/') || request.method !== 'GET') && !/^\/wallet-rpc\/[0-9a-f]{64}$/.test(path) &&
    (site === 'cross-site' || (origin && origin !== url.origin))
  )
    return json({ error: 'Cross-origin access refused.' }, { status: 403 });
  if (surface !== 'issuer' && path.startsWith('/desk/')) {
    const sections = surface === 'supplier' ? ['supplier','history'] : ['trade', 'wallet','history'];
    if (!sections.includes(path.slice(6)))
      return new Response('This workspace is restricted to its own role.', { status: 403 });
  }
  const short = path.slice(1);
  if (surface === 'issuer' && ['/desk/trade', '/desk/wallet', '/desk/supplier'].includes(path))
    return Response.redirect(
      desktop().origins[path === '/desk/supplier' ? 'supplier' : 'trader'] + path + url.search,
      307,
    );
  if (request.method === 'GET' && Object.hasOwn(legacy, short)) {
    const role = ['supplier.html'].includes(short)
      ? 'supplier'
      : ['trade.html', 'wallet-trade.html'].includes(short)
        ? 'trader'
        : 'issuer';
    if (surface !== 'issuer' && surface !== role)
      return new Response('Unavailable on this portal', { status: 403 });
    const destination = '/desk/' + legacy[short] + url.search;
    if (surface !== role) return Response.redirect(desktop().origins[role] + destination, 307);
    redirect(307, destination);
  }
  const response = await resolve(event);
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('referrer-policy', 'no-referrer');
  response.headers.set('x-frame-options', 'DENY');
  response.headers.set('cache-control', 'no-store');
  return response;
}
