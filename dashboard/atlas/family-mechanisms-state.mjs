import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { id as keccak } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { chainSources } from '../indexer/manifest.mjs';
import { fetchData } from '../indexer/sources.mjs';
import { writeArtifact } from './edition-capture.mjs';

const readJson = path => readFile(path, 'utf8').then(JSON.parse);
const configurations = {
  PhiEthHooks: { poolManager: 'address', phiEth: 'address' },
  SaturnOmnichainV4Hook: { POOL_MANAGER: 'address', TOKEN: 'address', LIQUIDITY_BOOTSTRAPPER: 'address',
    initialTick: 'int24', poolInitialized: 'bool' },
  OrketHook: { poolManager: 'address', market: 'address', factory: 'address', valsSigner: 'address', lambda: 'number',
    initialized: 'bool', yesPoolId: 'bytes32', noPoolId: 'bytes32' },
  GlueHook: { POOL_MANAGER: 'address', poolManager: 'address', MANAGER: 'address', NATIVEWRAP: 'address' },
  LaunchHook: { poolManager: 'address', factory: 'address', creator: 'address', owner: 'address', treasury: 'address',
    distributor: 'address', feeRouter: 'address', feeEscrow: 'address' },
  LauncherHook: { poolManager: 'address' },
  UniV3FeeAggregator: { poolManager: 'address', factory: 'address', feeRecipient: 'address',
    feePips: 'number', tokenJar: 'address', protocolFeeMultiplier: 'number' },
  BunniHook: { poolManager: 'address', owner: 'address', getHookFeeRecipient: 'address' },
  TickRangeHook: { poolManager: 'address', tickLowerBound: 'int24', tickUpperBound: 'int24' },
  EthgasHook: { poolManager: 'address', ethgasLookahead: 'address', feeCollector: 'address', aclManager: 'address', paused: 'bool',
    defaultFastLpFee: 'number', defaultSlowLpFee: 'number', defaultFastHookFee: 'number', defaultSlowHookFee: 'number' },
};
const archiveProviders = {
  1: ['https://rpc.mevblocker.io', 'https://eth-mainnet.g.alchemy.com/public'],
  10: ['https://opt-mainnet.g.alchemy.com/public'],
  137: ['https://polygon-mainnet.g.alchemy.com/public'],
  42161: ['https://arb-pokt.nodies.app', 'https://arbitrum-one.public.blastapi.io', 'https://arb-mainnet.g.alchemy.com/public'],
};

const fieldWord = /^0x[0-9a-f]{64}$/i;

export function decodeStateWord(word, type) {
  if (!fieldWord.test(word ?? '')) return null;
  const value = BigInt(word);
  if (type === 'address') return value >> 160n ? null : '0x' + word.slice(-40).toLowerCase();
  if (type === 'bool') return value <= 1n ? Boolean(value) : null;
  if (type === 'int24') {
    const signed = BigInt.asIntN(24, value);
    return BigInt.asUintN(256, signed) === value ? signed.toString() : null;
  }
  return type === 'bytes32' ? word.toLowerCase() : value.toString();
}

async function callRpc(url, requests, request) {
  const body = requests.map(([method, params], index) => ({ jsonrpc: '2.0', id: index + 1, method, params }));
  const response = await request(url, { body: body.length === 1 ? body[0] : body, timeout: 10000 });
  const results = new Map((Array.isArray(response) ? response : [response]).map(row => [row?.id, row?.result]));
  return body.map(({ id }) => results.get(id) ?? null);
}

