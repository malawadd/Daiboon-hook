import assert from 'node:assert/strict';
import test from 'node:test';
import { AbiCoder, id, keccak256, toUtf8Bytes, ZeroAddress, ZeroHash } from 'ethers';
import { decodeBonusAttestation, prepareBonusAttestation } from './bonus-attestation.mjs';

const address = number => `0x${String(number).padStart(40, '0')}`;
const hash = number => `0x${String(number).padStart(64, '0')}`;
const hashJson = value => keccak256(toUtf8Bytes(JSON.stringify(value)));
const issuer = address(1);
const providerAddress = address(2);
const market = address(3);
const escrow = address(4);
const mandateTerms = hash(1);
const termsHash = hash(2);
const criteria = {
  schema: 'daiboon.holder-bonus-criteria.v1', network: hash(3), pool_id: hash(4), router: address(5), wallet: address(6),
  direction: 'asset_to_quote', token_in: address(7), token_out: address(8), requested_in: '1500000000', minimum_out: '1400000000', sample_count: 2,
};
const registration = { escrow, chainId: 31337, offerId: '0', windowIndex: 0, termsHash, criteria };

function makeDocument(change = () => {}) {
  const { schema, sample_count, ...order } = criteria;
  const sample = { operator: providerAddress, remaining_outflow: '20000000000', status: 'met', code: 'FULL_INPUT',
    amount_in: order.requested_in, amount_out: '1488081911' };
  const record = { schema: 'daiboon.holder-window.v1', ...order, first: 10, last: 11, samples: [
    { block: 10, block_hash: hash(10), timestamp: 1700, ...sample },
    { block: 11, block_hash: hash(11), timestamp: 1759, ...sample },
  ] };
  change(record);
  return { ...record, preimage: JSON.stringify(record), digest: hashJson(record) };
}

function makeRpc({ secondTimestamp = '0x6df', secondHash = hash(11), spanEnd = 1800, reorg = false } = {}) {
  const abi = AbiCoder.defaultAbiCoder();
  const head = { number: '0xc', timestamp: '0x708', hash: hash(12) };
  const values = new Map();
  function add(signature, types, args) {
    values.set(id(signature).slice(0, 10), abi.encode(types, args));
  }
  add('issuer()', ['address'], [issuer]);
  add('market()', ['address'], [market]);
  add('termsHash(uint256)', ['bytes32'], [termsHash]);
  add('terms(uint256)', ['uint64', 'address', 'bytes32', 'bytes32', 'address', 'uint64', 'uint64', 'uint16', 'uint64', 'uint128'],
    [1, providerAddress, mandateTerms, hashJson(criteria), ZeroAddress, 1700, 60, 1, 1840, 50_000_000]);
  add('offers(uint256)', ['bool', 'bool', 'uint16', 'uint256', 'uint256'], [true, false, 0, 0, 0]);
  add('windowResult(uint256,uint16)', ['uint8', 'bytes32'], [0, ZeroHash]);
  add('operatorSpan(uint64)', ['address', 'bytes32', 'uint64', 'uint64'], [providerAddress, mandateTerms, 1650, spanEnd]);
  add('poolId()', ['bytes32'], [criteria.pool_id]);
  return { async send(method, args) {
    if (method === 'eth_chainId') return '0x7a69';
    if (method === 'eth_call') {
      assert.equal(args[1], head.number);
      return values.get(args[0].data.slice(0, 10));
    }
    assert.equal(method, 'eth_getBlockByNumber');
    if (args[0] === 'latest') return head;
    if (args[0] === head.number) return reorg ? { ...head, hash: hash(13) } : head;
    if (args[0] === '0xa') return { number: '0xa', timestamp: '0x6a4', hash: hash(10) };
    if (args[0] === '0xb') return { number: '0xb', timestamp: secondTimestamp, hash: secondHash };
    throw new Error('Unexpected block');
  } };
}

test('prepare and decode a holder window bonus using read-only, block-pinned calls', async () => {
  const evidence = makeDocument();
  const result = await prepareBonusAttestation(makeRpc(), registration, evidence, 'met');
  assert.deepEqual(result.attestors, [issuer, providerAddress]);
  assert.equal(result.windowStart, 1700n);
  assert.equal(result.windowEnd, 1760n);
  assert.equal(result.transaction.to, escrow);
  assert.deepEqual(decodeBonusAttestation(result.transaction.data), {
    offerId: 0n, windowIndex: 0n, outcome: 'met', evidenceDigest: evidence.digest,
  });
  assert.throws(() => decodeBonusAttestation(`${result.transaction.data}00`), /canonical/);
});

test('reject tampered evidence, altered offer scope and block changes', async () => {
  const evidence = makeDocument();
  await assert.rejects(prepareBonusAttestation(makeRpc(), registration, { ...evidence, digest: hash(7) }, 'met'), /digest/);
  await assert.rejects(prepareBonusAttestation(makeRpc(), registration, { ...evidence, wallet: address(9) }, 'met'), /preimage/);
  const changed = makeDocument(record => { record.requested_in = '1000000000'; });
  await assert.rejects(prepareBonusAttestation(makeRpc(), registration, changed, 'met'), /agreed requested_in/);
  await assert.rejects(prepareBonusAttestation(makeRpc(), { ...registration, termsHash: hash(8) }, evidence, 'met'), /signed offer/);
  await assert.rejects(prepareBonusAttestation(makeRpc({ secondHash: hash(15) }), registration, evidence, 'met'), /no longer matches/);
  await assert.rejects(prepareBonusAttestation(makeRpc({ secondTimestamp: '0x6e0' }), registration, evidence, 'met'), /outside/);
  await assert.rejects(prepareBonusAttestation(makeRpc({ reorg: true }), registration, evidence, 'met'), /reorganized/);
});

test('a cut-short operator epoch can prepare an excuse but cannot earn a sampled bonus', async () => {
  const evidence = makeDocument();
  const rpc = makeRpc({ spanEnd: 1740 });
  await assert.rejects(prepareBonusAttestation(rpc, registration, evidence, 'met'), /whole window/);
  const result = await prepareBonusAttestation(rpc, registration, evidence, 'excused');
  assert.equal(decodeBonusAttestation(result.transaction.data).outcome, 'excused');
  const missed = makeDocument(record => { record.samples[0].amount_out = '1399999999'; });
  await assert.rejects(prepareBonusAttestation(makeRpc(), registration, missed, 'met'), /qualifying results/);
});
