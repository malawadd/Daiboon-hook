import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium, expect } from '@playwright/test';

const origin = process.env.DAIBOON_ISSUER_URL;
test('portfolio decisions, provider compensation and historical recovery agree with their evidence', {skip:!origin, timeout:90000}, async () => {
  const read = async path => {
    const response = await fetch(new URL('/api/' + path, origin));
    assert.equal(response.status,200,path);
    return response.json();
  };
  const {commissions} = await read('commission-portfolio');
  const market = commissions.find(m => /Issuer A.*Provider continuity/.test(m.title) && m.investigation?.recovery && m.investigation.payment);
  assert.ok(market);
  const revision = market.investigation.recovery.revision;
  const statement = await read('finance-statement?id=' + market.id + '&first=' + revision + '&last=' + revision);
  const blocks = [...new Set(statement.entries.filter(e => e.kind === 'capital_recovery').map(e => e.block))].sort((a,b) => a-b);
  assert.deepEqual(market.investigation.recovery.inventoryBlocks,blocks);
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome)?chrome:undefined)});
  try {
    const page = await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    await page.goto(new URL('/desk/portfolio',origin).href);
    await expect(page.getByRole('link',{name:'Inspect handover'})).toBeInViewport();
    await expect(page.getByRole('region',{name:'Needs attention'})).toBeInViewport();
    if (commissions.filter(m => m.investigation?.handover).length > 1)
      await page.getByLabel('Handover market').selectOption(market.id);
    await expect(page.getByText('Blocks ' + blocks.join(', '),{exact:true})).toBeVisible();
    const columns = await page.locator('.matrix-head,.market-row').evaluateAll(rows => rows.map(row => getComputedStyle(row).gridTemplateColumns));
    assert.ok(columns.length >= 2);
    assert.equal(new Set(columns).size,1,'provider labels and coverage marks must share exact columns');
    await page.getByRole('link',{name:/By decision/}).click();
    await expect(page.getByRole('region',{name:'Decisions by owner'})).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('region',{name:'Needs attention'})).toBeVisible();

    const {providers}=await read('providers');
    const profile=providers.find(p => p.mandates.some(m=>m.transfers.length) && p.mandates.some(m=>!m.transfers.length && BigInt(m.claimable_raw)>0n));
    assert.ok(profile,'requires a shared provider with paid and unpaid terms');
    const balance=profile.balances[0];
    await page.goto(new URL('/desk/providers?id='+profile.id,origin).href);
    const compensation=page.getByRole('region',{name:'Service compensation'}).first();
    await expect(compensation).toBeVisible();
    await compensation.getByRole('button',{name:/claimable/}).click();
    await expect(page.getByText('No payout recorded',{exact:true}).first()).toBeVisible();
    assert.equal(await page.locator('.figures a[href*="/activity"]').count(),0);
    await compensation.getByRole('button',{name:/transfers?/}).click();
    const moves=profile.mandates.filter(m=>m.network===balance.network && m.quote_token===balance.quote_token).flatMap(m=>m.transfers);
    await expect(page.locator('.figures a[href*="/activity"]')).toHaveCount(moves.length);
    await page.locator('.figures a[href*="/activity"]').first().click();
    await expect(page).toHaveURL(/\/desk\/activity\?id=.+&tx=0x/);
    await page.goto(new URL('/desk/market?id='+market.id+'&revision='+revision+'&lens=capital',origin).href);
    await page.getByRole('navigation',{name:'Workspace navigation'}).getByRole('link',{name:'Finance',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Held in service escrow'})).toBeVisible();
    const state=new URL(page.url()).searchParams;
    assert.equal(state.get('first'),String(revision));
    assert.equal(state.get('last'),String(revision));
    await page.getByRole('link',{name:'Return to market investigation'}).click();
    await expect(page).toHaveURL(/\/desk\/market\?/);
    assert.equal(new URL(page.url()).searchParams.get('revision'),String(revision));
  } finally { await browser.close(); }
});
