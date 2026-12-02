import { marketId } from '../workspace-navigation.mjs';

export const tourQuery = 'tour';

const demo = (view, role, target, label, options = {}) => ({ view, role, target, label, ...options });
const desk = (section, target, label, options = {}) => ({ section, target, label, ...options });

export const chapters = [
  {
    id: 'overview', label: 'Two-minute overview', summary: 'Follow a market from issuer mandate to a reconciled record.',
    steps: [
      {
        id: 'market', title: 'Who controls this market?',
        body: 'The issuer supplies both trading inventory and the service budget. A designated operator works under the issuer’s mandate. The hook enforces the pool’s net quote outflow limit.',
        demo: demo('overview', 'issuer', 'demo-environment', 'environment selector', {
          note: 'Sepolia shows the shared testnet portfolio. Choose a private instance to try its synthetic workflow.',
        }),
        desk: desk('portfolio', 'desk-market-register', 'market coverage', {
          note: 'The portfolio brings live private markets and recorded markets into one view.',
        }),
      },
      {
        id: 'commission', title: 'Set the issuer mandate',
        body: 'A mandate specifies the assets, inventory, maximum quote outflow, service pay and issuer exit rights. Review what the policy permits before funding a market.',
        demo: demo('issue', 'issuer', 'demo-issuer-panel', 'issuer terms'),
        desk: desk('commission', 'desk-market-name', 'market name', { fresh: true }),
      },
      {
        id: 'operate', title: 'Give an operator scoped authority',
        body: 'The supplier reviews an invitation and signs the terms it will serve. The issuer approves the agreement. Acceptance, policy updates and payment claims use that supplier’s own wallet.',
        demo: demo('operations', 'supplier', 'demo-supplier-panel', 'supplier operations'),
        desk: desk('supplier', 'desk-supplier-portal', 'supplier workspace', { surface: 'supplier' }),
      },
      {
        id: 'trade', title: 'Quote the selected pool',
        body: 'A trader sets direction, size and minimum output. The quote checks the pool and the remaining issuer allowance. Settlement requires a separate signed order.',
        demo: demo('trade', 'trader', 'demo-quote', 'quote control', {
          fallback: 'Quotes become available when the selected market can trade. You can continue to the finance step.',
        }),
        desk: desk('trade', 'desk-trade-search', 'market search', { surface: 'trader', fresh: true }),
      },
      {
        id: 'recover', title: 'Follow the money and recovery rights',
        body: 'Finance attributes inventory, service pay and customer settlements separately. The issuer can appoint a standby, end an agreement and recover remaining inventory according to the market terms.',
        demo: demo('finance', 'issuer', 'demo-recovery-panel', 'finance and recovery'),
        desk: desk('finance', 'desk-finance-filters', 'statement filters', {
          fallback: 'A finance statement becomes available once a market has recorded finance data.',
        }),
      },
    ],
  },
  {
    id: 'issuer', label: 'Issuer', summary: 'Set market terms, choose coverage and inspect issuer authorization.',
    steps: [
      {
        id: 'terms', title: 'Set inventory and the outflow limit',
        body: 'Define the conversion the market serves, the funding for each asset, the reference price and the maximum net quote outflow. Allocate the operator budget separately.',
        demo: demo('issue', 'issuer', 'demo-issuer-panel', 'market terms'),
        desk: desk('commission', 'desk-market-name', 'market name', {
          fresh: true, extra: { href: '/desk/templates', label: 'Issuer templates (private desk)' },
        }),
      },
      {
        id: 'offers', title: 'Review eligible operator offers',
        body: 'Compare the offer’s price, authority and coverage with the issuer’s requirements. A standby can accept its own agreement before an outage.',
        demo: demo('operations', 'issuer', 'demo-supplier-panel', 'operator coverage', {
          extra: { href: '/desk/providers', label: 'Operator directory (private desk)' },
        }),
        desk: desk('operations', 'desk-operations-offers', 'Offers tab', {
          action: 'activate', done: '[data-tour="desk-operations-offers"][aria-pressed="true"]',
        }),
      },
      {
        id: 'approve', title: 'Review an issuer instruction',
        body: 'Check the pool, the agreement, the receiving address and the exact instruction before approval. The issuer signs with its own wallet or Safe.',
        demo: demo('issue', 'issuer', 'demo-issuer-panel', 'issuer authorization', {
          extra: { href: '/desk/guide', label: 'Role guide (private desk)' },
        }),
        desk: desk('commission', 'desk-issuer-workflow', 'commission instructions', {
          fallback: 'Open a saved commission to see its current instruction or approval step.',
        }),
      },
    ],
  },
  {
    id: 'supplier', label: 'Supplier', summary: 'Review an invitation, sign an offer and trace service receipts.',
    steps: [
      {
        id: 'invitation', title: 'Review the supplier mandate',
        body: 'The issuer shares a private invitation scoped to one commission and supplier wallet. Review the pool, limits, compensation and exit terms before preparing an offer.',
        demo: demo('operations', 'supplier', 'demo-supplier-panel', 'supplier operations'),
        desk: desk('supplier', 'desk-supplier-portal', 'supplier workspace', { surface: 'supplier' }),
      },
      {
        id: 'offer', title: 'Prepare the exact signed offer',
        body: 'A supplier can prepare the offer for review before signing. Compare the quoted service terms with the wallet address and agreement scope before submitting.',
        demo: demo('operations', 'supplier', 'demo-supplier-panel', 'supplier terms', {
          extra: { href: '/desk/guide', label: 'Supplier signing workflow (private desk guide)' },
        }),
        desk: desk('supplier', 'desk-supplier-offer', 'offer preparation', {
          surface: 'supplier', fallback: 'Open a matching invitation to prepare an offer. Preparing the offer lets you read the signing message.',
        }),
      },
      {
        id: 'history', title: 'Trace agreement and payment evidence',
        body: 'After acceptance, the agreement records when authority starts and which wallet can collect payment. Read service events and receipts for the selected agreement.',
        demo: demo('activity', 'supplier', 'demo-history', 'activity and history'),
        desk: desk('history', 'desk-history-title', 'service history', { surface: 'supplier' }),
      },
    ],
  },
  {
    id: 'trader', label: 'Trader', summary: 'Choose a market, quote it and inspect a receipt.',
    steps: [
      {
        id: 'choose', title: 'Choose a market',
        body: 'Check the token pair, pool and whether the market can take an order. The market you choose is carried into the quote and receipt views.',
        demo: demo('trade', 'trader', 'demo-market', 'market selector'),
        desk: desk('trade', 'desk-trade-search', 'market search', { surface: 'trader', fresh: true }),
      },
      {
        id: 'quote', title: 'Request a quote you can review',
        body: 'Set an order size, then request a quote. Read the output, the minimum you would accept and the allowance remaining on the selected pool.',
        demo: demo('trade', 'trader', 'demo-quote', 'quote control', {
          action: 'activate', done: '[data-tour="demo-quote-result"]', completeLabel: 'Quote ready to review',
          fallback: 'Choose an open market and enter an eligible order size to request a quote.',
        }),
        desk: desk('trade', 'desk-trade-quote', 'Request live quote', {
          surface: 'trader', action: 'activate', done: '[data-tour="desk-trade-quote-result"]', completeLabel: 'Quote ready to review',
          fallback: 'Choose an open market to load its order ticket. Enter the direction and size to enable quoting.',
        }),
      },
      {
        id: 'receipt', title: 'Open a confirmed transaction',
        body: 'Inspect the transaction hash and compare the amounts that actually moved. A prepared or quoted order has no settlement receipt yet.',
        demo: demo('activity', 'trader', 'demo-receipt', 'Inspect receipt', {
          action: 'activate', done: '[data-tour="demo-receipt-detail"]', completeLabel: 'Receipt is open',
          preferred: '[data-tour="demo-receipt"][data-tour-swap="true"]',
          fallback: 'A transaction must be recorded for the selected market before there is a receipt to inspect.',
        }),
        desk: desk('history', 'desk-history-title', 'order history', { surface: 'trader' }),
      },
    ],
  },
  {
    id: 'recovery', label: 'Recovery and finance', summary: 'Follow a coverage gap, standby activation and inventory recovery.',
    steps: [
      {
        id: 'incidents', title: 'Review an interruption in coverage',
        body: 'Operations records the active supplier, incident and proposed remedy. Check the affected agreement before asking a standby to take over the same pool.',
        demo: demo('operations', 'issuer', 'demo-supplier-panel', 'incident and coverage records'),
        desk: desk('operations', 'desk-operations-cases', 'Incidents tab', {
          action: 'activate', done: '[data-tour="desk-operations-cases"][aria-pressed="true"]',
        }),
      },
      {
        id: 'standby', title: 'See what the standby can do',
        body: 'A standby’s authority starts when the issuer activates the successor agreement. Check the active operator, the standby and the pool identity around the handover.',
        demo: demo('operations', 'standby', 'demo-supplier-panel', 'standby operations'),
        desk: desk('operations', 'desk-operations-scope', 'market scope'),
      },
      {
        id: 'finance', title: 'Reconcile the market statement',
        body: 'Compare issuer inventory and provider pay by revision. Check the amounts and recipients before taking any recovery action.',
        demo: demo('finance', 'issuer', 'demo-recovery-panel', 'finance and recovery'),
        desk: desk('finance', 'desk-finance-filters', 'statement filters', {
          action: 'activate', done: 'details[open] > [data-tour="desk-finance-filters"]',
          fallback: 'A finance statement becomes available once a market has recorded finance data.',
        }),
      },
      {
        id: 'record', title: 'Inspect the recovery evidence',
        body: 'Find the recovery or service payment entry and inspect the linked transaction. The receipt confirms the credited amounts and the addresses involved.',
        demo: demo('activity', 'issuer', 'demo-receipt', 'Inspect receipt', {
          fallback: 'Select a market with a recorded transaction to inspect its receipt.',
        }),
        desk: desk('activity', 'desk-activity-timeline', 'activity timeline', { fallback: 'Select a market with indexed activity to open its timeline.' }),
      },
    ],
  },
  {
    id: 'integrations', label: 'Integrations', summary: 'Find chain evidence, market rights and integration workspaces.',
    steps: [
      {
        id: 'workspaces', title: 'See where each integration runs',
        body: 'The integration workspace identifies the environment of each tool and experiment. Follow a connection to see the relevant scope and evidence.',
        demo: demo('integrations', 'issuer', 'demo-integrations-panel', 'integration workspaces', {
          extra: { href: '/desk/integrations', label: 'Open full integration workspaces (private and archive)' },
        }),
        desk: desk('integrations', 'desk-integration-rights', 'Check market rights'),
      },
      {
        id: 'rights', title: 'Check the authority behind an integration',
        body: 'Review who can change the pool or position, which privileges the operating offer requires and how the rights assessment was made.',
        demo: demo('integrations', 'issuer', 'demo-integrations-panel', 'integration links', {
          extra: { href: '/desk/rights', label: 'Open market rights (private desk)' },
        }),
        desk: desk('rights', 'desk-rights-form', 'offer requirements'),
      },
      {
        id: 'base', title: 'Open the Base fork workbench',
        body: 'Review the deployment, chain and recorded operations for an existing Base pool. The fork workbench identifies the local environment used to rehearse an operation.',
        demo: demo('integrations', 'issuer', 'demo-integrations-panel', 'Base fork links', {
          extra: { href: '/desk/base', label: 'Existing Base pools (private fork workbench)' },
        }),
        desk: desk('base', 'desk-base-title', 'Base fork workbench'),
      },
      {
        id: 'safe', title: 'Review a Safe conversion',
        body: 'In the Safe workflow, check the destination, transaction order, exact amounts and required approvals against the market terms before exporting the transaction plan.',
        demo: demo('integrations', 'issuer', 'demo-integrations-panel', 'Safe workspace link', {
          extra: { href: '/desk/conversion', label: 'Safe conversion (private workspace)' },
        }),
        desk: desk('conversion', 'desk-conversion-title', 'Safe conversion workspace'),
      },
      {
        id: 'observations', title: 'Read the underlying observations',
        body: 'Market observations and past fork receipts identify their venue and chain context. Use them to check what was observed or executed at a particular point.',
        demo: demo('integrations', 'issuer', 'demo-integrations-panel', 'evidence links', {
          extra: { href: '/desk/connections', label: 'Open market observations (private and archive)' },
        }),
        desk: desk('connections', 'desk-observations-history', 'Explore observation history'),
      },
    ],
  },
  {
    id: 'records', label: 'History and more tools', summary: 'Find records, operator agreements, trials and reference material.',
    steps: [
      {
        id: 'history', title: 'Compare markets over time',
        body: 'Market History lets you compare markets and follow an agreement, operator, position or customer order across recorded events.',
        demo: demo('activity', 'issuer', 'demo-history', 'history navigation', {
          extra: { href: '/desk/history', label: 'Open full market history (private and archive)' },
        }),
        desk: desk('history', 'desk-history-title', 'market history'),
      },
      {
        id: 'directory', title: 'Find operators and reusable terms',
        body: 'Use the operator directory for provider agreements and balances. Issuer Templates keeps reusable terms linked to their versions and commissions.',
        demo: demo('integrations', 'issuer', 'demo-integrations-panel', 'workspace links', {
          extra: { href: '/desk/providers', label: 'Operator directory (private desk)' },
        }),
        desk: desk('providers', 'desk-providers-title', 'operator directory', {
          extra: { href: '/desk/templates', label: 'Issuer templates (private desk)' },
        }),
      },
      {
        id: 'trials', title: 'Review the trial evidence',
        body: 'Policy Evaluation compares matched market behavior. Buyer Trials tracks tested cases, outcomes and receipts against a stated incumbent or reference.',
        demo: demo('integrations', 'issuer', 'demo-integrations-panel', 'evidence links', {
          extra: { href: '/desk/trials', label: 'Buyer trials (private and archive)' },
        }),
        desk: desk('trials', 'desk-trials-title', 'buyer trials', {
          extra: { href: '/desk/evaluation', label: 'Policy evaluation (private desk)' },
        }),
      },
      {
        id: 'resources', title: 'Find command status and technical references',
        body: 'The Command Queue identifies pending and processed private commands. Resources links to role guidance, API details and the documents behind the workspace.',
        demo: demo('integrations', 'issuer', 'demo-integrations-panel', 'resource links', {
          extra: { href: '/desk/resources', label: 'Resources (private desk)' },
        }),
        desk: desk('resources', 'desk-resources-title', 'resources', {
          extra: { href: '/desk/queue', label: 'Command queue (private desk)' },
        }),
      },
    ],
  },
];

