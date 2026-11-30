// Independently decode the retained receipt bytes in the joined Alder exercise.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { id } from '../../commissioning-acceptance/supplier-kit/vendor/ethers-6.16.0.mjs';

const [url, manifestPath, output] = process.argv.slice(2);
assert.ok(url && manifestPath && output);
const origin = new URL(url);
assert.ok(['127.0.0.1', 'localhost'].includes(origin.hostname));
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const { marketId, keys, from, to, contracts: { quote, escrow, vault }, wallets: { issuer, former, standby } } = manifest;

async function get(parameters) {
  const response = await fetch(new URL('/api/market-history?' + new URLSearchParams({ market: marketId, ...parameters }), origin));
  assert.equal(response.status, 200);
  return response.json();
}

const suffixAddress = (topic) => '0x' + topic.slice(-40).toLowerCase();
const dataWords = (log) => log.data.slice(2).match(/.{64}/g)?.map((word) => BigInt('0x' + word)) ?? [];
const asRaw = (decimal) => {
  const [whole, fractional = ''] = decimal.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(fractional.padEnd(6, '0'));
};

function find(proof, contract, signature) {
  const logs = proof.logs.filter((log) => log.address === contract && log.topics[0] === id(signature));
  assert.equal(logs.length, 1, signature);
  return logs[0];
}

function transfer(proof, from, to, raw) {
  const log = find(proof, quote, 'Transfer(address,address,uint256)');
  assert.deepEqual(log.topics.slice(1).map(suffixAddress), [from, to]);
  assert.deepEqual(dataWords(log), [raw]);
  return log;
}

const [{ markets: [long] }, { markets: [window] }, proofs] = await Promise.all([
  get({}), get({ from, to }), Promise.all(keys.map((event) => get({ view: 'proof', event }))),
]);
assert.equal(long.receipts, 10_000);
assert.equal(long.nativeDesk, false);
assert.ok(window.receipts > keys.length);
assert.equal(new Set(proofs.map(({ transactionHash }) => transactionHash)).size, keys.length);
assert.ok(proofs.every(({ source, verification }) => source === 'Generated local workload' && verification === 'unverified'));

const [fund, agreement, acceptance, firstFee, secondFee, handover, claim, refund] = proofs;
const [funded] = dataWords(find(fund, escrow, 'Funded(uint256)'));
transfer(fund, issuer, escrow, funded);
const terms = find(agreement, escrow, 'AgreementCreated(uint256,bytes32,address,uint256,uint64,uint64)');
const agreementId = BigInt(terms.topics[1]);
const [total, start, end] = dataWords(terms);
assert.equal(suffixAddress(terms.topics[3]), former);
assert.equal(BigInt(find(acceptance, escrow, 'Accepted(uint256)').topics[1]), agreementId);
const feeTopic = id('FeeChanged(bytes32,uint24)');
const firstFeeLog = firstFee.logs.find((log) => log.topics[0] === feeTopic);
const secondFeeLog = secondFee.logs.find((log) => log.topics[0] === feeTopic);
assert.ok(firstFeeLog && secondFeeLog && firstFeeLog.address !== escrow && firstFeeLog.address !== vault);
assert.equal(firstFeeLog.address, secondFeeLog.address);
assert.equal(firstFeeLog.topics[1], secondFeeLog.topics[1]);
assert.deepEqual([dataWords(firstFeeLog), dataWords(secondFeeLog)], [[650n], [800n]]);
const accepted = find(handover, vault, 'OperatorAccepted(address,address,uint64)');
assert.deepEqual(accepted.topics.slice(1).map(suffixAddress), [former, standby]);
assert.deepEqual(dataWords(accepted), [2n]);
const stopped = find(handover, escrow, 'Cancelled(uint256,uint256,uint256)');
assert.equal(BigInt(stopped.topics[1]), agreementId);
const [vested, released] = dataWords(stopped);
assert.equal(vested + released, total);

function earned(at) {
  const time = BigInt(Math.floor(at / 1000));
  assert.ok(time > start && time < end);
  return total * (time - start) / (end - start);
}

const [mid, later, takeover] = manifest.observations.slice(3, 6);
const growth = [mid, later, takeover].map(({ at }) => earned(at));
assert.ok(0n < growth[0] && growth[0] < growth[1] && growth[1] < growth[2]);
assert.equal(growth[2], vested);

const transferLog = transfer(claim, escrow, former, vested);
const claimLog = find(claim, escrow, 'Claimed(uint256,address,uint256)');
assert.equal(BigInt(claimLog.topics[1]), agreementId);
assert.equal(suffixAddress(claimLog.topics[2]), former);
assert.deepEqual(dataWords(claimLog), [vested]);
for (const log of [transferLog, claimLog]) {
  const exact = await get({ view: 'proof', event: keys[6], log: log.logIndex });
  assert.deepEqual(exact.selectedLog, log);
}
const [refunded] = dataWords(find(refund, escrow, 'Refunded(uint256)'));
transfer(refund, escrow, issuer, refunded);
assert.equal(funded, vested + refunded);

function amount(metric, index) {
  const { at, revision } = manifest.observations[index];
  const point = window.checkpoints.find((row) => row.metric === metric && row.revision === revision && row.at === at);
  assert.ok(point, `Missing ${metric} at observation ${index}`);
  assert.equal(point.unit, 'dUSD');
  return asRaw(point.value);
}

assert.deepEqual([amount('service.due', 3), amount('service.due', 4), amount('service.due', 5)], growth);
assert.equal(amount('service.due', 6), 0n);
assert.equal(amount('service.due', 7), 0n);
assert.equal(amount('service.paid', 5), 0n);
assert.equal(amount('service.paid', 7), vested);
const { event: displayed } = await get({ view: 'event', event: keys[6] });
assert.equal(displayed.amounts[0].raw, String(vested));
assert.deepEqual(displayed.amounts[0].logIndices, [transferLog.logIndex, claimLog.logIndex]);

const summary = { marketId, sourceReceiptCount: long.receipts, incidentReceiptCount: keys.length,
  from, to, quote, escrow, agreementId, former, standby,
  handover: { hash: handover.transactionHash, block: handover.block, logIndex: accepted.logIndex },
  observations: growth.map((amount, i) => ({ ...manifest.observations[i + 3], dueRaw: amount })),
  cancelled: { hash: handover.transactionHash, logIndex: stopped.logIndex, vested, released },
  claim: { hash: claim.transactionHash, block: claim.block, transferLog: transferLog.logIndex,
    claimLog: claimLog.logIndex, paidRaw: vested, outstandingRaw: amount('service.due', 6) },
  refunded, sourceVerification: 'retained synthetic fixture, unverified against a chain' };
await writeFile(output, JSON.stringify(summary, (_, value) => typeof value === 'bigint' ? String(value) : value, 2) + '\n', { mode: 0o600 });
console.log('Independently replayed the retained Alder logs and checked their agreement, authority, payment, and balance observations.');
