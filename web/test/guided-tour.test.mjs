import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium, expect } from '@playwright/test';
import { chapters, findStep, markerFor, stepDestination, withoutMarker } from '../src/lib/tour/steps.mjs';
import { canContinueAction, marketToken, receiptFacts, receiptTimeline } from '../src/lib/demo/evidence.mjs';

test('tour destinations preserve selected demo context and keep invitation fragments on their own portal', () => {
  const origins = { issuer: 'http://localhost:5173', supplier: 'http://localhost:5174', trader: 'http://localhost:5175' };
  const overview = chapters[0];
  const initial = new URL(origins.issuer + '/demo?env=private-fork&market=market-7&view=activity&receipt=old');
  const marker = markerFor(overview, 2);
  const supplier = findStep(marker);
  const demo = stepDestination(initial, 'demo', 'issuer', origins, supplier.step.demo, marker);
  assert.equal(demo.pathname, '/demo');
  assert.deepEqual(Object.fromEntries(demo.searchParams), {
    env: 'private-fork', market: 'market-7', view: 'operations', role: 'supplier', tour: marker,
  });
  assert.equal(withoutMarker(demo).searchParams.has('tour'), false);
  assert.equal(findStep('overview.unknown'), null);

  const invite = new URL(origins.supplier + '/desk/supplier?from=issuer#invitation-secret');
  const supplierDesk = stepDestination(invite, 'desk', 'supplier', origins, supplier.step.desk, marker);
  assert.equal(supplierDesk.hash, '#invitation-secret');
  const trader = stepDestination(invite, 'desk', 'supplier', origins, overview.steps[3].desk, markerFor(overview, 3));
  assert.equal(trader.origin, origins.trader);
  assert.equal(trader.hash, '');
  assert.equal(trader.searchParams.get('from'), 'supplier');
});

test('demo evidence merges transaction records and counts distinct canonical event logs', () => {
  const hash = (digit) => '0x' + digit.repeat(64);
  const knownMarket = { id: 'market-1', poolId: hash('a'), asset: '0x' + 'b'.repeat(40), symbol: 'TEST', assetDecimals: 18 };
  const seed = { hash: hash('1'), market: knownMarket.id, blockNumber: 101, status: 1 };
  const journal = { id: 'row-1', hash: hash('1').toUpperCase(), market: knownMarket.id, created: 9900, stage: 'confirmed' };
  const otherMarket = { id: 'row-2', hash: hash('2'), market: 'market-2', stage: 'confirmed' };
  const pending = { id: 'row-3', hash: hash('3'), market: knownMarket.id, created: 10000, stage: 'submitted' };
  const history = receiptTimeline({ receipts: [seed], journal: [journal, otherMarket, pending] }, knownMarket);
  assert.deepEqual(history.map((row) => [row.id, row.hash, row.blockNumber]), [
    ['row-3', hash('3'), null], ['row-1', hash('1'), 101],
  ]);

  const transfer = { name: 'Transfer', source: 'Asset', index: 3, args: { amount: '500' } };
  const equalButDistinct = { ...transfer, index: 4 };
  const swap = { name: 'Swap', source: 'PoolManager', index: 5, args: { id: knownMarket.poolId, amount0: '-500', amount1: '800' } };
  const otherSwap = { ...swap, index: 6, args: { ...swap.args, id: hash('c') } };
  const facts = receiptFacts({ facts: [transfer, transfer, equalButDistinct, swap, otherSwap], logs: [
    { index: 3, address: knownMarket.asset }, { index: 4, address: knownMarket.asset },
  ] }, knownMarket);
  assert.equal(facts.transfers.length, 2);
  assert.deepEqual(marketToken(knownMarket, facts.transfers[0].address), { symbol: 'TEST', decimals: 18 });
  assert.equal(facts.swaps[0].market, knownMarket);
  assert.equal(facts.swaps[0].args.amount0, '-500');
  assert.equal(facts.swaps[1].market, null);
  assert.equal(canContinueAction({ ...journal, action: 'trade', phase: 'swap' }), false);
  assert.equal(canContinueAction({ ...journal, action: 'trade', phase: 'approve' }), true);
  assert.equal(canContinueAction({ ...journal, action: 'issue', canContinue: false }), false);
});