async function collectGroup(group, captured, request) {
  const { chainId, pin } = group[0];
  const block = '0x' + pin.blockNumber.toString(16);
  const header = ['eth_getBlockByNumber', [block, false]];
  const providers = [...new Set([pin.url, ...(archiveProviders[chainId] ?? []), ...chainSources(chainId, {}).rpc])].filter(Boolean);
  for (const url of providers) {
    const todo = group.filter(row => !captured[row.id] || row.fields.some(([name, , signature]) =>
      signature && !captured[row.id].results.some(read => read.name === name)));
    if (!todo.length) break;
    try {
      const [network] = await callRpc(url, [['eth_chainId', []]], request);
      if (Number(network) !== chainId) continue;
      let misses = 0;
      for (let first = 0; first < todo.length && misses < 3; first += 3) {
        const chunk = todo.slice(first, first + 3);
        const calls = chunk.flatMap(({ address, id, fields }) => fields.map(([basicName, type, signature, poolId]) => {
          const name = signature ? basicName : basicName + '()';
          const calldata = keccak(signature ?? name).slice(0, 10) + (poolId?.slice(2) ?? '');
          return { id, name, type, calldata, rpc: ['eth_call', [{ to: address, data: calldata }, block]] };
        }));
        const results = await callRpc(url, [header, ...calls.map(call => call.rpc), header], request).catch(() => []);
        if (results[0]?.hash?.toLowerCase() !== pin.blockHash || results.at(-1)?.hash?.toLowerCase() !== pin.blockHash
          || Number(results[0].timestamp) !== pin.timestamp || Number(results[0].number) !== pin.blockNumber) {
          misses++;
          continue;
        }
        const accepted = new Map();
        calls.forEach(({ id, name, type, calldata }, index) => {
          const result = results[index + 1];
          const value = decodeStateWord(result, type);
          if (value === null) return;
          const reads = accepted.get(id) ?? [];
          reads.push({ name, calldata, result, value, status: 'observed' });
          accepted.set(id, reads);
        });
        misses = accepted.size ? 0 : misses + 1;
        for (const row of chunk) {
          const reads = accepted.get(row.id);
          if (!reads) continue;
          const endpoint = new URL(url);
          const prior = captured[row.id];
          const fresh = new Set(reads.map(read => read.name));
          captured[row.id] = { compilationId: row.compilationId, codeSha256: row.pin.bytecodeSha256,
            blockNumber: pin.blockNumber, blockHash: pin.blockHash, timestamp: pin.timestamp,
            url: endpoint.origin + endpoint.pathname, results: [...(prior?.results ?? []).filter(read => !fresh.has(read.name)),
              ...reads.map(read => ({ ...read, url: endpoint.origin + endpoint.pathname }))] };
        }
      }
    } catch { /* The next configured provider can supply the same block. */ }
  }
}

export async function collectFamilyState(root, request = fetchData) {
  const path = resolve(root, 'research-family-mechanism-state.json');
  const [source, observed, previous, detail] = await Promise.all([
    readJson(resolve(root, 'research-source-export.json')),
    readJson(resolve(root, 'research-observations.json')),
    readJson(path).catch(() => null),
    readJson(resolve(root, 'baseline-details-all.json')).catch(() => null),
  ]);
  if (source.inventoryCapturedAt !== observed.inventoryCapturedAt) throw Error('Source and runtime observations use different frozen inventories.');
  const deployments = previous?.inventoryCapturedAt === observed.inventoryCapturedAt ? previous.deployments : {};
  const groups = new Map();
  for (const [id, match] of Object.entries(source.positiveMatches)) {
    const pin = observed.deployments[id]?.runtime;
    const fields = configurations[match.contractName];
    if (!fields || pin?.status !== 'observed' || !match.compilationId) continue;
    const [chain, address] = id.split(':');
    const groupKey = chain + ':' + pin.blockHash + ':' + pin.url;
    const group = groups.get(groupKey) ?? [];
    const retained = deployments[id];
    if (retained && (retained.blockHash !== pin.blockHash || retained.codeSha256 !== pin.bytecodeSha256
      || retained.compilationId !== match.compilationId)) delete deployments[id];
    const routePools = match.contractName === 'UniV3FeeAggregator' ? (detail?.details?.[chain + '/' + address]?.pools ?? [])
      .filter(pool => pool.hook === address && fieldWord.test(pool.poolId)).slice(0, 4) : [];
    const reads = [...Object.entries(fields), ...[...new Set(routePools.map(pool => pool.poolId))]
      .map(poolId => ['Underlying venue for ' + poolId, 'address', 'poolIdToExternalPool(bytes32)', poolId])];
    group.push({ id, address, chainId: Number(chain), pin, fields: reads, compilationId: match.compilationId });
    groups.set(groupKey, group);
  }
  const entries = [...groups.values()];
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(entries.length, 8) }, async () => {
    while (cursor < entries.length) await collectGroup(entries[cursor++], deployments, request);
  }));
  const result = { inventoryCapturedAt: observed.inventoryCapturedAt, deployments };
  await writeArtifact(path, result);
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await collectFamilyState(process.argv[2] ?? '.daiboon/dashboard/atlas');
  console.log(Object.keys(result.deployments).length + ' deployments have block-pinned mechanism state.');
}
