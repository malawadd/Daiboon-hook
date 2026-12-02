import { amount, pretty, raw } from './client.js';

export const termsDefaults = {
  title: '',
  issuer: 'issuer',
  objective: '',
  direction: 'asset_to_quote',
  reference: '',
  trade_size: '1000',
  asset_inventory: '100000',
  quote_inventory: '100000',
  flow_budget: '20000',
  max_deploy_bps: 9000,
  service_budget: '3000',
  term_seconds: 86400,
  fee_rights: 'issuer',
  exit_right: 'issuer_recall',
  issuer_wallet: '',
  template_label: '',
};
const amounts = ['asset_inventory', 'quote_inventory', 'service_budget', 'trade_size', 'flow_budget'];

export function importTerms(terms) {
  return Object.fromEntries(
    Object.entries(terms).map(([key, value]) => [
      key,
      amounts.includes(key) ? amount(value, false) : (value ?? ''),
    ]),
  );
}

export function exportTerms(values) {
  const terms = {};
  for (const key of Object.keys(termsDefaults)) {
    if (key === 'template_label' || (key === 'issuer_wallet' && !values[key])) continue;
    const value = values[key];
    terms[key] = typeof value === 'string' ? value.trim() : value;
  }
  for (const key of amounts) terms[key] = raw(terms[key]);
  terms.term_seconds = Number(terms.term_seconds);
  terms.max_deploy_bps = Number(terms.max_deploy_bps);
  if (values.lp_fee_terms) terms.lp_fee_terms = { ...values.lp_fee_terms };
  return terms;
}

export function defaultSupplierFee(record, operating) {
  const opening = record?.request?.lp_fee_terms?.opening ?? 3000;
  if (!operating || record?.status !== 'active' || !record.provider_wallet) return opening;
  const { pool, vault } = record.market ?? {};
  if (vault?.operator?.toLowerCase() !== record.provider_wallet.toLowerCase()) return opening;
  const live = pool?.lpFee;
  if (live != null && (vault.positionCount > 0 || Number(vault.planNonce) > 0 || live !== opening)) return live;
  const selected = record.own_offers?.find(offer => offer.id === record.selection?.offer_id);
  return selected?.parameters?.fee ?? live ?? opening;
}

export const actionNames = {
  review: 'Save curator review',
  assess: 'Save renewal qualification',
  select: 'Select this offer',
  propose: 'Submit revised offer',
  import_offer: 'Submit custom offer',
  provision: 'Fund and propose service',
  accept: 'Accept provider terms',
  launch: 'Open the market',
  operate: 'Manage liquidity',
  provider_approval: 'Apply registry decision',
  compare: 'Compare operating strategies',
  quote: 'Request customer quote',
  trade: 'Settle customer trade',
  outage: 'Record an outage',
  replace: 'Activate the standby provider',
  renew: 'Renew operating service',
  end: 'End operating service',
  claim: 'Claim earned pay',
  close: 'Recover issuer capital',
  refresh: 'Read current chain state',
};

export const guidance = {
  requested: 'Review the offered terms and select a qualified provider.',
  selected: 'Review the selected terms before funding the market.',
  awaiting_acceptance: 'Each appointed provider must accept its funded agreement.',
  ready: 'Open the market to start the service term.',
  active: 'Manage liquidity, maintain provider coverage, and reconcile customer trades.',
  ended: 'Review earned provider claims and recover issuer capital.',
  recovered: 'Capital is recovered. Review remaining provider claims.',
  closed: 'The final service and capital records are available in Finance.',
  self_managed: 'The issuer selected its existing operating process.',
};

