export const directions = [
  ['share_to_cash', 'Sell shares for cash'],
  ['cash_to_share', 'Buy shares with cash'],
];

export const venues = { hook: 'Managed hook', facility: 'Protected facility' };

export const costTerms = {
  fee_collected_cash: 'Collected fees valued in cash',
  operator_contract_share_bps: 'Operator entitlement to fees (bps)',
  fixed_service_fee_cash: 'Fixed operator fee for the period',
  operating_cost_cash: 'Operator service costs for the period',
  capital_deployed_cash: 'Sponsor capital valued in cash',
  annual_capital_cost_bps: 'Annual sponsor capital cost (bps)',
  period_days: 'Period length (days)',
  replenishment_cost_cash: 'Operator-paid replenishment costs',
  operator_paid_gas: 'Gas units paid by operator',
  gas_price_gwei: 'Gas price (gwei)',
  native_price_cash: 'Cash per native gas token',
};

export function conversionUrl(tab, params = {}) {
  return `/desk/conversion?${new URLSearchParams({ tab, ...params })}`;
}

async function request(endpoint, body, query, role) {
  const params = new URLSearchParams(query);
  const response = await fetch(`/api/lab/${role}/${endpoint}${params.size ? `?${params}` : ''}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body,
    cache: 'no-store',
  });
  const text = await response.text();
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw new Error(`The conversion runtime returned HTTP ${response.status}.`);
  }
  if (!response.ok)
    throw new Error(result.error?.message || result.error || `Request failed (${response.status}).`);
  return { result, text };
}

export async function safeApi(endpoint, body, query, role = 'safe') {
  return (await request(endpoint, body === undefined ? undefined : JSON.stringify(body), query, role)).result;
}

export function safePost(endpoint, body) {
  return safeApi(endpoint, body);
}

export function safeRead(endpoint, query) {
  return safeApi(endpoint, undefined, query);
}

export function safeStatement(endpoint, body, query) {
  return request(endpoint, body, query, 'safe');
}

export function runState(state, operation) {
  if (state.busy) return;
  state.busy = true;
  state.error = '';
  return (async () => {
    try {
      return await operation();
    } catch (error) {
      state.error = error.message;
    } finally {
      state.busy = false;
    }
  })();
}

export function walletList(value) {
  const wallets = value
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((address) => address.toLowerCase());
  if (wallets.some((address) => !/^0x[\da-f]{40}$/.test(address)))
    throw new Error('Enter complete wallet addresses.');
  return [...new Set(wallets)];
}
