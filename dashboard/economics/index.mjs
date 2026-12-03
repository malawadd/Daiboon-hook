import { readFile } from 'node:fs/promises';
import {
  BASE, BASE_POOL_MANAGER, CLANKER_FACTORY, CLANKER_V5_ESCROW, CLANKER_V5_HOOK, FLETH, ZERO_ADDRESS,
  explorerLink, profiles,
} from './profiles.mjs';
import { addressWord, decodeWords, logEvidence, parseLog, topic, topicWord, v5Credits } from './events.mjs';
import { valueFacts } from './prices.mjs';

export const evidenceFile = new URL('./evidence.json', import.meta.url);
const hashPattern = /^0x[0-9a-f]{64}$/;
const addressPattern = /^0x[0-9a-f]{40}$/;
const v4Hooks = new Set(profiles.filter(profile => profile.adapter === 'clanker-v4').map(profile => profile.address));
const flaunchHooks = new Map(profiles.filter(profile => profile.adapter === 'flaunch-distribution').map(profile => [profile.address, profile]));
const native = { symbol: 'ETH', decimals: 18 };

function readQuantity(value, name) {
  const result = Number(value);
  if (typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value) || !Number.isSafeInteger(result)) {
    throw new Error(`Invalid ${name} in economics receipt`);
  }
  return result;
}

function receiptEvidence(record) {
  const { chainId, header, receipt } = record;
  if (chainId !== BASE || receipt.status !== '0x1') return null;
  const { blockHash, transactionHash: txHash } = receipt;
  if (!hashPattern.test(blockHash) || !hashPattern.test(txHash) || receipt.blockNumber !== header.number || blockHash !== header.hash) {
    throw new Error('Economics receipt disagrees with its block header');
  }
  const seen = new Set();
  const logs = [];
  for (const raw of receipt.logs) {
    if (raw.blockHash !== blockHash || raw.blockNumber !== header.number || raw.transactionHash !== txHash) throw new Error('Economics log disagrees with its receipt');
    const log = parseLog(raw);
    if (!log || seen.has(log.index)) throw new Error('Invalid or duplicate log in economics receipt');
    seen.add(log.index);
    logs.push(log);
  }
  logs.sort((a, b) => a.index - b.index);
  return {
    chainId, txHash, blockHash, logs,
    blockNumber: readQuantity(header.number, 'block number'),
    timestamp: readQuantity(header.timestamp, 'timestamp'),
    explorerUrl: explorerLink(chainId, 'tx', txHash),
  };
}

function sameReceipt(left, right) {
  if (left.blockHash !== right.blockHash || left.timestamp !== right.timestamp || left.logs.length !== right.logs.length) return false;
  return left.logs.every((entry, index) => {
    const other = right.logs[index];
    return entry.index === other.index && entry.address === other.address && entry.data === other.data
      && entry.topics.join('') === other.topics.join('');
  });
}

function transferBefore(logs, entry, { asset, from, to, amount }) {
  return logs.findLast(log => log.index < entry.index && log.signature === topic.transfer && log.address === asset
    && addressWord(log.topics[1]) === from && addressWord(log.topics[2]) === to && decodeWords(log.data, 1)?.[0] === amount);
}

function clankerV4Claim(entry, logs) {
  const asset = addressWord(entry.topics[1]);
  const amount = decodeWords(entry.data, 1)?.[0];
  if (!asset || !amount) return null;
  const transfer = transferBefore(logs, entry, { asset, from: BASE_POOL_MANAGER, to: CLANKER_FACTORY, amount });
  if (!transfer) return null;
  return {
    hook: entry.address, kind: 'hook-fee-paid', stage: 'paid', scope: 'hook-aggregate', asset, amount,
    from: BASE_POOL_MANAGER, to: CLANKER_FACTORY, beneficiary: CLANKER_FACTORY, beneficiaryRole: 'project-protocol',
    verification: 'receipt-reconciled',
    logs: [logEvidence(transfer, 'Transfer'), logEvidence(entry, 'ClaimProtocolFees')],
  };
}

function clankerV5Credit(entry, logs, used) {
  const [event, kind, beneficiaryRole] = v5Credits.get(entry.signature);
  const poolId = topicWord(entry.topics[1]);
  const usesIndexedAsset = entry.signature === topic.burn || entry.signature === topic.redirected;
  const [currency, amount] = usesIndexedAsset
    ? [entry.signature === topic.burn ? entry.topics[2] : entry.topics[3], decodeWords(entry.data, 1)?.[0]]
    : decodeWords(entry.data, 2) ?? [];
  const asset = addressWord(currency);
  const beneficiary = addressWord(entry.topics[entry.signature === topic.burn ? 3 : 2]);
  if (!poolId || !asset || !beneficiary || !amount) return null;
  const credit = logs.findLast(log => log.index < entry.index && !used.has(log.index) && log.address === CLANKER_V5_ESCROW
    && log.signature === topic.credited && addressWord(log.topics[1]) === beneficiary && addressWord(log.topics[2]) === asset
    && decodeWords(log.data, 1)?.[0] === amount);
  if (!credit) return null;
  used.add(credit.index);
  return {
    hook: entry.address, kind, stage: 'accrued', scope: 'pool', poolId, asset, amount,
    from: entry.address, to: CLANKER_V5_ESCROW, beneficiary, beneficiaryRole,
    verification: 'receipt-reconciled', logs: [logEvidence(credit, 'Credited'), logEvidence(entry, event)],
  };
}

