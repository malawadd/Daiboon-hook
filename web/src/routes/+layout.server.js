import { desktop } from '#lib/server/host.js';
export function load({ locals, request }) {
  const phone =
    request.headers.get('sec-ch-ua-mobile') === '?1' ||
    /iPhone|iPad|iPod|Android|Windows Phone/i.test(request.headers.get('user-agent') || '');
  return {
    surface: locals.surface,
    traderOrigin: desktop().origins.trader,
    phone,
    staging: !!desktop().staging,
  };
}
