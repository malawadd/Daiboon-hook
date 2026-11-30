import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';

const issuer = new URL(process.env.DAIBOON_HISTORY_ISSUER_URL || 'http://127.0.0.1:5383');
const supplierUrl = process.env.DAIBOON_HISTORY_SUPPLIER_URL;
assert.ok(['localhost', '127.0.0.1'].includes(issuer.hostname), 'Use a seeded local study workspace.');
const output = resolve(process.env.DAIBOON_HISTORY_SCREENSHOTS || '.daiboon/history-browser');
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined);

async function capture(page, name, anchor) {
  const path = join(output, name);
  await page.bringToFront();
  await anchor.scrollIntoViewIfNeeded();
  await expect(anchor).toBeInViewport();
  await page.evaluate(() => document.fonts.ready);
  if (name.includes('zoom200')) {
    const session = await page.context().newCDPSession(page);
    try {
      const { data } = await session.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      await writeFile(path, Buffer.from(data, 'base64'));
    } finally {
      await session.detach();
    }
  } else {
    await page.screenshot({ path, animations: 'disabled' });
  }
  assert.ok((await stat(path)).size > 8_000, `The capture seems blank: ${name}`);
}

async function exercise(page, label) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(issuer.href);
  const launch = page.getByRole('link', { name: 'Explore market history' });
  await expect(launch).toBeVisible();
  await launch.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Market timeline' })).toBeVisible();
  const scope = page.getByLabel('Market scope');
  await expect(scope).toBeVisible();
  const names = await scope.locator('option').allTextContents();
  const continuity = names.find((name) => name.includes('Aster Research Note')) || names.find((name) => name.includes('Provider continuity'));
  assert.ok(continuity, 'Commission at least one of the known authority handover examples.');
  await scope.selectOption({ label: continuity });
  const press = async (control) => {
    await control.focus();
    await page.keyboard.press('Enter');
  };
  const preview = page.getByRole('region', { name: 'Balance trends' });
  await expect(preview).toBeVisible();
  await expect(preview.getByText(/Shown scale/).first()).toBeVisible();
  await press(preview.getByRole('button', { name: 'Open saved balances' }));
  await expect(page.getByRole('heading', { name: 'Saved balances' })).toBeFocused();
  await press(page.getByRole('button', { name: 'Hide saved balances' }));
  const byRelationship = page.getByRole('button', { name: 'By relationship', exact: true });
  const byTime = page.getByRole('button', { name: 'By time', exact: true });
  const choose = page.getByText('Choose a relationship to see its activity.');
  const related = page.getByRole('heading', { name: 'Relationship activity' });
  await press(byRelationship);
  await expect(choose).toBeVisible();
  await expect(related).toHaveCount(0);
  const directory = page.getByRole('group', { name: 'Related parties' });
  await expect(directory.getByRole('button', { pressed: true })).toHaveCount(0);
  const party = directory.getByRole('button').first();
  await press(party);
  await expect(related).toBeVisible();
  const entity = new URL(page.url()).searchParams.get('entity');
  assert.ok(entity);
  await press(byTime);
  await expect(page.getByRole('heading', { name: 'Market timeline' })).toBeVisible();
  await press(byRelationship);
  await expect(related).toBeVisible();
  assert.equal(new URL(page.url()).searchParams.get('entity'), entity);
  await press(page.getByRole('button', { name: 'Clear relationship' }));
  await expect(choose).toBeVisible();
  await press(byTime);
  await expect(page.getByRole('button', { name: /Standby took over/ })).toHaveCount(0);
  const authority = page.getByRole('button', { name: 'Authority', exact: true });
  await authority.focus();
  await page.keyboard.press('Enter');
  const browse = page.getByRole('button', { name: `Browse records for ${continuity}`, exact: true });
  await browse.focus();
  await page.keyboard.press('Enter');
  const handover = page.getByRole('button', { name: /Standby took over/ }).first();
  await expect(handover).toBeVisible();
  await handover.focus();
  await page.keyboard.press('Enter');
  const record = page.getByRole('heading', { name: 'Standby took over' });
  await expect(record).toBeVisible();
  await expect(page.getByText(/Authority passed from 0x[a-f0-9]{40} to 0x[a-f0-9]{40}/i)).toBeVisible();
  const proof = page.getByRole('link', { name: 'OperatorAccepted', exact: true });
  const coordinates = new URL(await proof.getAttribute('href'), issuer);
  assert.match(coordinates.searchParams.get('tx'), /^0x[a-f0-9]{64}$/i);
  assert.equal(coordinates.searchParams.get('log'), '1');
  await capture(page, `history-time-${label}.png`, record);
  const selected = page.url();
  await proof.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Receipt log 1' })).toBeVisible();
  await expect(page.getByText('The receipt and its logs match the private chain.')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(selected);
  await expect(record).toBeVisible();
  const prior = page.getByRole('button', { name: /outgoing operator/i });
  await prior.focus();
  await page.keyboard.press('Enter');
  await expect(related).toBeVisible();
  assert.ok(new URL(page.url()).searchParams.has('entity'));
  await capture(page, `history-relationship-${label}.png`, related);
  assert.deepEqual(errors, []);
}