function clankerV5Claim(entry, logs, recipientRoles) {
  const beneficiary = addressWord(entry.topics[1]);
  const asset = addressWord(entry.topics[2]);
  const to = addressWord(entry.topics[3]);
  const amount = decodeWords(entry.data, 1)?.[0];
  if (!beneficiary || !asset || !to || !amount) return null;
  const burn = logs.findLast(log => {
    const [operator, burned] = decodeWords(log.data, 2) ?? [];
    return log.index < entry.index && log.signature === topic.claimsTransfer && log.address === BASE_POOL_MANAGER
      && addressWord(log.topics[1]) === CLANKER_V5_ESCROW && addressWord(log.topics[2]) === ZERO_ADDRESS
      && addressWord(log.topics[3]) === asset && addressWord(operator) === CLANKER_V5_ESCROW && burned === amount;
  });
  if (!burn) return null;
  const transfer = asset === ZERO_ADDRESS ? null : transferBefore(logs, entry, { asset, from: BASE_POOL_MANAGER, to, amount });
  if (asset !== ZERO_ADDRESS && !transfer) return null;
  const roles = recipientRoles.get(beneficiary);
  const projectPayee = roles?.size === 1 && roles.has('project-protocol');
  return {
    hook: CLANKER_V5_HOOK, kind: projectPayee ? 'hook-fee-paid' : 'unallocated-payout',
    stage: 'paid', scope: 'recipient-aggregate', asset, amount, from: BASE_POOL_MANAGER, to, beneficiary,
    beneficiaryRole: projectPayee ? 'project-protocol-recipient' : 'unallocated',
    attribution: projectPayee ? 'project-payee-identified; payout may include other credits' : 'recipient verified; fee roles unallocated',
    verification: 'receipt-reconciled',
    logs: [logEvidence(burn, 'ERC-6909 burn'), ...(transfer ? [logEvidence(transfer, 'Transfer')] : []), logEvidence(entry, 'Claimed')],
  };
}

function flaunchDistribution(entry, logs, profile) {
  const poolId = topicWord(entry.topics[1]);
  const values = decodeWords(entry.data, 5);
  if (!poolId || !values) return [];
  const [total, creator, community, treasury, protocol] = values;
  const allocations = [
    [creator, 'creator-distributed', 'creator'],
    [community, 'community-distributed', 'bid-wall'],
    [treasury, 'treasury-distributed', 'pool-treasury'],
    [protocol, 'hook-fee-distributed', 'project-protocol'],
  ];
  if (allocations.reduce((sum, [amount]) => sum + BigInt(amount), 0n) !== BigInt(total)) return [];
  let after = logs.findLast(log => log.index < entry.index && log.address === entry.address
    && log.signature === topic.flaunchDistributed && log.topics[1] === poolId)?.index ?? -1;

  return allocations.flatMap(([amount, kind, beneficiaryRole]) => {
    if (!BigInt(amount)) return [];
    const bidWall = beneficiaryRole === 'bid-wall';
    const deposit = logs.find(log => {
      if (bidWall) return log.index > after && log.index < entry.index && log.address === profile.bidWall
        && log.signature === topic.flaunchBidWallDeposit && log.topics[1] === poolId && decodeWords(log.data, 2)?.[0] === amount;
      if (log.index <= after || log.index >= entry.index || log.address !== profile.escrow || log.signature !== topic.flaunchDeposit || log.topics[1] !== poolId) return false;
      const [recipient, asset, credited] = decodeWords(log.data, 3) ?? [];
      return Boolean(addressWord(recipient)) && addressWord(asset) === FLETH && credited === amount;
    });
    if (deposit) after = deposit.index;
    const payee = deposit ? bidWall ? profile.bidWall : addressWord(decodeWords(deposit.data, 3)[0]) : null;
    return [{
      hook: profile.address, kind, stage: 'distributed', scope: 'pool', poolId, asset: FLETH, amount,
      from: entry.address, to: deposit ? bidWall ? profile.bidWall : profile.escrow : null, beneficiary: payee, beneficiaryRole,
      verification: deposit ? 'receipt-reconciled' : 'distribution-event', distributionTotalRaw: BigInt(total).toString(),
      logs: [...(deposit ? [logEvidence(deposit, bidWall ? 'BidWallDeposit' : 'Deposit')] : []), logEvidence(entry, 'PoolFeesDistributed')],
    }];
  });
}

