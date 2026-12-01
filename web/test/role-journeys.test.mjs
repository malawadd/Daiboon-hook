import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';
import { Wallet, keccak256, toUtf8Bytes } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { externalPoolQuoteToken, tokenAmount } from '../src/lib/integrations/integration-evidence.mjs';

test('Existing-pool service amounts use the observed currency and its decimals', () => {
  const tokens = {
    token0: { symbol: 'flETH', decimals: 18 },
    token1: { symbol: 'ODAI', decimals: 18 },
  };
  assert.equal(tokenAmount('1234567890123456789', externalPoolQuoteToken('flaunch', tokens)), '1.234567890123456789 flETH');
  assert.equal(tokenAmount('0', tokens.token1), '0 ODAI');
  const doppler = { token0: { symbol: 'IOU', decimals: 18 }, token1: { symbol: 'WETH', decimals: 18 } };
  assert.equal(tokenAmount('1000000000000000', externalPoolQuoteToken('doppler', doppler)), '0.001 WETH');
});

async function localPorts() {
  const listeners = ['issuer', 'supplier', 'trader'].map((role) => [role, createServer().listen(0, '127.0.0.1')]);
  const entries = await Promise.all(listeners.map(async ([role, server]) => {
    await once(server, 'listening');
    return [role, server.address().port];
  }));
  await Promise.all(listeners.map(([, server]) => new Promise((done) => server.close(done))));
  return Object.fromEntries(entries);
}

async function exportedJson(page, buttonName) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: buttonName }).click();
  return JSON.parse(await readFile(await (await download).path(), 'utf-8'));
}

async function attachPacket(page, label, packet) {
  await page.getByLabel(label).setInputFiles({
    name: 'signed.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(packet)),
  });
}

