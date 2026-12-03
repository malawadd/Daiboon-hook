import { setTimeout as delay } from 'node:timers/promises';
import { chainSources } from './manifest.mjs';
import { readQuantity, topicsFor } from './events.mjs';

const hashPattern = /^0x[\da-f]{64}$/i;
const hex = (number) => '0x' + number.toString(16);
const errorText = (error) => String(error?.message ?? error);
const cooldowns = new Map();
const explorerSlots = new Map();
const throttleDelay = (response) => {
  const header = response.headers.get('retry-after');
  const seconds = Number(header);
  if (header && Number.isFinite(seconds)) return Math.max(1000, seconds * 1000);
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(1000, date - Date.now()) : 30000;
};

export class RangeSizeError extends Error {}

export function providerCooldowns() {
  return Object.fromEntries([...cooldowns].filter(([, until]) => until > Date.now()));
}

export function restoreProviderCooldowns(previous) {
  for (const [origin, until] of Object.entries(previous ?? {})) {
    if (typeof until === 'number' && until > Date.now() && until <= Date.now() + 86400000) {
      cooldowns.set(origin, Math.max(until, cooldowns.get(origin) ?? 0));
    }
  }
}

export async function fetchData(url, { fetcher = fetch, signal, timeout = 12000, method, headers, body, text } = {}) {
  const origin = new URL(url).origin;
  if (cooldowns.get(origin) > Date.now()) throw Error('Provider is honoring a rate limit');
  cooldowns.delete(origin);
  const timer = AbortSignal.timeout(timeout);
  const response = await fetcher(url, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    redirect: 'error',
    headers: { accept: text ? 'application/x-ndjson, application/json' : 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: signal ? AbortSignal.any([signal, timer]) : timer,
  });
  if (!response.ok) {
    // Retain JSON-RPC's error reason, with the route and headers kept private.
    const data = await response.json().catch(() => undefined);
    const message = data?.error?.message;
    if (response.status === 413 || /(?:range|block).*?(?:too large|exceed|limited|blocks are not supported)|maximum allowed number/i.test(message ?? '')) {
      throw new RangeSizeError(message ?? 'Response too large');
    }
    const error = Error(message ? `HTTP ${response.status}: ${message}` : `HTTP ${response.status}`);
    error.status = response.status;
    if (response.status === 429) {
      error.retryAfter = throttleDelay(response);
      cooldowns.set(origin, Date.now() + error.retryAfter);
    }
    throw error;
  }
  return text ? response.text() : response.json();
}

function parseBlock(block) {
  if (!block || !hashPattern.test(block.hash)) throw Error('Provider omitted block hash');
  if (!hashPattern.test(block.parentHash)) throw Error('Provider omitted parent hash');
  return {
    number: readQuantity(block.number, 'block number'),
    hash: block.hash.toLowerCase(),
    parentHash: block.parentHash.toLowerCase(),
    timestamp: readQuantity(block.timestamp, 'block timestamp'),
  };
}

function rpcResponse(row) {
  if (!row || !Object.hasOwn(row, 'result')) {
    const message = row?.error?.message ?? 'Malformed JSON-RPC response';
    if (row?.error?.code === -32005 || row?.error?.code === -32012
      || /(?:range|block).*?(?:too large|exceed|limited|blocks are not supported)|maximum allowed number/i.test(message)) {
      throw new RangeSizeError(message);
    }
    throw Error(message);
  }
  return row.result;
}

