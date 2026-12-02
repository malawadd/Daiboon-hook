import { ConvexError, v, type Value } from 'convex/values';

export const roleValidator = v.union(
  v.literal('owner'), v.literal('issuer'), v.literal('curator'), v.literal('operator'),
  v.literal('operations'), v.literal('analyst'), v.literal('trader'), v.literal('viewer'),
);
export const commandState = v.union(
  v.literal('queued'), v.literal('running'), v.literal('retrying'),
  v.literal('succeeded'), v.literal('failed'), v.literal('needs_review'),
);
export const receiptStatus = v.union(v.literal('canonical'), v.literal('mismatch'), v.literal('unverified'));

type DeskRole = typeof roleValidator.type;

export const serviceOperations = {
  'issuer-accounts': ['issuer'],
  'issuer-template-save': ['issuer'],
  'issuer-template-revise': ['issuer'],
  'issuer-template-duplicate': ['issuer'],
  'issuer-template-instantiate': ['issuer'],
  'operations-case': ['operations'],
  'operations-review': ['curator'],
  'operations-outage': ['operations'],
  'operations-refresh': ['operations'],
  evaluations: ['analyst'],
  'buyer-trials': ['analyst'],
  'buyer-trial-observation': ['analyst'],
  'trader-order': ['trader'],
} as const satisfies Record<string, readonly DeskRole[]>;

export const marketBodyOperations = ['operations-review', 'operations-outage', 'operations-refresh', 'evaluations'] as const;

export function isMarketId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}

export function commandMarket(operation: string, parameters: Fields, marketId?: string) {
  if (marketBodyOperations.some((item) => item === operation) && isMarketId(parameters.id)) return parameters.id;
  if (operation === 'operations-case' && parameters.action === 'create' && isMarketId(parameters.commission_id)) return parameters.commission_id;
  return marketId;
}

const commissionActions = {
  propose: 'operator', import_offer: 'operator', accept: 'operator', operate: 'operator', claim: 'operator',
  review: 'curator', assess: 'curator', provider_approval: 'curator',
  select: 'issuer', provision: 'issuer', launch: 'issuer', replace: 'issuer', renew: 'issuer',
  end: 'issuer', close: 'issuer', refresh: 'issuer', outage: 'issuer', compare: 'issuer',
  quote: 'trader', trade: 'trader',
} as const satisfies Record<string, DeskRole>;

export function fail(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

export function tokenCheck(token: string) {
  if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(token)) fail('INVALID', 'Supply a stable request token of 1–128 characters.');
}

export function authorizeKey(key: string, required: 'DAIBOON_DESK_KEY' | 'DAIBOON_WORKER_KEY' | 'DAIBOON_JOURNAL_KEY') {
  const expected = process.env[required] ?? '';
  if (expected.length < 32 || key.length !== expected.length) fail('FORBIDDEN', 'Invalid local service credentials.');
  let difference = 0;
  for (let index = 0; index < key.length; index += 1) {
    difference |= key.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  if (difference) fail('FORBIDDEN', 'Invalid local service credentials.');
}

export type Fields = Record<string, Value>;

export function fields(value: unknown, max = 64_000): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value) || JSON.stringify(value).length > max) {
    fail('INVALID', 'Send a bounded JSON object.');
  }
  return value as Fields;
}

export function fingerprint(value: Value): string {
  if (Array.isArray(value)) return `[${value.map(fingerprint).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Fields;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${fingerprint(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function operationAccess(role: DeskRole, operation: string, parameters: Fields) {
  let allowed: readonly DeskRole[] = [];
  if (operation === 'commissions') allowed = ['issuer'];
  else if (operation === 'commission-action' && typeof parameters.action === 'string' &&
      Object.hasOwn(commissionActions, parameters.action)) {
    allowed = [commissionActions[parameters.action as keyof typeof commissionActions]];
  } else if (Object.hasOwn(serviceOperations, operation)) {
    allowed = serviceOperations[operation as keyof typeof serviceOperations];
  }
  if (!allowed.length) fail('INVALID', 'This operation is unavailable in the durable queue.');
  if (role !== 'owner' && !allowed.includes(role)) fail('FORBIDDEN', 'Your workspace role cannot perform this operation.');
  if (parameters.token !== undefined) fail('INVALID', 'Supply the request token as a command field.');
  if (operation === 'commission-action' && typeof parameters.role !== 'string') fail('INVALID', 'Choose an authorized commission role.');
}

export function completeTerms(value: Fields) {
  const required = ['title', 'issuer', 'objective', 'asset_inventory', 'quote_inventory', 'service_budget',
    'trade_size', 'term_seconds', 'direction', 'max_deploy_bps', 'fee_rights', 'exit_right', 'reference'];
  const optional = ['flow_budget', 'issuer_wallet', 'lp_fee_terms'];
  if (required.some((key) => !Object.hasOwn(value, key)) ||
      Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))) {
    fail('INVALID', 'Complete the commissioning terms before submitting the draft.');
  }
  if ('lp_fee_terms' in value) {
    const fees = value.lp_fee_terms;
    if (!fees || typeof fees !== 'object' || Array.isArray(fees)) fail('INVALID', 'Supply integer LP fee terms in ppm.');
    const {minimum, opening, maximum} = fees as Record<string, unknown>;
    if (Object.keys(fees as object).length !== 3 || typeof minimum !== 'number' || typeof opening !== 'number' || typeof maximum !== 'number' ||
        ![minimum,opening,maximum].every(Number.isInteger) || minimum < 0 || minimum > opening || opening > maximum || maximum > 100000) {
      fail('INVALID', 'The opening LP fee must be within the issuer bounds.');
    }
  }
  return value;
}
