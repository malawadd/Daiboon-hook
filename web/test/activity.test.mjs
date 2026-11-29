import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';

const origin = new URL(process.env.DAIBOON_ISSUER_URL || 'http://127.0.0.1:5173');
if (!['127.0.0.1', 'localhost'].includes(origin.hostname)) throw Error('Use a local populated issuer desk.');

function route(path, params = {}) {
  const address = new URL(path, origin);
  address.search = new URLSearchParams(params).toString();
  return address;
}

async function read(endpoint, params) {
  const response = await fetch(route('/api/' + endpoint, params));
  assert.ok(response.ok, endpoint + ' returned HTTP ' + response.status);
  return response.json();
}

async function example() {
  const portfolio = await read('commission-portfolio');
  const market = portfolio.commissions.find((candidate) => /Issuer A.*Provider continuity/.test(candidate.title) && candidate.investigation?.payment);
  assert.ok(market, 'The local desk needs a completed handover with a paid claim.');
  const { id } = market;
  const { events, market: info } = await read('activity-export', { id });
  const handover = events.find((event) => event.action === 'replace' && event.revision === market.investigation.handover.revision);
  const [, payoutHash] = market.investigation.payment.focus.split(':');
  const payout = events.find((event) => event.tx_hash === payoutHash);
  const outage = events.find((event) => event.action === 'outage' && event.revision === market.investigation.outage?.revision);
  const launch = events.find((event) => event.action === 'launch' && event.tx_hash);
  const swap = events.find((event) => event.action === 'trade' && event.details.settlement);
  assert.ok(handover && payout && outage && launch && swap, 'The example needs an outage, handover, payment, launch and swap.');
  const [outageDetail, handoverDetail, launchDetail] = await Promise.all([outage, handover, launch].map(({ key }) =>
    read('activity-event', { id, event: key })));
  return { id, events, info, handover, payout, outage, launch, swap, outageDetail, handoverDetail, launchDetail };
}

async function chromiumInstance() {
  const system = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  return chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    || (existsSync(system) ? system : undefined) });
}

async function timelineState(page) {
  return page.locator('.activity-events').evaluate((element) => ({
    top: element.scrollTop,
    innerHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    pageTop: window.scrollY,
    pageHeight: document.documentElement.scrollHeight,
  }));
}

function eventRow(page, entry) {
  return page.getByRole('button').and(page.locator('[data-event-key=' + JSON.stringify(entry.key) + ']'));
}

function displayedMoney(raw, symbol) {
  const scaled = BigInt(raw);
  const integer = (scaled / 1000000n).toLocaleString('en-US');
  const fraction = String(scaled % 1000000n).padStart(6, '0').replace(/0+$/, '');
  return integer + (fraction ? '.' + fraction : '') + ' ' + symbol;
}

function gate() {
  let open;
  const wait = new Promise((resolve) => { open = resolve; });
  return { open, wait };
}

