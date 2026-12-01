import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { getAddress, Interface, JsonRpcProvider, keccak256, toQuantity, toUtf8Bytes, ZeroAddress } from 'ethers';

const escrowAbi = new Interface([
  'function market() view returns (address)',
  'function issuer() view returns (address)',
  'function terms(uint256) view returns (uint64 epoch,address provider,bytes32 mandateTerms,bytes32 evidenceCriteria,address verifier,uint64 firstWindow,uint64 windowDuration,uint16 windowCount,uint64 reportingDeadline,uint128 bonusPerWindow)',
  'function termsHash(uint256) view returns (bytes32)',
  'function offers(uint256) view returns (bool accepted,bool closed,uint16 reported,uint256 earned,uint256 paid)',
  'function windowResult(uint256,uint16) view returns (uint8 outcome,bytes32 evidence)',
  'function attest(uint256 id,uint16 windowIndex,uint8 outcome,bytes32 evidence)',
]);
const vaultAbi = new Interface([
  'function poolId() view returns (bytes32)',
  'function operatorSpan(uint64) view returns (address provider,bytes32 terms,uint64 start,uint64 end)',
]);
const outcomes = ['unreported', 'met', 'missed', 'excused', 'unknown'];
const scope = ['network', 'pool_id', 'router', 'wallet', 'direction', 'token_in', 'token_out', 'requested_in', 'minimum_out'];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

const digest = preimage => keccak256(toUtf8Bytes(preimage));
const hash = value => typeof value === 'string' && /^0x[0-9a-f]{64}$/i.test(value);

function unsigned(value, label) {
  check((Number.isSafeInteger(value) && value >= 0) || (typeof value === 'string' && /^\d+$/.test(value)), `${label} must be an unsigned integer.`);
  return BigInt(value);
}

function encodeCriteria(criteria) {
  check(criteria?.schema === 'daiboon.holder-bonus-criteria.v1', 'Unsupported bonus criteria schema.');
  for (const key of scope) check(typeof criteria[key] === 'string' && criteria[key].length, `Missing criteria field ${key}.`);
  for (const key of ['network', 'pool_id']) check(hash(criteria[key]), `Invalid criteria field ${key}.`);
  for (const key of ['router', 'wallet', 'token_in', 'token_out']) check(getAddress(criteria[key]) !== ZeroAddress, `Invalid criteria field ${key}.`);
  check(['asset_to_quote', 'quote_to_asset'].includes(criteria.direction), 'Invalid criteria direction.');
  unsigned(criteria.requested_in, 'requested_in');
  unsigned(criteria.minimum_out, 'minimum_out');
  check(Number.isInteger(criteria.sample_count) && criteria.sample_count >= 2 && criteria.sample_count <= 12, 'Sample count must be 2 to 12.');
  const preimage = JSON.stringify(criteria);
  return { preimage, digest: digest(preimage) };
}

function readEvidence(document, criteria) {
  const { preimage, digest: evidenceDigest, ...displayed } = document;
  check(typeof preimage === 'string' && hash(evidenceDigest) && digest(preimage) === evidenceDigest.toLowerCase(), 'Evidence digest does not match its preimage.');
  const record = JSON.parse(preimage);
  check(JSON.stringify(record) === preimage && isDeepStrictEqual(record, displayed), 'Evidence fields do not match the canonical preimage.');
  check(record.schema === 'daiboon.holder-window.v1', 'Unsupported holder evidence schema.');
  for (const key of scope) {
    check(typeof record[key] === 'string' && record[key].toLowerCase() === criteria[key].toLowerCase(), `Evidence differs from the agreed ${key}.`);
  }
  check(Number.isSafeInteger(record.first) && record.first >= 0 && Number.isSafeInteger(record.last)
    && Array.isArray(record.samples) && record.samples.length === criteria.sample_count
    && record.last - record.first >= record.samples.length - 1, 'Invalid sample block range or count.');
  record.samples.forEach((sample, index) => {
    const expected = record.first + Math.floor(index * (record.last - record.first) / (record.samples.length - 1));
    check(sample.block === expected && ['met', 'missed', 'unknown'].includes(sample.status), 'Sample block numbers or status do not match the export format.');
  });
  return { record, evidenceDigest: evidenceDigest.toLowerCase() };
}

async function readCall(provider, abi, to, method, args, block) {
  const data = abi.encodeFunctionData(method, args);
  return abi.decodeFunctionResult(method, await provider.send('eth_call', [{ to, data }, block]));
}

