import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chainSources, staticManagers, zeroAddress } from '../indexer/manifest.mjs';
import { decodeLog, eventTopics } from '../indexer/events.mjs';
import { fetchData } from '../indexer/sources.mjs';
import { writeArtifact } from './edition-capture.mjs';

const readJson = path => readFile(path, 'utf8').then(JSON.parse);
const hash = /^0x[0-9a-f]{64}$/;
const word = /^(0x)0{24}[0-9a-f]{40}$/;
const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const managers = new Map(staticManagers.map(item => [item.chainId, item]));
const archive = {
  1: ['https://rpc.mevblocker.io', 'https://eth-mainnet.g.alchemy.com/public'],
  8453: ['https://base-mainnet.g.alchemy.com/public', 'https://mainnet.base.org'],
  4663: ['https://robinhood.rpc.pinax.network', 'https://robinhood.drpc.org'],
};

function tokenPayment(log, token, payer, recipient) {
  const [topic, from, to] = log.topics;
  if (log.address !== token || log.topics.length !== 3 || topic !== transfer ||
    !word.test(from) || !word.test(to) || !hash.test(log.data) ||
    '0x' + from.slice(-40) !== payer || '0x' + to.slice(-40) !== recipient) return null;
  return { ...log, logIndex: Number(log.logIndex), amountRaw: BigInt(log.data).toString() };
}

export function saturnBootstrapCase(id, match, packet) {
  if (!packet || packet.compilationId !== match?.compilationId) return null;
  const { receipt, header, url, config } = packet;
  const chainId = Number(id.split(':')[0]);
  const address = id.split(':')[1];
  const { manager, token, bootstrapper } = config;
  const txHash = match.deployment?.transactionHash;
  if (!hash.test(txHash ?? '') || receipt.transactionHash !== txHash || Number(receipt.status) !== 1 ||
    receipt.blockHash !== header.hash || !hash.test(header.hash) || receipt.blockNumber !== header.number ||
    Number(header.number) !== match.deployment?.blockNumber || !Number.isSafeInteger(Number(header.timestamp)) ||
    !Array.isArray(receipt.logs)) return null;
  const eventLogs = receipt.logs.filter(log => log.address === manager && log.blockHash === receipt.blockHash &&
    log.transactionHash === txHash && log.blockNumber === receipt.blockNumber);
  const init = eventLogs.filter(log => log.topics[0] === eventTopics.Initialize).map(log => decodeLog(log, manager, 'initialize'))
    .filter(log => log.hook === address && log.currency0 === zeroAddress && log.currency1 === token);
  if (!init.length || new Set(init.map(log => log.poolId)).size !== init.length) return null;
  const positions = eventLogs.filter(log => log.topics[0] === eventTopics.ModifyLiquidity).map(log => decodeLog(log, manager, 'activity'))
    .filter(log => bootstrapper && log.sender === bootstrapper && BigInt(log.liquidityDelta) > 0n);
  const caseId = 'saturn-initialization:' + id + ':' + txHash;
  const proofLogs = [];
  const seeded = [];
  for (const [index, pool] of init.entries()) {
    proofLogs.push({ logIndex: pool.logIndex, address: manager, event: 'PoolManager.Initialize', topics: pool.rawTopics, data: pool.rawData,
      decoded: { poolId: pool.poolId, currency0: pool.currency0, currency1: token, fee: pool.fee, hook: address,
        tickSpacing: pool.tickSpacing, tick: pool.tick, sqrtPriceX96: pool.sqrtPriceX96 } });
    const first = pool.logIndex, next = init[index + 1]?.logIndex ?? Number.MAX_SAFE_INTEGER;
    const position = positions.find(log => pool.poolId === log.poolId && log.logIndex > first && log.logIndex < next);
    if (!position) continue;
    const payment = receipt.logs.find(log => log.transactionHash === txHash && log.blockHash === receipt.blockHash
      && Number(log.logIndex) > position.logIndex && Number(log.logIndex) < next && tokenPayment(log, token, bootstrapper, manager));
    if (!payment) continue;
    const tokenLog = tokenPayment(payment, token, bootstrapper, manager);
    proofLogs.push({ logIndex: position.logIndex, address: manager, event: 'PoolManager.ModifyLiquidity', topics: position.rawTopics, data: position.rawData,
      decoded: { sender: position.sender, poolId: position.poolId, tickLower: position.tickLower, tickUpper: position.tickUpper,
        liquidityDelta: position.liquidityDelta, salt: position.salt } },
    { logIndex: tokenLog.logIndex, address: token, event: 'Transfer', topics: tokenLog.topics, data: tokenLog.data,
      decoded: { from: bootstrapper, to: manager, amountRaw: tokenLog.amountRaw } });
    seeded.push({ amountRaw: tokenLog.amountRaw, logs: [pool.logIndex, position.logIndex, tokenLog.logIndex] });
  }
  const flows = seeded.length ? [{
    claimId: caseId + ':funding', role: 'Bootstrapper inventory', stage: 'position-funding', stageLabel: 'Launch inventory deposited',
    asset: token, assetId: chainId + ':' + token, amountRaw: seeded.reduce((sum, row) => sum + BigInt(row.amountRaw), 0n).toString(),
    payer: bootstrapper, recipient: manager, beneficiary: null, scope: 'Aggregate token principal across the ' +
      seeded.length + ' reconciled positions in this transaction', logIndexes: seeded.flatMap(row => row.logs), caseId,
    proofStatus: 'receipt-reconciled', formula: 'Sum the matching token Transfer amounts after each positive bootstrapper ModifyLiquidity log.',
  }] : [];
  const feeRates = [...new Set(init.map(log => log.fee))].sort((a, b) => a - b);
  return { id: caseId, title: 'Saturn launch initialization', kind: 'initialization', chainId, blockNumber: Number(header.number),
    blockHash: header.hash, timestamp: Number(header.timestamp), txHash, url: managers.get(chainId)?.explorerUrl?.split('/address/')[0] + '/tx/' + txHash,
    provider: url, sourceReferents: ['mechanism-location-initializer'], logs: proofLogs, flows,
    initializedPools: init.map(log => ({ poolId: log.poolId, fee: log.fee, tickSpacing: log.tickSpacing, logIndex: log.logIndex })),
    summary: 'The launch receipt initializes ' + init.length + ' exact v4 pool' + (init.length === 1 ? '' : 's') +
      ' with this hook. Its key fee settings are ' + feeRates.join(', ') + ' pips. ' + (seeded.length
        ? seeded.length + ' positions show a positive bootstrapper liquidity delta and matching launch-token payment to PoolManager.'
        : 'This receipt has no reconciled bootstrapper-funded v4 position delta.') };
}

