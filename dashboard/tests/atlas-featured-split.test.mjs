import assert from 'node:assert/strict';
import test from 'node:test';
import { decimalAmount, deriveOutputSplit } from '../../web/src/lib/dashboard/gross-output-split.ts';

const poolId = '0x' + '12'.repeat(32);
const otherPool = '0x' + '23'.repeat(32);
const manager = '0x' + '34'.repeat(20);
const asset = '0x' + '45'.repeat(20);
const otherAsset = '0x' + '56'.repeat(20);
const hook = '0x' + '67'.repeat(20);
const settlement = '0x' + '78'.repeat(20);
const unrelatedParty = '0x' + '89'.repeat(20);
const amountRaw = '1081177766928';
const netRaw = '431389929004350';
const grossRaw = '432471106771278';

function fixture() {
  return {
    receipt: {
      id: 'case',
      logs: [
        { logIndex: 110, event: 'PoolManager.Swap', address: manager, decoded: { poolId, amount0: grossRaw, amount1: '-36661' } },
        { logIndex: 111, event: 'ERC-20 Transfer', address: asset, decoded: { from: manager, to: hook, amountRaw } },
        { logIndex: 112, event: 'Unverified hook event', address: hook },
        { logIndex: 113, event: 'ERC-20 Transfer', address: asset, decoded: { from: manager, to: settlement, amountRaw: netRaw } },
      ],
    },
    charge: {
      stage: 'charge', proofStatus: 'receipt-reconciled', caseId: 'case', poolId,
      logIndexes: [110, 111, 112, 113], asset, payer: manager, recipient: hook, amountRaw, assetSymbol: 'wMSTRx', decimals: 18,
    },
  };
}

test('reconciles the positive core output to the two exact transfer coordinates', () => {
  const { receipt, charge } = fixture();
  const result = deriveOutputSplit(receipt, charge);
  assert.deepEqual(result, {
    asset, symbol: 'wMSTRx', decimals: 18,
    gross: { logIndex: 110, amountRaw: grossRaw },
    fee: { logIndex: 111, amountRaw, recipient: hook },
    net: { logIndex: 113, amountRaw: netRaw, recipient: settlement },
  });
  assert.equal(decimalAmount(result.gross.amountRaw, 18), '0.000432471106771278');
  assert.equal(decimalAmount(result.fee.amountRaw, 18), '0.000001081177766928');
  assert.equal(decimalAmount(result.net.amountRaw, 18), '0.00043138992900435');
  assert.equal(decimalAmount('1000', 3), '1');
  assert.equal(decimalAmount('9007199254740993000001', 6), '9007199254740993.000001');
});

test('supports either output side, and uses the fee recipient to identify the branch', () => {
  const { receipt, charge } = fixture();
  receipt.logs[0].decoded = { poolId, amount0: '-36661', amount1: grossRaw, currency1: asset };
  receipt.logs.reverse();
  const split = deriveOutputSplit(receipt, charge);
  assert.equal(split.gross.amountRaw, grossRaw);
  assert.equal(split.fee.logIndex, 111);
});

test('rejects a wrong token on either branch or in the swap currency when retained', () => {
  const { receipt, charge } = fixture();
  receipt.logs[3].address = otherAsset;
  assert.equal(deriveOutputSplit(receipt, charge), null);
  const original = fixture();
  original.receipt.logs[0].decoded.currency0 = otherAsset;
  assert.equal(deriveOutputSplit(original.receipt, original.charge), null);
});

test('requires the reconciled transfer payer to be the Swap emitter and send both legs', () => {
  const { receipt, charge } = fixture();
  receipt.logs[1].decoded.from = unrelatedParty;
  assert.equal(deriveOutputSplit(receipt, charge), null);
  const wrongEmitter = fixture();
  wrongEmitter.receipt.logs[0].address = unrelatedParty;
  assert.equal(deriveOutputSplit(wrongEmitter.receipt, wrongEmitter.charge), null);
});

test('disregards unrelated receipt logs and refuses to fill a gap from their amounts', () => {
  const { receipt, charge } = fixture();
  receipt.logs.push({ ...receipt.logs[3], logIndex: 114 });
  assert.equal(deriveOutputSplit(receipt, charge).net.logIndex, 113);
  charge.logIndexes = [110, 111, 112];
  assert.equal(deriveOutputSplit(receipt, charge), null);
  charge.logIndexes = [110, 111, 112, 113, 114];
  assert.equal(deriveOutputSplit(receipt, charge), null);
});

test('refuses mixed pool attribution and unresolved or different recipients', () => {
  const { receipt, charge } = fixture();
  receipt.logs.push({ ...receipt.logs[0], logIndex: 109, decoded: { ...receipt.logs[0].decoded, poolId: otherPool } });
  charge.logIndexes.push(109);
  assert.equal(deriveOutputSplit(receipt, charge), null);
  charge.logIndexes = [109, 111, 112, 113];
  assert.equal(deriveOutputSplit(receipt, charge), null);
  const sameRecipient = fixture();
  sameRecipient.receipt.logs[3].decoded.to = hook;
  assert.equal(deriveOutputSplit(sameRecipient.receipt, sameRecipient.charge), null);
  sameRecipient.charge.recipient = null;
  assert.equal(deriveOutputSplit(sameRecipient.receipt, sameRecipient.charge), null);
});

test('accepts raw integer identity only, without rounded tolerance or upgrades from unreviewed states', () => {
  const { receipt, charge } = fixture();
  receipt.logs[3].decoded.amountRaw = (BigInt(netRaw) - 1n).toString();
  assert.equal(deriveOutputSplit(receipt, charge), null);
  const unconfirmed = fixture();
  unconfirmed.charge.proofStatus = 'receipt-observed';
  assert.equal(deriveOutputSplit(unconfirmed.receipt, unconfirmed.charge), null);
  const alteredClaim = fixture();
  alteredClaim.charge.amountRaw = '1081177766929';
  assert.equal(deriveOutputSplit(alteredClaim.receipt, alteredClaim.charge), null);
});
