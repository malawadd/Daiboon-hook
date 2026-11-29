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
    await button.focus();
    await page.keyboard.press('Enter');
    const endpoints = page.locator('aside.inspector .endpoints');
    const labels = [edge.source, edge.target].map((id) => nodes.find((n) => n.id === id).label);
    await expect(endpoints.getByRole('button')).toHaveText(labels);
  }
  await page.unrouteAll({ behavior: 'wait' });
}

test(
  'investigate a retained handover, disambiguate the payout and return from its exact log',
  { timeout: 120_000 },
  async () => {
    const portfolio = await (await fetch(new URL('/api/commission-portfolio', origin))).json();
    const market = portfolio.commissions.find((m) => m.investigation?.payment);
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
      await page.getByRole('link', { name: 'Inspect handover' }).click();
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
      await expect(page.getByLabel('Selected receipt log')).toContainText('Canonical');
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
