import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';

const fixtureDirectory = process.env.DAIBOON_HISTORY_ROLE_STUDY;
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined);
const read = async (root, path) => JSON.parse(await readFile(join(root, path), 'utf8'));
const supplierKinds = new Set(['compensation', 'authority', 'failure']);

async function studyAccess(study) {
  const origins = await read(study, 'origins.json');
  const invitation = new URL((await readFile(join(study, 'role-supplier-invitation.txt'), 'utf8')).trim());
  assert.ok(invitation.origin === origins.supplier, 'The generated invitation must stay on its local role origin.');
  for (const origin of Object.values(origins)) assert.equal(new URL(origin).hostname, '127.0.0.1');
  const headers = { Authorization: `Bearer ${invitation.hash.slice(1)}` };

  async function request(role, params = {}, invited = true) {
    const path = new URL('/api/market-history?' + new URLSearchParams(params), origins[role]);
    return fetch(path, role === 'supplier' && invited ? { headers } : undefined);
  }

  async function json(role, params) {
    const response = await request(role, params);
    assert.equal(response.status, 200, `Expected accessible ${params.view || 'overview'} for ${role}.`);
    return response.json();
  }

  async function records(role, interval) {
    const events = [];
    let cursor = null;
    do {
      const page = await json(role, { ...interval, view: 'records', ...(cursor ? { cursor } : {}) });
      events.push(...page.events);
      cursor = page.nextCursor;
    } while (cursor);
    return events;
  }

  return { origins, invitation, headers, request, json, records };
}