function createRpc(url, label, options, cap) {
  const { chainId, signal, minimumRequestInterval = 0 } = options;
  let ready;
  let next = 0;
  let pausedUntil = 0;
  const raw = async (body) => {
    signal?.throwIfAborted();
    if (pausedUntil > Date.now()) throw Error('Provider is honoring a rate limit');
    const wait = Math.max(0, next - Date.now());
    next = Math.max(Date.now(), next) + minimumRequestInterval;
    if (wait) await delay(wait, undefined, { signal });
    try {
      return await fetchData(url, { ...options, body });
    } catch (error) {
      if (error.retryAfter) pausedUntil = Date.now() + error.retryAfter;
      throw error;
    }
  };
  const call = async (method, params) => rpcResponse(await raw({ jsonrpc: '2.0', id: 1, method, params }));
  const verify = async () => {
    if (!ready) {
      ready = call('eth_chainId', []).then((id) => {
        if (readQuantity(id, 'chain ID') !== chainId) throw Error('Endpoint serves a different chain');
      });
      ready.catch(() => { ready = undefined; });
    }
    return ready;
  };
  return {
    label,
    cap,
    async block(blockNumber) {
      await verify();
      const block = parseBlock(await call('eth_getBlockByNumber', [
        typeof blockNumber === 'number' ? hex(blockNumber) : blockNumber, false,
      ]));
      if (typeof blockNumber === 'number' && block.number !== blockNumber) throw Error('Provider returned a different block');
      return block;
    },
    async code(address, blockNumber) {
      await verify();
      const code = await call('eth_getCode', [address, hex(blockNumber)]);
      if (typeof code !== 'string' || !/^0x(?:[\da-f]{2})*$/i.test(code)) throw Error('Provider omitted runtime code');
      return code;
    },
    async receipt(transactionHash) {
      await verify();
      const receipt = await call('eth_getTransactionReceipt', [transactionHash]);
      if (receipt?.transactionHash?.toLowerCase() !== transactionHash || !Array.isArray(receipt.logs)) {
        throw Error('Provider omitted transaction receipt');
      }
      return receipt;
    },
    async blocks(numbers) {
      await verify();
      const body = numbers.map((number, index) => ({
        jsonrpc: '2.0', id: index + 1, method: 'eth_getBlockByNumber', params: [hex(number), false],
      }));
      const rows = await raw(body);
      if (!Array.isArray(rows) || rows.length !== numbers.length) throw Error('Incomplete block batch');
      const blocks = rows.map((row) => parseBlock(rpcResponse(row)));
      if (new Set(blocks.map((block) => block.number)).size !== numbers.length
          || !numbers.every((number) => blocks.some((block) => block.number === number))) {
        throw Error('Block batch returned unexpected blocks');
      }
      return blocks;
    },
    async logs(manager, kind, fromBlock, toBlock, poolIds) {
      if (cap && toBlock - fromBlock + 1 > cap) throw new RangeSizeError(`Provider limits range to ${cap} blocks`);
      await verify();
      const rows = await call('eth_getLogs', [{
        address: manager,
        fromBlock: hex(fromBlock),
        toBlock: hex(toBlock),
        topics: [topicsFor[kind], ...(poolIds?.length ? [poolIds] : [])],
      }]);
      if (!Array.isArray(rows)) throw Error('Provider omitted logs');
      // A provider-specific timestamp is not part of the log coordinates.
      // Read canonical numbered headers for timestamps from JSON-RPC.
      if (rows.length < 1000) return rows.map(({ blockTimestamp, ...log }) => log);
      // Some RPC gateways silently truncate instead of emitting an error.
      // When the only remaining interval is one block, collect all receipts.
      if (fromBlock !== toBlock) throw new RangeSizeError('Possible RPC result cap reached');
      const [block, receipts] = await Promise.all([
        call('eth_getBlockByNumber', [hex(fromBlock), false]),
        call('eth_getBlockReceipts', [hex(fromBlock)]),
      ]);
      const expected = new Set(block?.transactions?.map((hash) => hash.toLowerCase()));
      if (!Array.isArray(receipts) || !expected.size || receipts.length !== expected.size) {
        throw Error('RPC may have truncated this dense block');
      }
      const blockHash = parseBlock(block).hash;
      const complete = [];
      for (const receipt of receipts) {
        if (receipt.blockHash?.toLowerCase() !== blockHash || !expected.delete(receipt.transactionHash?.toLowerCase())
            || !Array.isArray(receipt.logs)) throw Error('RPC returned incomplete block receipts');
        complete.push(...receipt.logs.filter((log) => log.address?.toLowerCase() === manager
          && topicsFor[kind].includes(log.topics?.[0]?.toLowerCase()))
          .map(({ blockTimestamp, ...log }) => log));
      }
      return complete;
    },
  };
}

