import { createHash } from 'node:crypto';
import { hookFlags } from './events.mjs';
import { hookListUrl, validAddress, zeroAddress } from './manifest.mjs';
import { fetchData } from './sources.mjs';

const savedRevisions = new WeakMap();
const categoryPatterns = [
  ['access', /\b(whitelist|allowlist|denylist|permissioned|kyc|gated)\b/i],
  ['launches', /\b(launchpad|token launch|fair launch|liquidity bootstrapping|bootstrap auction)\b/i],
  ['incentives', /\b(rewards?|liquidity mining|incentives?|rebates?|yield farming)\b/i],
  ['execution', /\b(limit orders?|time.weighted average price|twamm|intent matching|routing|cross.chain swap|price improvement)\b/i],
  ['liquidity', /\b(liquidity distribution|liquidity rebalanc\w*|concentrated liquidity|custom curve|managed liquidity|liquidity management|auto.rebalanc\w*)\b/i],
];

export function hooklistRows(list, chainIds) {
  if (!Array.isArray(list)) throw Error('Unexpected Uniswap hooklist response');
  const unique = new Map();
  for (const item of list) {
    const { hook, properties } = item ?? {};
    if (!hook || !chainIds.has(hook.chainId) || !validAddress(hook.address)) continue;
    const address = hook.address.toLowerCase();
    if (address === zeroAddress) continue;
    const name = typeof hook.name === 'string' ? hook.name.trim().slice(0, 200) : '';
    const description = typeof hook.description === 'string' ? hook.description.trim().slice(0, 1500) : '';
    const hint = `${name} ${description}`;
    const category = categoryPatterns.find(([, pattern]) => pattern.test(hint))?.[0] ?? 'unclassified';
    const evidence = Object.fromEntries(
      ['dynamicFee', 'upgradeable', 'requiresCustomSwapData', 'vanillaSwap', 'swapAccess']
        .filter((key) => typeof properties?.[key] === 'boolean' || typeof properties?.[key] === 'string')
        .map((key) => [key, properties[key]]),
    );
    const row = {
      chainId: hook.chainId, address, name, description, category,
      source: 'Registry listing', sourceUrl: 'https://github.com/Uniswap/hooklist',
      properties: {
        ...evidence,
        ...(typeof hook.verifiedSource === 'boolean' ? { registryReportsVerifiedSource: hook.verifiedSource } : {}),
        ...(typeof hook.auditUrl === 'string' && /^https:\/\//i.test(hook.auditUrl) ? { auditUrl: hook.auditUrl } : {}),
        ...(validAddress(hook.deployer) ? { deployer: hook.deployer.toLowerCase() } : {}),
      },
      permissions: hookFlags(address),
    };
    const key = `${row.chainId}:${row.address}`;
    const old = unique.get(key);
    if (!old || (!old.description && row.description)) unique.set(key, row);
  }
  return [...unique.values()].sort((left, right) => left.chainId - right.chainId || left.address.localeCompare(right.address));
}

export async function importHooklist(store, managers, options) {
  if (!store.putHookMetadata || options.metadata === false) return 0;
  const rows = hooklistRows(await fetchData(hookListUrl, options), new Set(managers.map((manager) => manager.chainId)));
  const revision = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  const previous = savedRevisions.get(store);
  const previousRevision = previous?.revision ?? await store.getHookMetadataRevision?.()
    ?? (await store.getState?.('hooklistRevision'))?.revision;
  if (revision === previousRevision) return 0;
  const hashes = new Map(rows.map((row) => [
    `${row.chainId}:${row.address}`, createHash('sha256').update(JSON.stringify(row)).digest('hex'),
  ]));
  const changes = rows.filter(({ chainId, address }) => {
    const key = `${chainId}:${address}`;
    return hashes.get(key) !== previous?.hashes.get(key);
  });
  for (let offset = 0; offset < changes.length; offset += 150) {
    options.signal?.throwIfAborted();
    await store.putHookMetadata(changes.slice(offset, offset + 150));
  }
  if (store.putHookMetadataRevision) await store.putHookMetadataRevision(revision);
  else await store.setState?.('hooklistRevision', { revision });
  savedRevisions.set(store, { revision, hashes });
  return changes.length;
}
