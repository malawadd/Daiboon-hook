// Run with an evaluator at a populated local desk, or use --check to validate its answer key.
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { performance } from 'node:perf_hooks';
import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';

const origin = new URL(process.env.DAIBOON_ISSUER_URL || 'http://127.0.0.1:5173');
if (!['localhost', '127.0.0.1'].includes(origin.hostname))
  throw Error('Choose your local issuer desk for this evaluation.');
const group = process.argv.includes('--group=B') ? 'B' : 'A';
async function read(endpoint, params = {}) {
  const response = await fetch(new URL('/api/' + endpoint + '?' + new URLSearchParams(params), origin));
  if (!response.ok) throw Error(endpoint + ' returned HTTP ' + response.status);
  return response.json();
}
const { commissions } = await read('commission-portfolio');
const a = commissions.find((m) => m.investigation?.payment && m.investigation.recovery);
const b = commissions.find((m) => m.id !== a?.id && m.activity?.some((p) => p.action === 'trade'));
if (!a || !b)
  throw Error(
    'This exercise requires a completed provider handover and a second market with a settled order.',
  );
const { handover, outage, payment, recovery } = a.investigation;
const finance = (id, revision) => read('finance-statement', { id, first: revision, last: revision });
const lastTrade = b.activity.findLast((p) => p.action === 'trade').revision;
const [atHandover, atPayment, atRecovery, atTrade, journal] = await Promise.all([
  finance(a.id, handover.revision),
  finance(a.id, payment.revision),
  finance(a.id, recovery.revision),
  finance(b.id, lastTrade),
  read('commission', { id: a.id }),
]);
const replacement = journal.history.find((p) => p.revision === handover.revision);
const replacementReceipt = replacement.receipts.find(
  (r) =>
    r.status === 1 &&
    r.mined &&
    !r.ephemeral &&
    r.logs.some((log) => log.address?.toLowerCase() === atHandover.contracts.vault.toLowerCase()),
);
const payout = atPayment.entries.find(
  (e) => e.kind === 'provider_payment' && e.to.toLowerCase() === handover.previous.toLowerCase(),
);
const fill = atTrade.customer_settlements.find((f) => f.revision === lastTrade);
if (!outage || !replacementReceipt || !payout || !fill)
  throw Error('The selected examples lack complete evidence for this exercise.');
function units(raw, decimals) {
  const digits = String(raw).padStart(decimals + 1, '0');
  return decimals
    ? (digits.slice(0, -decimals) + '.' + digits.slice(-decimals)).replace(/\.?0+$/, '')
    : digits;
}
const tasks = [
  {
    market: a,
    prompt:
      'At the outage, who still operated the vault and who subsequently took over? Supply both full addresses.',
    answer: [atHandover.opening.operator, atHandover.closing.operator],
    proof: replacementReceipt.transactionHash,
    proofPrompt: 'Paste the transaction hash proving the handover.',
  },
  {
    market: a,
    prompt:
      'How much was the former operator actually paid on its first claim after the handover? Give the amount in quote tokens.',
    answer: [units(payout.amount_raw, atPayment.decimals.quote)],
    proof: payout.tx_hash,
    proofPrompt: 'Paste the transaction hash proving the payment.',
  },
  {
    market: a,
    prompt:
      'Immediately after issuer recovery, how much service compensation was still due? Give the amount in quote tokens.',
    answer: [units(atRecovery.closing.due_raw, atRecovery.decimals.quote)],
    proof: String(recovery.revision),
    proofPrompt: 'Give the revision of the closing statement that supports your answer.',
  },
  {
    market: b,
    prompt:
      'For the most recent settled customer order, how much of the input token left the wallet and how much output reached the recipient? Give both amounts in token units, in order.',
    answer: [
      units(fill.input_debited_raw, atTrade.decimals[fill.input_unit]),
      units(fill.output_credited_raw, atTrade.decimals[fill.output_unit]),
    ],
    proof: fill.tx_hash,
    proofPrompt: 'Paste the settlement transaction hash.',
  },
];
if (process.argv.includes('--check')) {
  console.log('Verified answer key for four tasks against the local finance statements and receipts.');
} else {
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browser = await chromium.launch({
    headless: false,
    executablePath:
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (existsSync(chrome) ? chrome : undefined),
  });
  const interview = createInterface({ input: stdin, output: stdout });
  const results = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    for (const [i, task] of tasks.entries()) {
      const graph = (i % 2 === 0) === (group === 'A');
      const section = graph ? 'market' : i === 0 ? 'activity' : 'finance';
      await page.goto(new URL('/desk/' + section + '?id=' + task.market.id, origin).href, {
        waitUntil: 'domcontentloaded',
      });
      console.log('\n' + task.market.title + '\n' + task.prompt);
      const start = performance.now();
      const response = (await interview.question('Answer, or enter unsure > ')).trim().toLowerCase();
      const proof = (await interview.question(task.proofPrompt + ' > ')).trim().toLowerCase();
      const tokens = response.match(/0x[0-9a-f]+|\d+(?:\.\d+)?/g) || [];
      results.push({
        group,
        task: i + 1,
        view: graph ? 'investigation' : 'existing desk',
        unsure: response === 'unsure',
        answerCorrect: JSON.stringify(tokens) === JSON.stringify(task.answer.map((x) => x.toLowerCase())),
        evidenceCorrect: proof === task.proof.toLowerCase(),
        seconds: Math.round((performance.now() - start) / 1000),
      });
    }
    console.log(JSON.stringify(results, null, 2));
  } finally {
    interview.close();
    await browser.close();
  }
}
