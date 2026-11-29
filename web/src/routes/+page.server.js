import { redirect } from '@sveltejs/kit';
export function load({ locals, url }) {
  const home = { issuer: 'portfolio', supplier: 'supplier', trader: 'trade' }[locals.surface];
  redirect(307, '/desk/' + home + url.search);
}