async function chooseInterval(page, role, origins, invitation, { from, to, label }) {
  const entry = { issuer: 'Explore market history', supplier: 'Open service records', trader: 'Order history' };
  if (role === 'supplier') {
    await page.goto(invitation.href).catch(() => { throw Error('Could not open the private study invitation.'); });
    await expect(page.getByRole('heading', { name: label })).toBeVisible();
    assert.ok(await page.evaluate(() => location.hash === ''), 'The supplier portal must remove the invitation from the address bar.');
  } else {
    await page.goto(origins[role]);
  }
  await page.getByRole('link', { name: entry[role], exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Market timeline' })).toBeVisible();
  if (role === 'issuer') await page.getByLabel('Market scope').selectOption({ label });
  await page.getByLabel('Time range').selectOption('dates');
  await page.getByLabel('Start (UTC)').fill(new Date(from).toISOString().slice(0, -1));
  await page.getByLabel('End (UTC)').fill(new Date(to).toISOString().slice(0, -1));
  await page.getByRole('button', { name: 'Apply dates' }).click();
  await expect(page).toHaveURL((address) => address.searchParams.get('start') === String(from) &&
    address.searchParams.get('end') === String(to));
}

test('issuer, invited supplier and trader inspect the same generated market interval', {
  timeout: 90_000, skip: !fixtureDirectory,
}, async () => {
  const study = join(resolve(fixtureDirectory), 'browser');
  const [scope, access, answerKey] = await Promise.all([
    read(study, 'role-study.json'), studyAccess(study), read(resolve(fixtureDirectory), 'answer-key.json'),
  ]);
  const { origins, invitation, headers, request, json, records } = access;
  const { marketId: market, from, to, label, wallet } = scope;
  const reference = answerKey.find(({ marketId }) => marketId === market).records;
  const interval = { market, from, to };
  const inside = reference.filter((event) => from <= event.at && event.at <= to);
  const allowed = {
    issuer: inside,
    supplier: inside.filter(({ kind, entity }) => entity === wallet && supplierKinds.has(kind)),
    trader: inside.filter(({ kind }) => kind === 'trade'),
  };
  assert.equal(scope.issuerRecords, reference.length);
  assert.equal(scope.supplierRecords, reference.filter(({ kind, entity }) => entity === wallet && supplierKinds.has(kind)).length);
  assert.equal(scope.traderRecords, reference.filter(({ kind }) => kind === 'trade').length);

  async function collect(role) {
    const events = await records(role, interval);
    const overview = await json(role, interval);
    assert.deepEqual({ from: overview.from, to: overview.to }, { from, to });
    assert.deepEqual(overview.markets.map(({ id }) => id), [market]);
    assert.equal(Object.values(overview.markets[0].totals).reduce((a, b) => a + b, 0), events.length);
    const keys = (items) => items.map(({ key }) => key).sort();
    assert.deepEqual(keys(events), keys(allowed[role]), `Wrong interval records for ${role}.`);
    return events;
  }

  const [issuer, supplier, trader] = await Promise.all(Object.keys(allowed).map(collect));
  assert.ok(issuer.length > trader.length && trader.length > supplier.length && supplier.length > 0);
  assert.ok(supplier.every(({ relationships, evidence }) => relationships.every(({ id }) => id === wallet) &&
    evidence.every(({ href }) => !href)));
  assert.ok(trader.every(({ relationships, evidence }) => relationships.every(({ role }) => role === 'order activity') &&
    evidence.every(({ href }) => !href)));
  const compensation = supplier.find(({ kind, status }) => kind === 'compensation' && status === 'canonical');
  const trade = trader.find(({ kind, status }) => kind === 'trade' && status === 'canonical');
  const independentPayout = reference.find(({ key }) => key === compensation.key);
  const independentTrade = reference.find(({ key }) => key === trade.key);
  const coordinates = (event) => ({ view: 'proof', market, event: event.key, log: event.logIndex });
  for (const [role, proof] of [['supplier', independentPayout], ['trader', independentTrade]]) {
    const evidence = await json(role, coordinates(proof));
    assert.equal(evidence.source, 'Generated local workload');
    assert.equal(evidence.transactionHash, proof.txHash);
    assert.deepEqual(evidence.logs.map(({ logIndex }) => logIndex), [proof.logIndex]);
    assert.equal(BigInt(evidence.selectedLog.data).toString(), proof.raw);
    assert.equal(evidence.selectedLog.topics.at(-1).slice(-40), proof.entity.slice(2));
    assert.equal((await request(role, { ...coordinates(proof), log: proof.logIndex + 1 })).status, 404);
  }
  assert.ok([401, 403].includes((await request('supplier', coordinates(independentPayout), false)).status));
  const outside = answerKey.find(({ marketId }) => marketId !== market).marketId;
  assert.equal((await request('supplier', { market: outside })).status, 404);
  assert.equal((await request('supplier', coordinates(independentTrade))).status, 404);
  assert.equal((await request('trader', coordinates(independentPayout))).status, 404);
  const otherPayout = inside.find(({ kind, entity, status }) => kind === 'compensation' && entity !== wallet && status === 'canonical');
  assert.equal((await request('supplier', coordinates(otherPayout))).status, 404);
  assert.equal((await fetch(new URL('/api/supplier-request', origins.supplier), { headers })).status, 404);

  for (const status of ['mismatch', 'unverified']) {
    const inconsistent = reference.find((record) => record.kind === 'trade' && record.status === status);
    if (!inconsistent) continue;
    const { event } = await json('trader', { view: 'event', market, event: inconsistent.key });
    assert.equal(event.kind, 'unknown');
    assert.deepEqual([event.amounts, event.relationships, event.evidence], [[], [], []]);
    assert.equal((await request('trader', coordinates(inconsistent))).status, 404);
  }

  const output = join(study, 'role-screenshots');
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch({ executablePath });
  try {
    const tasks = [
      ['issuer', compensation],
      ['supplier', compensation],
      ['trader', trade],
    ];
    for (const [role, witness] of tasks) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' });
      const seenErrors = [];
      page.on('pageerror', (error) => seenErrors.push(error.message));
      await chooseInterval(page, role, origins, invitation, scope);
      if (role === 'issuer') await page.getByRole('button', { name: 'Compensation', exact: true }).click();
      await page.getByRole('button', { name: `Browse records for ${label}` }).click();
      await page.getByRole('button', { name: new RegExp(witness.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
      const detail = page.getByRole('heading', { name: witness.label, exact: true });
      await expect(detail).toBeVisible();
      await detail.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, `${role}-fixture-detail.png`), animations: 'disabled' });
      await page.getByRole('button', { name: `View indexed log ${witness.evidence[0].logIndex}`, exact: true }).click();
      await expect(page.getByText('Canonical fixture status', { exact: true }).last()).toBeVisible();
      const proof = page.getByRole('heading', { name: 'Indexed receipt' });
      await expect(proof).toBeVisible();
      const exactLog = page.locator('.mh-proof-raw dt').filter({ hasText: /^Data$/ });
      await exactLog.scrollIntoViewIfNeeded();
      await expect(exactLog).toBeInViewport();
      await page.screenshot({ path: join(output, `${role}-fixture-proof.png`), animations: 'disabled' });
      assert.deepEqual(seenErrors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`Shared synthetic market interval verified in browser and HTTP, ${issuer.length} issuer, ${supplier.length} supplier, ${trader.length} trader records.`);
});

const incidentStudy = fixtureDirectory && existsSync(join(resolve(fixtureDirectory), 'browser', 'scale-incident.json'));
test('the same Alder incident interval enforces unrelated supplier and trader visibility', {
  timeout: 100_000, skip: !incidentStudy,
}, async () => {
  const study = join(resolve(fixtureDirectory), 'browser');
  const [scope, incident, access, answerKey] = await Promise.all([
    read(study, 'role-study.json'), read(study, 'scale-incident.json'), studyAccess(study),
    read(resolve(fixtureDirectory), 'answer-key.json'),
  ]);
  const { origins, invitation, request, json, records } = access;
  const { marketId: market, from, to, keys } = incident;
  assert.equal(market, scope.marketId);
  assert.ok(from > scope.to && keys.length > 1);
  const interval = { market, from, to };
  const expected = answerKey.find(({ marketId }) => marketId === market).records.filter(({ at }) => from <= at && at <= to);
  const incidentKeys = new Set(keys);
  const [issuer, supplier, trader] = await Promise.all(['issuer', 'supplier', 'trader'].map((role) => records(role, interval)));
  const issuerIncident = issuer.filter(({ key }) => incidentKeys.has(key));
  assert.equal(issuerIncident.length, keys.length);
  const compareKeys = (found, truth) => assert.deepEqual(found.map(({ key }) => key).sort(), truth.map(({ key }) => key).sort());
  compareKeys(supplier, expected.filter(({ kind, entity }) => entity === scope.wallet && supplierKinds.has(kind)));
  compareKeys(trader, expected.filter(({ kind }) => kind === 'trade'));
  assert.ok(trader.length > 0);
  assert.ok(supplier.every(({ relationships }) => relationships.every(({ id }) => id === scope.wallet)));
  const unrelatedWallets = [incident.wallets.former, incident.wallets.standby];
  assert.ok(!unrelatedWallets.includes(scope.wallet), 'The invited wallet must be unrelated to this incident.');
  for (const role of ['supplier', 'trader']) {
    for (const search of unrelatedWallets) {
      const result = await json(role, { market, view: 'relationships', search });
      assert.equal(result.relationships.length, 0, `An unrelated incident wallet must remain hidden from ${role}.`);
    }
  }

  for (const event of issuerIncident) {
    const log = event.evidence.find(({ logIndex }) => logIndex !== undefined)?.logIndex;
    for (const role of ['supplier', 'trader']) {
      const params = { market, event: event.key };
      const [record, proof] = await Promise.all([
        request(role, { ...params, view: 'event' }), request(role, { ...params, view: 'proof' }),
      ]);
      assert.equal(record.status, 404, `An unrelated incident record must be hidden from ${role}.`);
      assert.equal(proof.status, 404, `An unrelated incident receipt must be hidden from ${role}.`);
      if (log !== undefined)
        assert.equal((await request(role, { ...params, view: 'proof', log })).status, 404);
    }
  }
  const issuerWitness = issuerIncident.find(({ evidence }) => evidence.some(({ logIndex }) => logIndex !== undefined));
  const tradeWitness = trader.find(({ kind }) => kind === 'trade');
  assert.ok(issuerWitness && tradeWitness);
  const coordinates = (witness) => ({ view: 'proof', market, event: witness.key,
    log: witness.evidence.find(({ logIndex }) => logIndex !== undefined).logIndex });
  const [issuerProof, traderProof] = await Promise.all([
    json('issuer', coordinates(issuerWitness)), json('trader', coordinates(tradeWitness)),
  ]);
  assert.equal(issuerProof.transactionHash, issuerWitness.txHash);
  assert.equal(issuerProof.source, 'Generated local workload');
  assert.equal(issuerProof.verification, 'unverified');
  assert.equal(traderProof.transactionHash, tradeWitness.txHash);
  assert.equal(traderProof.verification, 'canonical');

  const output = join(study, 'role-screenshots');
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch({ executablePath });
  try {
    for (const [role, witness, events] of [['issuer', issuerWitness, issuer], ['supplier', null, supplier], ['trader', tradeWitness, trader]]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC', reducedMotion: 'reduce' });
      await chooseInterval(page, role, origins, invitation, { ...interval, label: scope.label });
      if (role === 'issuer') await expect(page.getByLabel('History source').locator('option').first()).toHaveText('Indexed markets');
      await page.getByRole('button', { name: `Browse records for ${scope.label}` }).click();
      if (witness) {
        const record = page.getByRole('button').filter({ hasText: witness.label });
        const more = page.getByRole('button', { name: 'Load older records' });
        await expect(page.getByRole('list', { name: 'Records in selected period' })).toBeVisible();
        for (let i = 0; i < Math.ceil(events.length / 40) && !(await record.isVisible()); i += 1) {
          if (!(await more.isVisible())) break;
          const priorCount = await page.locator('[data-record]').count();
          await more.click();
          await expect.poll(() => page.locator('[data-record]').count()).toBeGreaterThan(priorCount);
        }
        await record.click();
        await expect(page.getByRole('heading', { name: witness.label, exact: true })).toBeVisible();
        await page.getByRole('button', { name: `View indexed log ${coordinates(witness).log}`, exact: true }).click();
        const exactLog = page.locator('.mh-proof-raw dt').filter({ hasText: /^Data$/ });
        await exactLog.scrollIntoViewIfNeeded();
        await expect(exactLog).toBeInViewport();
      } else if (events.length) {
        await expect(page.getByRole('list', { name: 'Records in selected period' })).toBeVisible();
        assert.ok(await page.locator('[data-record]').evaluateAll((buttons, hidden) =>
          buttons.every((button) => !hidden.includes(button.getAttribute('data-record'))), keys));
      } else {
        await expect(page.getByText('Quiet period. No matching records.', { exact: true })).toBeVisible();
      }
      await page.screenshot({ path: join(output, `${role}-incident-window.png`), animations: 'disabled' });
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`Discovery interval checked by the three roles, ${keys.length} issuer incident records hidden from other roles, ${supplier.length} scoped supplier and ${trader.length} trader records.`);
});
