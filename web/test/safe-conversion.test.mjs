import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { chromium, expect } from '@playwright/test';
import { handler } from '../build/handler.js';

async function openPage(t) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const desktopKey = Symbol.for('daiboon.desktop');
  globalThis[desktopKey] = { ports: { issuer: port }, origins: { issuer: origin } };
  t.after(() => {
    delete globalThis[desktopKey];
    server.closeAllConnections();
    server.close();
  });

  const systemChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    (existsSync(systemChrome) ? systemChrome : undefined);
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => t.diagnostic(error.message));
  await page.route('**/api/workspace/live', (route) => route.fulfill({ status: 204 }));
  return { page, origin };
}

const address = (digit) => '0x' + digit.repeat(40);

test('Safe builder discards delayed plans when their inputs change', { timeout: 30000 }, async (t) => {
  const { page, origin } = await openPage(t);
  const sponsor = address('1');
  const customer = address('2');
  const currency0 = address('3');
  const currency1 = address('4');
  const roles = { sponsor, customer };
  const txHash = '0x' + 'a'.repeat(64);
  let nextPlan;
  const executed = [];
  await page.route('**/api/lab/safe/**', async (route) => {
    const endpoint = new URL(route.request().url()).pathname.split('/').at(-1);
    if (endpoint === 'status') return route.fulfill({ json: { safe_sponsor: sponsor, roles } });
    if (endpoint === 'chain')
      return route.fulfill({ json: {
        payload: { deployment: { ...roles, currency0, currency1 }, block: { timestamp: 1700000000 } },
      } });
    if (endpoint === 'actions') {
      const { entered, release, id, label } = nextPlan;
      const input = route.request().postDataJSON();
      entered.resolve(input);
      await release.promise;
      return route.fulfill({ json: { id, payload: {
        plan: { sender: input.sender }, block: { number: 42 },
        preflight: { blockers: [], transactions: [{ label, tx: { to: currency1 } }] },
      } } });
    }
    if (endpoint === 'execute-local') {
      executed.push(route.request().postDataJSON().plan_id);
      return route.fulfill({ json: { id: 'executed', payload: { receipts: [
        { step: 'Fund sponsor inventory', receipt: { blockNumber: '0x2b', transactionHash: txHash } },
      ] } } });
    }
    return route.abort();
  });

  function delayPlan(id, label) {
    nextPlan = { id, label, entered: Promise.withResolvers(), release: Promise.withResolvers() };
    return nextPlan;
  }

  await page.goto(origin + '/desk/conversion?tab=actions');
  const action = page.getByRole('combobox').filter({
    has: page.getByRole('option', { name: 'Withdraw sponsor inventory' }),
  });
  const prepare = page.getByRole('button', { name: 'Check and prepare' });
  const approval = page.getByRole('button', { name: 'Approve with two local signers and execute' });
  await action.selectOption('withdraw_all');
  const withdrawal = delayPlan('stale-withdrawal', 'Withdraw sponsor inventory');
  await prepare.click();
  assert.equal((await withdrawal.entered.promise).action, 'withdraw_all');
  await action.selectOption('fund');
  withdrawal.release.resolve();
  await expect(prepare).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'Prepared action' })).toHaveCount(0);
  await expect(approval).toHaveCount(0);

  const cash = page.getByLabel('Cash to fund');
  const oldFunding = delayPlan('stale-funding', 'Fund previous amount');
  await cash.fill('10');
  await prepare.click();
  assert.equal((await oldFunding.entered.promise).amount1, '10000000');
  await cash.fill('20');
  oldFunding.release.resolve();
  await expect(prepare).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'Prepared action' })).toHaveCount(0);
  await expect(approval).toHaveCount(0);

  const fresh = delayPlan('current-funding', 'Fund current amount');
  await prepare.click();
  assert.equal((await fresh.entered.promise).amount1, '20000000');
  fresh.release.resolve();
  await expect(approval).toBeEnabled();
  await approval.click();
  await expect(page.getByRole('heading', { name: 'Mined transactions' })).toBeVisible();
  assert.deepEqual(executed, ['current-funding']);
});

