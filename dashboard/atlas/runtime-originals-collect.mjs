import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chainSources } from '../indexer/manifest.mjs';
import { fetchData } from '../indexer/sources.mjs';
import { contentHash } from './edition-capture.mjs';
import { checkRuntimeOriginal, decodeRuntime, deploymentPattern, freezeRuntimeLedger,
  matchesRuntime, runtimeCoordinates, saveRuntimeOriginal } from './runtime-originals.mjs';

const blockHashPattern = /^0x[\da-f]{64}$/i;
const quantity = number => '0x' + number.toString(16);
const publicUrl = endpoint => {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.search && !url.username && !url.password && !url.hash ? url.href : null;
  } catch { return null; }
};

export async function frozenRuntimeObservations(root, edition, signal) {
  if (!/^\d{4}-\d{2}-\d{2}-[a-f0-9]{8}$/.test(edition ?? '')) throw Error('Choose an existing frozen atlas edition.');
  const path = join(root, 'editions', edition);
  const { hash, ...manifest } = JSON.parse(await readFile(join(path, 'manifest.json')));
  if (contentHash(manifest) !== hash || manifest.batchHashes?.length !== manifest.batches) throw Error('Frozen edition manifest failed its digest.');
  const observations = new Map();
  for (const [index, digest] of manifest.batchHashes.entries()) {
    signal?.throwIfAborted();
    const batch = JSON.parse(await readFile(join(path, 'part-' + index + '.json')));
    if (contentHash(batch) !== digest) throw Error('Frozen dossier batch failed its digest.');
    for (const { detail: { dossier } } of batch) {
      if (!deploymentPattern.test(dossier.id) || observations.has(dossier.id)) throw Error('Invalid frozen deployment inventory.');
      observations.set(dossier.id, dossier.state?.runtime);
    }
  }
  return observations;
}

async function rpc(endpoint, calls, request, signal) {
  const batch = calls.map(([method, params], index) => ({ jsonrpc: '2.0', id: index + 1, method, params }));
  try {
    const response = await request(endpoint, { body: batch.length === 1 ? batch[0] : batch, timeout: 9000, signal });
    const replies = new Map((Array.isArray(response) ? response : [response]).map(row => [row?.id, row?.result]));
    return batch.map(row => replies.get(row.id));
  } catch { signal?.throwIfAborted(); return []; }
}

async function header(endpoint, block, request, signal) {
  const [value] = await rpc(endpoint, [['eth_getBlockByNumber', [block, false]]], request, signal);
  const number = Number(value?.number);
  if (blockHashPattern.test(value?.hash ?? '') && Number.isSafeInteger(number) && number >= 0)
    return { blockNumber: number, blockHash: value.hash.toLowerCase() };
  return null;
}

async function captureGroup(chainId, group, options) {
  const { root, matched, request, signal, additionalRpc, log } = options;
  const chain = chainSources(chainId, {});
  const endpoints = [...new Set([...(additionalRpc[chainId] ?? []), ...group.map(record => record.runtime.url), ...chain.rpc, chain.blockscout].map(publicUrl).filter(Boolean))];
  const remaining = () => group.filter(row => !matched.has(row.pin.sha));
  const first = group[0].pin;
  const valid = [];
  for (const endpoint of endpoints) {
    if (!remaining().length) break;
    const [id] = await rpc(endpoint, [['eth_chainId', []]], request, signal);
    if (Number(id) !== chainId) continue;
    valid.push(endpoint);
    const block = await header(endpoint, quantity(first.blockNumber), request, signal);
    if (block?.blockHash === first.blockHash && block.blockNumber === first.blockNumber)
      await captureAt(endpoint, block, 'pinned-block');
  }
  for (const endpoint of valid) {
    if (!remaining().length) break;
    const later = await header(endpoint, 'latest', request, signal);
    if (later?.blockNumber > first.blockNumber) await captureAt(endpoint, later, 'later-block-digest-match');
  }
  log('Runtime originals', chainId, first.blockNumber, group.length - remaining().length, '/', group.length);

  async function captureAt(endpoint, block, method) {
    const pending = remaining();
    const hostname = new URL(endpoint).hostname;
    const batchSize = hostname.endsWith('.drpc.org') ? 3 : chainId === 42161 ? 1 : chainId === 4663 ? 8 : 20;
    const starts = Array.from({ length: Math.ceil(pending.length / batchSize) }, (_, index) => index * batchSize);
    let failures = 0;
    const tag = quantity(block.blockNumber);
    await work(starts, chainId === 4663 ? 1 : 3, async start => {
      signal?.throwIfAborted();
      if (failures >= 4) return;
      const batch = pending.slice(start, start + batchSize).filter(row => !matched.has(row.pin.sha));
      if (!batch.length) return;
      const calls = batch.map(row => ['eth_getCode', [row.deployment.split(':')[1], tag]]);
      let received = await rpc(endpoint, calls, request, signal);
      if (calls.length > 1 && !received.some(value => typeof value === 'string')) {
        const [probe] = await rpc(endpoint, [calls[0]], request, signal);
        if (typeof probe === 'string') {
          received = await Promise.all(calls.map(async (call, index) =>
            index === 0 ? probe : (await rpc(endpoint, [call], request, signal))[0]));
        }
      }
      if (!received.some(value => typeof value === 'string')) { failures++; return; }
      failures = 0;
      const pairs = received.map(decodeRuntime).flatMap((bytes, index) =>
        matchesRuntime(bytes, batch[index].pin) ? [[batch[index], bytes]] : []);
      if (!pairs.length || (await header(endpoint, tag, request, signal))?.blockHash !== block.blockHash) return;
      const seen = new Set();
      await Promise.all(pairs.filter(([{ pin }]) => {
        if (seen.has(pin.sha) || matched.has(pin.sha)) return false;
        seen.add(pin.sha);
        return true;
      }).map(async ([row, bytes]) => {
        await saveRuntimeOriginal(root, row.deployment, row.runtime, bytes,
          { method, endpoint, retrievedBlockNumber: block.blockNumber, retrievedBlockHash: block.blockHash });
        matched.add(row.pin.sha);
      }));
    });
  }
}