export function commissionProgress(record, owner) {
  const stages = [
    { label: 'Request' }, { label: 'Offer review' }, { label: 'Issuer funding' },
    { label: 'Provider acceptance' }, { label: 'Trade and operate' }, { label: 'Recovery and payout' },
  ];
  const selectedOffer = record.offers.find((offer) => offer.id === record.selection?.offer_id);
  const activeAddress = record.market?.vault?.operator?.toLowerCase();
  const activeOperator = activeAddress && activeAddress === record.market?.roles?.fallback?.toLowerCase()
    ? 'Standby provider'
    : selectedOffer?.name || 'Active operator';
  const signed = Boolean(record.request.issuer_wallet);
  const pending = (record.pending_roles || []).map(roleLabel).join(', ');
  const reviewedOffer = record.offers.some((offer) => offer.eligible && offer.review?.decision === 'approve');
  const entitled = record.service.agreements?.some((agreement) => BigInt(agreement.claimable ?? 0) > 0n);
  const stage = {
    requested: [1, reviewedOffer ? owner : owner + ' and curator', reviewedOffer ? 'Select a qualified offer.' : 'The issuer can invite a supplier. The curator reviews each offer against the issuer’s terms.'],
    selected: [2, owner, signed ? 'Approve funding with the registered issuer wallet.' : 'Fund the issuer vault and provider service escrow.'],
    awaiting_acceptance: [3, pending || 'Appointed providers', 'Each pending provider must accept before the issuer opens the market.'],
    ready: [3, owner, 'Open the market to start the accepted service term.'],
    active: [4, record.outage ? owner : activeOperator,
      record.outage ? 'Review the accepted standby and the outgoing provider’s vested claim.' : 'Run the commissioned policy and maintain provider coverage.'],
    ended: [5, owner, 'Recover issuer inventory and reconcile outstanding provider pay.'],
    recovered: [5, entitled ? 'Provider payees' : owner, entitled ? 'Claim earned service pay.' : 'Review the capital and service statement.'],
    closed: [6, owner, 'Inspect the final finance statement and supporting receipts.'],
    self_managed: [1, owner, 'The issuer selected its existing operating process.'],
  }[record.status] || [0, owner, 'Review the commissioning record.'];
  if (record.pending_token)
    return { stages, current: stage[0], owner, next: 'Reconcile the original command before issuing another instruction.' };
  return { stages, current: stage[0], owner: stage[1], next: stage[2] };
}

export function roleLabel(role) {
  if (role?.startsWith('external_')) return 'Supplier wallet';
  return (
    {
      issuer: 'Issuer 1',
      issuer2: 'Issuer 2',
      operator: 'Operator account 1',
      operator3: 'Operator account 3',
      fallback: 'Standby provider',
      curator: 'Curator',
      trader: 'Customer',
    }[role] || pretty(role)
  );
}

export function renewalOffers(record) {
  return record.offers
    .filter((offer) => {
      if (!offer.eligible || offer.id === 'self') return false;
      const verdict = record.qualifications?.[offer.id];
      if (verdict?.offer_sha256 === offer.sha256) return verdict.decision === 'approve';
      return offer.id === record.selection?.offer_id || offer.review?.decision === 'approve';
    })
    .sort(
      (a, b) => Number(b.id === record.selection?.offer_id) - Number(a.id === record.selection?.offer_id),
    );
}

export function termPairs(terms, serviceTerm = terms) {
  return [
    ['Asset inventory', `${amount(terms.asset_inventory)} tokens`],
    ['Quote inventory', `${amount(terms.quote_inventory)} dUSD`],
    ['Service budget', `${amount(serviceTerm.service_budget)} dUSD`],
    ['Service duration', `${serviceTerm.term_seconds} seconds`],
    [
      'Customer order',
      `${amount(terms.trade_size)} ${terms.direction === 'asset_to_quote' ? 'asset in' : 'dUSD in'}`,
    ],
    ['Quote outflow limit', `${amount(terms.flow_budget)} dUSD`],
    ['Deployment ceiling', `${terms.max_deploy_bps / 100}%`],
    ['Price reference', terms.reference],
    ['LP fee rights', terms.fee_rights === 'issuer' ? 'Issuer retains fees' : 'No entitlement requested'],
    ...(terms.lp_fee_terms ? [['Opening LP fee', `${terms.lp_fee_terms.opening} ppm · permitted ${terms.lp_fee_terms.minimum}–${terms.lp_fee_terms.maximum} ppm`]] : []),
    [
      'Exit right',
      terms.exit_right === 'issuer_recall' ? 'Issuer can recall capital' : 'Locked through the term',
    ],
    ['Signing authority', terms.issuer_wallet || 'Local test account'],
  ];
}