test('Commission, supplier, wallet and incident paths share decisions and canonical receipts', { timeout: 260_000 }, async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'daiboon-role-journeys-'));
  const ports = await localPorts();
  const origins = Object.fromEntries(Object.entries(ports).map(([role, port]) => [role, 'http://127.0.0.1:' + port]));
  const env = {
    ...process.env,
    DAIBOON_CONVEX_DATA_DIR: join(workspace, 'convex'),
    DAIBOON_V14_DATA_DIR: join(workspace, 'v14'),
  };
  for (const [role, port] of Object.entries(ports)) env['DAIBOON_' + role.toUpperCase() + '_PORT'] = String(port);
  for (const key of ['DAIBOON_CONVEX_URL', 'DAIBOON_DESK_KEY', 'DAIBOON_WORKER_KEY', 'DAIBOON_JOURNAL_KEY', 'ORIGIN', 'HOST_HEADER', 'PORT_HEADER'])
    delete env[key];
  const app = spawn(process.execPath, [resolve('scripts/desktop.mjs'), ...(process.env.DAIBOON_TEST_DEV === '1' ? [] : ['--production'])], {
    env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
  });
  let logs = '';
  for (const stream of [app.stdout, app.stderr]) stream.on('data', (chunk) => { logs = (logs + chunk).slice(-8000); });
  const exited = once(app, 'exit');
  let browser;
  try {
    for (let attempt = 0; attempt < 900 && !logs.includes('Daiboon desktop ready'); attempt++) {
      if (app.exitCode !== null) throw new Error(logs);
      await delay(100);
    }
    assert.match(logs, /Daiboon desktop ready/);
    const systemChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
    browser = await chromium.launch({
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(systemChrome) ? systemChrome : undefined),
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const issuer = await context.newPage();
    const issuerSigner = Wallet.createRandom();
    const supplierSigner = Wallet.createRandom();
    const customerSigner = Wallet.createRandom();
    const browserErrors = [];
    context.on('page', (page) => page.on('pageerror', (error) => browserErrors.push(error.message)));
    issuer.on('pageerror', (error) => browserErrors.push(error.message));
    const name = 'Role journey market';
    const supplierName = 'Role journey supplier';
    await issuer.goto(origins.issuer + '/desk/commission?mode=self-serve');
    await issuer.getByLabel('Market name').fill(name);
    await issuer.getByText('Compare spending limits before funding', { exact: true }).click();
    await issuer.getByLabel('Limits to compare').fill('5,10,20');
    await issuer.getByLabel('Holder orders · side, input, minimum proceeds').fill(Array(5).fill('sell 5 4.75').join('\n'));
    const budgetReply = issuer.waitForResponse(r => new URL(r.url()).pathname === '/api/budget-preview', {timeout:125_000});
    await issuer.getByRole('button', { name: 'Compare budgets' }).click();
    const budgets = await (await budgetReply).json();
    assert.deepEqual(budgets.arms.map(arm => arm.orders.filter(order => order.result === 'filled').length), [1,2,4]);
    await expect(issuer.getByText('4 of 5 full orders', {exact:true})).toBeVisible();
    await issuer.getByText('Compare spending limits before funding', { exact: true }).click();
    await issuer.getByLabel('Customer conversion objective').fill('Buy and sell a synthetic instrument.');
    await issuer.getByLabel('Reference price or source').fill('One dUSD per asset for this exercise.');
    await issuer.getByLabel('Issuer wallet for signed terms').fill(issuerSigner.address);
    await issuer.getByRole('button', { name: 'Compare offers' }).click();
    await issuer.waitForURL((current) => current.searchParams.has('id'), { timeout: 30_000 });
    const id = new URL(issuer.url()).searchParams.get('id');
    await expect(issuer.getByRole('region', { name: 'Commissioning progress' })).toContainText('The issuer can invite a supplier. The curator reviews');

    await issuer.getByText('Supplier invitations', { exact: true }).click();
    await issuer.getByLabel('Supplier label').fill(supplierName);
    await issuer.getByLabel('Supplier wallet').fill(supplierSigner.address);
    await issuer.getByRole('button', { name: 'Create supplier invitation' }).click();
    const invitation = issuer.getByRole('link', { name: 'Open private supplier workspace' });
    await expect(invitation).toBeVisible();
    const supplier = await context.newPage();
    const supplierEntry = await invitation.getAttribute('href');
    await supplier.goto(supplierEntry);
    assert.equal(new URL(supplier.url()).origin, origins.supplier);
    await supplier.getByLabel('Offer name').fill(supplierName);
    await supplier.getByLabel('Author or business name').fill(supplierName);
    await supplier.getByLabel('Operating policy').fill('Supply the approved range during the funded term.');
    await supplier.getByRole('button', { name: 'Prepare offer for signature' }).click();
    const offerMessage = await supplier.locator('pre').first().innerText();
    await supplier.getByLabel('Personal-sign signature', { exact: true }).fill(await supplierSigner.signMessage(offerMessage));
    await supplier.getByRole('button', { name: 'Submit signed offer' }).click();
    await expect(supplier.getByRole('region', { name: 'Supplier appointment' })).toContainText('The curator reviews');

    await issuer.goto(origins.issuer + '/desk/operations?id=' + id + '&view=offers&offer=custom_supplier');
    await issuer.getByLabel('Curator rationale').fill('Signed offer meets the duration, price and exit rights.');
    await issuer.getByRole('button', { name: 'Approve this offer revision' }).click();
    await issuer.getByRole('link', { name: 'Issuer selection for this offer' }).click();
    await issuer.getByRole('button', { name: 'Select this offer', exact: true }).click();
    await issuer.getByRole('link', { name: 'Open issuer signer' }).click();

    async function approveIssuer() {
      await issuer.getByRole('button', { name: 'Prepare issuer message' }).click();
      const message = await issuer.locator('pre').first().innerText();
      await issuer.getByLabel('Personal-sign signature').fill(await issuerSigner.signMessage(message));
      await issuer.getByRole('button', { name: 'Verify signature' }).click();
      await expect(issuer.getByRole('region', { name: 'Issuer decision' })).toContainText('The signature is verified');
      await issuer.getByRole('button', { name: 'Execute signed decision' }).click();
      await expect(issuer.getByText('Signed issuer decision recorded on the private chain.')).toBeVisible({ timeout: 45_000 });
      await issuer.getByRole('link', { name: 'Back to commission' }).click();
    }
    await approveIssuer();
    await expect(issuer.getByRole('heading', { name: 'Supplier signature required' })).toBeVisible();
    await supplier.getByRole('button', { name: 'Refresh', exact: true }).click();

    async function settleSupplier(action) {
      await supplier.getByLabel('Provider action').selectOption(action);
      if (action === 'operate') await supplier.getByLabel('Reason for the operation').fill('Provide live depth for the wallet order.');
      await supplier.getByRole('button', { name: 'Prepare supplier transaction' }).click();
      const intent = await exportedJson(supplier, 'Download unsigned transaction');
      assert.equal(intent.step, action);
      await supplier.getByLabel('Raw signed transaction').fill(await supplierSigner.signTransaction(intent.unsignedTransaction));
      await supplier.getByRole('button', { name: 'Relay signed transaction' }).click();
      await expect(supplier.getByText('Supplier transaction confirmed on the private chain.')).toBeVisible({ timeout: 40_000 });
    }
    await settleSupplier('accept_agreement');
    await settleSupplier('accept_mandate');
    await issuer.getByRole('button', { name: 'Reload record' }).click();
    await issuer.getByRole('button', { name: 'Accept provider terms', exact: true }).click();
    await issuer.getByRole('button', { name: 'Open the market', exact: true }).click();
    await expect(issuer.getByRole('region', { name: 'Commissioning progress' })).toContainText('maintain provider coverage');
    await supplier.getByRole('button', { name: 'Refresh', exact: true }).click();
    await settleSupplier('operate');

    const agreementReceipt = supplier.getByRole('button', { name: /Accept service agreement/ });
    const supplierReceipt = supplier.getByRole('dialog', { name: 'Supplier receipt' });
    await agreementReceipt.scrollIntoViewIfNeeded();
    await agreementReceipt.focus();
    const agreementScroll = await supplier.evaluate(() => window.scrollY);
    let releaseReceiptLookup;
    const receiptLookup = new Promise((resolve) => { releaseReceiptLookup = resolve; });
    await supplier.route('**/api/supplier-receipt?hash=*', async (route) => {
      await receiptLookup;
      await route.continue();
    }, { times: 1 });
    try {
      await agreementReceipt.press('Enter');
      await expect(supplierReceipt).toBeInViewport({ ratio: 0.98 });
      await expect(supplierReceipt.getByRole('status')).toContainText('Verifying the private-chain receipt');
    } finally {
      releaseReceiptLookup();
    }
    const supplierProof = supplierReceipt.getByRole('region', { name: 'Verified private-chain receipt' });
    await expect(supplierProof).toContainText('Escrow agreement accepted');
    await supplierReceipt.getByText('Source transaction and logs', { exact: true }).click();
    await expect(supplierReceipt.locator('pre')).toContainText('"status": "0x1"');
    await supplier.keyboard.press('Escape');
    await expect(supplierReceipt).toBeHidden();
    await expect(agreementReceipt).toBeFocused();
    await expect.poll(() => supplier.evaluate(() => window.scrollY)).toBe(agreementScroll);

    const receiptHash = supplier.getByLabel('Transaction hash', { exact: true });
    await receiptHash.fill('0x' + '00'.repeat(32));
    const verifyScroll = await supplier.evaluate(() => window.scrollY);
    await receiptHash.press('Enter');
    await expect(supplierReceipt.getByRole('alert')).toContainText('No matching supplier receipt');
    await supplierReceipt.getByRole('button', { name: 'Back to receipts' }).click();
    await expect(supplierReceipt).toBeHidden();
    await expect(receiptHash).toBeFocused();
    await expect.poll(() => supplier.evaluate(() => window.scrollY)).toBe(verifyScroll);

    const trader = await context.newPage();
    const catalogue = await (await trader.request.get(origins.trader + '/api/trader-markets')).json();
    const listed = catalogue.markets.find(entry => entry.id === id);
    const buyPair = new URLSearchParams({network: listed.network, token_in: listed.quote_token, token_out: listed.asset});
    await trader.goto(origins.trader + '/desk/trade?' + buyPair);
    await expect(trader.getByRole('heading', { name: 'Open markets for this pair' })).toBeVisible();
    await trader.getByRole('link', { name }).click();
    await expect(trader.getByLabel('Direction')).toHaveValue('quote_to_asset');
    await trader.getByLabel(/Exact input/).fill('5');
    const pairQuote = trader.waitForResponse(response => new URL(response.url()).pathname === '/api/trader-quote');
    await trader.getByRole('button', { name: 'Request live quote' }).click();
    const selectedQuote = await (await pairQuote).json();
    assert.equal(selectedQuote.status, 'quoted');
    assert.equal(selectedQuote.pool_id, listed.pool_id);
    assert.equal(selectedQuote.token_in, listed.quote_token.toLowerCase());
    async function checkHolder(page, minimum, blockHash) {
      const panel = page.getByRole('region', { name: 'Holder execution check' });
      await panel.getByLabel('Side to check').selectOption('quote_to_asset');
      await panel.getByLabel('Holder order size', { exact: false }).fill('5');
      await panel.getByLabel('Minimum proceeds', { exact: false }).fill(minimum);
      if (blockHash) {
        await panel.getByText('Wallet and historical block', { exact: true }).click();
        await panel.getByLabel('Block hash', { exact: true }).fill(blockHash);
      }
      const reply = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('service-check'));
      await panel.getByRole('button', { name: 'Check holder execution' }).click();
      const observation = await (await reply).json();
      await expect(panel.getByRole('status')).toContainText(minimum === '1'
        ? 'The full order met the minimum.' : 'The full order returned less than the minimum.');
      assert.equal(observation.evidence, 'block_simulation');
      assert.equal(observation.pool_id, listed.pool_id);
      return observation;
    }
    const observed = await checkHolder(trader, '1');
    await trader.getByRole('button', { name: 'Pin block to compare' }).click();
    await trader.getByRole('button', { name: 'Check holder execution' }).click();
    await expect(trader.getByText('Pinned observation', { exact: true })).toBeVisible();
    await issuer.goto(origins.issuer + '/desk/operations?id=' + id + '&view=execution');
    const missed = await checkHolder(issuer, '100', observed.block_hash);
    const scoped = await checkHolder(supplier, '1', observed.block_hash);
    assert.equal(missed.code, 'BELOW_MINIMUM');
    assert.equal(scoped.amount_out, observed.amount_out);
    assert.equal(scoped.block_hash, missed.block_hash);
    const historyPanel = trader.getByRole('region', { name: 'Holder execution check' });
    await historyPanel.getByText('Check this order across a period', { exact: true }).click();
    await historyPanel.getByLabel('First block').fill(String(observed.block - 3));
    await historyPanel.getByLabel('Last block').fill(String(observed.block));
    await historyPanel.getByLabel('Number of samples').fill('4');
    const historyReply = trader.waitForResponse(r => new URL(r.url()).pathname.endsWith('service-check'));
    await historyPanel.getByRole('button', {name:'Sample holder coverage'}).click();
    const history = await (await historyReply).json();
    assert.equal(history.evidence, 'sampled_block_simulations');
    assert.equal(keccak256(toUtf8Bytes(history.preimage)), history.digest);
    assert.deepEqual(JSON.parse(history.preimage).samples, history.samples);
    assert.deepEqual(history.samples.map(sample => sample.block), [-3,-2,-1,0].map(offset => observed.block + offset));
    assert.equal(history.samples.at(-1).amount_out, observed.amount_out);
    assert.equal(history.samples.at(-1).block_hash, observed.block_hash);
    await expect(historyPanel.locator('li')).toHaveCount(4);
    const supplierEndpoint = origins.supplier + '/api/supplier-service-check';
    const accessProbe = { id: '0'.repeat(32), direction: 'asset_to_quote', amount: '1', minimum_out: '1' };
    assert.equal((await supplier.request.post(supplierEndpoint, { headers: { Origin: origins.supplier }, data: accessProbe })).status(), 403);
    const outsideInvitation = await supplier.request.post(supplierEndpoint, {
      headers: { Origin: origins.supplier, Authorization: 'Bearer ' + new URL(supplierEntry, origins.supplier).hash.slice(1) }, data: accessProbe,
    });
    assert.equal(outsideInvitation.status(), 403);
    assert.match((await outsideInvitation.json()).error, /invitation does not cover/i);
    await trader.getByRole('link', { name: 'Use an independent wallet' }).click();
    await trader.waitForURL(current => current.pathname === '/desk/wallet');
    assert.equal(new URL(trader.url()).searchParams.get('token_in')?.toLowerCase(), listed.quote_token.toLowerCase());
    await trader.getByRole('link', { name: 'Back to market' }).click();
    await trader.waitForURL(current => current.pathname === '/desk/trade');
    await expect(trader.getByLabel('Direction')).toHaveValue('quote_to_asset');
    const unmatched = new URLSearchParams(buyPair);
    unmatched.set('network', '0x' + '01'.repeat(32));
    await trader.goto(origins.trader + '/desk/trade?' + unmatched);
    await expect(trader.getByText('No open market serves this pair on this network.')).toBeVisible();
    unmatched.set('id', id);
    await trader.goto(origins.trader + '/desk/trade?' + unmatched);
    await expect(trader.getByRole('alert')).toContainText('does not serve the network and token pair');
    await expect(trader.getByRole('button', { name: 'Request live quote' })).toHaveCount(0);
    await trader.goto(origins.trader + '/desk/wallet');
    await trader.getByRole('link', { name }).click();
    await trader.waitForURL((current) => current.searchParams.get('id') === id);
    assert.equal(new URL(trader.url()).pathname, '/desk/wallet');
    await trader.getByRole('link', { name: 'Back to market' }).click();
    await trader.getByLabel('Direction').selectOption('quote_to_asset');
    await trader.getByLabel(/Exact input/).fill('10');
    await trader.getByRole('button', { name: 'Request live quote' }).click();
    await trader.getByLabel(/Minimum output/).fill('1');
    await trader.getByRole('link', { name: 'Use an independent wallet' }).click();
    await trader.getByLabel('Public test wallet address').fill(customerSigner.address);
    await trader.getByRole('button', { name: 'Load customer wallet' }).click();
    const descriptor = await exportedJson(trader, 'Download market descriptor');
    await attachPacket(trader, 'Signed faucet JSON', {
      wallet: descriptor.customer, signature: await customerSigner.signMessage(descriptor.faucetMessage),
    });
    await trader.getByRole('button', { name: 'Request test funds' }).click();
    await expect(trader.getByLabel(/Exact input/)).toHaveValue('10');
    await expect(trader.getByLabel(/Minimum output/)).toHaveValue('1');
    await expect(trader.getByText(/Example wallet quote at block/)).toContainText('expires');
    for (const step of ['approve', 'swap']) {
      if (step === 'swap') {
        // The backend prepares an otherwise valid ticket for a weaker minimum.
        // The holder's original input must survive the refusal and retry.
        await trader.route('**/api/customer-wallet/prepare', async route => {
          const response = await route.fetch({postData:{...route.request().postDataJSON(),minimum_out:'999999'}});
          await route.fulfill({response});
        }, {times:1});
        await trader.getByRole('button', { name: 'Prepare wallet transaction' }).click();
        await expect(trader.getByRole('alert')).toContainText('does not meet your order');
        await expect(trader.getByRole('button', { name: 'Download signing ticket' })).toHaveCount(0);
        await expect(trader.getByLabel(/Minimum output/)).toHaveValue('1');
      }
      await trader.getByRole('button', { name: 'Prepare wallet transaction' }).click();
      const intent = await exportedJson(trader, 'Download signing ticket');
      assert.equal(intent.step, step);
      assert.equal(intent.amount, '10000000');
      assert.equal(intent.customer, customerSigner.address);
      assert.equal(intent.direction, 'quoteIn');
      if (step === 'swap') {
        assert.equal(intent.minimum, '1000000');
        await expect(trader.getByText('Minimum enforced by the transaction')).toBeVisible();
      }
      await attachPacket(trader, 'Signed transaction packet', {
        wallet: intent.customer, intent_id: intent.id,
        raw_transaction: await customerSigner.signTransaction(intent.unsignedTransaction),
      });
      await expect(trader.getByText(/Signed packet attached/)).toBeVisible();
      await trader.getByRole('button', { name: 'Relay signed transaction' }).click();
      await expect(step === 'approve' ? trader.getByText(/Exact allowance confirmed/) : trader.getByRole('heading', { name: 'Verified transfer' })).toBeVisible({ timeout: 40_000 });
    }
    await trader.getByRole('link', { name: 'Open receipt view' }).click();
    await trader.waitForURL((current) => current.searchParams.has('receipt'));
    await trader.reload();
    const receipt = trader.getByRole('region', { name: 'Confirmed order receipt' });
    await expect(receipt).toContainText('10 dUSD');
    await expect(receipt).toContainText(customerSigner.address);
    await expect(receipt).toContainText('Signed swap deadline');
    await expect(trader.getByLabel(/Exact input/)).toHaveCount(0);
    assert.ok(!trader.url().includes(customerSigner.address));
    const fresh = await browser.newPage();
    try {
      await fresh.goto(trader.url());
      await expect(fresh.getByText(/Load the public address that signed this order/)).toBeVisible();
      await fresh.getByLabel('Public test wallet address').fill(customerSigner.address);
      await fresh.getByRole('button', { name: 'Load customer wallet' }).click();
      await expect(fresh.getByRole('region', { name: 'Confirmed order receipt' })).toContainText(customerSigner.address);
    } finally { await fresh.close(); }
    await trader.getByRole('link', { name: 'Back to order ticket' }).click();
    await expect(trader.getByLabel(/Exact input/)).toHaveValue('10');

    await issuer.goto(origins.issuer + '/desk/operations?id=' + id + '&view=cases');
    await issuer.getByRole('button', { name: 'Open a case' }).click();
    await issuer.getByLabel('Case title').fill('Unreachable active operator');
    await issuer.getByLabel('Recorded by').fill('Incident desk');
    await issuer.getByLabel('Note or remedy').fill('The active operator reported an interruption.');
    await issuer.getByRole('button', { name: 'Create case' }).click();
    await expect(issuer.getByRole('region', { name: 'Incident progression' })).toContainText('Assign the incident');
    const caseHref = await issuer.getByRole('link', { name: 'Open this incident directly' }).getAttribute('href');
    await issuer.getByLabel('Assign to').fill('Coverage lead');
    await issuer.getByLabel('Recorded by').fill('Incident desk');
    await issuer.getByLabel('Note or remedy').fill('Coverage lead is responsible for restoring service.');
    await issuer.getByRole('button', { name: 'Save case update' }).click();
    await expect(issuer.getByRole('region', { name: 'Incident progression' })).toContainText('Acknowledge the issue');
    await issuer.getByLabel('Recorded by').fill('Coverage lead');
    await issuer.getByLabel('Note or remedy').fill('Active operator is unavailable.');
    await issuer.getByRole('button', { name: 'Save case update' }).click();
    await expect(issuer.getByRole('region', { name: 'Incident progression' })).toContainText('Record the remedy');
    await issuer.getByText('Report an operator outage', { exact: true }).click();
    await issuer.getByLabel('Issuer outage reason').fill('Operator unavailable during the synthetic exercise.');
    await issuer.getByRole('button', { name: 'Record issuer outage' }).click();
    await issuer.getByRole('link', { name: 'Review issuer handover' }).click();
    await issuer.getByRole('link', { name: 'Open issuer signer' }).click();
    await approveIssuer();
    await issuer.getByRole('link', { name: 'Return to incident' }).click();
    await issuer.waitForURL(origins.issuer + caseHref);
    assert.equal(new URL(issuer.url()).pathname + new URL(issuer.url()).search, caseHref);
    await expect(issuer.getByRole('heading', { name: 'Standby activation recorded' })).toBeVisible();
    await expect(issuer.getByRole('link', { name: /Inspect activation receipt/ }).first()).toBeVisible();
    await supplier.getByRole('button', { name: 'Refresh', exact: true }).click();
    const supplierAppointment = supplier.getByRole('region', { name: 'Supplier appointment' });
    await expect(supplierAppointment).toContainText('Former supplier');
    await expect(supplierAppointment).toContainText('Operating authority has passed to another operator.');
    assert.deepEqual(browserErrors, []);
  } catch (error) {
    throw new Error(error.message + '\n' + logs, { cause: error });
  } finally {
    await browser?.close();
    if (app.connected) app.send('shutdown');
    if (app.exitCode === null) await exited;
    await rm(workspace, { recursive: true, force: true, maxRetries: 5 });
  }
});