export function findStep(marker) {
  if (typeof marker !== 'string') return null;
  const [chapterId, stepId, ...rest] = marker.split('.');
  if (rest.length) return null;
  const chapter = chapters.find((item) => item.id === chapterId);
  const index = chapter?.steps.findIndex((step) => step.id === stepId) ?? -1;
  return index >= 0 ? { chapter, index, step: chapter.steps[index] } : null;
}

export function markerFor(chapter, index = 0) {
  return chapter.id + '.' + chapter.steps[index].id;
}

export function withoutMarker(url) {
  const clean = new URL(url);
  if (clean.searchParams.has(tourQuery)) clean.searchParams.delete(tourQuery);
  return clean;
}

export function matchesStep(current, mode, surface, rule) {
  if (!rule) return false;
  if (mode === 'demo') {
    return current.pathname === '/demo' && (current.searchParams.get('view') || 'overview') === rule.view &&
      (current.searchParams.get('role') || 'issuer') === rule.role;
  }
  return surface === (rule.surface || 'issuer') && current.pathname === '/desk/' + rule.section &&
    (!rule.fresh || !['id', 'draft', 'op', 'template'].some((key) => current.searchParams.has(key)));
}

export function stepDestination(current, mode, surface, origins, rule, marker, tradeMarket) {
  const sameStep = matchesStep(current, mode, surface, rule);
  let destination;
  if (sameStep) {
    destination = new URL(current);
  } else if (mode === 'demo') {
    destination = new URL(current);
    destination.pathname = '/demo';
    destination.hash = '';
    destination.searchParams.set('view', rule.view);
    destination.searchParams.set('role', rule.role);
    if ((current.searchParams.get('view') || 'overview') !== rule.view) {
      for (const key of ['receipt', 'tx', 'log']) destination.searchParams.delete(key);
    }
  } else {
    const role = rule.surface || 'issuer';
    destination = new URL('/desk/' + rule.section, role === surface ? current.origin : origins[role]);
    const selected = marketId(current.searchParams.get('id'));
    const id = role === surface ? selected : role === 'trader' ? marketId(tradeMarket) : null;
    if (!rule.fresh && id && ['activity', 'finance', 'commission', 'operations', 'history', 'trade', 'wallet'].includes(rule.section))
      destination.searchParams.set('id', id);
    if (role !== surface) destination.searchParams.set('from', surface);
    else if (['issuer', 'supplier', 'trader', 'wallet'].includes(current.searchParams.get('from')))
      destination.searchParams.set('from', current.searchParams.get('from'));
  }
  destination.searchParams.set(tourQuery, marker);
  return destination;
}

export function canFocusTarget(element) {
  return Boolean(element?.isConnected && element.getClientRects().length &&
    !element.closest('[aria-hidden="true"], [inert]') && !element.matches(':disabled, [aria-disabled="true"]'));
}
