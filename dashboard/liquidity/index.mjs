import { AbiCoder, Interface, keccak256, toUtf8String } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { readQuantity } from '../indexer/events.mjs';
import { chainSources, validAddress, zeroAddress } from '../indexer/manifest.mjs';
import { fetchData } from '../indexer/sources.mjs';
import { deploymentGuide, reserveDeployment, reservesGuide } from './deployments.mjs';

const coder = AbiCoder.defaultAbiCoder();
const keyType = '(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)';
const resultType = `(uint256 coreAmount0,uint256 coreAmount1,uint256 hookReserves0,uint256 hookReserves1,
  uint256 hookEffective0,uint256 hookEffective1,uint160 sqrtPriceX96,int24 tick,uint128 activeLiquidity,
  uint256 blockNumber,address statsProvider,uint16 hookPermissions,bool hasCustomAccounting,uint8 statsStatus)`;
const lens = new Interface([
  `function getPoolTVL(address manager,${keyType} key) view returns (${resultType} result)`,
  `function getPoolTVLPaged(address manager,${keyType} key,address provider,bytes cursor,uint32 maxReads)
    view returns (${resultType} result, bytes nextCursor, bool done)`,
]);
const statuses = ['NO_HOOK', 'NOT_SUPPORTED', 'DIRECT', 'EXTERNAL', 'INVALID_PROVIDER', 'CALL_FAILED', 'INVALID_RESPONSE', 'INSUFFICIENT_GAS'];
const hashPattern = /^0x[\da-f]{64}$/i;
const bytePattern = /^0x(?:[\da-f]{2})+$/i;
const hex = (value) => `0x${value.toString(16)}`;
const keyForManager = (chainId, manager) => `${chainId}/${manager}`;
const unavailable = (reason) => ({ state: 'unavailable', reason });
const unsupported = (reason) => ({ state: 'unsupported', reason });
const archivalError = (error) => /missing trie|historical state|state is not available|pruned|header not found|state unavailable|ancient block/i.test(error?.message);
const unsupportedBlockHash = (error) => /(?:unmarshal|deserialize).*?(?:object|map)|invalid (?:block (?:tag|number)|type: map)|expected (?:block number|a string)|(?:eip-?1898|block hash (?:argument|parameter)).*(?:unsupported|not supported)/i.test(error?.message);

function poolEvidence(evidence) {
  if ((evidence?.event ?? evidence?.type) !== 'Initialize') return undefined;
  const { chainId, blockNumber, blockHash, fee, tickSpacing } = evidence;
  const addresses = [evidence.manager, evidence.currency0, evidence.currency1, evidence.hook ?? evidence.hookAddress];
  if (!addresses.every(validAddress) || !Number.isSafeInteger(chainId) || chainId <= 0
      || !Number.isSafeInteger(blockNumber) || blockNumber <= 0
      || (blockHash != null && !hashPattern.test(blockHash))) return undefined;
  const [manager, currency0, currency1, hook] = addresses.map((address) => address.toLowerCase());
  if (currency0 >= currency1 || !Number.isInteger(fee) || (fee !== 0x800000 && (fee < 0 || fee > 1_000_000))
      || !Number.isInteger(tickSpacing) || tickSpacing < 1 || tickSpacing > 32767) return undefined;
  const key = [currency0, currency1, fee, tickSpacing, hook];
  const poolId = keccak256(coder.encode([keyType], [key]));
  if (evidence.poolId != null && (typeof evidence.poolId !== 'string' || evidence.poolId.toLowerCase() !== poolId)) return undefined;
  return { chainId, manager, currency0, currency1, hook, key, poolId, blockNumber, blockHash: blockHash?.toLowerCase() };
}

function rpcFor(url, signal, fetcher) {
  return async (method, params, timeout = 4800) => {
    const data = await fetchData(url, { body: { jsonrpc: '2.0', id: 1, method, params }, fetcher, signal, timeout });
    if (data?.id !== 1 || !Object.hasOwn(data, 'result') || data.error) {
      throw Error(data?.error?.message ?? 'Incomplete JSON-RPC response');
    }
    return data.result;
  };
}

async function readBlock(rpc, tag) {
  const result = await rpc('eth_getBlockByNumber', [typeof tag === 'number' ? hex(tag) : tag, false]);
  if (!hashPattern.test(result?.hash)) throw Error('Provider omitted the block hash');
  const number = readQuantity(result.number, 'snapshot block');
  const timestamp = readQuantity(result.timestamp, 'snapshot timestamp');
  if ((typeof tag === 'number' && tag !== number) || !number || !timestamp) throw Error('Provider returned a different block');
  return { number, hash: result.hash.toLowerCase(), timestamp };
}

