// Record the reference answers for a local walkthrough without showing them in the participant session.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';

const [originArgument, destination] = process.argv.slice(2);
const origin = new URL(originArgument || 'http://127.0.0.1:5173');
assert.ok(['127.0.0.1', 'localhost'].includes(origin.hostname), 'Use an isolated local study workspace.');
assert.ok(destination, 'Supply a private answer-key destination.');

async function read(endpoint, query) {
  const url = new URL('/api/' + endpoint, origin);
  if (query) url.search = new URLSearchParams(query);
  const response = await fetch(url);
  assert.equal(response.status, 200, `Failed to read ${endpoint}`);
  return response.json();
}

const { commissions } = await read('commission-portfolio');
const continuity = commissions.find(({ title }) => title.includes('Provider continuity'));
const conversion = commissions.find(({ title }) => title.includes('Imported operating policy'));
assert.ok(continuity?.investigation?.recovery && continuity?.investigation?.payment && conversion,
  'Create the two example markets and wait for commissioning to complete.');

const trace = continuity.investigation;
const finance = (market, revision) => read('finance-statement', { id: market.id,
  ...(revision === undefined ? {} : { first: revision, last: revision }) });
const [handover, recovery, payment, settlement, journal] = await Promise.all([
  finance(continuity, trace.handover.revision), finance(continuity, trace.recovery.revision),
  finance(continuity, trace.payment.revision), finance(conversion), read('commission', { id: continuity.id }),
]);
const payout = payment.entries.find((entry) => entry.kind === 'provider_payment' &&
  entry.to.toLowerCase() === trace.handover.previous.toLowerCase());
const trade = settlement.customer_settlements.at(-1);
const revision = journal.history.find((entry) => entry.revision === trace.handover.revision);
assert.ok(payout && trade && revision, 'The walkthrough lacks its labeled reference events.');
const [payoutReceipt, settlementReceipt] = await Promise.all([
  read('activity-receipt', { id: continuity.id, hash: payout.tx_hash }),
  read('activity-receipt', { id: conversion.id, hash: trade.tx_hash }),
]);

const answers = {
  issuer: {
    title: continuity.title, marketId: continuity.id,
    outageRevision: trace.outage.revision, handoverRevision: trace.handover.revision,
    previousOperator: handover.opening.operator, nextOperator: handover.closing.operator,
    handoverTransactionHashes: revision.receipts.filter((receipt) => receipt.mined && !receipt.ephemeral && receipt.status === 1)
      .map(({ transactionHash }) => transactionHash),
    recoveryRevision: trace.recovery.revision, recoveryClosing: recovery.closing,
    claimRevision: trace.payment.revision, payee: payout.to, amountRaw: payout.amount_raw,
    decimals: payment.decimals.quote, transactionHash: payout.tx_hash, logIndex: payout.claim_log_index,
    verification: payoutReceipt.verification?.status,
  },
  trader: {
    title: conversion.title, marketId: conversion.id, revision: trade.revision,
    transactionHash: trade.tx_hash, logIndex: trade.swap_log_index, recipient: trade.recipient,
    input: { raw: trade.input_debited_raw, unit: trade.input_unit, decimals: settlement.decimals[trade.input_unit] },
    output: { raw: trade.output_credited_raw, unit: trade.output_unit, decimals: settlement.decimals[trade.output_unit] },
    verification: settlementReceipt.verification?.status,
  },
};
await writeFile(destination, JSON.stringify(answers, null, 2) + '\n', { mode: 0o600 });
console.log('Saved issuer authority, payment and trader settlement reference answers for the local study.');