export async function prepareBonusAttestation(provider, registration, document, outcome) {
  const outcomeId = outcomes.indexOf(outcome);
  check(outcomeId > 0, 'Choose met, missed, excused or unknown.');
  const escrow = getAddress(registration.escrow);
  const chainId = unsigned(registration.chainId, 'chainId');
  const offerId = unsigned(registration.offerId, 'offerId');
  const windowIndex = unsigned(registration.windowIndex, 'windowIndex');
  check(hash(registration.termsHash), 'Supply the signed performance termsHash.');
  const criteria = encodeCriteria(registration.criteria);
  const { record, evidenceDigest } = readEvidence(document, registration.criteria);
  const [rpcChainId, head] = await Promise.all([
    provider.send('eth_chainId', []), provider.send('eth_getBlockByNumber', ['latest', false]),
  ]);
  check(BigInt(rpcChainId) === chainId, 'RPC chain differs from the offer registration.');
  check(head && hash(head.hash) && BigInt(record.last) <= BigInt(head.number), 'Evidence extends past the committed chain head.');
  const readEscrow = (method, args = []) => readCall(provider, escrowAbi, escrow, method, args, head.number);
  const [[vault], [issuer], terms, [termsHash], offer] = await Promise.all([
    readEscrow('market'), readEscrow('issuer'), readEscrow('terms', [offerId]), readEscrow('termsHash', [offerId]), readEscrow('offers', [offerId]),
  ]);
  check(termsHash.toLowerCase() === registration.termsHash.toLowerCase() && terms.evidenceCriteria === criteria.digest, 'Registration differs from the signed offer terms or criteria.');
  check(offer.accepted && !offer.closed && windowIndex < terms.windowCount, 'The accepted offer has no open reporting for this window.');
  const windowStart = terms.firstWindow + terms.windowDuration * windowIndex;
  const windowEnd = windowStart + terms.windowDuration;
  const timestamp = BigInt(head.timestamp);
  check(timestamp >= windowEnd && timestamp <= terms.reportingDeadline, 'The window has not ended or its reporting deadline has passed.');
  const [[resolved], [poolId], span, ...headers] = await Promise.all([
    readEscrow('windowResult', [offerId, windowIndex]),
    readCall(provider, vaultAbi, vault, 'poolId', [], head.number),
    readCall(provider, vaultAbi, vault, 'operatorSpan', [terms.epoch], head.number),
    ...record.samples.map(sample => provider.send('eth_getBlockByNumber', [toQuantity(sample.block), false])),
  ]);
  check(resolved === 0n && poolId.toLowerCase() === record.pool_id.toLowerCase(), 'Window is resolved or belongs to a different pool.');
  record.samples.forEach((sample, index) => {
    const header = headers[index];
    check(header && BigInt(header.number) === BigInt(sample.block) && hash(header.hash), `Block ${sample.block} is unavailable.`);
    const time = BigInt(header.timestamp);
    check(time >= windowStart && time < windowEnd, `Block ${sample.block} is outside the attested window.`);
    const missing = sample.block_hash === null && sample.timestamp === null && sample.status === 'unknown' && sample.code === 'BLOCK_UNAVAILABLE';
    check((missing && outcome !== 'met') || (hash(sample.block_hash) && sample.block_hash.toLowerCase() === header.hash.toLowerCase()
      && Number.isSafeInteger(sample.timestamp) && BigInt(sample.timestamp) === time), `Block ${sample.block} no longer matches the evidence.`);
  });
  if (outcome === 'met') {
    check(span.provider === terms.provider && span.terms === terms.mandateTerms && windowStart >= span.start && windowEnd <= span.end,
      'The whole window must belong to the named active provider.');
    check(record.samples.every(sample => sample.status === 'met' && sample.code === 'FULL_INPUT'
      && getAddress(sample.operator) === terms.provider && sample.amount_in === record.requested_in
      && unsigned(sample.amount_out, 'amount_out') >= BigInt(record.minimum_out)), 'Met requires matching provider and full qualifying results in every sample.');
  }
  const anchor = await provider.send('eth_getBlockByNumber', [head.number, false]);
  check(anchor?.hash === head.hash, 'The checked block was reorganized. Prepare again.');
  return {
    chainId, offerId, windowIndex, outcome, evidenceDigest, termsHash, provider: terms.provider, epoch: terms.epoch,
    windowStart, windowEnd, reportingDeadline: terms.reportingDeadline, checkedBlock: head.hash,
    attestors: terms.verifier === ZeroAddress ? [issuer, terms.provider] : [terms.verifier],
    transaction: { to: escrow, value: '0', data: escrowAbi.encodeFunctionData('attest', [offerId, windowIndex, outcomeId, evidenceDigest]) },
  };
}

export function decodeBonusAttestation(data) {
  const [offerId, windowIndex, outcomeId, evidenceDigest] = escrowAbi.decodeFunctionData('attest', data);
  const outcome = outcomes[Number(outcomeId)];
  check(outcomeId > 0n && outcome && escrowAbi.encodeFunctionData('attest', [offerId, windowIndex, outcomeId, evidenceDigest]) === data.toLowerCase(),
    'Calldata is not a canonical bonus attestation.');
  return { offerId, windowIndex, outcome, evidenceDigest };
}

async function main([mode, input, registration, outcome]) {
  const fromFile = async file => JSON.parse(await readFile(file, 'utf8'));
  let result;
  if (mode === 'criteria' && input) result = encodeCriteria(await fromFile(input));
  else if (mode === 'decode' && input) {
    const encoded = input.startsWith('0x') ? input : (await fromFile(input)).transaction.data;
    result = decodeBonusAttestation(encoded);
  } else if (mode === 'encode' && input && registration && outcome) {
    const rpc = process.env.DAIBOON_PERFORMANCE_RPC;
    check(rpc, 'Set DAIBOON_PERFORMANCE_RPC to the RPC for the performance offer.');
    const provider = new JsonRpcProvider(rpc);
    try { result = await prepareBonusAttestation(provider, await fromFile(registration), await fromFile(input), outcome); }
    finally { provider.destroy(); }
  } else throw new Error('Use criteria CRITERIA.json, encode EVIDENCE.json OFFER.json OUTCOME, or decode CALL.json.');
  console.log(JSON.stringify(result, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => { console.error(error.shortMessage ?? error.message); process.exitCode = 1; });
}
