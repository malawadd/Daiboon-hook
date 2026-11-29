import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';

const roles = ['issuer', 'supplier', 'trader'];
async function port() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const value = server.address().port;
  await new Promise((r) => server.close(r));
  return value;
}
test(
  'Desktop roles, saved requests, live command history and V14 observations',
  { timeout: 210000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'daiboon-ui-test-'));
    const ports = {};
    for (const role of roles) {
      do {
        ports[role] = await port();
      } while (Object.entries(ports).some(([other, value]) => other !== role && value === ports[role]));
    }
    const origins = Object.fromEntries(roles.map((r) => [r, 'http://127.0.0.1:' + ports[r]]));
    const env = {
      ...process.env,
      DAIBOON_CONVEX_DATA_DIR: join(directory, 'convex'),
      DAIBOON_V14_DATA_DIR: join(directory, 'v14'),
    };
    for (const r of roles) env['DAIBOON_' + r.toUpperCase() + '_PORT'] = String(ports[r]);
    for (const name of [
      'DAIBOON_CONVEX_URL',
      'DAIBOON_DESK_KEY',
      'DAIBOON_WORKER_KEY',
      'DAIBOON_JOURNAL_KEY',
      'ORIGIN',
      'HOST_HEADER',
      'PORT_HEADER',
    ])
      delete env[name];
    const args = process.env.DAIBOON_TEST_DEV === '1' ? [] : ['--production'];
    const app = spawn(process.execPath, [resolve('scripts/desktop.mjs'), ...args], {
      env,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    });
    let output = '';
    const capture = (chunk) => {
      output = (output + chunk).slice(-5000);
    };
    app.stdout.on('data', capture);
    app.stderr.on('data', capture);
    const exited = once(app, 'exit');
    let browser;
    try {
      for (let i = 0; i < 900 && !output.includes('Daiboon desktop ready'); i++) {
        if (app.exitCode !== null) throw Error(output);
        await delay(100);
      }
      assert.match(output, /Daiboon desktop ready/);
      const systemChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
      const executablePath =
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
        (existsSync(systemChrome) ? systemChrome : undefined);
      browser = await chromium.launch({ executablePath });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await context.newPage();
      const problems = [];
      page.on('pageerror', (e) => {
        problems.push(e.message);
        capture('\nBrowser error: ' + e.stack);
      });
      page.on('console', (msg) => {
        if (msg.type() === 'error') capture('\nBrowser console: ' + msg.text());
      });
      await page.goto(origins.issuer, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await expect(page.getByRole('heading', { name: 'Market portfolio' })).toBeVisible();
      await page.goto(origins.issuer + '/desk/commission?mode=self-serve');
      await expect(page.getByRole('button', { name: 'Compare offers' })).toBeEnabled({ timeout: 45000 });
      await page.getByLabel('Market name').fill('Desktop acceptance market');
      await page
        .getByLabel('Customer conversion objective')
        .fill('Provide synthetic asset conversion for the acceptance run.');
      await page
        .getByLabel('Reference price or source')
        .fill('Reference of one quote token per synthetic asset.');
      await page.getByRole('button', { name: 'Save draft' }).click();
      await expect(page.getByText('Draft saved.', { exact: false })).toBeVisible();
      const saved = page.url();
      await page.reload();
      await expect(page.getByLabel('Market name')).toHaveValue('Desktop acceptance market');
      assert.ok(new URL(saved).searchParams.get('draft'));
      const queueTab = await context.newPage();
      await queueTab.goto(origins.issuer + '/desk/queue');
      await expect(queueTab.getByText('No commands yet')).toBeVisible();
      await page.getByRole('button', { name: 'Compare offers' }).click();
      await page.waitForURL((url) => !!url.searchParams.get('id'), { timeout: 30000 });
      await expect(queueTab.getByText('succeeded', { exact: true })).toBeVisible({ timeout: 15000 });
      await queueTab.close();
      const id = new URL(page.url()).searchParams.get('id');
      assert.ok(id);
      let record = await (await fetch(origins.issuer + '/api/commission?id=' + id)).json();
      for (const [action, role, extra] of [
        [
          'review',
          'curator',
          {
            offer_id: 'range',
            decision: 'approve',
            rationale: 'The signed service fits the issuer mandate.',
          },
        ],
        ['select', 'issuer', { offer_id: 'range' }],
        ['provision', 'issuer', {}],
      ]) {
        const response = await fetch(origins.issuer + '/api/commission-action', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id,
            revision: record.revision,
            action,
            role,
            ...extra,
            token: crypto.randomUUID(),
          }),
        });
        record = await response.json();
        assert.equal(response.status, 200, JSON.stringify(record).slice(0, 400));
      }
      await page.goto(origins.issuer + '/desk/queue');
      await expect(page.getByText('succeeded', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('Canonical chain activity')).toBeVisible({ timeout: 45000 });
      await page.goto(origins.issuer + '/desk/integrations');
      await expect(page.getByText(/57 jobs/)).toBeVisible();
      await page
        .getByRole('combobox')
        .filter({ has: page.getByRole('option', { name: 'Doppler' }) })
        .selectOption('doppler');
      await expect(page.getByRole('link', { name: 'Download original fork receipts' })).toBeVisible();
      await page.goto(origins.issuer + '/desk/rights');
      await page.getByRole('button', { name: 'Check selected rights' }).click();
      await expect(page.getByText('Verify the underlying evidence')).toBeVisible();
      await page.goto(origins.issuer + '/desk/connections');
      await page.getByRole('button', { name: 'Open recorded example' }).click();
      await expect(page.getByText('Loss-adjusted exit estimate')).toBeVisible();
      await page.getByRole('button', { name: 'Curve', exact: true }).click();
      await page.getByRole('button', { name: 'Inspect recorded yUSD path' }).click();
      await expect(page.getByText('Inspect provider evidence')).toBeVisible();
      for (const surface of [
        'operations',
        'templates',
        'providers',
        'evaluation',
        'finance',
        'activity',
        'trials',
        'resources',
        'guide',
        'api-guide',
      ]) {
        await page.goto(origins.issuer + '/desk/' + surface);
        await expect(page.locator('main h1').first()).toBeVisible();
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          'Overflow on ' + surface,
        );
      }
      await page.goto(origins.issuer + '/desk/trade');
      assert.equal(new URL(page.url()).origin, origins.trader);
      for (const role of ['supplier', 'trader']) {
        const res = await fetch(origins[role] + '/api/workspace/drafts');
        assert.ok([403, 404].includes(res.status));
        assert.equal((await fetch(origins[role] + '/api/commissions')).status, 404);
      }
      assert.equal(
        (
          await fetch(origins.issuer + '/api/commissions', {
            headers: { origin: 'https://unrelated.invalid' },
          })
        ).status,
        403,
      );
      const phone = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
      });
      const mobile = await phone.newPage();
      await mobile.goto(origins.issuer);
      await expect(
        mobile.getByText('For the best experience, open Daiboon in a desktop browser.'),
      ).toBeVisible();
      assert.equal(await mobile.getByRole('navigation').count(), 0);
      await context.close();
      await phone.close();
      assert.deepEqual(problems, []);
    } catch (e) {
      throw Error(e.message + '\n' + output, { cause: e });
    } finally {
      await browser?.close();
      if (app.connected) app.send('shutdown');
      if (app.exitCode === null) await exited;
      await rm(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
