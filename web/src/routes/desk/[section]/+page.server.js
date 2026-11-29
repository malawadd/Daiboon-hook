import { error } from '@sveltejs/kit';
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
export function load({ params }) {
  if (params.section === 'guide' || params.section === 'api-guide')
    return { section: params.section, title: params.section === 'guide' ? 'Role guide' : 'API guide' };
  if (params.section === 'queue') return { section: 'queue', title: 'Command queue' };
  if (!Object.hasOwn(titles, params.section)) error(404, 'Workspace not found');
  return { section: params.section, title: titles[params.section] };
}