async function work(items, count, run) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(count, items.length) }, async () => {
    while (next < items.length) await run(items[next++]);
  }));
}

export async function collectRuntimeOriginals(root, observations, { chain, workers = 12, artifacts = [], additionalRpc = {},
  request = fetchData, signal, log = console.log } = {}) {
  const observed = [...observations].flatMap(([deployment, runtime]) => {
    const pin = runtimeCoordinates(runtime);
    return pin && (!chain || Number(deployment.split(':')[0]) === chain) ? [{ deployment, runtime, pin }] : [];
  });
  const byDigest = new Map(observed.map(row => [row.pin.sha, row]));
  const sizes = new Set(observed.map(row => row.pin.codeSize));
  const matched = new Set();
  await work([...byDigest.values()], 32, async ({ pin }) => {
    if (await checkRuntimeOriginal(root, pin)) matched.add(pin.sha);
  });
  for (const artifact of artifacts) {
    signal?.throwIfAborted();
    const data = await readFile(artifact);
    const artifactSha256 = createHash('sha256').update(data).digest('hex');
    if (await saveArtifactBytes(data, artifactSha256)) continue;
    for (const [code] of data.toString('utf8').matchAll(/0x(?:[a-f\d]{2})+(?![\da-f])/ig)) {
      if (!sizes.has((code.length - 2) / 2)) continue;
      const bytes = decodeRuntime(code);
      const sha = createHash('sha256').update(bytes).digest('hex');
      await saveArtifactBytes(bytes, sha);
    }
    async function saveArtifactBytes(bytes, sha) {
      const row = byDigest.get(sha);
      if (!row || !matchesRuntime(bytes, row.pin)) return false;
      if (!matched.has(sha)) {
        await saveRuntimeOriginal(root, row.deployment, row.runtime, bytes,
          { method: 'retained-artifact-digest-match', artifact: basename(artifact), artifactSha256 });
        matched.add(sha);
      }
      return true;
    }
  }
  const local = matched.size;
  log('Runtime originals verified from local files', local, '/', byDigest.size, 'unique digests');
  const groups = Map.groupBy(observed, ({ deployment, pin }) => deployment.split(':')[0] + ':' + pin.blockHash);
  if (request) await work([...groups], workers, async ([key, group]) =>
    captureGroup(Number(key.split(':')[0]), group, { root, matched, request, signal, additionalRpc, log }));
  return { observed: observed.length, available: observed.filter(({ pin }) => matched.has(pin.sha)).length,
    uniqueDigests: byDigest.size, uniqueOriginals: matched.size };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [edition, ...options] = process.argv.slice(2);
    const chain = options.find(item => item.startsWith('--chain='))?.slice(8);
    if (options.some(item => !['--offline', '--report'].includes(item) && !/^--(?:artifact|chain)=.+$/.test(item))
      || chain && (!/^\d+$/.test(chain) || Number(chain) <= 0)) throw Error('Use EDITION [--offline] [--chain=N] [--artifact=PATH] [--report]');
    const root = resolve(process.env.DAIBOON_DASHBOARD_DATA_DIR ?? '.daiboon/dashboard', 'atlas');
    const signal = AbortSignal.timeout(45 * 60 * 1000);
    const observations = await frozenRuntimeObservations(root, edition, signal);
    const result = await collectRuntimeOriginals(root, observations, { chain: Number(chain) || undefined, signal,
      request: options.includes('--offline') ? null : fetchData, artifacts: options.filter(item => item.startsWith('--artifact=')).map(item => item.slice(11)),
      additionalRpc: { 56: ['https://bsc-rpc.publicnode.com'], 4663: ['https://robinhood.rpc.pinax.network'] } });
    if (options.includes('--report')) await freezeRuntimeLedger(root, join(root, 'runtime-library'), observations, signal);
    console.log(JSON.stringify({ edition, ...result }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