const issuer = process.env.DAIBOON_TOUR_ISSUER_URL;
const skip = issuer ? false : 'Set DAIBOON_TOUR_ISSUER_URL to the running local issuer desk.';
const systemChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(systemChrome) ? systemChrome : undefined);
const captures = process.env.DAIBOON_TOUR_CAPTURE_DIR;

async function screenshot(page, name) {
  if (!captures) return;
  await mkdir(captures, { recursive: true });
  const path = join(captures, `${name}.png`);
  if (name.includes('zoom200')) {
    const client = await page.context().newCDPSession(page);
    try {
      const { data } = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      await writeFile(path, Buffer.from(data, 'base64'));
    } finally {
      await client.detach();
    }
  } else {
    await page.screenshot({ path, animations: 'disabled' });
  }
}

test('desk tour survives role origin changes and browser history', { skip, timeout: 90_000 }, async () => {
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const panel = page.getByRole('region', { name: 'Guided tour' });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(issuer + '/desk/portfolio');
    await page.getByRole('button', { name: 'Take tour', exact: true }).click();
    await expect(panel.getByRole('heading', { name: 'Who controls this market?' })).toBeFocused();
    await panel.getByRole('button', { name: 'Next step' }).click();
    await expect(page).toHaveURL(/\/desk\/commission\?tour=overview\.commission/);
    await panel.getByRole('button', { name: 'Focus market name' }).click();
    await expect(page.getByLabel('Market name', { exact: true })).toBeFocused();
    await page.getByLabel('Market name', { exact: true }).fill('An unsaved local draft');
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(page.getByLabel('Market name', { exact: true })).toHaveValue('An unsaved local draft');
    await page.getByRole('button', { name: 'Resume tour' }).click();
    await expect(page.getByLabel('Market name', { exact: true })).toHaveValue('An unsaved local draft');
    await panel.getByRole('button', { name: 'Next step' }).click();
    await expect(page).toHaveURL(/\/desk\/supplier\?.*tour=overview\.operate/);
    assert.notEqual(new URL(page.url()).origin, new URL(issuer).origin);
    await expect(panel.getByRole('heading', { name: 'Give an operator scoped authority' })).toBeVisible();
    await panel.getByRole('button', { name: 'Next step' }).click();
    await expect(page).toHaveURL(/\/desk\/trade\?.*tour=overview\.trade/);
    await page.goBack();
    await expect(panel.getByRole('heading', { name: 'Give an operator scoped authority' })).toBeVisible();
    await page.goBack();
    await expect(panel.getByRole('heading', { name: 'Set the issuer mandate' })).toBeVisible();
    await panel.getByRole('button', { name: 'Chapters' }).click();
    await panel.getByRole('button', { name: /^Issuer Set market terms/ }).click();
    await panel.getByRole('button', { name: 'Next step' }).click();
    await expect(panel.getByRole('button', { name: 'Skip step' })).toBeVisible();
    await panel.getByRole('button', { name: 'Focus Offers tab' }).click();
    await expect(page.getByRole('button', { name: 'Offer reviews' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Offer reviews' })).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByRole('status').getByText('Opened')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Next step' })).toBeEnabled();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('demo tour can be dismissed, resumed, and navigated at desktop widths', { skip, timeout: 150_000 }, async () => {
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const panel = page.getByRole('region', { name: 'Guided tour' });
    const errors = [];
    const submitted = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/demo/submit') submitted.push(request.url());
    });
    await page.goto(issuer + '/demo?env=sepolia');
    const intro = page.getByRole('complementary', { name: 'Tour introduction' });
    await expect(intro.getByRole('button', { name: 'Explore on my own' })).toBeVisible();
    await expect(page.locator('[data-tour="demo-overview"]')).toBeVisible({ timeout: 45_000 });
    await screenshot(page, 'intro-1440');
    await intro.getByRole('button', { name: 'Explore on my own' }).click();
    await page.reload();
    await expect(intro).toBeHidden();
    await page.locator('#demo-tour-entry').getByRole('button', { name: 'Take tour', exact: true }).click();
    await expect(panel.getByRole('heading', { name: 'Who controls this market?' })).toBeFocused();
    await expect(page.locator('[data-tour="demo-environment"]')).toBeVisible({ timeout: 45_000 });
    await expect(page.locator('[data-tour="demo-overview"]')).toBeVisible({ timeout: 45_000 });
    for (const [width, height] of [[1440, 900], [1280, 800], [1024, 720], [720, 450]]) {
      await page.setViewportSize({ width, height });
      await expect.poll(async () => {
        const box = await panel.boundingBox();
        return Boolean(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width &&
          box.y + box.height <= height + 1);
      }).toBe(true);
      await screenshot(page, `overview-${width}`);
    }
    await panel.getByRole('button', { name: 'Next step' }).click();
    await expect(page).toHaveURL(/\benv=sepolia\b.*\bview=issue\b/);
    await expect(panel.getByRole('heading', { name: 'Set the issuer mandate' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await page.getByRole('button', { name: 'Resume tour' }).click();
    await expect(panel.getByRole('heading', { name: 'Set the issuer mandate' })).toBeVisible();
    await panel.getByRole('button', { name: 'Next step' }).click();
    await expect(page).toHaveURL(/\brole=supplier\b/);
    await panel.getByRole('button', { name: 'Next step' }).click();
    await expect(page).toHaveURL(/\brole=trader\b/);
    await page.goBack();
    await expect(panel.getByRole('heading', { name: 'Give an operator scoped authority' })).toBeVisible();
    await page.goForward();
    await expect(panel.getByRole('heading', { name: 'Quote the selected pool' })).toBeVisible();
    await panel.getByRole('button', { name: 'Next step' }).click();
    await expect(page).toHaveURL(/\bview=finance\b/);
    await panel.getByRole('button', { name: 'Finish chapter' }).click();
    await expect(panel.getByRole('heading', { name: 'Choose a chapter' })).toBeVisible();
    await expect(panel.getByText('Two-minute overview complete')).toBeVisible();
    await expect(panel.getByRole('button', { name: /History and more tools/ })).toBeVisible();
    await expect(panel.getByRole('button', { name: /Integrations/ })).toBeVisible();
    await screenshot(page, 'chapters-720');
    assert.deepEqual(errors, []);
    assert.deepEqual(submitted, []);
  } finally {
    await browser.close();
  }
});

test('an independent demo visitor quotes and opens an actual Sepolia swap receipt', { skip, timeout: 150_000 }, async () => {
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const writes = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (['/api/demo/prepare', '/api/demo/submit'].includes(path)) writes.push(path);
    });
    await page.goto(issuer + '/demo');
    await page.getByRole('button', { name: 'Explore on my own' }).click();
    await expect(page.getByText('Live testnet · Base Sepolia')).toBeVisible();
    await expect(page.locator('[data-tour="demo-market"]')).not.toHaveValue('', { timeout: 45_000 });
    await page.getByLabel('Workspace role').selectOption('trader');
    await expect(page).toHaveURL(/\brole=trader\b.*\bview=trade\b/);
    const quote = page.getByRole('button', { name: 'Get quote' });
    await expect(quote).toBeEnabled({ timeout: 45_000 });
    await quote.click();
    await expect(page.locator('[data-tour="demo-quote-result"]')).toBeVisible({ timeout: 45_000 });
    const tasks = page.getByRole('navigation', { name: 'Market tasks' });
    await tasks.getByRole('button', { name: 'Receipts' }).click();
    await expect(page).toHaveURL(/\bview=activity\b/);
    await page.locator('[data-tour="demo-receipt"][data-tour-swap="true"]').first().click();
    await expect(page).toHaveURL(/[?&]tx=0x[\da-f]{64}/i);
    const direct = page.url();
    const receipt = page.getByRole('region', { name: 'Transaction receipt' });
    await expect(receipt.getByText('Canonical block')).toBeVisible({ timeout: 45_000 });
    await expect(receipt.getByRole('region', { name: 'Token transfers' })).toBeVisible();
    await expect(receipt.getByRole('region', { name: 'Pool swaps' })).toBeVisible();
    const hash = new URL(direct).searchParams.get('tx');
    await expect(receipt.getByRole('link', { name: 'Open on Base Sepolia explorer' })).toHaveAttribute('href', `https://sepolia.basescan.org/tx/${hash}`);
    await screenshot(page, 'canonical-swap-receipt-1280');
    await receipt.getByRole('region', { name: 'Pool swaps' }).scrollIntoViewIfNeeded();
    await screenshot(page, 'canonical-swap-amounts-1280');
    await page.goBack();
    await expect(receipt.getByText('Choose a transaction to inspect')).toBeVisible();
    await page.goForward();
    await expect(receipt.getByText('Canonical block')).toBeVisible({ timeout: 45_000 });
    await page.goto(direct);
    await expect(receipt.getByText('Canonical block')).toBeVisible({ timeout: 45_000 });
    await expect(receipt.getByText(hash, { exact: true })).toBeVisible();

    await page.goto(issuer + '/demo?env=sepolia&role=trader&view=trade&tour=trader.quote');
    const tour = page.getByRole('region', { name: 'Guided tour' });
    await expect(tour.getByRole('button', { name: 'Skip step' })).toBeVisible();
    await tour.getByRole('button', { name: 'Focus quote control' }).click({ timeout: 45_000 });
    await expect(quote).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-tour="demo-quote-result"]')).toBeVisible({ timeout: 45_000 });
    const reopen = tour.getByRole('button', { name: 'Return to tour' });
    if (await reopen.isVisible()) await reopen.click();
    await expect(tour.getByText('Quote ready to review')).toBeVisible();
    await tour.getByRole('button', { name: 'Next step' }).click();
    await tour.getByRole('button', { name: 'Focus Inspect receipt' }).click({ timeout: 45_000 });
    assert.equal(await page.evaluate(() => document.activeElement.dataset.tourSwap), 'true');
    await page.keyboard.press('Enter');
    await expect(receipt.getByText('Canonical block')).toBeVisible({ timeout: 45_000 });
    if (await reopen.isVisible()) await reopen.click();
    await expect(tour.getByText('Receipt is open')).toBeVisible();
    await expect(tour.getByRole('button', { name: 'Finish chapter' })).toBeEnabled();
    assert.deepEqual(writes, []);
  } finally {
    await browser.close();
  }
});