test('Chrome at 200% keeps the selected event readable and returns keyboard focus to its row', { timeout: 60_000 }, async () => {
  const { id } = await example();
  const profile = await mkdtemp(join(tmpdir(), 'daiboon-zoom-'));
  const systemChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const context = await chromium.launchPersistentContext(profile, {
    viewport: null, args: ['--window-size=1440,980'],
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(systemChrome) ? systemChrome : undefined),
  });
  try {
    const settings = await context.newPage();
    await settings.goto('chrome://settings/appearance');
    await settings.locator('#zoomLevel').selectOption('2');
    const page = await context.newPage();
    await page.goto(route('/desk/activity', { id }).href);
    assert.ok(await page.evaluate(() => window.devicePixelRatio >= 2 && window.innerWidth < 800));
    const row = page.locator('[data-event-key]').nth(32);
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Event inspector' })).toBeFocused();
    await expect(page.locator('.activity-record-head h3')).toBeInViewport();
    await expect(page.locator('.activity-verification')).toBeInViewport();
    await page.getByRole('button', { name: 'Back to timeline' }).click();
    await expect(row).toBeFocused();
    await page.getByRole('button', { name: 'Search and filters' }).click();
    await expect(page.getByRole('button', { name: 'Look up receipt' })).toBeVisible();
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('the 33rd event opens in the visible dock at both desktop viewport sizes', { timeout: 75_000 }, async () => {
  const { id, events } = await example();
  const browser = await chromiumInstance();
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
      const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(route('/desk/activity', { id }).href);
      const rows = page.getByRole('button').and(page.locator('[data-event-key]'));
      await expect(rows).toHaveCount(Math.min(events.length, 40));
      const row = rows.nth(32);
      const key = await row.getAttribute('data-event-key');
      const entry = events.find((candidate) => candidate.key === key);
      assert.ok(entry, 'The rendered row must identify a real record.');
      const before = await timelineState(page);
      assert.ok(before.scrollHeight > before.innerHeight);
      await row.scrollIntoViewIfNeeded();
      const scrolled = await timelineState(page);
      assert.ok(scrolled.top > before.top, 'Reaching the 33rd row must scroll the timeline.');
      await row.focus();
      await page.keyboard.press('Enter');
      await expect(row).toHaveAttribute('aria-current', 'true');
      const inspector = page.getByRole('complementary', { name: 'Event inspector' });
      await expect(inspector.getByRole('heading', { level: 3 })).toBeInViewport();
      await expect(inspector).toContainText(entry.tx_hash ? /Verified|Retained receipt|Verification unavailable/ : 'Desk journal');
      await page.waitForURL((address) => address.searchParams.get('event') === key);
      const after = await timelineState(page);
      assert.equal(after.top, scrolled.top);
      assert.equal(after.pageTop, 0);
      assert.equal(after.pageHeight, viewport.height);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('the narrow inspector gives focus and scroll back to its originating row', { timeout: 45_000 }, async () => {
  const { id } = await example();
  const browser = await chromiumInstance();
  try {
    const page = await browser.newPage({ viewport: { width: 920, height: 800 }, reducedMotion: 'reduce' });
    await page.goto(route('/desk/activity', { id }).href);
    const row = page.getByRole('button').and(page.locator('[data-event-key]')).nth(32);
    await row.scrollIntoViewIfNeeded();
    const element = page.locator('[data-event-key=' + JSON.stringify(await row.getAttribute('data-event-key')) + ']');
    const before = await timelineState(page);
    await row.click();
    await expect(page.getByRole('heading', { name: 'Event inspector' })).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Timeline' })).toBeHidden();
    await page.getByRole('button', { name: 'Back to timeline' }).click();
    await expect(element).toBeFocused();
    assert.equal((await timelineState(page)).top, before.top);
    assert.equal(new URL(page.url()).searchParams.get('event'), null);
  } finally {
    await browser.close();
  }
});

test('opens historical facts, preserves selection through filters, and resolves exact receipt links', { timeout: 90_000 }, async () => {
  const { id, info, handover, payout, outage, launch, swap, outageDetail, handoverDetail, launchDetail } = await example();
  const browser = await chromiumInstance();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const query = { id, fromRevision: handover.revision, fromCompare: outage.revision, fromLens: 'authority',
      fromFocus: 'authority:operator', fromScope: 'full', fromView: 'list' };
    await page.goto(route('/desk/activity', query).href);
    const inspector = page.getByRole('complementary', { name: 'Event inspector' });
    await eventRow(page, outage).click();
    await expect(inspector).toContainText('Desk journal');
    await expect(inspector).toContainText('Reported by');
    await expect(inspector).toContainText(outageDetail.context.actor_role);
    await expect(inspector).toContainText(outageDetail.context.operator);
    await expect(inspector).toContainText('Existing onchain operator authority remains');
    await eventRow(page, handover).click();
    await expect(inspector.getByRole('heading', { name: 'Market continuity' })).toBeVisible();
    const context = handoverDetail.context;
    assert.notEqual(context.previous_operator, context.current_operator);
    assert.equal(context.before.pool_id, context.after.pool_id);
    assert.deepEqual(context.before.positions, context.after.positions);
    await expect(inspector).toContainText(context.previous_operator);
    await expect(inspector).toContainText(context.current_operator);
    await expect(inspector).toContainText(context.before.pool_id);
    await expect(inspector).toContainText('Same positions and liquidity');
    for (const snapshot of [context.before, context.after]) {
      await expect(inspector.getByText('Escrow at r' + snapshot.revision, { exact: true })
        .locator('..')).toContainText(displayedMoney(snapshot.escrow_raw, info.symbols.quote));
    }
    assert.notEqual(context.appointment_log, context.cancellations[0].index);
    await inspector.getByRole('button', { name: /^OperatorAccepted/ }).click();
    await expect(inspector.getByRole('heading', { name: 'Receipt log ' + context.appointment_log })).toBeInViewport();
    await page.getByRole('button', { name: 'Money', exact: true }).click();
    await page.waitForURL((url) => url.searchParams.get('lane') === 'money');
    await expect(eventRow(page, handover)).toHaveCount(0);
    await expect(inspector.getByRole('heading', { name: 'Operator handover' })).toBeVisible();
    const graphReturn = new URL(await page.getByRole('link', { name: 'Return to market investigation' }).getAttribute('href'), origin);
    assert.deepEqual(Object.fromEntries(graphReturn.searchParams), { id, revision: String(handover.revision),
      compare: String(outage.revision), lens: 'authority', focus: 'authority:operator', scope: 'full', view: 'list' });
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await page.getByLabel('Action', { exact: true }).selectOption('claim');
    await page.waitForURL((url) => url.searchParams.get('action') === 'claim');
    await expect(eventRow(page, payout)).toHaveCount(1);
    await page.goto(route('/desk/activity', { ...query, tx: payout.tx_hash, log: 0, lane: 'money', action: 'claim' }).href);
    await expect(inspector.getByRole('heading', { name: 'Receipt log 0' })).toBeInViewport();
    await expect(inspector.getByRole('heading', { name: 'Transfer', exact: true })).toBeVisible();
    const amounts = payout.details.movements.filter((movement) => movement.kind === 'provider_payment');
    assert.equal(amounts.length, 1);
    const [payment] = amounts;
    assert.equal(payment.log_index, 0);
    await expect(inspector.getByRole('heading', { name: 'Service payment' }).locator('..').locator('.activity-payment')).toHaveCount(1);
    await expect(inspector).toContainText(displayedMoney(payment.amount_raw, info.symbols.quote));
    await inspector.locator('.activity-payment').getByRole('button', { name: /^Claimed/ }).click();
    await page.waitForURL((url) => url.searchParams.get('log') === String(payment.claim_log_index));
    await expect(inspector.getByRole('heading', { name: 'Claimed', exact: true })).toBeVisible();
    assert.equal(new URL(page.url()).searchParams.get('lane'), 'money');
    await page.reload();
    await expect(inspector.getByRole('heading', { name: 'Receipt log ' + payment.claim_log_index })).toBeInViewport();
    await page.goto(route('/desk/activity', { id, event: launch.key }).href);
    const fee = (launchDetail.context.fee_pips / 10000).toFixed(2);
    await expect(inspector).toContainText('The hook set its LP fee to ' + fee + '%.');
    await expect(eventRow(page, launch)).toBeInViewport();
    assert.ok((await timelineState(page)).top > 0, 'A direct link should bring its loaded timeline row into view.');
    assert.equal((await timelineState(page)).pageTop, 0);
    await expect(inspector.getByRole('button', { name: /^Initialize/ })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Copy pool ID' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Service escrow refunded/ })).toHaveCount(1);
    await expect(page.getByRole('button', { name: /^Quote inventory withdrawn/ })).toHaveCount(1);
    await page.goto(route('/desk/activity', { id, event: swap.key }).href);
    await expect(inspector).toContainText(displayedMoney(swap.details.settlement.input_debited_raw,
      info.symbols[swap.details.settlement.input_unit]));
    await expect(inspector).toContainText(displayedMoney(swap.details.settlement.output_credited_raw,
      info.symbols[swap.details.settlement.output_unit]));
    await expect(inspector.getByRole('button', { name: /^Swap/ })).toBeVisible();
  } finally {
    await browser.close();
  }
});

test('later lane and event choices survive older responses', { timeout: 55_000 }, async () => {
  const { id, handover, outage } = await example();
  const browser = await chromiumInstance();
  const releaseFeed = gate();
  const releaseEvent = gate();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const olderFeedSent = gate();
    const olderEventSent = gate();
    await page.route('**/api/activity?**', async (intercepted) => {
      if (new URL(intercepted.request().url()).searchParams.get('lane') !== 'authority') return intercepted.continue();
      const response = await intercepted.fetch();
      olderFeedSent.open();
      await releaseFeed.wait;
      await intercepted.fulfill({ response }).catch(() => {});
    });
    await page.route('**/api/activity-event?**', async (intercepted) => {
      if (new URL(intercepted.request().url()).searchParams.get('event') !== handover.key) return intercepted.continue();
      const response = await intercepted.fetch();
      olderEventSent.open();
      await releaseEvent.wait;
      await intercepted.fulfill({ response }).catch(() => {});
    });
    await page.goto(route('/desk/activity', { id }).href);
    const lanes = page.getByRole('group', { name: 'Activity lanes' });
    await lanes.getByRole('button', { name: 'Authority' }).click();
    await olderFeedSent.wait;
    await lanes.getByRole('button', { name: 'Money' }).click();
    const money = await read('activity', { id, lane: 'money' });
    await expect(page.locator('[data-event-key][data-lane="money"]')).toHaveCount(money.events.length);
    releaseFeed.open();
    await expect(page.locator('[data-event-key]:not([data-lane="money"])')).toHaveCount(0);
    await lanes.getByRole('button', { name: 'All', exact: true }).click();

    await eventRow(page, handover).click();
    await olderEventSent.wait;
    await eventRow(page, outage).click();
    const inspector = page.getByRole('complementary', { name: 'Event inspector' });
    await expect(inspector.getByRole('heading', { name: 'Outage report' })).toBeVisible();
    releaseEvent.open();
    await expect(inspector.getByRole('heading', { name: 'Outage reported' })).toBeVisible();
    await expect(inspector.getByRole('heading', { name: 'Operator handover' })).toHaveCount(0);
    assert.equal(new URL(page.url()).searchParams.get('event'), outage.key);
    await page.unrouteAll({ behavior: 'wait' });
  } finally {
    releaseFeed.open();
    releaseEvent.open();
    await browser.close();
  }
});
