import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { AEGIS, ETH_CREATOR, INK_FEE } from '../../dashboard/atlas/research-case-collect.mjs';

const origin = new URL(process.env.DAIBOON_DASHBOARD_URL || 'http://127.0.0.1:5193');
if (!['127.0.0.1', 'localhost'].includes(origin.hostname)) throw new Error('Use a local dashboard');
const screenshotDirectory = process.env.DAIBOON_DASHBOARD_SCREENSHOTS;
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const browserOptions = { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(edge) ? edge : undefined) };
const desktop = { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' };
const urlFor = (parameters = {}) => new URL('/dashboard?' + new URLSearchParams(parameters), origin).href;
const api = (parameters) => new URL('/api/dashboard?' + new URLSearchParams(parameters), origin).href;

async function get(page, parameters, status = 200) {
  const response = await page.request.get(api(parameters), { timeout: 30_000 });
  assert.equal(response.status(), status);
  return response.json();
}

async function capture(page, name) {
  if (!screenshotDirectory) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(screenshotDirectory, `daiboon-atlas-${name}.png`) });
}

function completed(status) {
  if (process.env.DAIBOON_DASHBOARD_TEST_SNAPSHOT) {
    const target = status.editions.find(edition => edition.id === process.env.DAIBOON_DASHBOARD_TEST_SNAPSHOT);
    assert.ok(target && ['draft', 'published'].includes(target.status), 'The requested test edition must be complete');
    return target;
  }
  return status.published || status.editions?.find((edition) => edition.status === 'draft');
}

test('a keyboard reader at 200% browser zoom can follow a value flow to its exact local log', { timeout: 75_000 }, async t => {
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const context = await chromium.launchPersistentContext('', {
    executablePath: process.env.PLAYWRIGHT_CHROME_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined),
    headless: true, viewport: null, args: ['--window-size=1440,980'],
  });
  try {
    const settings = await context.newPage();
    await settings.goto('chrome://settings/appearance');
    await settings.locator('#zoomLevel').selectOption('2');
    const page = await context.newPage();
    await settings.close();
    const external = [];
    await page.route(/^https?:/, route => {
      if (new URL(route.request().url()).origin === origin.origin) return route.continue();
      external.push(route.request().url());
      return route.abort();
    });
    const edition = completed(await get(page, { atlas: '1', view: 'operations' }));
    if (!edition) return t.skip('No complete edition has been built.');
    const params = { view: 'hook', snapshot: edition.id, chain: '57073', address: INK_FEE };
    const source = await page.request.get(api({ ...params, atlas: '1' }));
    if (source.status() === 404) return t.skip('The Ink deployment falls outside this cohort.');
    assert.equal(source.status(), 200);
    if (!(await source.json()).dossier.cases.some(receipt => receipt.txHash === '0x29a6c0d0d5dd31bf172c73635fd87f491eb65e32642f5c38cb2be0125c1866ab')) return t.skip('This edition predates the split receipt.');
    await page.goto(urlFor(params));
    const zoom = await page.evaluate(() => ({ width: innerWidth, dpr: devicePixelRatio, pageWidth: document.documentElement.scrollWidth }));
    assert.ok(zoom.width <= 740 && zoom.dpr >= 2 && zoom.pageWidth <= zoom.width + 1, JSON.stringify(zoom));
    const payment = page.getByRole('group', { name: 'Gross output split' }).first().locator('a[href*="log=111"]');
    await payment.press('Enter');
    const log = page.locator('#evidence-log-111');
    await expect(log).toBeFocused();
    await expect(page.locator('details[data-log-index="111"]')).toContainText('1081177766928');
    await expect.poll(() => log.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight;
    })).toBe(true);
    assert.deepEqual(external, []);
    if (screenshotDirectory) {
      // Capture the compositor surface. A CSS-pixel clip at native zoom can
      // sample below the viewport after the inspector has scrolled to its log.
      await page.evaluate(() => document.fonts.ready);
      const cdp = await context.newCDPSession(page);
      const frame = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
      await writeFile(join(screenshotDirectory, 'daiboon-atlas-ink-200-percent.png'), Buffer.from(frame.data, 'base64'));
    }
  } finally { await context.close(); }
});

