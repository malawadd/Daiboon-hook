// Moderated, local-only study. Record observed answers before revealing the expected evidence.
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { existsSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { chromium } from '@playwright/test';

const option = name => process.argv.find(arg => arg.startsWith('--' + name + '='))?.split('=').slice(1).join('=');
const loopback = value => {
  const address = new URL(value);
  if (address.protocol !== 'http:' || !['localhost','127.0.0.1'].includes(address.hostname)) throw Error('Use a private loopback workspace.');
  return address.origin;
};
const issuer = loopback(process.env.DAIBOON_ISSUER_URL || 'http://127.0.0.1:5183');
const trader = loopback(process.env.DAIBOON_TRADER_URL || 'http://127.0.0.1:5185');
const supplier = loopback(process.env.DAIBOON_SUPPLIER_URL || 'http://127.0.0.1:5184');
const role = option('role') || 'issuer';
const group = option('group') || 'A';
if (!['issuer','supplier','trader'].includes(role) || !['A','B'].includes(group)) throw Error('Select a role and group A or B.');
const read = async path => {
  const response = await fetch(new URL('/api/' + path, issuer));
  if (!response.ok) throw Error(path + ' returned ' + response.status);
  return response.json();
};
const [portfolio, operations] = await Promise.all([read('commission-portfolio'), read('operations')]);
const continuity = portfolio.commissions.find(m => /Issuer A.*Provider continuity/.test(m.title) && m.investigation?.payment);
const trading = portfolio.commissions.find(m => /Issuer B/.test(m.title) && m.status === 'active' && m.activity.some(e => e.action === 'trade'));
const funding = operations.markets.find(m => m.signals.some(s => s.kind === 'fund'));
if (!continuity || !trading || !funding) throw Error('Select a populated desk with a handover, customer settlement and a commission awaiting funds.');
const {handover, payment} = continuity.investigation;
const payout = await read('finance-statement?id=' + continuity.id + '&first=' + payment.revision + '&last=' + payment.revision);
const paid = payout.entries.find(e => e.kind === 'provider_payment' && e.to.toLowerCase() === handover.previous.toLowerCase());
const lastTrade = trading.activity.findLast(e => e.action === 'trade').revision;
const statement = await read('finance-statement?id=' + trading.id + '&first=' + lastTrade + '&last=' + lastTrade);
const fill = statement.customer_settlements.find(f => f.revision === lastTrade);
if (!paid || !fill) throw Error('Incomplete evidence in the selected revisions.');
const homeStudy = process.argv.includes('--homes');
if (homeStudy && role !== 'issuer') throw Error('The home comparison uses the issuer portfolio.');
const tasks = homeStudy ? [
  ['Find the market whose selected service still needs funding. Who acts next, and where did you establish that?', funding.title + ' · ' + funding.signals.find(s => s.kind === 'fund').owner],
  ['Find a market whose operator changed. Show which market it was and the record of the change.', continuity.title + ' · revision ' + handover.revision],
] : {
  issuer: [
    ['After the outage, who took over and what stayed in place? Show your evidence.', handover.previous + ' → ' + handover.current + ' · revision ' + handover.revision],
    ['Find the former operator’s first payment after the handover. What moved, and which records establish it?', paid.amount_raw + ' raw quote · tx ' + paid.tx_hash + ' · logs ' + paid.log_index + ', ' + paid.claim_log_index],
  ],
  trader: [
    ['Choose ' + trading.title + '. Show where to find the amount you would pay, the least you would accept, and which wallet receives it.', 'Actual quote in the chosen direction, reviewable minimum and recipient in the trader workspace.'],
    ['Starting in Wallet, choose that market. Show which step authorizes spending, which would settle an order, and how to return to the market.', 'Market selection opens Wallet with its market ID; approval and swap have distinct requests.'],
  ],
  supplier: [
    ['Use your existing local invitation. Identify who can sign and what agreement is being offered.', 'Match the invited wallet, role and market to the private invitation.'],
    ['Show how you would distinguish accepting a mandate, operating it, and collecting a payment.', 'Identify the allowed next step and prove any reported payment with a receipt.'],
  ],
}[role];
if (process.argv.includes('--check')) {
  console.log('Validated the study scenario at revisions ' + handover.revision + ', ' + payment.revision + ' and ' + lastTrade + '.');
  process.exit(0);
}
const currentOrigin = {issuer,supplier,trader}[role];
const baseline = process.env.DAIBOON_STUDY_BASELINE_URL && loopback(process.env.DAIBOON_STUDY_BASELINE_URL);
if (!homeStudy && !baseline) throw Error('Supply DAIBOON_STUDY_BASELINE_URL for the same role on the frozen build, or use --homes for the two portfolio alternatives.');
const pathname = {issuer:'portfolio', supplier:'supplier', trader:'trade'}[role];
const cli = createInterface({input:stdin,output:stdout});
const systemChrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = await chromium.launch({headless:false, executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(systemChrome)?systemChrome:undefined)});
const results = [];
try {
  for (const [i,[prompt,key]] of tasks.entries()) {
    const firstVariant = (i % 2 === 0) === (group === 'A');
    const condition = homeStudy ? (firstVariant ? 'market' : 'work') : (firstVariant ? 'revised' : 'baseline');
    const startOrigin = condition === 'baseline' ? baseline : currentOrigin;
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    let firstClick;
    await page.exposeFunction('studyFirstClick', text => { firstClick ??= text; });
    await page.addInitScript(() => document.addEventListener('click',e => {
      const el=e.target.closest?.('button, a, summary, select');
      if(el) window.studyFirstClick((el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0,100));
    },{capture:true}));
    await page.goto(new URL('/desk/' + pathname + (condition === 'work' ? '?view=work' : ''),startOrigin).href);
    console.log('\n'+prompt);
    const start = performance.now();
    const answer = await cli.question('Participant answer (or unsure) > ');
    const proof = await cli.question('Evidence identified (omit private invitation material) > ');
    const seconds = Math.round((performance.now()-start)/1000);
    console.log('Facilitator reference · ' + key);
    const factual = await cli.question('Answer correct? y/n > ');
    const evidence = await cli.question('Evidence correct? y/n > ');
    const assisted = await cli.question('Any moderator assistance? y/n > ');
    const wrongTurns = await cli.question('Observed wrong turns > ');
    results.push({role,group,condition,task:i+1,firstClick,answer,proof,seconds,factual,evidence,assisted,wrongTurns});
    await page.close();
  }
  const preference = await cli.question('Which view was easier to read, and why? > ');
  console.log(JSON.stringify({role,group,preference,results},null,2));
} finally { await browser.close(); cli.close(); }