async function rpc(url, requests, request) {
  const body = requests.map(([method, params], index) => ({ jsonrpc: '2.0', id: index + 1, method, params }));
  const response = await request(url, { body: body.length === 1 ? body[0] : body, timeout: 10000 });
  const byId = new Map((Array.isArray(response) ? response : [response]).map(row => [row?.id, row?.result]));
  return body.map(({ id }) => byId.get(id) ?? null);
}

async function collectChain(chain, rows, deployments, request) {
  const urls = [...new Set([...(archive[chain] ?? []), ...chainSources(chain, {}).rpc])];
  for (const url of urls) {
    const pending = rows.filter(row => !deployments[row.id]);
    if (!pending.length) break;
    const [sameChain] = await rpc(url, [['eth_chainId', []]], request).catch(() => []);
    if (Number(sameChain) !== chain) continue;
    let missed = 0;
    for (let start = 0; start < pending.length && missed < 3; start += 5) {
      const group = pending.slice(start, start + 5);
      const calls = group.flatMap(row => [
        ['eth_getTransactionReceipt', [row.match.deployment.transactionHash]],
        ['eth_getBlockByNumber', ['0x' + row.match.deployment.blockNumber.toString(16), false]],
      ]);
      const answers = await rpc(url, calls, request).catch(() => []);
      const results = answers.length ? answers : await Promise.all(calls.map(call =>
        rpc(url, [call], request).then(list => list[0]).catch(() => null)));
      let accepted = 0;
      for (const [index, row] of group.entries()) {
        const actual = results[index * 2], block = results[index * 2 + 1];
        if (!actual?.logs || !block?.hash) continue;
        const receipt = { blockNumber: actual.blockNumber, blockHash: actual.blockHash, transactionHash: actual.transactionHash, status: actual.status,
          logs: actual.logs.map(({ address, topics, data, blockNumber, blockHash, transactionHash, logIndex }) =>
            ({ address: address.toLowerCase(), topics, data, blockNumber, blockHash, transactionHash, logIndex })) };
        const packet = { compilationId: row.match.compilationId, url, receipt, config: row.config,
          header: { number: block.number, hash: block.hash, timestamp: block.timestamp } };
        if (!saturnBootstrapCase(row.id, row.match, packet)) continue;
        deployments[row.id] = packet;
        accepted++;
      }
      missed = accepted ? 0 : missed + 1;
    }
  }
}

export async function collectSaturnBootstrap(root, request = fetchData) {
  const path = join(root, 'research-saturn-bootstrap.json');
  const [source, state, previous] = await Promise.all([readJson(join(root, 'research-source-export.json')),
    readJson(join(root, 'research-family-mechanism-state.json')), readJson(path).catch(() => null)]);
  if (source.inventoryCapturedAt !== state.inventoryCapturedAt) throw Error('Saturn runtime and source matches use different inventories.');
  const deployments = previous?.inventoryCapturedAt === state.inventoryCapturedAt ? previous.deployments : {};
  const groups = new Map();
  for (const [id, match] of Object.entries(source.positiveMatches)) {
    if (match.contractName !== 'SaturnOmnichainV4Hook' || !match.deployment?.transactionHash ||
      !Number.isSafeInteger(match.deployment?.blockNumber)) continue;
    const chain = Number(id.split(':')[0]);
    const reads = state.deployments[id]?.results;
    if (!reads?.length) continue;
    const byName = new Map(reads.map(read => [read.name, read.value]));
    const config = { manager: byName.get('POOL_MANAGER()'), token: byName.get('TOKEN()'), bootstrapper: byName.get('LIQUIDITY_BOOTSTRAPPER()') };
    if (!config.manager || !config.token) continue;
    const group = groups.get(chain) ?? [];
    group.push({ id, match, config });
    groups.set(chain, group);
  }
  await Promise.all([...groups].map(([chain, rows]) => collectChain(chain, rows, deployments, request)));
  const output = { inventoryCapturedAt: state.inventoryCapturedAt, deployments };
  await writeArtifact(path, output);
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { deployments } = await collectSaturnBootstrap(process.argv[2] ?? '.daiboon/dashboard/atlas');
  console.log(Object.keys(deployments).length + ' Saturn deployment receipts retain canonical pool initialization logs.');
}