test('an observed hook credit opens the exact PoolManager mint in the pinned edition', {timeout:60_000}, async t=>{
  const browser=await chromium.launch(browserOptions);
  try{
    const page=await browser.newPage(desktop);
    const current=completed(await get(page,{atlas:'1',view:'operations'}));
    if(!current)return t.skip('No complete edition has been built.');
    const params={snapshot:current.id,view:'hook',chain:'99901',address:'0x00c002cdae688f39a90cf2ad74c59421c9502acc'};
    const response=await page.request.get(api({...params,atlas:'1'}));
    if(response.status()===404)return t.skip('This edition has a different deployment cohort.');
    assert.equal(response.status(),200);
    const packet=await response.json();
    if(!packet.elysiumClaimArchive)return t.skip('This edition predates the Elysium credit backfill.');
    await page.goto(urlFor(params));
    const movement=page.getByRole('region',{name:'Observed fee and reward movement'});
    await expect(movement.getByRole('heading',{name:'Claim credited to the hook'})).toBeVisible();
    const credit=movement.getByRole('link',{name:/ERC-6909 mint · Log #/});
    const target=new URL(await credit.getAttribute('href'),origin);
    const logIndex=Number(target.searchParams.get('log'));
    const receipt=packet.dossier.cases.find(row=>'receipt:'+row.id===target.searchParams.get('proof'));
    const original=receipt?.logs.find(row=>row.logIndex===logIndex);
    assert.equal(original?.event,'PoolManager ERC-6909 mint');
    assert.equal(original.decoded.recipient,params.address);
    assert.ok(BigInt(original.decoded.amountRaw)>0n);
    await credit.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(target.href);
    await expect(page.locator('#evidence-log-'+logIndex)).toBeFocused();
    await expect(page.locator('details[data-log-index="'+logIndex+'"]')).toHaveAttribute('open','');
  }finally{await browser.close();}
});

test('the atlas renders the selected complete edition before JavaScript runs', { timeout: 75_000 }, async () => {
  const browser = await chromium.launch(browserOptions);
  try {
    const page = await browser.newPage({ ...desktop, javaScriptEnabled: false });
    const current = await get(page, { view: 'operations', atlas: '1' });
    const edition = completed(current);
    const requests = [];
    page.on('request', (request) => { if (new URL(request.url()).pathname === '/api/dashboard') requests.push(request.url()); });
    const response = await page.goto(process.env.DAIBOON_DASHBOARD_TEST_SNAPSHOT
      ? urlFor({ snapshot: edition.id }) : new URL('/dashboard', origin).href);
    assert.equal(response.status(), 200);
    await expect(page.getByRole('heading', { name: 'Hook Evidence Atlas', level: 1 })).toBeVisible();
    const workspaceLinks = page.getByRole('navigation', { name: 'Daiboon workspaces' });
    await expect(workspaceLinks.getByRole('link', { name: 'Desk' })).toHaveAttribute('href', /\/desk\/portfolio$/);
    await expect(workspaceLinks.getByRole('link', { name: 'Demo' })).toHaveAttribute('href', '/demo');
    await expect(page.getByText('Reading the index', { exact: true })).toHaveCount(0);
    if (edition?.counts?.hooks) {
      await expect(page.getByRole('region', { name: 'Deployment dossier' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Evidence inspector' })).toBeVisible();
      await expect(page.getByRole('navigation', { name: 'Indexed activity views' }).getByRole('link', { name: 'Coverage' })).toHaveAttribute('href', new RegExp(`snapshot=${edition.id}`));
      if (!current.published) await expect(page.getByText('Draft preview', { exact: true }).first()).toBeVisible();
    } else {
      await expect(page.getByRole('heading', { name: 'No atlas edition available' })).toBeVisible();
    }
    assert.deepEqual(requests, []);
    await capture(page, 'overview');
  } finally {
    await browser.close();
  }
});

test('the discovery matrix compares two deployments and restores the filtered reading position', { timeout: 95_000 }, async (context) => {
  const browser = await chromium.launch(browserOptions);
  try {
    const page = await browser.newPage(desktop);
    const errors = [];
    const requests = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => { if (new URL(request.url()).pathname === '/api/dashboard') requests.push(request.url()); });
    const status = await get(page, { view: 'operations', atlas: '1' });
    const edition = completed(status);
    await page.goto(urlFor({ view: 'operations' }));
    await expect(page.getByRole('heading', { name: 'Edition operations' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Edition history' })).toBeVisible();
    const forbidden = await page.request.post(api({ view: 'operations' }), {
      headers: { origin: 'https://cross-origin.invalid' }, data: { action: 'build' },
    });
    assert.equal(forbidden.status(), 403);
    const invalidForm = await page.request.post(urlFor({ view: 'operations' }) + '&/edition', {
      headers: { origin: origin.origin }, form: { command: 'read' },
    });
    assert.equal(invalidForm.status(), 400);
    assert.match(await invalidForm.text(), /Choose an edition action/);
    if (!edition || edition.counts?.hooks < 2) return context.skip('A complete edition with two deployments is needed for matrix interactions.');

    await page.goto(urlFor({ view: 'matrix', snapshot: edition.id }));
    await expect(page.getByRole('heading', { name: 'Mechanism-by-deployment matrix' })).toBeVisible();
    await expect(page.locator('[data-dashboard-ready]')).toHaveAttribute('data-dashboard-ready', 'true');
    const rowLinks = page.getByRole('rowheader').getByRole('link');
    const firstIdentity = new URL(await rowLinks.nth(0).getAttribute('href'), origin).searchParams;
    const secondIdentity = new URL(await rowLinks.nth(1).getAttribute('href'), origin).searchParams;
    await capture(page, 'matrix');
    const first = page.getByRole('button', { name: /^Select .+ for comparison$/ }).first();
    await first.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('1 of 2 selected', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Remove .+ for comparison$/ })).toBeFocused();
    await page.getByRole('searchbox', { name: 'Hook name or address' }).fill(secondIdentity.get('address'));
    await page.getByRole('button', { name: 'Filter matrix' }).click();
    await expect(page).toHaveURL(new RegExp(`q=${secondIdentity.get('address')}`));
    await page.getByRole('button', { name: /^Select .+ for comparison$/ }).first().click();
    await expect(page.getByText('2 of 2 selected', { exact: true })).toBeVisible();
    const matrixUrl = page.url();
    const selected = new URL(matrixUrl).searchParams;
    assert.equal(selected.get('snapshot'), edition.id);
    assert.equal(selected.get('left'), `${firstIdentity.get('chain')}:${firstIdentity.get('address')}`);
    assert.equal(selected.get('right'), `${secondIdentity.get('chain')}:${secondIdentity.get('address')}`);
    await page.getByRole('link', { name: 'Compare selected' }).click();
    await expect(page.getByRole('heading', { name: 'Compare deployments' })).toBeVisible();
    await expect(page.locator('.ha-deployment-copy h2')).toHaveCount(2);
    await expect(page.getByRole('heading', { name: 'Evidence timeline' })).toBeVisible();
    await capture(page, 'compare');

    await page.goto(matrixUrl);
    await expect(page.locator('[data-dashboard-ready]')).toHaveAttribute('data-dashboard-ready', 'true');
    const [chain, address] = selected.get('left').split(':');
    await page.getByRole('searchbox', { name: 'Hook name or address' }).fill(address);
    await page.getByRole('button', { name: 'Filter matrix' }).click();
    await expect(page).toHaveURL(new RegExp(`q=${address}`));
    const source = page.getByRole('rowheader').getByRole('link').first();
    await source.evaluate((anchor) => anchor.scrollIntoView({ block: 'center' }));
    await source.focus();
    const filtered = page.url();
    const scroll = await page.evaluate(() => scrollY);
    await source.click();
    await expect(page).toHaveURL(new RegExp(`chain=${chain}.*address=${address}`));
    await expect(page.getByRole('heading', { name: 'Deployment dossier', level: 1 })).toBeVisible();
    await page.getByRole('link', { name: 'Back to previous view' }).click();
    await expect(page).toHaveURL(filtered);
    await expect(source).toBeFocused();
    await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(scroll, 0);
    const family = page.locator('.ha-matrix-value[data-mechanism=family]').first();
    if (await family.count()) {
      await family.click();
      await expect(page.getByRole('link', { name: 'Remove mechanism filter' })).toBeVisible();
      assert.match(new URL(page.url()).searchParams.get('mechanism'), /^family:/);
      assert.equal(new URL(page.url()).searchParams.get('left'), selected.get('left'));
    }

    await page.setViewportSize({ width: 720, height: 620 });
    await page.goto(urlFor({ view: 'compare', snapshot: edition.id, left: selected.get('left'), right: selected.get('right') }));
    await expect(page.locator('.ha-deployment-copy h2')).toHaveCount(2);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 720, '200% desktop zoom width must avoid document-level horizontal overflow');
    await capture(page, 'compare-zoom');
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('exact receipt logs and captured index views retain the same edition', { timeout: 100_000 }, async (context) => {
  const browser = await chromium.launch(browserOptions);
  try {
    const page = await browser.newPage(desktop);
    const status = await get(page, { view: 'operations', atlas: '1' });
    const edition = completed(status);
    if (!edition) return context.skip('A complete edition is needed to inspect captured research.');

    const candidates = [[57073, INK_FEE], [1, ETH_CREATOR], [8453, AEGIS]];
    const requests = await Promise.all(candidates.map(async ([chain, address]) => {
      const response = await page.request.get(api({ view: 'hook', chain, address, snapshot: edition.id }));
      assert.ok([200, 404].includes(response.status()));
      if(response.ok()&&edition.status==='published')assert.match(response.headers()['cache-control']??'',/private, max-age=/);
      return response.ok() ? response.json() : null;
    }));
    const witness = requests.flatMap((item) => item?.dossier ? [item.dossier] : [])
      .find((dossier) => dossier.cases?.some((receipt) => receipt.flows?.some((flow) => flow.logIndexes?.length)));
    if (witness) {
      const transaction = witness.cases.find((receipt) => receipt.flows?.some((flow) => flow.logIndexes?.length));
      const log = transaction.flows.find((flow) => flow.logIndexes?.length).logIndexes[0];
      await page.goto(urlFor({ view: 'hook', snapshot: edition.id, chain: witness.deployment.chainId, address: witness.deployment.address }));
      await expect(page.locator('[data-dashboard-ready]')).toHaveAttribute('data-dashboard-ready', 'true');
      await page.setViewportSize({ width: 720, height: 520 });
      const flow = page.getByRole('region', { name: 'Where rewards go' });
      const matchingLog = flow.getByRole('link', { name: `#${log}`, exact: true }).first();
      await matchingLog.press('Enter');
      const inspector = page.getByRole('complementary', { name: 'Evidence inspector' });
      await expect(inspector.getByRole('heading', { name: transaction.title })).toBeVisible();
      await expect(inspector.getByText(transaction.txHash, { exact: true })).toBeVisible();
      await expect(inspector.locator('details[open] > summary').filter({ hasText: `#${log}` })).toHaveCount(1);
      const exactLog = inspector.locator(`[data-log-index="${log}"] > summary`);
      await expect(exactLog).toBeFocused();
      if(transaction.txHash==='0x29a6c0d0d5dd31bf172c73635fd87f491eb65e32642f5c38cb2be0125c1866ab'){
        const original=inspector.locator('[data-log-index="110"]');
        await expect(original).toContainText('Gross swap output');
        await expect(original).toContainText('432471106771278');
        await expect(original).not.toContainText('1081177766928');
        await expect(inspector.locator('[data-log-index="111"]')).toContainText('1081177766928');
        await expect(inspector.locator('[data-log-index="113"]')).toContainText('431389929004350');
      }
      await expect.poll(() => exactLog.evaluate((summary) => {
        const next = summary.nextElementSibling?.getBoundingClientRect();
        return (next?.top ?? innerHeight) < innerHeight - 60;
      })).toBe(true);
      assert.equal(new URL(page.url()).searchParams.get('snapshot'), edition.id);
      assert.equal(new URL(page.url()).searchParams.get('log'), String(log));
      await expect(page.getByRole('heading', { name: 'Relationships' })).toBeVisible();
      await capture(page, 'evidence');
      const around=page.getByRole('link',{name:/^Compare periods around /}).first();
      if(await around.count()){
        await around.press('Enter');
        const comparison=page.getByLabel('Compare evidence around selected observation');
        await expect(comparison.getByRole('heading',{name:'At the selected time'})).toBeVisible();
        assert.equal(new URL(page.url()).searchParams.get('snapshot'),edition.id);
        await comparison.getByRole('link',{name:'Return to full timeline'}).click();
        await expect(page).toHaveURL(/#atlas-timeline$/);
      }
      await page.setViewportSize(desktop.viewport);
    } else {
      context.diagnostic('This edition has no retained economic receipt for the three representative deployments.');
    }

    const initialization = requests.flatMap((record) => record?.pools || []).find((pool) => pool.id);
    if (initialization) {
      const receiptReads = [];
      page.on('request', (request) => {
        const query = new URL(request.url()).searchParams;
        if (query.get('raw') === '1' || query.get('reserves') === '1') receiptReads.push(query);
      });
      await page.goto(urlFor({ view: 'evidence', snapshot: edition.id, id: initialization.id }));
      await expect(page.locator('[data-dashboard-ready]')).toHaveAttribute('data-dashboard-ready', 'true');
      await expect(page.getByRole('heading', { name: 'On-chain receipt', level: 1 })).toBeVisible();
      assert.equal(receiptReads.length, 0);
      const rawResponse = page.waitForResponse((response) => new URL(response.url()).searchParams.get('raw') === '1');
      await page.getByText('Raw transaction receipt', { exact: true }).click();
      assert.ok(['verified', 'unavailable'].includes((await (await rawResponse).json()).raw?.status));
      await expect(page.getByRole('region', { name: 'Pool reserves' })).toBeVisible();
      const reservesResponse = page.waitForResponse((response) => new URL(response.url()).searchParams.get('reserves') === '1');
      await page.getByRole('button', { name: 'Read pool reserves' }).click();
      const { reserves } = await (await reservesResponse).json();
      assert.ok(['verified', 'unavailable', 'unsupported'].includes(reserves?.state || reserves?.status));
      assert.ok(receiptReads.every((query) => query.get('snapshot') === edition.id));
    }

    const localProofs = requests.flatMap((record) => (record?.dossier?.provenance || [])
      .filter((proof) => proof.kind === 'local-source' && proof.sourceSha256 && proof.startLine)
      .map((proof) => ({ dossier: record.dossier, proof })));
    const localProof = localProofs.find(({ dossier, proof }) => localProofs.some(({ dossier: other, proof: peer }) =>
      dossier.id === other.id && proof.label === peer.label && proof.file !== peer.file)) ?? localProofs[0];
    if (localProof) {
      const { dossier, proof } = localProof;
      await page.goto(urlFor({ view: 'hook', snapshot: edition.id, chain: dossier.deployment.chainId, address: dossier.deployment.address }));
      await page.getByText('All retained sources and receipts', { exact: true }).click();
      const sourceIndex = page.locator('details#ha-source-index[open]');
      await expect(sourceIndex.getByRole('link').first()).toBeVisible();
      const links = await sourceIndex.getByRole('link').evaluateAll(anchors => anchors.map(link => ({
        proof: new URL(link.href).searchParams.get('proof'), href: link.getAttribute('href'),
      })));
      const sharedLabel = dossier.provenance.filter(entry => entry.label === proof.label && entry.file && entry.startLine);
      let sourceHref;
      for (const entry of sharedLabel) {
        const matches = links.filter(link => link.proof === 'source:' + entry.id);
        assert.equal(matches.length, 1, 'The retained source proof has exactly one link in the evidence index');
        const href = matches[0].href;
        const lines = entry.endLine && entry.endLine !== entry.startLine ? `Lines ${entry.startLine}–${entry.endLine}` : `Line ${entry.startLine}`;
        await expect(sourceIndex.locator(`a[href=${JSON.stringify(href)}]`).getByText(`${entry.file} · ${lines}`, { exact: true })).toBeVisible();
        if (entry.id === proof.id) sourceHref = href;
      }
      assert.ok(sourceHref);
      const destination = new URL(sourceHref, origin);
      const last = Math.min(proof.endLine || proof.startLine + 59, proof.startLine + 119);
      assert.equal(destination.searchParams.get('snapshot'), edition.id);
      assert.equal(destination.searchParams.get('chain'), String(dossier.deployment.chainId));
      assert.equal(destination.searchParams.get('address'), dossier.deployment.address);
      assert.equal(destination.searchParams.get('sourceSha'), proof.sourceSha256);
      assert.equal(destination.searchParams.get('sourceFirst'), String(proof.startLine));
      assert.equal(destination.searchParams.get('sourceLast'), String(last));
      await sourceIndex.locator(`a[href=${JSON.stringify(sourceHref)}]`).click();
      await expect(page).toHaveURL(destination.href);
      const code = page.getByRole('region', { name: 'Captured source code' });
      await expect(code.getByRole('heading', { name: proof.file, exact: true })).toBeVisible();
      const excerpt = await get(page, { view: 'source', snapshot: edition.id, chain: dossier.deployment.chainId,
        address: dossier.deployment.address, sha: proof.sourceSha256, first: proof.startLine, last });
      assert.equal(excerpt.first, proof.startLine);
      const visibleCode = await code.locator('code').allTextContents();
      assert.deepEqual(visibleCode.slice(0, excerpt.lines.length), excerpt.lines);
    }

    const peers = requests.find(record => record?.relationships?.edges?.some(edge => edge.type === 'same-runtime'));
    if (peers) {
      await page.goto(urlFor({view:'hook',snapshot:edition.id,chain:peers.dossier.deployment.chainId,
        address:peers.dossier.deployment.address,neighbors:'all'}));
      const match=page.locator('.ha-graph-edge a').filter({hasText:/same runtime/i}).first();
      const destination=new URL(await match.getAttribute('href'),origin);
      assert.notEqual(destination.searchParams.get('chain')+':'+destination.searchParams.get('address'),peers.dossier.id);
      assert.equal(destination.searchParams.get('proof'),'source:runtime');
      await match.press('Enter');
      await expect(page.getByRole('complementary',{name:'Evidence inspector'})).toContainText('Pinned runtime bytecode');
    }

    await page.goto(urlFor({ view: 'overview', snapshot: edition.id, range: '7' }));
    await expect(page.getByRole('heading', { name: 'Hook Observatory', level: 1 })).toBeVisible();
    await expect(page.locator('[data-dashboard-ready]')).toHaveAttribute('data-dashboard-ready', 'true');
    const indexes = [];
    const route = `**/api/dashboard?**`;
    await page.route(route, (request) => {
      indexes.push(new URL(request.request().url()).searchParams);
      return request.fulfill({ status: 503, headers: { 'retry-after': '5' }, json: { error: 'Index test outage.' } });
    });
    await page.getByRole('button', { name: 'Refresh indexed data' }).click();
    await expect(page.getByRole('alert')).toContainText('Index test outage.');
    await expect(page.getByRole('heading', { name: 'Index updating' })).toHaveCount(0);
    assert.equal(indexes.length, 1);
    assert.equal(indexes[0].get('snapshot'), edition.id);
    assert.equal(indexes[0].get('range'), '7');
    await page.unroute(route);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { name: 'Hook activity' })).toBeVisible();
    await page.getByRole('navigation', { name: 'Dashboard views' }).getByRole('link', { name: 'Coverage' }).click();
    await expect(page.getByRole('heading', { name: 'Index coverage', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Collector status' })).toBeVisible();
    assert.equal(new URL(page.url()).searchParams.get('snapshot'), edition.id);
  } finally {
    await browser.close();
  }
});
