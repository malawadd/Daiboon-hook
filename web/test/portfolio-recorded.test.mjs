import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';

const studyUrl = process.env.DAIBOON_RECORDED_PORTFOLIO_URL;
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

test('a recorded-only portfolio shows its data and opens exact evidence from the featured chart', {
  skip: !studyUrl,
  timeout: 90000,
}, async () => {
  const origin = new URL(studyUrl);
  assert.ok(['127.0.0.1', 'localhost'].includes(origin.hostname), 'Use the local incident study.');
  const response = await fetch(new URL('/api/market-history', origin));
  assert.equal(response.status, 200);
  const { markets } = await response.json();
  const alder = markets.find(({ label }) => label === 'Alder long-lived market');
  assert.ok(alder, 'Seed the Alder incident study before running this test.');
  const due = alder.checkpoints.filter(({ metric }) => metric === 'service.due');
  assert.ok(due.length >= 2, 'The saved study must include the recorded obligation series.');
  const peak = due.reduce((highest, point) => Number(point.value) > Number(highest.value) ? point : highest);

  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined);
  const browser = await chromium.launch({ executablePath });
  try {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
      const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const press = async (control) => {
        await control.focus();
        await page.keyboard.press('Enter');
      };
      try {
        await page.goto(origin.origin);
        const feature = page.getByRole('region', { name: 'Featured market history' });
        await expect(feature.getByRole('heading', { name: 'Provider obligations fell to zero' })).toBeInViewport();
        await expect(feature.getByRole('img', { name: /Recorded compensation/ })).toBeInViewport();
        await expect(feature.getByText(`${peak.value} ${peak.unit}`, { exact: true })).toBeVisible();
        const register = page.getByRole('table', { name: 'Indexed market histories' });
        await expect(register.getByRole('row')).toHaveCount(markets.length + 1);
        await expect(register.getByRole('row').nth(1)).toBeInViewport();
        await expect(register.getByRole('row', { name: /Alder long-lived market/ })).toContainText('10,000 receipts');
        await expect(page.getByText('Your first commissioned market will appear here.')).toHaveCount(0);
        await expect(page.getByRole('region', { name: 'Needs attention' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Create two example markets' })).toHaveCount(0);

        const portfolioUrl = page.url();
        await press(feature.getByRole('link', { name: /Peak obligation/ }));
        await expect(page).toHaveURL(/\/desk\/history\?/);
        const recordUrl = new URL(page.url());
        assert.equal(recordUrl.searchParams.get('market'), alder.id);
        assert.equal(recordUrl.searchParams.get('bucketFrom'), String(peak.at));
        assert.equal(recordUrl.searchParams.get('bucketTo'), String(peak.at));
        await press(page.getByRole('button', { name: /Standby took over/ }));
        await expect(page.getByRole('heading', { name: 'Standby took over', exact: true })).toBeVisible();
        await press(page.getByRole('button', { name: 'View indexed receipt' }));
        const proof = page.getByRole('region', { name: 'Indexed receipt' });
        await expect(proof.getByText('Generated local workload', { exact: true })).toBeVisible();
        await press(proof.getByRole('button', { name: 'Log 1', exact: true }));
        await expect(proof.getByText('Emitting address', { exact: true })).toBeVisible();
        await page.goBack();
        await page.goBack();
        await page.goBack();
        await expect(page).toHaveURL(recordUrl.href);
        await page.goBack();
        await expect(page).toHaveURL(portfolioUrl);
        await expect(feature).toBeVisible();
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
});
