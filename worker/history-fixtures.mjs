import { createHash } from 'node:crypto';

const start = Date.UTC(2026, 0, 1);
const day = 86_400_000;
const distributions = [10_000, 5_100, 2_710, 1_390, 611, 161, 23, 5];
const names = ['Alder long-lived market', 'Birch merchant conversions', 'Cedar issuer reserve',
  'Dune payment corridor', 'Elm weekend reserve', 'Fir cash desk', 'Grove standby pilot', 'Heath issuer pilot'];
const baseCases = [
  ['trade', 'Customer order settled', 'customer', 'Settlement amount'],
  ['compensation', 'Provider claim settled', 'former operator', 'Service compensation paid'],
  ['authority', 'Standby operator took authority', 'standby operator', 'Authority transferred'],
  ['failure', 'Primary operator unavailable', 'active operator', 'Inventory exposed'],
  ['capital', 'Issuer inventory recovered', 'issuer', 'Inventory recovered'],
  ['lifecycle', 'Issuer inventory funded', 'issuer', 'Inventory funded'],
  ['policy', 'Quote flow limit recorded', 'active operator', 'Quote flow limit'],
  ['unknown', 'Unrecognized contract event', 'observer', 'Reported amount'],
];

function hash(value) {
  return createHash('sha256').update(`daiboon-history-evaluation-v1/${value}`).digest('hex');
}

function address(value) {
  return `0x${hash(value).slice(0, 40)}`;
}

const transferTopic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const hexWord = (value) => `0x${BigInt(value).toString(16).padStart(64, '0')}`;
const paddedAddress = (value) => `0x${value.slice(2).padStart(64, '0')}`;
const issuer = (market) => address(`issuer/${market % 4}`);
const provider = (market, position) => address(`provider/${(position + market * 3) % 19}`);
const escrow = (market) => address(`escrow/${market}`);

function evidenceHref(marketId, txHash, logIndex) {
  return `/desk/activity?id=${marketId}&tx=${txHash}&log=${logIndex}`;
}

function specimen(market, marketId, position) {
  const [kind, label, role, amountLabel] = baseCases[(position * 17 + market) % baseCases.length];
  const at = start + Math.floor(position / 3) * day / 8;
  const block = 50_000 + position + market * 12_000;
  const revision = 1 + Math.floor(position / 20);
  const counterpart = provider(market, position);
  const txHash = `0x${hash(`transaction/${market}/${position}`)}`;
  const blockHash = `0x${hash(`block/${block}`)}`;
  const status = position % 113 === 0 ? 'mismatch' : position % 67 === 0 ? 'unverified' : 'canonical';
  const logIndex = position % 3 === 0 ? 0 : position % 9 + 1;
  // Amounts above the safe integer limit catch accidental numeric coercion in exact evidence.
  const raw = (9007199254740993n + BigInt(position) * 1000003n + BigInt(market) * 20095n).toString();
  const asset = address('common/quote');
  const counterpartRelationship = { id: counterpart, label: `Counterparty ${(position + market * 3) % 19 + 1}`, role };
  const issuerRelationship = { id: issuer(market), label: `Issuer ${market % 4 + 1}`, role: 'issuer' };
  const escrowRelationship = { id: escrow(market), label: `Service escrow ${market + 1}`, role: 'escrow' };
  const key = `receipt:${txHash}:${logIndex}`;
  const addressFrom = kind === 'compensation' ? escrowRelationship.id : issuerRelationship.id;
  const log = { logIndex, address: asset, topics: [transferTopic, paddedAddress(addressFrom), paddedAddress(counterpart)], data: hexWord(raw) };
  const event = { key, revision, at, kind, label: `${label} ${market + 1}/${position + 1}`,
    description: `${label} at revision ${revision}. Synthetic benchmark fixture ${market + 1}/${position + 1}.`,
    relationships: kind === 'compensation' ? [issuerRelationship, counterpartRelationship, escrowRelationship] : [issuerRelationship, counterpartRelationship],
    txHash, block, status, amounts: [{ label: amountLabel, raw, decimals: 6, symbol: 'dUSD' }],
    evidence: [{ label: `Receipt log ${logIndex}`, href: evidenceHref(marketId, txHash, logIndex), logIndex }] };
  const receipt = { revision, transactionHash: txHash, blockHash, blockNumber: block, verification: status,
    receipt: { transactionHash: txHash, blockHash, blockNumber: block, status: 1, logs: [log], syntheticBenchmark: true }, logs: [log] };
  return { event, receipt, truth: { key, at, revision, kind, logIndex, txHash, raw, status, entity: counterpart, amountLabel,
    entities: event.relationships.map(({ id }) => id) } };
}

export function historyFixtures({ limit = Infinity } = {}) {
  return distributions.map((size, market) => {
    const marketId = hash(`market/${market}`).slice(0, 32);
    const records = Array.from({ length: Math.min(size, limit) }, (_, position) => specimen(market, marketId, position));
    const checkpoints = records.filter((_, position) => position % 20 === 0).flatMap(({ truth }) => [
      { at: truth.at, revision: truth.revision, label: 'Closing vault reserve', value: truth.raw, unit: 'dUSD', metric: 'reserve' },
      { at: truth.at, revision: truth.revision, label: 'Closing service escrow', value: (BigInt(truth.raw) / 10n).toString(), unit: 'dUSD', metric: 'escrow' },
    ]);
    return { marketId, title: names[market], issuer: issuer(market), records, checkpoints,
      first: records[0].truth.at, last: records.at(-1).truth.at, latestRevision: records.at(-1).truth.revision };
  });
}

// The oracle uses the fixture's separately recorded answers, with no product or query code.
export function expectedHistory(market, { from = -Infinity, to = Infinity, entity, kind } = {}) {
  return market.records.flatMap(({ truth }) => truth.at >= from && truth.at <= to &&
    (!entity || truth.entities.includes(entity)) && (!kind || truth.kind === kind) ? [truth] : []);
}

export function verificationChange(record, status) {
  return { event: { ...record.event, status }, receipt: { ...record.receipt, verification: status },
    truth: { ...record.truth, status } };
}
