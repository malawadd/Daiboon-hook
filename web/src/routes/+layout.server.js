import { desktop } from '#lib/server/host.js';
import { marketId } from '#lib/workspace-navigation.mjs';

const marketSections = new Set([
  'market',
  'commission',
  'operations',
  'evaluation',
  'finance',
  'activity',
  'issuer-wallet',
]);

export async function load({ locals, request, params, url }) {
  const { origins: configured, runtime, staging } = desktop();
  const phone =
    request.headers.get('sec-ch-ua-mobile') === '?1' ||
    /iPhone|iPad|iPod|Android|Windows Phone/i.test(request.headers.get('user-agent') || '');
  const origins = staging
    ? configured
    : Object.fromEntries(
        Object.entries(configured).map(([role, origin]) => {
          const destination = new URL(origin);
          destination.hostname = url.hostname;
          return [role, destination.origin];
        }),
      );
  let tradeMarket = null;
  if (!phone && locals.surface === 'issuer' && marketSections.has(params.section)) {
    const selected = marketId(url.searchParams.get('id'));
    if (selected) {
      try {
        const response = await runtime.request('trader', '/api/trader-market?id=' + selected, {
          signal: AbortSignal.timeout(2500),
        });
        if (response.ok) tradeMarket = selected;
        await response.body?.cancel();
      } catch {
        // Leave the trader directory available if the public role cannot resolve this market.
      }
    }
  }
  return {
    surface: locals.surface,
    origins,
    tradeMarket,
    phone,
    deskOrigin: desktop().dashboardOnly ? desktop().deskOrigin : origins.issuer,
    staging: !!staging,
  };
}