test('history proof opens and returns by keyboard at both desktop sizes', { timeout: 100_000 }, async () => {
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch({ executablePath });
  try {
    for (const [width, height] of [[1280, 800], [1440, 900]]) {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
      await exercise(page, `${width}x${height}`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('history is operable with Chromium browser zoom at 200%', { timeout: 90_000 }, async () => {
  await mkdir(output, { recursive: true });
  const profile = await mkdtemp(join(tmpdir(), 'daiboon-history-zoom-'));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath, headless: false, viewport: null, args: ['--window-size=1440,980'],
  });
  try {
    const settings = await context.newPage();
    await settings.goto('chrome://settings/appearance');
    await settings.locator('#zoomLevel').selectOption('2');
    const page = await context.newPage();
    await settings.close();
    await page.goto(issuer.href);
    assert.ok(await page.evaluate(() => window.devicePixelRatio >= 2 && window.innerWidth < 800));
    await exercise(page, 'zoom200');
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('invited supplier reaches only its market and exact signed payout log', {
  timeout: 100_000, skip: !supplierUrl,
}, async () => {
  const supplier = new URL(supplierUrl);
  assert.ok(['localhost', '127.0.0.1'].includes(supplier.hostname));
  const route = (origin, name, params = {}) => new URL(`/api/${name}?${new URLSearchParams(params)}`, origin);
  const json = async (url, options) => {
    const response = await fetch(url, options);
    assert.equal(response.status, 200, `Request failed at ${url.pathname}`);
    return response.json();
  };
  const portfolio = await json(route(issuer, 'commission-portfolio'));
  const market = portfolio.commissions.find(({ title, investigation }) => title.includes('Aster Research Note') && investigation?.payment);
  assert.ok(market, 'Populate the local Aster signed-supplier exercise.');
  const { handover, payment } = market.investigation;
  const finance = await json(route(issuer, 'finance-statement', { id: market.id, first: payment.revision, last: payment.revision }));
  const payout = finance.entries.find(({ kind, to }) => kind === 'provider_payment' && to.toLowerCase() === handover.previous.toLowerCase());
  assert.ok(payout, 'The signed provider payout must exist in the independent statement.');
  const post = (body) => ({ method: 'POST', headers: { Origin: issuer.origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const grant = await json(route(issuer, 'supplier-invitations'), post({ id: market.id, provider_wallet: payout.to,
    label: 'Local history browser test', valid_hours: 1 }));
  const auth = { headers: { Authorization: `Bearer ${grant.token}` } };
  const browser = await chromium.launch({ executablePath, headless: false });
  try {
    const overview = await json(route(supplier, 'market-history'), auth);
    assert.deepEqual(overview.markets.map(({ id }) => id), [market.id]);
    const trader = new URL(process.env.DAIBOON_HISTORY_TRADER_URL || `http://${supplier.hostname}:${Number(supplier.port) + 1}`);
    assert.ok(['localhost', '127.0.0.1'].includes(trader.hostname));
    const journal = await json(route(issuer, 'commission', { id: market.id }));
    const settlementRow = journal.history.findLast(({ action, revision }) => action === 'trade' && revision < payment.revision);
    const payoutRow = journal.history.find(({ revision }) => revision === payment.revision);
    const settlementFinance = await json(route(issuer, 'finance-statement', {
      id: market.id, first: settlementRow.revision, last: settlementRow.revision,
    }));
    const settlement = settlementFinance.customer_settlements.find(({ revision }) => revision === settlementRow.revision);
    assert.ok(settlement);
    const interval = { market: market.id, view: 'records', from: Date.parse(settlementRow.recorded_at) - 1,
      to: Date.parse(payoutRow.recorded_at) + 1 };
    const [issuerInterval, traderInterval, supplierInterval] = await Promise.all([
      json(route(issuer, 'market-history', interval)), json(route(trader, 'market-history', interval)),
      json(route(supplier, 'market-history', interval), auth),
    ]);
    const has = ({ events }, hash) => events.some(({ txHash }) => txHash === hash);
    assert.ok(has(issuerInterval, payout.tx_hash) && has(issuerInterval, settlement.tx_hash));
    assert.ok(has(traderInterval, settlement.tx_hash) && !has(traderInterval, payout.tx_hash));
    assert.ok(has(supplierInterval, payout.tx_hash) && !has(supplierInterval, settlement.tx_hash));
    const customerProof = await json(route(trader, 'market-history', { view: 'proof', market: market.id,
      event: `tx:${settlement.tx_hash}`, log: settlement.swap_log_index }));
    assert.equal(customerProof.transactionHash, settlement.tx_hash);
    assert.equal(customerProof.selectedLog.logIndex, settlement.swap_log_index);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const failures = [];
    page.on('pageerror', (error) => failures.push(error.message));
    page.on('response', (response) => {
      const { pathname } = new URL(response.url());
      if (pathname.startsWith('/api/') && response.status() >= 400) failures.push(`${pathname} returned ${response.status()}`);
    });
    await page.goto(supplier.href);
    await expect(page.getByRole('heading', { name: 'Supplier portal' })).toBeVisible();
    const invite = new URL(grant.url);
    assert.equal(invite.origin, supplier.origin);
    await page.goto('about:blank');
    await page.goto(invite.href).catch(() => { throw Error('Could not open the private local study invitation.'); });
    try {
      await expect(page.getByText(market.title, { exact: true }).first()).toBeVisible({ timeout: 12_000 });
    } catch (error) {
      if (failures.length) throw Error(`Supplier portal did not hydrate: ${failures.join(', ')}`);
      throw error;
    }
    const history = page.getByRole('link', { name: 'Service history', exact: true });
    await expect(history).toBeVisible();
    await history.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Market timeline' })).toBeVisible({ timeout: 30_000 });
    const browse = page.getByRole('button', { name: `Browse records for ${market.title}` });
    await browse.click();
    await page.getByRole('button', { name: /Provider payment/ }).first().click();
    const record = page.getByRole('heading', { name: 'Provider payment' });
    await expect(record).toBeVisible();
    const paymentProof = { view: 'proof', market: market.id, event: `tx:${payout.tx_hash}`, log: payout.claim_log_index };
    const evidence = await json(route(supplier, 'market-history', paymentProof), auth);
    assert.equal(evidence.transactionHash, payout.tx_hash);
    assert.equal(evidence.selectedLog.logIndex, payout.claim_log_index);
    assert.equal(BigInt(evidence.selectedLog.data).toString(), payout.amount_raw);
    assert.equal(evidence.selectedLog.topics.at(-1).slice(-40), payout.to.toLowerCase().slice(2));
    const marketOutside = portfolio.commissions.find(({ id }) => id !== market.id).id;
    const noGrant = await fetch(route(supplier, 'market-history', paymentProof));
    const outside = await fetch(route(supplier, 'market-history', { market: marketOutside }), auth);
    assert.ok([401, 403].includes(noGrant.status));
    assert.equal(outside.status, 404);
    await mkdir(output, { recursive: true });
    await capture(page, 'history-supplier-scoped-1440x900.png', record);
    const supplierProof = page.getByRole('button', { name: /^Claimed\b/ }).or(page.getByRole('link', { name: /^Claimed\b/ })).first();
    await supplierProof.focus();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await page.getByText(payout.tx_hash, { exact: true }).count()) > 0 ||
      new URL(page.url()).searchParams.get('receipt') === payout.tx_hash).toBe(true);

    const customer = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    await customer.goto(trader.href);
    await customer.getByRole('link', { name: 'Order history', exact: true }).click();
    await customer.getByRole('button', { name: `Browse records for ${market.title}` }).click();
    await customer.getByRole('button', { name: new RegExp(`Customer swap settled r${settlement.revision}\\b`) }).first().click();
    const selectedTrade = customer.url();
    const receipt = customer.getByRole('link', { name: 'Recorded wallet settlement' });
    assert.equal(new URL(await receipt.getAttribute('href'), trader).searchParams.get('receipt'), settlement.tx_hash);
    await receipt.focus();
    await customer.keyboard.press('Enter');
    const transfer = customer.getByRole('region', { name: 'Confirmed order receipt' });
    await expect(transfer.getByText(settlement.tx_hash, { exact: true })).toBeVisible();
    await capture(customer, 'history-trader-settlement-1440x900.png', transfer.getByRole('heading').first());
    await customer.getByRole('link', { name: 'Return to market history' }).click();
    await expect(customer).toHaveURL(selectedTrade);
    await customer.getByLabel('Public wallet address').fill(settlement.wallet);
    await customer.getByRole('button', { name: 'Show wallet activity' }).click();
    await expect.poll(() => new URL(customer.url()).searchParams.get('wallet')).toBe(settlement.wallet);
    await expect(customer.getByText('Selected wallet', { exact: true })).toBeVisible();
    const ownProof = await json(route(trader,'market-history',{wallet:settlement.wallet,view:'proof',
      market:market.id,event:'tx:'+settlement.tx_hash,log:settlement.swap_log_index}));
    assert.equal(ownProof.selectedLog.logIndex, settlement.swap_log_index);
  } finally {
    await browser.close();
    await json(route(issuer, 'supplier-invitation-revoke'), post({ id: market.id, invitation_id: grant.invitation_id }));
  }
});