function createBlockscout(url, options) {
  const base = url.replace(/\/api\/eth-rpc$/, '');
  const origin = new URL(url).origin;
  const request = async (endpoint, config) => {
    if (cooldowns.get(origin) > Date.now()) throw Error('Explorer is honoring a rate limit');
    const waiting = Math.max(0, (explorerSlots.get(origin) ?? 0) - Date.now());
    explorerSlots.set(origin, Date.now() + waiting + 250);
    if (waiting) await delay(waiting, undefined, { signal: options.signal });
    return fetchData(endpoint, { ...options, ...config });
  };
  return {
    label: `Blockscout ${new URL(url).hostname}`,
    indexedTopics: true,
    async block(number) {
      if (typeof number !== 'number') throw Error('Explorer requires a numbered block');
      const row = await request(`${base}/api/v2/blocks/${number}`);
      const block = parseBlock({
        number: row.height, hash: row.hash, parentHash: row.parent_hash,
        timestamp: Math.floor(Date.parse(row.timestamp) / 1000),
      });
      if (block.number !== number) throw Error('Explorer returned a different block');
      return block;
    },
    async logs(manager, kind, fromBlock, toBlock, poolIds) {
      const parameters = {
        address: manager, fromBlock: hex(fromBlock), toBlock: hex(toBlock),
        topics: [topicsFor[kind], ...(poolIds?.length ? [poolIds] : [])],
      };
      const combined = [];
      let cursor;
      for (let page = 0; page < 30; page++) {
        const body = {
          jsonrpc: '2.0', id: 1, method: 'eth_getLogs',
          params: [{ ...parameters, ...(cursor ? { paging_options: cursor } : {}) }],
        };
        const rows = rpcResponse(await request(url, { body }));
        if (!Array.isArray(rows)) throw Error('Explorer omitted logs');
        const last = rows.at(-1);
        if (last && cursor?.logIndex === last.logIndex && cursor?.blockNumber === last.blockNumber) {
          throw Error('Explorer pagination repeated a page');
        }
        combined.push(...rows);
        if (rows.length < 1000) return combined;
        if (fromBlock < toBlock) throw new RangeSizeError('Explorer result cap reached');
        cursor = {
          logIndex: last.logIndex, blockNumber: last.blockNumber,
          transactionIndex: readQuantity(last.transactionIndex),
        };
      }
      throw Error('Explorer pagination did not reach the end of a block');
    },
  };
}

let routescanNextRequest = 0;
let routescanPausedUntil = 0;

function createRoutescan(chainId, token, options) {
  const base = `https://api.routescan.io/v2/network/mainnet/evm/${chainId}/etherscan/api`;
  const get = async (query) => {
    if (routescanPausedUntil > Date.now()) throw Error('Routescan is honoring a rate limit');
    const wait = Math.max(0, routescanNextRequest - Date.now());
    routescanNextRequest = Math.max(Date.now(), routescanNextRequest) + (token ? 225 : 550);
    if (wait) await delay(wait, undefined, { signal: options.signal });
    try {
      return await fetchData(base + '?' + new URLSearchParams(query), {
        ...options, headers: token ? { apikey: token } : undefined,
      });
    } catch (error) {
      if (error.retryAfter) routescanPausedUntil = Date.now() + error.retryAfter;
      throw error;
    }
  };
  return {
    label: `Routescan ${chainId}`,
    indexedTopics: true,
    async logs(manager, kind, fromBlock, toBlock, poolIds) {
      const filters = poolIds?.length
        ? poolIds.map((poolId) => ({ topic0: topicsFor.initialize[0], topic1: poolId, topic0_1_opr: 'and' }))
        : topicsFor[kind].map((topic0) => ({ topic0 }));
      const combined = [];
      for (const filter of filters) {
        for (let page = 1; page <= 25; page++) {
          const response = await get({
            module: 'logs', action: 'getLogs', address: manager, fromBlock, toBlock, page, offset: '1000', ...filter,
          });
          const rows = response.result;
          if (!Array.isArray(rows)) {
            if (/limit|block range|too large/i.test(String(rows))) throw new RangeSizeError('Indexed archive range exceeds its request limit');
            throw Error('Indexed archive did not return logs');
          }
          if (response.status === '0' && rows.length && !poolIds?.length) throw Error('Indexed archive returned an incomplete result');
          combined.push(...rows.map((row) => ({ ...row, blockTimestamp: row.timeStamp })));
          if (rows.length < 1000) break;
          if (fromBlock !== toBlock) throw new RangeSizeError('Indexed archive result cap reached');
          if (page === 25) throw Error('Indexed archive did not reach the end of the block');
        }
      }
      return combined;
    },
  };
}

