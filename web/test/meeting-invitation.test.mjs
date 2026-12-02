import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { Wallet } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';

const origin = process.env.DAIBOON_DEMO_URL;
const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
test('a visitor can enroll a guest supplier and review the exact issuer mandate on their fork', {
  skip: origin ? false : 'Set DAIBOON_DEMO_URL to a running local meeting host.',
  timeout: 190_000,
}, async () => {
  const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined)});
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  let instance;
  try {
    await page.goto(new URL('/demo', origin).href);
    await expect(page.getByRole('complementary',{name:'Tour introduction'})).toBeVisible();
    await page.locator('[data-tour="demo-environment"]').click();
    await expect(page.locator('.tour-intro')).toHaveCount(0);
    await page.getByRole('button',{name:'New fork'}).click();
    await page.getByRole('button',{name:'Create and fund fork'}).click();
    await page.waitForURL(url=>url.searchParams.get('env')?.startsWith('base-'),{timeout:130000});
    instance = new URL(page.url()).searchParams.get('env');
    await page.locator('[data-tour="demo-issuer"]').click();
    await page.getByLabel('Asset name').fill('Visitor reserve');
    const symbol = page.getByLabel('Symbol',{exact:true});
    await symbol.fill('VIS');
    assert.equal(await symbol.evaluate(input=>input.validity.valid),true);
    await page.getByText('Supplier wallets',{exact:true}).click();
    const address=Wallet.createRandom().address;
    await page.getByLabel('Primary supplier',{exact:true}).fill(address);
    await page.getByRole('button',{name:'Enroll primary on this fork'}).click();
    await expect(page.getByText(/Eligible supplier/)).toBeVisible({timeout:25000});
    await page.getByRole('button',{name:'Review issuance'}).click();
    const review=page.getByRole('dialog');
    await expect(review.getByRole('heading',{name:'Review transaction'})).toBeVisible({timeout:25000});
    await expect(review).toContainText(address.slice(0,7)+'…'+address.slice(-5));
    await expect(review).toContainText('1,000 VIS');
    await expect(review).toContainText('200 USDC');
    await review.getByRole('button',{name:'Cancel'}).click();
  } finally {
    try {
      if(instance) await page.request.post(new URL('/api/demo/stop-fork',origin).href,{data:{env:instance}});
    } finally {await browser.close();}
  }
});
