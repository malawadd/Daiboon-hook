import { error } from '@sveltejs/kit';
import { desktop } from '#lib/server/host.js';
import { copyHeaders } from '#lib/server/gateway.js';
const resources = new Set([
  'guide.html',
  'guide.css',
  'integrate.html',
  'issuer_client.py',
  'buyer-trial-private.json',
  'welcome-case.json',
  'downloads/customer-wallet.zip',
  'downloads/supplier-kit.zip',
  'downloads/litepaper.pdf',
  'downloads/grant-dossier.pdf',
  'downloads/pilot-terms.md',
  'downloads/market-rights.json',
  'downloads/fork-receipts.zip',
  'downloads/evidence-reader.html',
  'downloads/charter.json',
]);
export async function GET({ params, locals }) {
  const path = params.resource;
  const portalKit =
    locals.surface === 'supplier'
      ? 'supplier-kit.zip'
      : locals.surface === 'trader'
        ? 'customer-wallet.zip'
        : '';
  if (!(portalKit && path === portalKit) && !(locals.surface === 'issuer' && resources.has(path)))
    error(404, 'Resource not found');
  const upstream = await desktop().runtime.request(locals.surface, '/' + path);
  const headers = copyHeaders(upstream);
  if (path.startsWith('downloads/'))
    headers.set('content-disposition', 'attachment; filename="' + path.split('/').pop() + '"');
  return new Response(upstream.body, { status: upstream.status, headers });
}