function createHyperSync(chainId, token, options) {
  const url = `https://${chainId}.hypersync.xyz`;
  const headers = { authorization: `Bearer ${token}` };
  const query = (body) => fetchData(url + '/query', { ...options, body, headers, timeout: 18000 });
  return {
    label: `Envio HyperSync ${chainId}`,
    indexedTopics: true,
    async archiveHead() {
      const row = await fetchData(url + '/height', { ...options, headers });
      return readQuantity(row.height, 'archive head');
    },
    async block(number) {
      if (typeof number !== 'number') throw Error('Historical API requires a numbered block');
      const row = await query({
        from_block: number, to_block: number + 1, include_all_blocks: true,
        field_selection: { block: ['number', 'hash', 'parent_hash', 'timestamp'] },
      });
      const block = row.data?.blocks?.[0];
      const parsed = parseBlock(block && { ...block, parentHash: block.parent_hash });
      if (parsed.number !== number) throw Error('Historical API returned the wrong block');
      return parsed;
    },
    async logs(manager, kind, fromBlock, toBlock, poolIds) {
      const logs = [];
      const maximumPages = poolIds?.length ? 3 : 20;
      let position = fromBlock;
      for (let page = 0; page < maximumPages && position <= toBlock; page++) {
        const row = await query({
          from_block: position, to_block: toBlock + 1,
          logs: [{ address: [manager], topics: [topicsFor[kind], ...(poolIds?.length ? [poolIds] : [])] }],
          field_selection: {
            block: ['number', 'timestamp'],
            log: ['block_number', 'block_hash', 'transaction_hash', 'log_index', 'address', 'data', 'topic0', 'topic1', 'topic2', 'topic3'],
          },
          max_num_logs: 800,
        });
        const next = readQuantity(row.next_block, 'page cursor');
        if (next <= position || next > toBlock + 1 || !Array.isArray(row.data?.logs)) {
          throw Error('Historical API did not cover the requested range');
        }
        const timestamps = new Map(row.data.blocks?.map((block) => [readQuantity(block.number), block.timestamp]));
        for (const log of row.data.logs) {
          logs.push({
            address: log.address, blockNumber: log.block_number, blockHash: log.block_hash,
            transactionHash: log.transaction_hash, logIndex: log.log_index, data: log.data,
            topics: [log.topic0, log.topic1, log.topic2, log.topic3].filter((topic) => topic !== undefined && topic !== null),
            blockTimestamp: timestamps.get(readQuantity(log.block_number)),
          });
        }
        if (logs.length > 800 && fromBlock < toBlock) throw new RangeSizeError('Historical log range is dense');
        position = next;
      }
      if (position <= toBlock && !logs.length) throw Error('Historical query reached its page budget');
      if (position <= toBlock && !poolIds?.length) throw new RangeSizeError('Historical query reached its page budget');
      return logs;
    },
  };
}

export function buildSources(manager, options = {}) {
  const { address, chainId } = manager;
  const env = options.env ?? process.env;
  const configuration = chainSources(chainId, env);
  const common = { ...options, address, chainId };
  const providerList = configuration.rpc.map((url) => {
    const hostname = new URL(url).hostname;
    // Defaults apply to the public guest endpoints. A user-supplied endpoint
    // can use a different cap and is learned by the run through retries.
    const cap = hostname.endsWith('.rpc.thirdweb.com') ? 1000
      : (hostname.endsWith('.drpc.org') ? 100 : undefined);
    return createRpc(url, `RPC ${hostname}`, common, cap);
  });
  const accelerated = [];
  if (env.ENVIO_API_TOKEN) accelerated.push(createHyperSync(chainId, env.ENVIO_API_TOKEN, common));
  if (configuration.blockscout) accelerated.push(createBlockscout(configuration.blockscout, common));
  if ([1, 43114].includes(chainId)) accelerated.push(createRoutescan(chainId, env.CENSUS_ROUTESCAN_FREE_KEY, common));
  return {
    chain: providerList,
    logs: [...accelerated, ...providerList],
  };
}

export function temporarySourceFailure(error) {
  return !(error instanceof RangeSizeError)
    && /rate limit|HTTP (401|403|404|429|5\d\d)|timed out|fetch failed|timeout|refused|not available|not enabled/i.test(errorText(error));
}
