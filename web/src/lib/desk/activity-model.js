import { amount, pretty, short } from './client.js';

export const filters = [
  ['role', 'Actor'],
  ['action', 'Action'],
  ['kind', 'Record type'],
  ['status', 'Status'],
];

export const lanes = [
  ['desk', 'Desk'],
  ['authority', 'Authority'],
  ['money', 'Money'],
];

const actions = {
  outage: 'Outage reported',
  replace: 'Operator handover',
  trade: 'Customer swap settled',
  claim: 'Provider payment',
  launch: 'Market launched',
  accept: 'Terms accepted',
  end: 'Service ended',
  renew: 'Service renewed',
  close: 'Issuer recovery',
  operate: 'Operator update',
  quote: 'Quote observed',
  case_assign: 'Case assigned',
  case_create: 'Case opened',
};

const records = {
  canonical: ['Verified', 'The receipt and its logs match the private chain.'],
  stored: ['Retained receipt', 'The commission journal retained this receipt.'],
  unavailable: ['Verification unavailable', 'The private chain could not be reached. The commission journal retained this receipt.'],
  mismatch: ['Receipt mismatch', 'The retained receipt differs from the private chain. Treat its details as disputed.'],
  journal: ['Desk journal', 'Recorded in the market’s activity journal.'],
};

const sources = {
  casebook: 'Recorded in the operations casebook.',
  commission_attempts: 'Recorded in the private runtime command journal.',
  customer_quotes: 'Recorded in the customer quote journal.',
  customer_orders: 'Recorded in the customer order journal.',
  quote_refusals: 'Recorded in the quote refusal journal.',
  wallet_intents: 'Recorded in the customer wallet journal.',
  evaluation_reports: 'Recorded in the policy evaluation journal.',
};

export function actor(role) {
  if (role?.startsWith('external_')) return 'External provider';
  if (role?.startsWith('customer_')) return 'Customer';
  return ({
    issuer: 'Issuer',
    issuer2: 'Issuer B',
    operator: 'Range operator',
    operator3: 'Inventory operator',
    fallback: 'Standby operator',
    trader: 'Customer',
    trader2: 'Customer',
  })[role] || pretty(role);
}

export function payment(entry) {
  return entry.details.movements?.find((movement) => movement.kind === 'provider_payment');
}

export function eventName(entry) {
  if (payment(entry)) return 'Provider payment';
  if (entry.action === 'provider_submit') {
    const steps = { operate: 'Supplier liquidity operation', accept_agreement: 'Supplier accepted service agreement',
      accept_mandate: 'Supplier accepted operating mandate', claim: 'Supplier service claim' };
    if (steps[entry.details.step]) return steps[entry.details.step];
  }
  if (entry.details.movements?.some((movement) => movement.kind === 'service_refund')) return 'Service escrow refunded';
  const withdrawals = entry.details.movements?.filter((movement) => movement.kind === 'capital_recovery') || [];
  if (withdrawals.length > 1) return 'Issuer inventory withdrawn';
  if (withdrawals.length) return withdrawals[0].unit === 'quote' ? 'Quote inventory withdrawn' : 'Asset inventory withdrawn';
  if (entry.action === 'launch' && !entry.tx_hash) return 'Market readiness confirmed';
  if (entry.action === 'trade' && entry.status === 'reverted') return 'Customer swap reverted';
  return actions[entry.action] || pretty(entry.action);
}

export function quantity(value, unit, market) {
  return [amount(value), market?.symbols?.[unit] || pretty(unit)].join(' ');
}

export function eventSummary(entry, market) {
  const paid = payment(entry);
  const swap = entry.details.settlement;
  if (paid) return quantity(paid.amount_raw, paid.unit, market) + ' to ' + (paid.to ? short(paid.to) : 'the service payee');
  if (swap) return quantity(swap.input_debited_raw, swap.input_unit, market)
    + ' → ' + quantity(swap.output_credited_raw, swap.output_unit, market);
  const recovered = entry.details.movements?.filter((movement) =>
    movement.kind === 'service_refund' || movement.kind === 'capital_recovery');
  if (recovered?.length) return recovered.map((movement) => quantity(movement.amount_raw, movement.unit, market)).join(' · ');
  if (entry.action === 'outage') return entry.summary;
  if (entry.action === 'replace' && entry.details.currentOperator)
    return 'Standby appointment · epoch ' + entry.details.newEpoch;
  return entry.summary === entry.action.replaceAll('_', ' ') ? actor(entry.role) : entry.summary;
}

export function groupEvents(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const day = entry.at ? new Date(entry.at).toDateString() : 'Undated';
    const revision = entry.revision;
    const key = revision != null ? 'r' + revision : day;
    if (!groups.has(key)) groups.set(key, { key, day, revision, entries: [] });
    groups.get(key).entries.push(entry);
  }
  return [...groups.values()];
}

export function time(value) {
  if (!value) return '';
  return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function dayLabel(day) {
  if (day === 'Undated') return 'Undated records';
  return new Date(day).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}

export function verification(state, source) {
  const record = records[state] || records.journal;
  return state === 'journal' && sources[source] ? [record[0], sources[source]] : record;
}

export function fee(pips) {
  return (pips / 10_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) + '%';
}

export function address(role, wallet) {
  return [role, wallet ? short(wallet) : null].filter(Boolean).join(' · ');
}
