import { redirect } from '@sveltejs/kit';
import { desktop } from '#lib/server/host.js';
export function load({ locals, url }) {
  if (locals.surface === 'issuer' && desktop().meeting) redirect(307, '/demo' + url.search);
  const home = { issuer: 'portfolio', supplier: 'supplier', trader: 'trade' }[locals.surface];
  redirect(307, '/desk/' + home + url.search);
}