test('Customer conversion discards delayed comparisons and plans when terms change', { timeout: 30000 }, async (t) => {
  const { page, origin } = await openPage(t);
  const customer = address('2');
  const sponsor = address('1');
  const offers = {
    'status': { safe_sponsor: sponsor, roles: { customer }, journey_demo: { offer_id: 'offer' } },
    'mandates': [{ id: 'mandate', draft: { profile: 'A' } }],
    'market-card': { id: 'offer', payload: {
      mandate: { id: 'mandate', title: 'Rehearsal', revision: 1 },
      service: { direction: 'share_to_cash', amount_in: '1000000', minimum_out: '900000' },
      block: { number: 42 },
    } },
    'journey-records': { market_cards: [], outcomes: [] },
  };
  let delayed;
  await page.route('**/api/lab/safe/**', async (route) => {
    const endpoint = new URL(route.request().url()).pathname.split('/').at(-1);
    if (Object.hasOwn(offers, endpoint)) return route.fulfill({ json: offers[endpoint] });
    if (endpoint === 'customer-order' || endpoint === 'customer-plan') {
      const { request, response, json } = delayed;
      request.resolve(route.request().postDataJSON());
      await response.promise;
      return route.fulfill({ json });
    }
    return route.abort();
  });
  function waitForRequest(json) {
    delayed = { request: Promise.withResolvers(), response: Promise.withResolvers(), json };
    return delayed;
  }
  const orderRecord = (id) => ({ id, payload: {
    block: { number: 42 }, expires_at: 1700000000,
    venues: { hook: { amount_out: '990000', onchain_expiry: true, eligible: true } },
  } });
  const planRecord = { id: 'hook-plan', payload: {
    plan: { sender: customer }, block: { number: 42 },
    preflight: { blockers: [], transactions: [{ label: 'Swap shares', tx: { to: address('3') } }] },
  } };

  await page.goto(origin + '/desk/conversion?tab=customer');
  const floor = page.getByLabel('Minimum output (whole tokens)');
  const compare = page.getByRole('button', { name: 'Compare routes' });
  const prepare = page.getByRole('button', { name: 'Prepare managed hook' });
  const settle = page.getByRole('button', { name: 'Settle on private chain' });
  const staleOrder = waitForRequest(orderRecord('stale-order'));
  await compare.click();
  assert.equal((await staleOrder.request.promise).minimum_out, '900000');
  await floor.fill('0.95');
  staleOrder.response.resolve();
  await expect(compare).toBeEnabled();
  await expect(prepare).toHaveCount(0);

  const currentOrder = waitForRequest(orderRecord('current-order'));
  await compare.click();
  assert.equal((await currentOrder.request.promise).minimum_out, '950000');
  currentOrder.response.resolve();
  await expect(prepare).toBeEnabled();

  const stalePlan = waitForRequest(planRecord);
  await prepare.click();
  assert.equal((await stalePlan.request.promise).order_id, 'current-order');
  await page.getByLabel('Require onchain expiry').uncheck();
  stalePlan.response.resolve();
  await expect(compare).toBeEnabled();
  await expect(prepare).toHaveCount(0);
  await expect(settle).toHaveCount(0);

  const updatedOrder = waitForRequest(orderRecord('updated-order'));
  await compare.click();
  assert.equal((await updatedOrder.request.promise).require_onchain_expiry, false);
  updatedOrder.response.resolve();
  await expect(prepare).toBeEnabled();

  const currentPlan = waitForRequest(planRecord);
  await prepare.click();
  assert.equal((await currentPlan.request.promise).order_id, 'updated-order');
  currentPlan.response.resolve();
  await expect(settle).toBeEnabled();
  await page.getByLabel('Customer wallet').fill(address('4'));
  await expect(settle).toHaveCount(0);
});

test('Safe settlement comparison attributes recovery to the complete archived workload', { timeout: 30000 }, async (t) => {
  const { page, origin } = await openPage(t);
  const archive = {
    source: 'Archived synthetic Anvil settlement • full-001',
    arms: { H: 'Managed hook' },
    cases: [1, 64].map((attempted) => ({
      series: attempted === 1 ? 'isolated/1pct/sell' : 'sequence/sell_only',
      outcomes: Array(attempted).fill(true),
      arms: { H: { attempted, delivered: attempted, refused: 0 } },
    })),
  };
  const hash = '0x' + 'b'.repeat(64);
  await page.route('**/api/lab/safe/**', async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    const endpoint = pathname.split('/').at(-1);
    if (endpoint === 'status') return route.fulfill({ json: {} });
    if (endpoint === 'archive') return route.fulfill({ json: archive });
    if (endpoint === 'group') return route.fulfill({ json: {
      case: searchParams.get('case'), index: Number(searchParams.get('index')),
      arms: { H: {
        direction: 'sell_shares', amountIn: '1000000', minimumOut: '900000', success: true,
        actualOutput: '990000', gas_used: 100, after: { ledger: { owner0: '1000000', owner1: '5000000' } },
      } },
      exits: { H: { reconciled: true, received: ['3000000', '4000000'], hash } },
    } });
    return route.abort();
  });
  await page.goto(origin + '/desk/conversion?tab=archive');
  await page.getByLabel('Workload').selectOption('sequence/sell_only');
  const comparison = page.getByRole('region', { name: 'Managed hook', exact: true });
  const withdrawal = page.getByRole('region', { name: 'Final withdrawal', exact: true });
  await expect(page.getByRole('heading', { name: 'Request 1', exact: true })).toBeVisible();
  await expect(comparison.getByRole('button', { name: /Owner recovery/ })).toHaveCount(0);
  await expect(page.getByText('The recorded withdrawal follows all 64 requests for Managed hook.')).toBeVisible();
  await expect(withdrawal.getByText(hash)).toBeVisible();
  await page.getByRole('combobox').filter({ has: page.getByRole('option', { name: '64 · Filled' }) }).selectOption('63');
  await expect(page.getByRole('heading', { name: 'Request 64', exact: true })).toBeVisible();
  await expect(withdrawal.getByText(hash)).toBeVisible();
});