async function reserveSnapshot(call, deployment, pool) {
  const args = [pool.manager, pool.key];
  const read = async (name, values) => {
    const data = await call(deployment.lensAddress, lens.encodeFunctionData(name, values));
    if (typeof data !== 'string' || data.length > 8194 || !bytePattern.test(data)) throw Error('Invalid Lens response');
    const decoded = lens.decodeFunctionResult(name, data);
    if (lens.encodeFunctionResult(name, decoded).toLowerCase() !== data.toLowerCase()) throw Error('Invalid Lens encoding');
    return decoded;
  };
  try {
    const [snapshot] = await read('getPoolTVL', args);
    return snapshot;
  } catch (error) {
    if (unsupportedBlockHash(error) || archivalError(error)) throw error;
    // Page cursors come only from this request, and every page uses the same block.
    let cursor = '0x';
    for (let page = 0; page < 12; page += 1) {
      const [snapshot, next, done] = await read('getPoolTVLPaged', [...args, zeroAddress, cursor, 4096]);
      if (done && next === '0x') return snapshot;
      if (done || next === '0x' || next === cursor) throw Error('Invalid Lens cursor');
      cursor = next;
    }
  }
  throw Error('The Lens scan exceeded its page budget');
}

function hookReserves(snapshot, pool) {
  const status = statuses[Number(snapshot.statsStatus)];
  const provider = snapshot.statsProvider.toLowerCase();
  if (!status || (status === 'NO_HOOK') !== (pool.hook === zeroAddress)) throw Error('Invalid Lens hook status');
  if (status === 'NO_HOOK') return { state: 'not-applicable', status };
  if (status !== 'DIRECT' && status !== 'EXTERNAL') return { state: 'unknown', status };
  if (provider === zeroAddress || (status === 'DIRECT') !== (provider === pool.hook)
      || snapshot.hookEffective0 > snapshot.hookReserves0 || snapshot.hookEffective1 > snapshot.hookReserves1) {
    throw Error('Invalid Lens hook reserves');
  }
  return {
    state: 'self-reported', status, provider,
    amount0Raw: snapshot.hookReserves0.toString(), amount1Raw: snapshot.hookReserves1.toString(),
    effective0Raw: snapshot.hookEffective0.toString(), effective1Raw: snapshot.hookEffective1.toString(),
  };
}

async function tokenMetadata(call, address, nativeSymbol) {
  if (address === zeroAddress) {
    return { symbol: nativeSymbol ?? null, decimals: nativeSymbol ? 18 : null, metadataSource: nativeSymbol ? 'native-currency' : null };
  }
  const [decimalsResult, symbolResult] = await Promise.allSettled([
    call(address, '0x313ce567', 1700), call(address, '0x95d89b41', 1700),
  ]);
  const encoded = decimalsResult.value;
  const decimals = hashPattern.test(encoded) && BigInt(encoded) <= 255n ? Number(BigInt(encoded)) : null;
  let symbol = null;
  try {
    const data = symbolResult.value;
    if (typeof data === 'string' && data.length <= 386 && bytePattern.test(data)) {
      const value = (hashPattern.test(data) ? toUtf8String(data).replace(/\0+$/, '') : coder.decode(['string'], data)[0]).trim();
      if (/^[\p{L}\p{N} ._+$/-]{1,32}$/u.test(value)) symbol = value;
    }
  } catch {
    // Broken or missing token metadata leaves the exact raw amounts usable.
  }
  return { symbol, decimals, metadataSource: symbol !== null || decimals !== null ? 'token-contract' : null };
}

