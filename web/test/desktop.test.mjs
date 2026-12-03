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
      await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Hook Observatory', exact: true })).toBeVisible();
      await page.goBack();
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
      const unlisted = page.getByRole('navigation', { name: 'Switch workspace' }).getByRole('link', { name: 'Trading' });
      assert.equal(new URL(await unlisted.getAttribute('href')).searchParams.has('id'), false);
      let record = await (await fetch(origins.issuer + '/api/commission?id=' + id)).json();
      const comparison = await fetch(origins.issuer + '/api/commissions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...record.request, issuer: 'issuer2', issuer_wallet: null,
          title: 'Second integration case', token: crypto.randomUUID() }),
      });
      const secondCase = await comparison.json();
      assert.equal(comparison.status, 200, JSON.stringify(secondCase).slice(0, 300));
      await page.goto(origins.issuer + '/desk/trials');
      await page.getByRole('link', {name:'Compare launch pricing and holder proceeds'}).click();
      await page.getByRole('combobox', {name:'Market', exact:true}).selectOption('VITA-FAST/VITA');
      await page.getByRole('combobox', {name:'Holder order'}).selectOption('baselineDepth/sell');
      await expect(page.getByRole('heading', {name:'Only the incumbent filled this order'})).toBeVisible();
      await page.getByRole('combobox', {name:'Holder order'}).selectOption('expandedDepth/sell');
      await page.getByRole('link', {name:'Link to this comparison'}).click();
      await page.waitForURL(current => current.searchParams.get('order') === 'expandedDepth/sell');
      await page.reload();
      await expect(page.getByRole('heading', {name:/incumbent delivered 5\.315426 VITA more/})).toBeVisible();
      const proofPath = await page.getByRole('link', {name:/Inspect signed transactions/}).getAttribute('href');
      const proof = await (await page.request.get(origins.issuer + proofPath)).json();
      assert.equal(proof.order.trials.v4.credit, '102539528358520421145');
      await page.getByRole('link', {name:'← Buyer trials'}).click();
      await page.waitForURL(current => current.pathname === '/desk/trials' && !current.search, {timeout:10000})
        .catch(error => { throw new Error('Return from the comparison ended at ' + page.url(), {cause:error}); });
      await expect(page.getByRole('heading',{name:'Buyer trials',exact:true})).toBeVisible();
      await expect(page.getByLabel('Buyer or team')).toBeVisible();
      await page.getByLabel('Buyer or team').fill('Local integration evaluator');
      await page.getByLabel('Incumbent process or provider').fill('Existing launch service');
      await page.getByLabel('Observer', { exact: true }).fill('Local evaluator');
      await page.getByLabel('Measurement terms').fill('Record both wallet proceeds and operator time for a matched order.');
      for (const [n, caseId, entry] of [[1, id, 'direct_pool'], [2, secondCase.id, 'router_selected']]) {
        await page.getByLabel('Issuer request ' + n).selectOption(caseId);
        await page.getByLabel('Incumbent case ' + n).fill('Baseline ' + n);
        await page.getByLabel('Trader entry for case ' + n).selectOption(entry);
        await page.getByLabel('Minimum output for case ' + n).fill('10000');
      }
      await page.getByRole('button', { name: 'Register trial' }).click();
      await expect(page.getByText(/Trader’s usual router must select the pool/)).toBeVisible();
      await page.reload();
      await expect(page.getByText(/Trader chooses the pool directly/)).toBeVisible();
      await page.getByLabel('Workflow side').selectOption('incumbent');
      await page.getByLabel('Active minutes').fill('2');
      await page.getByLabel('Cost · USD minor units').fill('10');
      await page.getByLabel('Incumbent settlement network identity').fill('local comparison fixture');
      await page.getByLabel('Incumbent output token address').fill('0x' + '1'.repeat(40));
      await page.getByLabel('Output received for the matched order').fill('10001');
      await page.getByRole('button', { name: 'Use registration time through now' }).click();
      await page.getByLabel('Evidence reference').fill('Local UI regression fixture');
      await page.getByLabel('Evidence SHA-256').fill('ab'.repeat(32));
      await page.getByRole('button', { name: 'Save observation' }).click();
      await expect(page.getByText('Observation recorded.')).toBeVisible();
      const buyerTrialId = new URL(page.url()).searchParams.get('id');
      const outside = page.getByRole('region', { name: 'Outside buyer evidence' });
      await expect(outside.getByRole('list').getByText('First purchase', { exact: true })).toBeVisible();
      await outside.getByText('Record an outside result', { exact: true }).click();
      await expect(outside.getByRole('option', { name: 'Second purchase' })).toHaveCount(0);
      await outside.getByLabel('Milestone').selectOption('first_purchase');
      await outside.getByLabel('Registered market').selectOption(id);
      await outside.getByLabel('Payment date and time').fill(await page.evaluate(() => {
        const now = new Date();
        return new Date(+now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 23);
      }));
      await outside.getByLabel('Budget owner').fill('Synthetic acceptance buyer');
      await outside.getByLabel('External chain ID').fill('1');
      await outside.getByLabel('External v4 pool ID').fill('0x' + 'ed'.repeat(32));
      await outside.getByLabel('Amount paid').fill('2500');
      await outside.getByLabel('Budget decision reference').fill('Synthetic budget decision');
      await outside.getByLabel('Agreed service terms reference').fill('Synthetic service terms');
      await outside.getByLabel('Payment evidence reference').fill('Synthetic payment fixture');
      await outside.getByLabel('Evidence SHA-256').fill('dc'.repeat(32));
      assert.deepEqual(await outside.locator('form :invalid').evaluateAll(
        controls => controls.map(control => [control.name, control.validationMessage]),
      ), []);
      await outside.getByRole('button', { name: 'Save outside report' }).click();
      await expect(page.getByText('Outside report recorded.')).toBeVisible();
      await page.reload();
      const trialEvidence = await (await fetch(origins.issuer + '/api/buyer-trial?id=' + buyerTrialId)).json();
      assert.equal(trialEvidence.adoption_evidence[0].verification, 'unverified');
      assert.equal(trialEvidence.adoption_evidence[0].paid_minor, 2500);
      assert.deepEqual(trialEvidence.admitted_external_outcomes, []);
      await outside.getByText('Record an outside result', { exact: true }).click();
      await outside.getByLabel('Milestone').selectOption('second_purchase');
      assert.deepEqual(await outside.getByLabel('Registered market').locator('option').evaluateAll(
        options => options.filter(option => !option.disabled).map(option => option.value),
      ), [secondCase.id]);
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
      const safeWorkspace = page.locator('article').filter({
        has: page.getByRole('heading', { name: 'Safe conversion', exact: true }),
      });
      await safeWorkspace.getByRole('button', { name: 'Start workspace' }).click();
      await safeWorkspace.getByRole('link', { name: 'Open workspace' }).click({ timeout: 60000 });
      await page.getByRole('link', { name: 'Transaction builder' }).click();
      await page.getByRole('combobox')
        .filter({ has: page.getByRole('option', { name: 'Withdraw sponsor inventory' }) })
        .selectOption('withdraw_all');
      await page.getByRole('button', { name: 'Check and prepare' }).click();
      await expect(page.getByText('Awaiting local signatures')).toBeVisible();
      await page.getByRole('button', { name: 'Approve with two local signers and execute' }).click();
      await expect(page.getByText('2 signatures recorded')).toBeVisible();
      await page.getByRole('button', { name: /Threshold approval/ }).click();
      await expect(page.getByText('Safe transaction hash')).toBeVisible();
      await page.getByRole('link', { name: 'Settlement comparison' }).click();
      await expect(page.getByLabel('Settlement path')).toBeVisible();
      await page.getByRole('button', { name: /Owner recovery/ }).click();
      await expect(page.getByText('Shares returned', { exact: true }).first()).toBeVisible();
      await page.goto(origins.issuer + '/desk/rights');
      await page.getByRole('button', { name: 'Check selected rights' }).click();
      await expect(page.getByText('Verify the underlying evidence')).toBeVisible();
      await page.getByLabel('Deployment').selectOption('doppler');
      await page.getByRole('button', { name: 'Protocol dependencies' }).click();
      await page.getByRole('button', { name: /Runtime dependencies/ }).click();
      await expect(page.getByText('0x9982538f41f2ae29ddb9d3d9307010052984fdbb', { exact: true })).toBeVisible();
      await page.goto(origins.issuer + '/desk/connections');
      await page.getByRole('button', { name: 'Open recorded example' }).click();
      await expect(page.getByText('Loss-adjusted exit estimate')).toBeVisible();
      await page.getByRole('button', { name: /Redemption queue/ }).click();
      await expect(page.getByText('Queue manager', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Curve', exact: true }).click();
      await page.getByRole('button', { name: 'Inspect recorded yUSD path' }).click();
      await expect(page.getByText('Inspect provider evidence')).toBeVisible();
      await expect(page.getByRole('region', { name: 'USDC through yUSD', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Arc', exact: true }).click();
      await page.getByRole('button', { name: 'Open recorded example' }).click();
      await expect(page.getByRole('region', { name: 'Known-pool Arc quote' })).toBeVisible();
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
      const switcher = page.getByRole('navigation', { name: 'Switch workspace' });
      const issuerReturn = origins.issuer + '/desk/commission?id=' + id + '&op=launch';
      await page.goto(issuerReturn);
      await switcher.getByRole('link', { name: 'Trading' }).click();
      await page.waitForURL(origins.trader + '/desk/trade?id=' + id + '&from=issuer');
      await page.getByRole('link', { name: 'Use an independent wallet' }).click();
      await page.waitForURL(origins.trader + '/desk/wallet?id=' + id + '&from=issuer');
      await page.reload();
      await switcher.getByRole('link', { name: 'Return to issuer desk' }).click();
      await page.waitForURL(issuerReturn);
      await switcher.getByRole('link', { name: 'Supplier desk' }).click();
      await page.waitForURL(origins.supplier + '/desk/supplier?from=issuer');
      await expect(page.getByText('Open the private invitation URL supplied by the issuer.')).toBeVisible();
      await switcher.getByRole('link', { name: 'Return to issuer desk' }).click();
      await page.waitForURL(issuerReturn);
      await page.getByText('Supplier invitations', { exact: true }).click();
      await page.getByLabel('Supplier label').fill('Navigation test supplier');
      await page.getByLabel('Supplier wallet').fill('0x0000000000000000000000000000000000000123');
      await page.getByRole('button', { name: 'Create supplier invitation' }).click();
      const popup = page.waitForEvent('popup');
      await page.getByRole('link', { name: 'Open private supplier workspace' }).click();
      const invited = await popup;
      await expect(invited.getByRole('heading', { name: 'Invited commission' })).toBeVisible();
      const invitedUrl = new URL(invited.url());
      assert.equal(invitedUrl.origin, origins.supplier);
      assert.equal(invitedUrl.hash, '');
      assert.deepEqual([...invitedUrl.searchParams], [['from', 'issuer']]);
      const invitedNav = invited.getByRole('navigation', { name: 'Switch workspace' });
      assert.equal(new URL(await invitedNav.getByRole('link', { name: 'Trading' }).getAttribute('href')).searchParams.has('id'), false);
      await invitedNav.getByRole('link', { name: 'Return to issuer desk' }).click();
      await invited.waitForURL(origins.issuer + '/desk/market?id=' + id);
      await invited.close();
      await page.goto(origins.issuer + '/desk/market?id=' + id + '&revision=1&lens=authority');
      await page.getByRole('button', { name: /^Revision 2,/ }).click();
      await page.waitForURL((url) => url.searchParams.get('revision') === '2');
      await page.getByRole('button', { name: 'Where are the funds?' }).click();
      await page.waitForURL((url) => url.searchParams.get('lens') === 'capital');
      const graphReturn = page.url();
      await switcher.getByRole('link', { name: 'Trading' }).click();
      await page.waitForURL(origins.trader + '/desk/trade?id=' + id + '&from=issuer');
      await switcher.getByRole('link', { name: 'Return to issuer desk' }).click();
      await page.waitForURL(graphReturn);
      for (const role of ['supplier', 'trader']) {
        const res = await fetch(origins[role] + '/api/workspace/drafts');
        assert.ok([403, 404].includes(res.status));
        assert.equal((await fetch(origins[role] + '/api/commissions')).status, 404);
        assert.equal((await fetch(origins[role] + '/desk/market?id=' + id)).status, 403);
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
