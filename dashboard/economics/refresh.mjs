import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeEconomics, evidenceFile } from './index.mjs';
import { decodeWords, topic, v5Credits } from './events.mjs';
import { BASE, CLANKER_V5_ESCROW, CLANKER_V5_HOOK, ZERO_ADDRESS, profiles } from './profiles.mjs';
import { priceRequests } from './prices.mjs';

export const baseRpc = 'https://base-rpc.publicnode.com';
export const archiveRpc = 'https://base.gateway.tenderly.co';

export const referenceTransactions = [
  '0x0021987f472530c248404508dae667eeea8d3003f8b96ceaad6019695ef87f3c',
  '0x1ca1ca7144220aeab51bbca78ef269b3a4a38d96eb6fa55d98c4ccc8dce7b940',
  '0x070c659c968e39e796d7849d2243cc208a2dd5d43a614652a7ebb2e83c9edde3',
  '0xeb42c62e66c72a64fc94a2de1c62183e63b454fc811a74e8abb33b302f7189bf',
  '0x12a37aa37048e76be05fae85fa636f297ac43631b3e036871314680fbbf385ff',
  '0x982079899ef576d3bf575a2c2155a663ee5b06d80fbe951ece6866bba542d7d4',
  '0x68c46786ada4948f4db890589d733d26396de28d90ba8e48280fe756fbf38198',
  '0x76c432a89a5fb41849bf7170e268bf176b427356da06ea0b3a0c2ff4e8628f66',
];

export const streams = [
  { name: 'clanker-v4-settlement', address: profiles.filter(p => p.adapter === 'clanker-v4').map(p => p.address), topics: [topic.v4Claim] },
  { name: 'clanker-v5-credits', address: CLANKER_V5_HOOK, topics: [...v5Credits.keys()] },
  { name: 'clanker-v5-settlement', address: CLANKER_V5_ESCROW, topics: [topic.claimed] },
  { name: 'flaunch-distribution', address: profiles.filter(p => p.adapter === 'flaunch-distribution').map(p => p.address), topics: [topic.flaunchDistributed, topic.flaunchReferral] },
];

export function blockHex(number) {
  return `0x${number.toString(16)}`;
}

export async function eachBatch(items, run) {
  const results = [];
  for (let offset = 0; offset < items.length; offset += 4) {
    results.push(...await Promise.all(items.slice(offset, offset + 4).map(run)));
  }
  return results;
}

function rpcClient(rpcUrl, fetchImpl, signal) {
  return async function rpc(method, params) {
    const response = await fetchImpl(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(15000),
      body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }),
    });
    if (!response.ok) throw new Error(`${method} returned HTTP ${response.status}`);
    const message = await response.json();
    if (message.error) throw new Error(`${method}: ${message.error.message}`);
    return message.result;
  };
}

export function baseProviderPool(urls, fetchImpl, signal) {
  const used = new Set();
  const clients = [...new Set(urls)].map(url => ({ call: rpcClient(url, fetchImpl, signal), origin: new URL(url).origin }));
  const unavailable = new Set();
  async function rpc(method, params) {
    let error;
    for (const client of clients) {
      if (unavailable.has(client.origin)) continue;
      signal?.throwIfAborted();
      try {
        client.check ??= client.call('eth_chainId', []).then(chain => {
          if (Number(chain) !== BASE) throw new Error('Economics scan requires Base mainnet');
          return chain;
        }).catch(failure => {
          unavailable.add(client.origin);
          throw failure;
        });
        const chain = await client.check;
        const result = method === 'eth_chainId' ? chain : await client.call(method, params);
        if (result == null) throw new Error(`${method} has no indexed result`);
        used.add(client.origin);
        return result;
      } catch (failure) {
        error = failure;
      }
    }
    throw error ?? new Error('No verified free Base provider is available');
  }
  return { rpc, used };
}

export async function fetchProof(rpc, hash, finalizedNumber) {
  const receipt = await rpc('eth_getTransactionReceipt', [hash]);
  if (!receipt || receipt.transactionHash !== hash || receipt.status !== '0x1' || Number(receipt.blockNumber) > finalizedNumber) {
    throw new Error(`Receipt is unavailable, failed or unfinalized for ${hash}`);
  }
  const block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]);
  if (!block || block.hash !== receipt.blockHash) throw new Error(`Canonical block check failed for ${hash}`);
  const { hash: blockHash, number, timestamp } = block;
  return { chainId: BASE, header: { hash: blockHash, number, timestamp }, receipt };
}

