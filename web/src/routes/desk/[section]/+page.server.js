import { error } from '@sveltejs/kit';
import { desktop } from '#lib/server/host.js';
import { launchOverview } from '#lib/server/launch-routing.js';
const titles = {
  portfolio: 'Market portfolio',
  market: 'Market investigation',
  commission: 'Commission a market',
  operations: 'Operations',
  providers: 'Providers',
  templates: 'Issuer templates',
  evaluation: 'Policy evaluation',
  finance: 'Finance',
  activity: 'Activity',
  trials: 'Buyer trials',
  supplier: 'Supplier workspace',
  trade: 'Trade',
  wallet: 'Customer wallet',
  'issuer-wallet': 'Issuer signature',
  integrations: 'Integrations',
  rights: 'Market rights',
  conversion: 'Safe conversion',
  base: 'Existing Base pools',
  resources: 'Resources',
  connections: 'Market observations',
};
export async function load({ params, url, locals }) {
  if (params.section === 'trials' && url.searchParams.get('view') === 'routing') {
    if (locals.surface !== 'issuer') error(403, 'Open the issuer workspace.');
    return {section:'trials', title:'Launch routing trials', routing:await launchOverview(desktop().root)};
  }
  if (params.section === 'guide' || params.section === 'api-guide')
    return { section: params.section, title: params.section === 'guide' ? 'Role guide' : 'API guide' };
  if (params.section === 'queue') return { section: 'queue', title: 'Command queue' };
  if (!Object.hasOwn(titles, params.section)) error(404, 'Workspace not found');
  return { section: params.section, title: titles[params.section] };
}