function flaunchReferral(entry) {
  const [recipient, token, amount] = decodeWords(entry.data, 3) ?? [];
  const asset = addressWord(token);
  const beneficiary = addressWord(recipient);
  const poolId = topicWord(entry.topics[1]);
  if (!asset || !beneficiary || !amount || !poolId) return null;
  return {
    hook: entry.address, kind: 'referral-accrued', stage: 'accrued', scope: 'pool', poolId, asset, amount,
    from: entry.address, to: null, beneficiary, beneficiaryRole: 'referrer', verification: 'allocation-event',
    logs: [logEvidence(entry, 'ReferrerFeePaid')],
  };
}

function toFact(proof, entry, decoded, assets) {
  const { logs: _, ...receipt } = proof;
  const { amount, asset, ...flow } = decoded;
  const metadata = asset === ZERO_ADDRESS ? native : assets.get(`${proof.chainId}:${asset}`);
  return {
    id: `${proof.chainId}:${proof.txHash}:${entry.index}:${flow.kind}`,
    ...receipt, poolId: null, ...flow, asset, symbol: metadata?.symbol ?? null, decimals: metadata?.decimals ?? null,
    amountRaw: BigInt(amount).toString(),
  };
}

export function decodeEconomics(datasets) {
  const proofs = new Map();
  const assets = new Map();
  const prices = [];
  const coverage = [];
  for (const dataset of datasets) {
    if (dataset.version !== 1) throw new Error('Unsupported economics evidence version');
    for (const asset of dataset.assets ?? []) {
      if (addressPattern.test(asset.address) && typeof asset.symbol === 'string' && Number.isInteger(asset.decimals) && asset.decimals >= 0 && asset.decimals <= 255) {
        assets.set(`${asset.chainId}:${asset.address}`, asset);
      }
    }
    prices.push(...(dataset.prices ?? []));
    for (const record of dataset.proofs) {
      const proof = receiptEvidence(record);
      if (!proof) continue;
      const key = `${proof.chainId}:${proof.txHash}`;
      const existing = proofs.get(key);
      if (existing && !sameReceipt(existing, proof)) {
        throw new Error('Conflicting observations for the same economics receipt');
      }
      proofs.set(key, proof);
    }
    coverage.push(...(dataset.coverage ?? []));
  }

  const claims = [];
  const facts = [];
  const recipientRoles = new Map();
  for (const proof of proofs.values()) {
    const used = new Set();
    for (const entry of proof.logs) {
      let decoded;
      if (entry.address === CLANKER_V5_HOOK && v5Credits.has(entry.signature)) {
        decoded = clankerV5Credit(entry, proof.logs, used);
        if (decoded) {
          const roles = recipientRoles.get(decoded.beneficiary) ?? new Set();
          roles.add(decoded.beneficiaryRole);
          recipientRoles.set(decoded.beneficiary, roles);
        }
      } else if (entry.address === CLANKER_V5_ESCROW && entry.signature === topic.claimed) {
        claims.push({ proof, entry });
      } else if (v4Hooks.has(entry.address) && entry.signature === topic.v4Claim) {
        decoded = clankerV4Claim(entry, proof.logs);
      } else if (flaunchHooks.has(entry.address)) {
        if (entry.signature === topic.flaunchDistributed) {
          facts.push(...flaunchDistribution(entry, proof.logs, flaunchHooks.get(entry.address)).map(flow => toFact(proof, entry, flow, assets)));
        } else if (entry.signature === topic.flaunchReferral) {
          decoded = flaunchReferral(entry);
        }
      }
      if (decoded && BigInt(decoded.amount)) facts.push(toFact(proof, entry, decoded, assets));
    }
  }
  for (const { proof, entry } of claims) {
    const decoded = clankerV5Claim(entry, proof.logs, recipientRoles);
    if (decoded && BigInt(decoded.amount)) facts.push(toFact(proof, entry, decoded, assets));
  }

  facts.sort((a, b) => b.blockNumber - a.blockNumber || a.id.localeCompare(b.id));
  return { profiles, facts: valueFacts(facts, prices), coverage };
}

export async function loadEconomics({ evidenceFile: primary = evidenceFile, additionalEvidenceFiles = [] } = {}) {
  const datasets = await Promise.all([primary, ...additionalEvidenceFiles].map(async path => JSON.parse(await readFile(path, 'utf8'))));
  return decodeEconomics(datasets);
}

export async function refreshEconomics(store, options) {
  const { refreshEconomics: run } = await import('./live.mjs');
  return run(store, options);
}

export async function backfillEconomics(store, options) {
  const { backfillEconomics: run } = await import('./live.mjs');
  return run(store, options);
}

export { economicsCoverage } from './live.mjs';