test('demo tour remains operable with Chromium at 200% browser zoom', { skip, timeout: 90_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'daiboon-tour-zoom-'));
  const context = await chromium.launchPersistentContext(profile, {
    executablePath, viewport: null, args: ['--window-size=1440,900'], reducedMotion: 'reduce',
  });
  try {
    const settings = await context.newPage();
    await settings.goto('chrome://settings/appearance');
    await settings.locator('#zoomLevel').selectOption('2');
    const page = await context.newPage();
    await settings.close();
    await page.goto(issuer + '/demo?env=sepolia&tour=overview.market');
    const viewport = await page.evaluate(() => ({ scale: devicePixelRatio, width: innerWidth, height: innerHeight }));
    assert.ok(viewport.scale >= 2 && viewport.width < 800);
    const panel = page.getByRole('region', { name: 'Guided tour' });
    const focus = panel.getByRole('button', { name: 'Focus environment selector' });
    await expect(focus).toBeVisible({ timeout: 45_000 });
    await screenshot(page, 'overview-zoom200');
    await focus.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-tour="demo-environment"]')).toBeFocused();
    await expect(panel.getByRole('button', { name: 'Return to tour' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel.getByRole('heading', { name: 'Who controls this market?' })).toBeFocused();
    await panel.getByRole('button', { name: 'Next step' }).click();
    await expect(panel.getByRole('heading', { name: 'Set the issuer mandate' })).toBeFocused();
    await expect(panel.getByRole('button', { name: 'Focus issuer terms' })).toBeVisible({ timeout: 45_000 });
    await screenshot(page, 'issuer-zoom200');
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});
