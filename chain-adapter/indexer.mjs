import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { rpcClient, sync } from './standard.mjs';

export function journal(url, key) {
  const client = new ConvexHttpClient(url, { logger: false });
  return Object.fromEntries(
    ['open', 'rewind', 'append', 'prepare', 'record'].map((name) => [
      name,
      (args) => client.mutation(makeFunctionReference('chainJournal:' + name), { ...args, key }),
    ]),
  );
}

export function localManifests(network) {
  if (network.chainId !== 31337 || network.mode !== 'local-evm-test-assets')
    throw Error('Expected a synthetic commissioning network.');
  return [network, ...network.markets].map((group, i) => {
    const contracts = Object.entries(group.contracts).map(([name, c]) => ({
      address: c.address,
      codeHash: group.runtimeCodeHashes[name],
    }));
    const start = Math.min(...Object.values(group.contracts).map((c) => c.deploymentBlock));
    return {
      stream: [network.identityHash, i ? group.id : 'shared'].join('/'),
      chainId: 31337,
      anchorHash: network.identityBlockHash,
      anchorBlock: network.identityBlock,
      start,
      confirmations: 0,
      contracts,
    };
  });
}

export async function monitor({
  rpcUrl,
  store,
  signal,
  dataDir = process.env.DAIBOON_V14_DATA_DIR ?? resolve(homedir(), '.daiboon', 'v14'),
  manifestPath,
}) {
  let lastError = '';
  const networkPath = resolve(dataDir, 'commissioning-chain', 'network.json');
  while (!signal.aborted) {
    try {
      let manifests;
      if (manifestPath) {
        const approved = JSON.parse(await readFile(manifestPath, 'utf8'));
        manifests = [approved];
      } else {
        const network = JSON.parse(await readFile(networkPath, 'utf8'));
        manifests = localManifests(network);
      }
      for (const m of manifests) {
        if (signal.aborted) break;
        await sync(rpcClient(rpcUrl, m.chainId), store, m);
      }
      lastError = '';
    } catch (e) {
      if ((manifestPath || e.code !== 'ENOENT') && e.message !== lastError) {
        console.error('EVM indexer:', e.message);
        lastError = e.message;
      }
    }
    await delay(4000, undefined, { signal }).catch(() => {});
  }
}