function symbolFromHex(value) {
  if (!/^0x(?:[0-9a-f]{2})+$/i.test(value ?? '')) return null;
  const bytes = Buffer.from(value.slice(2), 'hex');
  const length = bytes.length === 32 ? 32 : Number(`0x${bytes.subarray(32, 64).toString('hex')}`);
  if (!Number.isInteger(length) || length < 1 || length > 80 || (bytes.length !== 32 && (bytes.length < 64 + length || Number(`0x${bytes.subarray(0, 32).toString('hex')}`) !== 32))) return null;
  const text = bytes.subarray(bytes.length === 32 ? 0 : 64, bytes.length === 32 ? length : 64 + length).toString('utf8').replace(/\0+$/, '');
  return text && !/[\u0000-\u001f\u007f-\u009f\ufffd]/u.test(text) ? text : null;
}

async function readAsset(rpc, { asset: address, blockNumber, blockHash }) {
  try {
    const tag = blockHex(blockNumber);
    const [rawDecimals, rawSymbol] = await Promise.all([
      rpc('eth_call', [{ to: address, data: '0x313ce567' }, tag]),
      rpc('eth_call', [{ to: address, data: '0x95d89b41' }, tag]),
    ]);
    const decimals = Number(decodeWords(rawDecimals, 1)?.[0]);
    const symbol = symbolFromHex(rawSymbol);
    if (!symbol || !Number.isInteger(decimals) || decimals < 0 || decimals > 255) return null;
    return { chainId: BASE, address, decimals, symbol, blockNumber, blockHash, rawDecimals, rawSymbol };
  } catch {
    return null;
  }
}

export async function enrichEvidence(rpc, dataset, retained = null) {
  const facts = decodeEconomics(retained ? [retained, dataset] : [dataset]).facts;
  const transactions = new Set(dataset.proofs.map(({ receipt }) => receipt.transactionHash));
  const newFacts = facts.filter(fact => transactions.has(fact.txHash));
  const assets = new Map();
  const existing = new Set((retained?.assets ?? []).map(asset => asset.address));
  for (const fact of newFacts) {
    if (fact.asset !== ZERO_ADDRESS && !assets.has(fact.asset) && !existing.has(fact.asset)) assets.set(fact.asset, fact);
  }
  dataset.assets = (await eachBatch([...assets.values()], fact => readAsset(rpc, fact))).filter(Boolean);
  dataset.prices = (await eachBatch(priceRequests(newFacts), async request => {
    try {
      const tag = blockHex(request.observedAtBlock);
      const [rawRound, block] = await Promise.all([
        rpc('eth_call', [{ to: request.feed, data: '0xfeaf968c' }, tag]),
        rpc('eth_getBlockByNumber', [tag, false]),
      ]);
      if (block?.number !== tag || !/^0x[0-9a-f]{64}$/.test(block.hash) || !decodeWords(rawRound, 5)) return null;
      return { ...request, rawRound, blockHash: block.hash };
    } catch {
      return null;
    }
  })).filter(Boolean);
  return dataset;
}

export async function scanStream(rpc, stream, fromBlock, toBlock, limit) {
  const transactions = new Map();
  const errors = [];
  let matchingLogs = 0;
  const ranges = [];
  for (let end = toBlock; end >= fromBlock; end -= 10000) {
    const start = Math.max(fromBlock, end - 9999);
    try {
      const logs = await rpc('eth_getLogs', [{ fromBlock: blockHex(start), toBlock: blockHex(end), address: stream.address, topics: [stream.topics] }]);
      if (!Array.isArray(logs)) throw new Error('Missing logs result');
      if (logs.some(log => log.removed || !/^0x[0-9a-f]{64}$/.test(log.transactionHash))) throw new Error('Malformed finalized log');
      if (logs.length >= 1000 && stream.guardResultCap) throw new Error('Possible provider log cap reached');
      ranges.push({ fromBlock: start, toBlock: end });
      matchingLogs += logs.length;
      for (const log of [...logs].reverse()) {
        const related = transactions.get(log.transactionHash) ?? [];
        related.push(log);
        transactions.set(log.transactionHash, related);
      }
    } catch (error) {
      errors.push({ fromBlock: start, toBlock: end, message: error.message });
    }
  }
  const selected = [...transactions.keys()].slice(0, limit);
  return {
    transactions: selected,
    matched: new Map(selected.map(hash => [hash, transactions.get(hash)])),
    coverage: {
      chainId: BASE, mode: 'bounded-event-scan', stream: stream.name, fromBlock, toBlock,
      ranges, matchingLogs, matchingTransactions: transactions.size, selectedTransactions: selected.length,
      status: errors.length ? 'incomplete' : selected.length === transactions.size ? 'complete' : 'sampled',
      ...(errors.length ? { errors } : {}),
    },
  };
}

