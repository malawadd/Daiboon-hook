import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium, expect } from '@playwright/test';

const origin = new URL(process.env.DAIBOON_ISSUER_URL || 'http://127.0.0.1:5173');
if (!['127.0.0.1', 'localhost'].includes(origin.hostname)) throw Error('Use a local populated issuer desk.');

async function verifyCrossedEdges(page, marketUrl) {
  // Two disjoint relationships on opposing diagonals. The crossing has no node.
  const nodes = [
    { id: 'registry', kind: 'registry', label: 'Registry North' },
    { id: 'standby', kind: 'provider', label: 'Provider South' },
    { id: 'hook', kind: 'hook', label: 'Hook North' },
    { id: 'vault', kind: 'vault', label: 'Vault South' },
  ];
  const edges = [
    { id: 'cross-a', source: 'registry', target: 'vault', verb: 'Registers vault', kind: 'authority' },
    { id: 'cross-b', source: 'standby', target: 'hook', verb: 'Observes hook', kind: 'decision' },
  ];
  marketUrl.searchParams.set('lens', 'authority');
  marketUrl.searchParams.delete('focus');
  const source = await page.request.get(new URL('/api/market-graph' + marketUrl.search, origin).href);
  const graph = await source.json();
  await source.dispose();
  graph.nodes = nodes;
  graph.edges = edges.map((edge) => ({
    ...edge,
    evidence: [{ label: 'Diagram test fixture', revision: graph.revision, status: 'journal' }],
  }));
  graph.nextCursor = null;
  await page.route('**/api/market-graph?**', (route) =>
    route.fulfill({ json: { ...graph, focus: new URL(route.request().url()).searchParams.get('focus') } }),
  );
  await page.goto(marketUrl.href, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.svelte-flow__node')).toHaveCount(4);
  await expect(page.locator('.svelte-flow__edge')).toHaveCount(2);
  for (const edge of edges) {
    const button = page.getByRole('button', { name: edge.verb, exact: true }).first();
    await clickLabel(page, button);
    await expect(page.locator('aside.inspector h3')).toHaveText(edge.verb);
    await button.focus();
    await page.keyboard.press('Enter');
    const endpoints = page.locator('aside.inspector .endpoints');
    const labels = [edge.source, edge.target].map((id) => nodes.find((n) => n.id === id).label);
    await expect(endpoints.getByRole('button')).toHaveText(labels);
  }
  await page.unrouteAll({ behavior: 'wait' });
}

async function clickLabel(page, button) {
  await expect(button).toBeVisible();
  await expect.poll(() => button.evaluate((element) => {
    const r = element.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === element ||
      element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
  const { x, y, width, height } = await button.boundingBox();
  await page.mouse.click(x + width / 2, y + height / 2);
}

function edgeButton(page, id) {
  return page.locator(`[data-relationship="${id}"]`);
}

function cardPosition(page, id) {
  return page.locator(`.svelte-flow__node[data-id="${id}"]`).evaluate((element) => element.style.transform);
}

async function checkProviderRelationships(page, graph) {
  const items = graph.edges.filter(({ kind }) => kind === 'obligation' || kind === 'payment');
  assert.equal(items.length, 4);
  const cardLabels = new Map(graph.nodes.map(({ id, label }) => [id, label]));
  const paths = new Set();
  for (const { id, source, target, verb } of items) {
    const path = page.locator(`.svelte-flow__edge[data-id="${id}"] .svelte-flow__edge-path`);
    await expect(path).toHaveAttribute('marker-end', /^url\(/);
    paths.add(await path.getAttribute('d'));
    const button = edgeButton(page, id);
    assert.ok(await button.evaluate((element) => {
      const label = element.getBoundingClientRect();
      const map = element.closest('.map').getBoundingClientRect();
      return label.left >= map.left && label.right <= map.right && label.top >= map.top && label.bottom <= map.bottom;
    }), `The fitted map should show the full ${id} label`);
    assert.ok(await path.evaluate((element, targetId) => {
      const marker = element.getAttribute('marker-end').match(/#([^'"\)]+)/)?.[1];
      if (!document.getElementById(marker)?.querySelector('polyline')) return false;
      const { x, y } = element.getPointAtLength(element.getTotalLength()).matrixTransform(element.getScreenCTM());
      const card = document.querySelector(`.svelte-flow__node[data-id="${CSS.escape(targetId)}"]`).getBoundingClientRect();
      return Math.min(Math.abs(x - card.left), Math.abs(x - card.right), Math.abs(y - card.top), Math.abs(y - card.bottom)) <= 4;
    }, target), `The arrow for ${id} should reach its target card`);
    await clickLabel(page, button);
    await expect.poll(() => new URL(page.url()).searchParams.get('focus')).toBe(id);
    await expect(page.locator('aside.inspector h3')).toHaveText(verb);
    await expect(page.locator('aside.inspector .endpoints button')).toHaveText([cardLabels.get(source), cardLabels.get(target)]);
  }
  assert.equal(paths.size, items.length);
  const overlaps = await page.locator('[data-relationship], .svelte-flow__node').evaluateAll((elements) => {
    const boxes = elements.map((element) => ({
      id: element.dataset.relationship || element.dataset.id, label: Boolean(element.dataset.relationship),
      box: element.getBoundingClientRect(),
    }));
    return boxes.flatMap(({ id, label, box }, index) => label ? boxes.slice(index + 1)
      .filter(({ box: other }) => box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom)
      .map((other) => [id, other.id]) : []);
  });
  assert.deepEqual(overlaps, []);
}

async function checkRepeatedPayments(page, location, graph) {
  const payment = graph.edges.find(({ kind }) => kind === 'payment');
  const target = graph.nodes.find(({ id }) => id === payment.target);
  const repeats = Array.from({ length: 7 }, (_, index) => ({ ...payment, id: `payment:repeat:${index}`,
    evidence: [{ label: 'Repeated payment fixture', status: 'journal', revision: 22, logIndex: index + 30 }] }));
  await page.route('**/api/market-graph?**', (route) => route.fulfill({ json: { ...graph,
    edges: [...graph.edges, ...repeats], focus: new URL(route.request().url()).searchParams.get('focus'), nextCursor: null } }));
  await page.goto(location.href, { waitUntil: 'domcontentloaded' });
  await expect(edgeButton(page, repeats.at(-1).id)).toHaveCount(0);
  await expect(edgeButton(page, payment.id)).toContainText('r22');
  await page.getByRole('button', { name: 'View all 19 relationships' }).click();
  const list = page.locator('.mi-list');
  await expect(list.getByRole('heading', { name: 'Relationships' })).toBeFocused();
  const hiddenPayment = list.getByRole('button', { name: new RegExp(`Pays provider.*Service escrow.*${target.label}.*Log 36`) });
  await hiddenPayment.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => new URL(page.url()).searchParams.get('focus')).toBe(repeats.at(-1).id);
  await expect(page.locator('aside.inspector .endpoints button')).toHaveText(['Service escrow', target.label]);
  await expect(page.locator('aside.inspector')).toContainText('Log 36');
  await page.getByRole('button', { name: 'Graph', exact: true }).click();
  await page.getByRole('button', { name: 'Fit map' }).click();
  await expect(edgeButton(page, repeats.at(-1).id)).toHaveAttribute('aria-pressed', 'true');
  await clickLabel(page, edgeButton(page, repeats.at(-1).id));
  await page.unrouteAll({ behavior: 'wait' });
}

test('click distinct r22 provider labels before and after moving cards at both desktop widths',
  { timeout: 120_000 }, async () => {
    const portfolio = await (await fetch(new URL('/api/commission-portfolio', origin))).json();
    const market = portfolio.commissions.find(({ title, revision }) => /Issuer A.*Provider continuity/.test(title) && revision >= 22);
    assert.ok(market, 'The populated desk needs Issuer A with its r22 continuity example');
    const params = new URLSearchParams({ id: market.id, lens: 'capital', revision: 22 });
    const location = new URL('/desk/market?' + params, origin);
    const graph = await (await fetch(new URL('/api/market-graph?' + params, origin))).json();
    const system = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(system) ? system : undefined) });
    try {
      for (const viewport of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
        const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
        await page.goto(location.href, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Fit map' }).click();
        await checkProviderRelationships(page, graph);

        const card = page.getByRole('button', { name: 'Service escrow, Service compensation', exact: true });
        const initialPosition = await cardPosition(page, 'escrow');
        const map = await page.locator('.mi-graph-stage .svelte-flow').boundingBox();
        const mapViewport = page.locator('.svelte-flow__viewport');
        const panBefore = await mapViewport.evaluate((element) => element.style.transform);
        await page.mouse.move(map.x + 35, map.y + map.height - 30);
        await page.mouse.down();
        await page.mouse.move(map.x + 65, map.y + map.height - 47, { steps: 6 });
        await page.mouse.up();
        await expect.poll(() => mapViewport.evaluate((element) => element.style.transform)).not.toBe(panBefore);
        assert.equal(await cardPosition(page, 'escrow'), initialPosition);
        await page.getByRole('button', { name: 'Fit map' }).click();
        const { x, y, width, height } = await card.boundingBox();
        const point = { x: x + width / 2, y: y + height / 2 };
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        await page.mouse.move(point.x + 3, point.y);
        await page.mouse.up();
        await expect.poll(() => new URL(page.url()).searchParams.get('focus')).toBe('escrow');
        assert.equal(await cardPosition(page, 'escrow'), initialPosition);

        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        await page.mouse.move(point.x - 22, point.y - 64, { steps: 8 });
        await page.mouse.up();
        await expect.poll(() => cardPosition(page, 'escrow')).not.toBe(initialPosition);
        const moved = await cardPosition(page, 'escrow');
        assert.equal(new URL(page.url()).searchParams.get('focus'), 'escrow');
        await page.getByRole('button', { name: 'Fit map' }).click();
        assert.equal(await cardPosition(page, 'escrow'), moved);
        await checkProviderRelationships(page, graph);

        await card.focus();
        await page.keyboard.press('ArrowRight');
        await expect.poll(() => cardPosition(page, 'escrow')).not.toBe(moved);
        const nudged = await cardPosition(page, 'escrow');
        await page.keyboard.press('Enter');
        await expect(page.locator('aside.inspector h3')).toHaveText('Service escrow');
        await page.getByRole('button', { name: 'Move selected card' }).click();
        await page.getByRole('button', { name: 'Move Service escrow left' }).click();
        await expect.poll(() => cardPosition(page, 'escrow')).not.toBe(nudged);
        const persisted = await cardPosition(page, 'escrow');
        const oldProvider = graph.nodes.find(({ address }) => address?.toLowerCase() === market.investigation.handover.previous.toLowerCase());
        await page.locator(`.svelte-flow__node[data-id="${oldProvider.id}"] button`).click();
        await page.getByRole('button', { name: 'Previous revision' }).click();
        await expect(page.locator('aside.inspector h3')).toHaveText(oldProvider.label);
        await expect.poll(() => new URL(page.url()).searchParams.get('revision')).toBe('21');
        await expect.poll(() => new URL(page.url()).searchParams.get('focus')).toBe(oldProvider.address);
        assert.equal(await cardPosition(page, 'escrow'), persisted);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('aside.inspector h3')).toHaveText(oldProvider.label);
        assert.equal(await cardPosition(page, 'escrow'), persisted);
        await page.getByRole('button', { name: 'Reset layout' }).click();
        await expect.poll(() => cardPosition(page, 'escrow')).toBe(initialPosition);

        if (viewport.width === 1440) await checkRepeatedPayments(page, location, graph);

        await page.close();
      }
    } finally {
      await browser.close();
    }
  });

test(
  'investigate a retained handover, disambiguate the payout and return from its exact log',
  { timeout: 120_000 },
  async () => {
    const portfolio = await (await fetch(new URL('/api/commission-portfolio', origin))).json();
    const market = portfolio.commissions.find((m) => /Issuer A.*Provider continuity/.test(m.title) && m.investigation?.payment);
    assert.ok(market, 'The desk needs a completed example handover with a paid claim');
    const trace = market.investigation;
    const shared = market.providers.find((p) =>
      portfolio.commissions.some(
        (other) =>
          other.id !== market.id &&
          other.network === market.network &&
          other.providers.some((peer) => peer.address === p.address),
      ),
    );
    const payment = await (
      await fetch(
        new URL(
          '/api/finance-statement?' +
            new URLSearchParams({
              id: market.id,
              first: trace.payment.revision,
              last: trace.payment.revision,
            }),
          origin,
        ),
      )
    ).json();
    const entry = payment.entries.find(
      (e) => e.kind === 'provider_payment' && e.to === trace.handover.previous.toLowerCase(),
    );
    assert.ok(entry);
    const system = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
    const browser = await chromium.launch({
      executablePath:
        process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(system) ? system : undefined),
    });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(new URL('/desk/portfolio', origin).href, { waitUntil: 'domcontentloaded' });
      if (shared) {
        const heading = page.getByRole('button', { name: 'Highlight provider ' + shared.address });
        await heading.focus();
        await page.keyboard.press('Enter');
        await expect(heading).toHaveAttribute('aria-pressed', 'true');
        assert.ok((await page.locator('.market-row.matched').count()) >= 2);
      }
      if (portfolio.commissions.filter(m => m.investigation?.handover).length > 1)
        await page.getByLabel('Handover market').selectOption(market.id);
      await page.getByRole('link', { name: 'Inspect handover', exact: true }).click();
      await expect(page.getByRole('heading', { name: market.title })).toBeVisible();
      await expect(page.locator('.svelte-flow__node').first()).toBeVisible();
      assert.equal(new URL(page.url()).searchParams.get('revision'), String(trace.handover.revision));
      const former = page.getByRole('button', {
        name: 'Operated at r' + (trace.handover.revision - 1),
        exact: true,
      });
      await former.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('aside.inspector')).toContainText(/issuer vault/i);
      await expect(page.locator('aside.inspector')).toContainText('Log 1');
      const next = page.getByRole('button', {
        name: /former operator payout|former provider.*paid|former provider.*payment/i,
      });
      await next.focus();
      await page.keyboard.press('Enter');
      await page.waitForURL((url) => url.searchParams.get('revision') === String(trace.payment.revision));
      await expect(page.locator('aside.inspector')).toContainText('Pays provider');
      const proof = page.locator(
        'aside.inspector a[href*="' + entry.tx_hash + '"][href*="log=' + entry.claim_log_index + '"]',
      );
      await expect(proof).toBeVisible();
      await proof.click();
      await expect(page.getByRole('heading', { name: 'Receipt log ' + entry.claim_log_index })).toBeVisible();
      await expect(page.getByRole('complementary', { name: 'Event inspector' })).toContainText('The receipt and its logs match the private chain.');
      await expect(page.getByLabel('Selected receipt log')).toContainText('Claimed');
      await page.getByRole('link', { name: 'Return to market investigation' }).click();
      await expect(page.locator('aside.inspector')).toContainText('Pays provider');

      const before = page.url();
      const viewport = page.locator('.svelte-flow__viewport');
      const transform = await viewport.evaluate((el) => getComputedStyle(el).transform);
      const checked = page.waitForResponse(
        (response) => response.url().includes('/api/market-graph?') && response.ok(),
      );
      await page.evaluate(
        ({ id, revision }) =>
          window.dispatchEvent(
            new CustomEvent('daiboon:workspace', {
              detail: { markets: [{ id, revision: revision + 1, indexedRevision: revision }] },
            }),
          ),
        market,
      );
      await checked;
      await expect(page.locator('aside.inspector')).toContainText('Pays provider');
      assert.equal(page.url(), before);
      assert.equal(await viewport.evaluate((el) => getComputedStyle(el).transform), transform);

      // Rehearse the browser response to a replaced block without modifying the saved private chain.
      await page.route('**/api/market-graph?**', async (route) => {
        const upstream = await route.fetch();
        const data = await upstream.json();
        data.coverage.verification.state = 'mismatch';
        for (const edge of data.edges)
          for (const proof of edge.evidence) if (proof.tx) proof.status = 'mismatch';
        await route.fulfill({ response: upstream, json: data });
      });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('main')).toContainText(
        /receipt mismatch|replaced block|block.*replaced|canonical.*changed/i,
      );
      assert.equal(page.url(), before);
      await page.unroute('**/api/market-graph?**');
      const other = portfolio.commissions.find(
        (m) => m.id !== market.id && m.activity.some((p) => p.action === 'trade'),
      );
      assert.ok(other, 'The populated desk needs a second market with a customer settlement');
      const revision = other.activity.findLast((p) => p.action === 'trade').revision;
      const statement = await (
        await fetch(
          new URL(
            '/api/finance-statement?' +
              new URLSearchParams({
                id: other.id,
                first: revision,
                last: revision,
              }),
            origin,
          ),
        )
      ).json();
      const fill = statement.customer_settlements.find((s) => s.revision === revision);
      const graphUrl = new URL('/desk/market', origin);
      graphUrl.search = new URLSearchParams({ id: other.id, lens: 'settlement', revision, focus: 'swaps' });
      await page.goto(graphUrl.href, { waitUntil: 'domcontentloaded' });
      const inspector = page.locator('aside.inspector');
      await inspector
        .getByRole('button', { name: /Pays swap output to/ })
        .first()
        .click();
      await expect(inspector).toContainText('Total credited');
      const quote = Number(fill.output_credited_raw) / 10 ** statement.decimals[fill.output_unit];
      await expect(inspector).toContainText(
        quote.toLocaleString('en-US', { maximumFractionDigits: statement.decimals[fill.output_unit] }),
      );
      await expect(
        inspector.locator('a[href*="' + fill.tx_hash + '"][href*="log=' + fill.swap_log_index + '"]').first(),
      ).toBeVisible();
      await expect(inspector).toContainText(/PoolManager/i);
      await verifyCrossedEdges(page, graphUrl);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  },
);
