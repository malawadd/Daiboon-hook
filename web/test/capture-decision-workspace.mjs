import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';

// Capture a reproducible, read-only walkthrough of the populated private desktop.
const [out, issuer = 'http://127.0.0.1:5183', supplier = 'http://127.0.0.1:5184', trader = 'http://127.0.0.1:5185'] = process.argv.slice(2);
if (!out || [issuer, supplier, trader].some(s => !['localhost','127.0.0.1'].includes(new URL(s).hostname))) {
  throw Error('Supply an output directory and three loopback desk origins.');
}
const request = async (path) => {
  const response = await fetch(new URL('/api/' + path, issuer));
  if (!response.ok) throw Error(path + ' returned ' + response.status);
  return response.json();
};
const { commissions } = await request('commission-portfolio');
const handover = commissions.find(m => /Issuer A.*Provider continuity/.test(m.title) && m.investigation?.recovery && m.investigation.payment);
const operating = commissions.find(m => /Issuer B/.test(m.title) && m.status === 'active');
if (!handover || !operating) throw Error('The comparison needs a handover and a second operating market.');
const id = handover.id;
const investigation = handover.investigation;
const activity = await request('activity?id=' + id);
const launch = activity.events.find(e => e.action === 'launch' && e.tx_hash);
const routes = [
  ['portfolio',issuer,'portfolio','Which market needs a decision and who can act?'],
  ['queue-first',issuer,'portfolio?view=work','Find the same market from pending decisions.'],
  ['handover',issuer,'market?id='+id+'&revision='+investigation.handover.revision+'&compare='+(investigation.handover.revision-1),'Who took over and what stayed in place?'],
  ['capital',issuer,'market?id='+id+'&revision='+Math.min(handover.revision,investigation.payment.revision+1)+'&lens=capital','Trace each obligation and payment to its provider.'],
  ['activity',issuer,'activity?id='+id+(launch?'&tx='+launch.tx_hash:''),'What did the launch receipt establish?'],
  ['providers',issuer,'providers','Which agreements paid this provider and what is still owed?'],
  ['finance',issuer,'finance?id='+id+'&first='+investigation.recovery.revision+'&last='+investigation.recovery.revision,'What remained due after recovery?'],
  ['operations',issuer,'operations?id='+id,'Who can resolve a coverage incident?'],
  ['commission',issuer,'commission','Who funds inventory and the service mandate?'],
  ['issuer-wallet',issuer,'issuer-wallet','How does an issuer review a signing request?'],
  ['templates',issuer,'templates','Where can an issuer reuse saved terms?'],
  ['evaluation',issuer,'evaluation','Which policies can the issuer compare?'],
  ['trials',issuer,'trials','Which evidence supports a comparison with an incumbent?'],
  ['queue',issuer,'queue','What happened to a submitted command?'],
  ['integrations',issuer,'integrations','Which integration has evidence and which can run here?'],
  ['rights',issuer,'rights','Which rights attach to the selected position?'],
  ['conversion',issuer,'conversion','What step does a Safe conversion require?'],
  ['base',issuer,'base','Which Base workbench records are available?'],
  ['connections',issuer,'connections','Where and when was a route observed?'],
  ['resources',issuer,'resources','Where is the verification kit?'],
  ['guide',issuer,'guide','Which workspace owns each step?'],
  ['api-guide',issuer,'api-guide','How does an integration reach the local API?'],
  ['supplier',supplier,'supplier','What does a supplier need to open its invitation?'],
  ['trade',trader,'trade?id='+operating.id,'What would leave the customer wallet?'],
  ['wallet',trader,'wallet?id='+operating.id,'Which wallet step comes next?'],
];
const systemChrome='C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser=await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(systemChrome)?systemChrome:undefined)});
const directory=resolve(out);
await mkdir(directory,{recursive:true});
const records=[];
try {
  for (const [key,origin,path,task] of routes) {
    const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'reduce'});
    // Captures must not launch companion services, sign, seed or submit commands.
    await page.route('**/*',r=>['GET','HEAD'].includes(r.request().method())&&!r.request().url().endsWith('/api/workspace/live')?r.continue():r.abort());
    try {
      await page.goto(new URL('/desk/'+path,origin).href,{waitUntil:'networkidle'});
      await page.evaluate(()=>document.fonts.ready);
      const heading=await page.locator('main h1').first().innerText({timeout:5000});
      const firstActions=await page.locator('main').getByRole('link').allTextContents();
      await page.screenshot({path:join(directory,key+'.png'),animations:'disabled'});
      records.push({key,path,task,heading,firstLink:firstActions.find(s=>s.trim())?.trim()});
    } finally { await page.close(); }
  }
} finally {
  await browser.close();
  await writeFile(join(directory,'review.json'),JSON.stringify({markets:commissions.map(({id,title,revision})=>({id,title,revision})),viewport:[1440,900],routes:records},null,2));
}
console.log('Captured '+records.length+' desktop views in '+directory);