export async function captureEconomics({
  rpcUrl = baseRpc, fallbackRpcUrls = rpcUrl === baseRpc ? [archiveRpc] : [], fetchImpl = fetch, transactionHashes = referenceTransactions,
  scanBlocks = 0, receiptLimit = 20,
} = {}) {
  if (!Number.isSafeInteger(scanBlocks) || scanBlocks < 0 || scanBlocks > 100000) throw new RangeError('scanBlocks must be between 0 and 100000');
  if (!Number.isSafeInteger(receiptLimit) || receiptLimit < 1 || receiptLimit > 100) throw new RangeError('receiptLimit must be between 1 and 100');
  const { rpc, used } = baseProviderPool([rpcUrl, ...fallbackRpcUrls], fetchImpl);
  const [chainId, finalized] = await Promise.all([rpc('eth_chainId', []), rpc('eth_getBlockByNumber', ['finalized', false])]);
  if (Number(chainId) !== BASE || !finalized?.hash || !Number.isSafeInteger(Number(finalized.number))) {
    throw new Error('Economics capture requires Base mainnet with a finalized head');
  }
  const toBlock = Number(finalized.number);
  const observed = scanBlocks ? await Promise.all(streams.map(stream => scanStream(rpc, stream, Math.max(0, toBlock - scanBlocks + 1), toBlock, receiptLimit))) : [];
  const want = [...new Set([...transactionHashes, ...observed.flatMap(stream => stream.transactions)])];
  const proofs = await eachBatch(want, hash => fetchProof(rpc, hash, toBlock));
  const coverage = [
    ...(transactionHashes.length ? [{ chainId: BASE, mode: 'selected-receipts', status: 'sampled', selectedTransactions: new Set(transactionHashes).size }] : []),
    ...observed.map(stream => stream.coverage),
  ];
  const dataset = {
    version: 1, capturedAt: new Date().toISOString(),
    provider: new URL(rpcUrl).origin, finalized: { chainId: BASE, blockNumber: toBlock, blockHash: finalized.hash },
    proofs, assets: [], coverage,
  };
  await enrichEvidence(rpc, dataset);
  dataset.providers = [...used];
  return dataset;
}

function canonicalReceipt(record) {
  const { receipt, header } = record;
  return JSON.stringify({ header, status: receipt.status, transactionHash: receipt.transactionHash,
    logs: receipt.logs.map(log => [log.address.toLowerCase(), log.logIndex, log.topics, log.data]) });
}

async function main() {
  const args = process.argv.slice(2);
  const value = key => args[args.indexOf(key) + 1];
  const rpcUrl = args.includes('--rpc') ? value('--rpc') : baseRpc;
  const scanBlocks = args.includes('--scan-blocks') ? Number(value('--scan-blocks')) : 0;
  const receiptLimit = args.includes('--receipt-limit') ? Number(value('--receipt-limit')) : 20;
  if (args.includes('--verify')) {
    const expected = JSON.parse(await readFile(evidenceFile, 'utf8'));
    const observed = await captureEconomics({ rpcUrl, transactionHashes: expected.proofs.map(item => item.receipt.transactionHash) });
    const actual = new Map(observed.proofs.map(item => [item.receipt.transactionHash, canonicalReceipt(item)]));
    for (const proof of expected.proofs) {
      if (actual.get(proof.receipt.transactionHash) !== canonicalReceipt(proof)) throw new Error(`Receipt changed for ${proof.receipt.transactionHash}`);
    }
    console.log(`Verified ${expected.proofs.length} Base mainnet receipts against ${new URL(rpcUrl).origin}`);
    return;
  }
  if (!args.includes('--out') || !value('--out')) throw new Error('Pass --out FILE to save a read-only Base capture');
  const observed = await captureEconomics({ rpcUrl, scanBlocks, receiptLimit });
  const path = resolve(value('--out'));
  await writeFile(path, `${JSON.stringify(observed, null, 2)}\n`);
  console.log(`Saved ${observed.proofs.length} Base mainnet receipts to ${path}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
