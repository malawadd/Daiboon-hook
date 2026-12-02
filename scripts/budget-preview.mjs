import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { foundryBinary } from '../contracts/scripts/foundry-path.mjs';

const run = promisify(execFile);
const contracts = fileURLToPath(new URL('../contracts/', import.meta.url));
const active = new Map();
const completed = new Map();
function invalid(message) { throw Object.assign(new Error(message), { status: 400 }); }
function units(value, zero = false) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,23})$/.test(value) || (!zero && value === '0'))
    invalid('Enter token amounts in base units, with at most 24 digits.');
  return value;
}
function terms(body) {
  const bps = body?.deploy_bps, orders = body?.orders, caps = body?.caps;
  const fee = body?.fee_ppm === undefined ? 3000 : body.fee_ppm;
  if (!Number.isInteger(fee) || fee < 0 || fee > 100000) invalid('LP fee must be between 0 and 100,000 ppm.');
  if (!Number.isInteger(bps) || bps < 1 || bps > 10000) invalid('Deployment must be 1 to 10,000 basis points.');
  if (!Array.isArray(caps) || caps.length < 2 || caps.length > 4 || new Set(caps).size !== caps.length)
    invalid('Compare two to four different spending limits.');
  if (!Array.isArray(orders) || orders.length < 1 || orders.length > 32) invalid('Enter 1 to 32 holder orders.');
  return { asset: units(body.asset), quote: units(body.quote), deploy_bps: bps, fee_ppm:fee, caps: caps.map(cap => units(cap, true)),
    orders: orders.map(order => {
      if (!['buy', 'sell'].includes(order?.side)) invalid('Each order must buy or sell the asset.');
      return { side: order.side, amount: units(order.amount), minimum: units(order.minimum, true) };
    }) };
}

async function replay(input) {
  const prefix = 'DAIBOON_PREVIEW_';
  const { stdout } = await run(foundryBinary('forge'), ['test', '--match-contract', '^BudgetPreviewTest$',
    '--match-test', '^testBudgetPreview', '--color', 'never', '-vv'], {
    cwd: contracts, timeout: 120000, windowsHide: true, maxBuffer: 1024 * 1024,
    env: { ...process.env, [prefix+'CUSTOM']: 'true', [prefix+'ASSET']: input.asset, [prefix+'QUOTE']: input.quote,
      [prefix+'BPS']: String(input.deploy_bps), [prefix+'FEE']:String(input.fee_ppm), [prefix+'CAPS']: input.caps.join(','),
      [prefix+'ORDERS']: input.orders.map(o => o.amount).join(','), [prefix+'FLOORS']: input.orders.map(o => o.minimum).join(','),
      [prefix+'BUYS']: input.orders.map(o => o.side === 'buy' ? '1' : '0').join(',') },
  });
  const arms = [];
  for (const [, field, value] of stdout.matchAll(/^\s*(CAP|FILL|REFUSED|ASSET|QUOTE|ALLOWANCE): (\w+)\s*$/gm)) {
    if (field === 'CAP') { arms.push({ cap: value, orders: [] }); continue; }
    const arm = arms.at(-1);
    if (field === 'FILL') arm.orders.push({ result: 'filled', proceeds: value });
    else if (field === 'REFUSED') arm.orders.push({ result: value });
    else arm[field.toLowerCase()] = value;
  }
  if (arms.length !== input.caps.length || arms.some((arm, i) => arm.cap !== input.caps[i] ||
    !arm.asset || !arm.quote || !arm.allowance || arm.orders.length !== input.orders.length))
    throw new Error('Incomplete budget simulation');
  return { source: 'isolated_v4_simulation', initial_price: '1', fee_ppm: input.fee_ppm, range_ticks: [-6000, 6000], input, arms };
}

export async function budgetPreview(body) {
  const input = terms(body), key = JSON.stringify(input);
  if (completed.has(key)) return completed.get(key);
  if (active.has(key)) return active.get(key);
  if (active.size >= 2) throw Object.assign(new Error('Two budget comparisons are running. Try again shortly.'), { status: 429 });
  const task = replay(input).then(result => {
    if (completed.size >= 32) completed.delete(completed.keys().next().value);
    completed.set(key, result);
    return result;
  }).finally(() => active.delete(key));
  active.set(key, task);
  return task;
}