async function readProvider(rpc, url, deployment, pool, requestedBlock) {
  if (readQuantity(await rpc('eth_chainId', []), 'chain ID') !== pool.chainId) throw Error('Provider serves a different chain');
  const finalized = await readBlock(rpc, 'finalized');
  if ((requestedBlock ?? pool.blockNumber) > finalized.number) return unavailable('The requested pool state has not finalized yet.');
  const pinned = requestedBlock == null || requestedBlock === finalized.number ? finalized : await readBlock(rpc, requestedBlock);
  if (pinned.number < deployment.lensStart) return unsupported('Uniswap ReservesLens had not been deployed at that block.');
  if (pool.blockHash) {
    const initialize = pool.blockNumber === pinned.number ? pinned : await readBlock(rpc, pool.blockNumber);
    if (initialize.hash !== pool.blockHash) return unavailable('The indexed initialization block does not match the provider’s canonical chain.');
  }

  async function atBlock(tag, binding) {
    const checkCode = async (address, expected) => {
      const code = await rpc('eth_getCode', [address, tag]);
      if (typeof code !== 'string' || code.length > 131074 || !bytePattern.test(code) || keccak256(code) !== expected) {
        throw Error('The official contract code could not be verified');
      }
    };
    await Promise.all([
      checkCode(pool.manager, deployment.managerCodeHash), checkCode(deployment.lensAddress, deployment.lensCodeHash),
    ]);
    const call = (to, data, timeout) => rpc('eth_call', [{ to, data }, tag], timeout);
    const snapshot = await reserveSnapshot(call, deployment, pool);
    const flags = Number.parseInt(pool.hook.slice(-4), 16) & 0x3fff;
    if (snapshot.blockNumber !== BigInt(pinned.number) || snapshot.sqrtPriceX96 === 0n || Math.abs(Number(snapshot.tick)) > 887272
        || Number(snapshot.hookPermissions) !== flags || snapshot.hasCustomAccounting !== Boolean(flags & 0xf)) {
      throw Error('The Lens response does not match the pool and block');
    }
    const stats = hookReserves(snapshot, pool);
    const [token0, token1] = await Promise.all([pool.currency0, pool.currency1].map((address) => tokenMetadata(call, address, deployment.nativeSymbol)));
    if (binding === 'finalized-number' && (await readBlock(rpc, pinned.number)).hash !== pinned.hash) {
      throw Error('The finalized block hash changed during the read');
    }
    return {
      state: 'verified', chainId: pool.chainId, poolId: pool.poolId, manager: pool.manager,
      asOf: { blockNumber: pinned.number, blockHash: pinned.hash, timestamp: pinned.timestamp, finality: 'finalized', binding },
      source: { rpc: new URL(url).hostname, lens: deployment.lensAddress, lensCodeHash: deployment.lensCodeHash,
        managerCodeHash: deployment.managerCodeHash, url: reservesGuide, deploymentsUrl: deploymentGuide },
      currency0: { address: pool.currency0, amountRaw: snapshot.coreAmount0.toString(), ...token0 },
      currency1: { address: pool.currency1, amountRaw: snapshot.coreAmount1.toString(), ...token1 },
      sqrtPriceX96: snapshot.sqrtPriceX96.toString(), tick: Number(snapshot.tick), activeLiquidity: snapshot.activeLiquidity.toString(),
      hasCustomAccounting: snapshot.hasCustomAccounting, hookReserves: stats,
    };
  }

  try {
    return await atBlock({ blockHash: pinned.hash, requireCanonical: true }, 'block-hash');
  } catch (error) {
    if (!unsupportedBlockHash(error)) throw error;
    if ((await readBlock(rpc, pinned.number)).hash !== pinned.hash) throw Error('The finalized block hash changed before the read');
    return atBlock(hex(pinned.number), 'finalized-number');
  }
}

export function poolReserveLoader(store, {
  fetcher, deploymentFor = reserveDeployment, rpcUrlsFor = (chainId) => chainSources(chainId).rpc,
} = {}) {
  const cache = new Map();
  const inFlight = new Map();

  async function read(pool, deployment, blockNumber) {
    const signal = AbortSignal.timeout(19000);
    let failure;
    let pruned = false;
    for (const url of [...new Set(rpcUrlsFor(pool.chainId))].slice(0, 4)) {
      if (signal.aborted) break;
      try {
        const result = await readProvider(rpcFor(url, signal, fetcher), url, deployment, pool, blockNumber);
        if (result.state === 'verified') return result;
        failure = result;
      } catch (error) {
        pruned ||= archivalError(error);
      }
    }
    return failure ?? unavailable(pruned
      ? 'The public providers could not read the required finalized state. An archive RPC may be needed.'
      : 'The public providers could not complete a verified reserve read.');
  }

  return async (evidence, { blockNumber } = {}) => {
    const pool = poolEvidence(evidence);
    if (!pool) return unavailable('A complete indexed pool initialization is required.');
    const deployment = deploymentFor(pool.chainId);
    if (!deployment || pool.manager !== deployment.manager) {
      return unsupported('A verified Uniswap ReservesLens deployment is unavailable for this PoolManager.');
    }
    const indexed = store?.memory?.managers?.get(keyForManager(pool.chainId, pool.manager));
    if (blockNumber != null) {
      if (!Number.isSafeInteger(blockNumber) || blockNumber < pool.blockNumber) return unavailable('The pool was uninitialized at the requested block.');
      if (blockNumber < deployment.lensStart) return unsupported('Uniswap ReservesLens had not been deployed at that block.');
    }
    const target = blockNumber ?? indexed?.historicalCutoffBlock;
    const cacheKey = `${pool.chainId}/${pool.manager}/${pool.poolId}/${pool.blockNumber}/${pool.blockHash ?? ''}/${target ?? 'finalized'}`;
    const previous = cache.get(cacheKey);
    if (previous?.expiresAt > Date.now()) return previous.result;
    if (inFlight.has(cacheKey)) return inFlight.get(cacheKey);
    if (inFlight.size >= 4) return unavailable('Reserve reads are busy. Try again in a moment.');
    const pending = read(pool, deployment, target).then((result) => {
      cache.delete(cacheKey);
      if (cache.size >= 256) cache.delete(cache.keys().next().value);
      cache.set(cacheKey, { result, expiresAt: Date.now() + (result.state === 'verified' ? 60000 : 8000) });
      return result;
    }).finally(() => inFlight.delete(cacheKey));
    inFlight.set(cacheKey, pending);
    return pending;
  };
}
