import { keccak256, toUtf8Bytes, Transaction } from '../commissioning-runtime/vendor/ethers-6.16.0.mjs';

const quantity = (n) => '0x' + n.toString(16);
const normalized = (s) => s.toLowerCase();
const hexHash = (s) => typeof s === 'string' && /^0x[\da-f]{64}$/i.test(s);
export function rpcClient(url, chainId) {
  const endpoint = new URL(url);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.hash ||
    !((loopback && endpoint.protocol === 'http:') || (chainId !== 31337 && endpoint.protocol === 'https:'))
  )
    throw Error('Use a loopback synthetic RPC or HTTPS public read endpoint.');
  const readMethods = new Set([
    'eth_chainId',
    'eth_blockNumber',
    'eth_getCode',
    'eth_getBlockByNumber',
    'eth_getLogs',
    'eth_getTransactionReceipt',
    'eth_getTransactionByHash',
    'eth_getTransactionCount',
    'eth_call',
    'eth_estimateGas',
  ]);
  return async (method, params = []) => {
    if (!readMethods.has(method) && !(chainId === 31337 && loopback && method === 'eth_sendRawTransaction'))
      throw Error('Unavailable RPC method.');
    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw Error('RPC unavailable (HTTP ' + response.status + ').');
    const body = await response.json();
    if (body.error || !Object.hasOwn(body, 'result'))
      throw Error(body.error?.message || 'Invalid RPC response');
    return body.result;
  };
}
export async function simulate(rpc, manifest, request) {
  await verify(rpc, manifest);
  if (
    !request ||
    !/^0x[\da-f]{40}$/i.test(request.from) ||
    !/^0x[\da-f]{40}$/i.test(request.to) ||
    !manifest.contracts.some((c) => normalized(c.address) === normalized(request.to)) ||
    !/^0x(?:[\da-f]{2})*$/i.test(request.data) ||
    !/^0x(?:0|[1-9a-f][\da-f]*)$/i.test(request.value ?? '0x0')
  ) {
    throw Error('Supply the sender, a pinned contract, encoded call data and a hex value.');
  }
  const block = await rpc('eth_getBlockByNumber', ['latest', false]);
  const call = { from: request.from, to: request.to, data: request.data, value: request.value ?? '0x0' };
  const [returnData, estimatedGas] = await Promise.all([
    rpc('eth_call', [call, block.number]),
    rpc('eth_estimateGas', [call, block.number]),
  ]);
  if ((await rpc('eth_getBlockByNumber', [block.number, false]))?.hash !== block.hash) {
    throw Error('Simulation block changed. Repeat the preflight.');
  }
  return {
    chainId: manifest.chainId,
    block: { number: Number(block.number), hash: block.hash },
    call,
    returnData,
    estimatedGas,
  };
}
export async function verify(rpc, m) {
  if (![31337, 84532, 8453].includes(m.chainId) || Number(await rpc('eth_chainId')) !== m.chainId)
    throw Error('Wrong RPC chain.');
  if (
    !hexHash(m.anchorHash) ||
    !Number.isSafeInteger(m.anchorBlock) ||
    m.anchorBlock < 0 ||
    !Number.isSafeInteger(m.start) ||
    m.start < 0
  )
    throw Error('Invalid deployment anchor.');
  if (!Array.isArray(m.contracts) || !m.contracts.length || m.contracts.length > 64)
    throw Error('A deployment requires pinned contract runtimes.');
  const block = await rpc('eth_getBlockByNumber', [quantity(m.anchorBlock), false]);
  if (block?.hash !== m.anchorHash) throw Error('Deployment anchor is missing or changed.');
  for (const c of m.contracts) {
    if (!/^0x[\da-f]{40}$/i.test(c.address) || !hexHash(c.codeHash))
      throw Error('Invalid contract identity.');
    const code = await rpc('eth_getCode', [c.address, 'latest']);
    if (code === '0x' || keccak256(code) !== normalized(c.codeHash))
      throw Error('Deployment runtime code changed for ' + c.address);
  }
}
async function openStream(rpc, store, m) {
  await verify(rpc, m);
  const contracts = m.contracts.map((c) => [normalized(c.address), normalized(c.codeHash)]).sort();
  const manifest = keccak256(
    toUtf8Bytes(
      JSON.stringify([m.chainId, m.anchorBlock, m.anchorHash, m.start, m.confirmations ?? 0, contracts]),
    ),
  );
  const parent =
    m.start === 0
      ? '0x' + '0'.repeat(64)
      : (await rpc('eth_getBlockByNumber', [quantity(m.start - 1), false]))?.hash;
  if (!hexHash(parent)) throw Error('Deployment history is unavailable.');
  return store.open({
    stream: m.stream,
    chainId: m.chainId,
    anchor: m.anchorHash,
    start: m.start,
    parent,
    manifest,
  });
}
export async function sync(rpc, store, m, maxBlocks = 32) {
  const tip = await openStream(rpc, store, m);
  const blockAt = (n) => rpc('eth_getBlockByNumber', [quantity(n), false]);
  if (tip.height >= m.start && (await blockAt(tip.height))?.hash !== tip.hash) {
    await store.rewind({ deployment: tip._id, expected: tip.hash });
    return { rewound: true };
  }
  const depth = m.confirmations ?? 0;
  if (!Number.isInteger(depth) || depth < 0) throw Error('Invalid confirmation depth.');
  const head = Number(await rpc('eth_blockNumber')) - depth;
  const addresses = m.contracts.map((c) => normalized(c.address));
  let previous = tip.hash;
  for (let n = tip.height + 1; n <= Math.min(head, tip.height + maxBlocks); n++) {
    const block = await blockAt(n);
    if (!block || block.parentHash !== previous) break;
    const records = await rpc('eth_getLogs', [{ blockHash: block.hash, address: addresses }]);
    const logs = records.map((l) => {
      if (
        l.removed ||
        l.blockHash !== block.hash ||
        Number(l.blockNumber) !== n ||
        !addresses.includes(normalized(l.address))
      )
        throw Error('Provider returned logs for a different block or address.');
      return {
        transaction: normalized(l.transactionHash),
        index: Number(l.logIndex),
        address: normalized(l.address),
        topics: l.topics.map(normalized),
        data: normalized(l.data),
      };
    });
    await store.append({ deployment: tip._id, number: n, hash: block.hash, parent: previous, logs });
    previous = block.hash;
  }
  return { head };
}
export async function relaySigned(rpc, store, m, raw, expectedSender) {
  if (m.chainId !== 31337) throw Error('Only synthetic transactions may be relayed.');
  const tip = await openStream(rpc, store, m);
  const tx = Transaction.from(raw);
  if (
    !tx.isSigned() ||
    tx.chainId !== 31337n ||
    tx.from.toLowerCase() !== expectedSender.toLowerCase() ||
    !tx.to ||
    !m.contracts.some((c) => normalized(c.address) === normalized(tx.to))
  )
    throw Error('Signed packet does not match the sender, chain or deployment.');
  const id = await store.prepare({
    deployment: tip._id,
    hash: tx.hash,
    actor: normalized(tx.from),
    nonce: tx.nonce,
    raw: raw.toLowerCase(),
  });
  const receipt = await rpc('eth_getTransactionReceipt', [tx.hash]);
  if (receipt) {
    const block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]);
    if (
      block?.hash !== receipt.blockHash ||
      Number(await rpc('eth_blockNumber')) - Number(receipt.blockNumber) < (m.confirmations ?? 0)
    )
      return { hash: tx.hash, state: 'pending' };
    const state = Number(receipt.status) === 1 ? 'confirmed' : 'reverted';
    await store.record({ id, state, receiptBlock: receipt.blockHash });
    return { hash: tx.hash, state };
  }
  const existing = await rpc('eth_getTransactionByHash', [tx.hash]);
  if (!existing) {
    if (Number(await rpc('eth_getTransactionCount', [tx.from, 'pending'])) > tx.nonce) {
      await store.record({ id, state: 'needs_review' });
      return { hash: tx.hash, state: 'needs_review' };
    }
    const hash = await rpc('eth_sendRawTransaction', [raw]);
    if (hash !== tx.hash) throw Error('Broadcast hash differs from signed packet.');
  }
  await store.record({ id, state: 'broadcast' });
  return { hash: tx.hash, state: 'broadcast' };
}
