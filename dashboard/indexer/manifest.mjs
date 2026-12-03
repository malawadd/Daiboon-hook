export const deploymentFeed = 'https://developers.uniswap.org/deployments.json';
export const officialManifest = 'https://github.com/Uniswap/v4-subgraph/blob/main/networks.json';
export const hookListUrl = 'https://raw.githubusercontent.com/Uniswap/hooklist/main/hooklist.json';
export const zeroAddress = '0x0000000000000000000000000000000000000000';
const blastCheckpoint = {
  historicalCutoffBlock: 42593400,
  historicalCutoffTimestamp: 1793996615,
  historicalCutoffSource: 'https://etherscan.io/address/0x826D1B0D4111Ad9146Eb8941D7Ca2B6a44215c76',
  historicalCutoffType: 'L1-committed checkpoint',
};

// PoolManager addresses from the official feed and starts from the Uniswap v4
// subgraph manifest. Blast is preserved from the SDK and historical manifest.
// HyperEVM's first code is documented by its verified Sourcify deployment.
const deployments = [
  [1, 'Ethereum', '0x000000000004444c5dc75cb358380d2e3de08a90', 21688329, 'https://etherscan.io', 'ethereum-mainnet', 'https://eth.blockscout.com', 'https://ethereum-rpc.publicnode.com'],
  [10, 'Optimism', '0x9a13f98cb987694c9f086b1f5eb990eea8264ec3', 130947675, 'https://optimistic.etherscan.io', 'optimism-mainnet', 'https://optimism.blockscout.com', 'https://mainnet.optimism.io'],
  [56, 'BNB Chain', '0x28e2ea090877bf75740558f6bfb36a5ffee9e9df', 45970610, 'https://bscscan.com', 'binance-mainnet', null, 'https://bsc-dataseed.binance.org'],
  [130, 'Unichain', '0x1f98400000000000000000000000000000000004', 25500, 'https://uniscan.xyz', 'unichain-mainnet', 'https://unichain.blockscout.com', 'https://mainnet.unichain.org'],
  [137, 'Polygon', '0x67366782805870060151383f4bbff9dab53e5cd6', 66980384, 'https://polygonscan.com', 'polygon-mainnet', 'https://polygon.blockscout.com', 'https://polygon-rpc.com'],
  [143, 'Monad', '0x188d586ddcf52439676ca21a244753fa19f9ea8e', 29255895, 'https://monadvision.com', 'monad-mainnet', 'https://monad.blockscout.com', 'https://rpc.monad.xyz'],
  [196, 'X Layer', '0x360e68faccca8ca495c1b759fd9eee466db9fb32', 46460144, 'https://web3.okx.com/explorer/x-layer', 'xlayer-mainnet', 'https://xlayer.blockscout.com', 'https://rpc.xlayer.tech'],
  [480, 'World Chain', '0xb1860d529182ac3bc1f51fa2abd56662b7d13f33', 9111872, 'https://worldscan.org', null, 'https://worldchain-mainnet.explorer.alchemy.com', 'https://worldchain-mainnet.g.alchemy.com/public'],
  [999, 'HyperEVM', '0x12d4fd9c5deDd00ab8a0bce2cf0167bbf94b6b1f', 45998366, 'https://hyperevmscan.io', 'hyperliquid-mainnet', null, 'https://rpc.hyperliquid.xyz/evm'],
  [1868, 'Soneium', '0x360e68faccca8ca495c1b759fd9eee466db9fb32', 2473300, 'https://soneium.blockscout.com', 'soneium-mainnet', 'https://soneium.blockscout.com', 'https://rpc.soneium.org'],
  [4217, 'Tempo', '0x33620f62c5b9b2086dd6b62f4a297a9f30347029', 6606180, 'https://explore.tempo.xyz', null, null, 'https://rpc.tempo.xyz'],
  [4326, 'MegaETH', '0xacb7e78fa05d562e0a5d3089ec896d57d057d38e', 7009653, 'https://megaeth.blockscout.com', 'megaeth-mainnet', 'https://megaeth.blockscout.com', 'https://mainnet.megaeth.com/rpc'],
  [4663, 'Robinhood Chain', '0x8366a39cc670b4001a1121b8f6a443a643e40951', 9070, 'https://robinhoodchain.blockscout.com', null, 'https://robinhoodchain.blockscout.com', 'https://rpc.mainnet.chain.robinhood.com'],
  [5042, 'Arc', '0x8366a39cc670b4001a1121b8f6a443a643e40951', 1948011, 'https://explorer.arc.io', null, 'https://explorer.arc.io', 'https://rpc.mainnet.arc.io'],
  [8453, 'Base', '0x498581ff718922c3f8e6a244956af099b2652b2b', 25350988, 'https://basescan.org', 'base-mainnet', 'https://base.blockscout.com', 'https://mainnet.base.org'],
  [42161, 'Arbitrum', '0x360e68faccca8ca495c1b759fd9eee466db9fb32', 297842872, 'https://arbiscan.io', 'arbitrum-one', 'https://arbitrum.blockscout.com', 'https://arb1.arbitrum.io/rpc'],
  [42220, 'Celo', '0x288dc841a52fca2707c6947b3a777c5e56cd87bc', 43985160, 'https://celoscan.io', 'celo-mainnet', 'https://celo.blockscout.com', 'https://forno.celo.org'],
  [43114, 'Avalanche', '0x06380c0e0912312b5150364b9dc4542ba0dbbc85', 56195376, 'https://snowtrace.io', 'avalanche-mainnet', null, 'https://api.avax.network/ext/bc/C/rpc'],
  [57073, 'Ink', '0x360e68faccca8ca495c1b759fd9eee466db9fb32', 4580556, 'https://explorer.inkonchain.com', 'ink-mainnet', 'https://explorer.inkonchain.com', 'https://rpc-gel.inkonchain.com'],
  [59144, 'Linea', '0x248083fb965359d82b06c1f5322480dcfc1ad857', 28974969, 'https://lineascan.build', 'linea-mainnet', 'https://linea.blockscout.com', 'https://rpc.linea.build'],
  [81457, 'Blast', '0x1631559198a9e474033433b2958dabc135ab6446', 14377311, 'https://blastscan.io', 'blast-l2-mainnet', null, 'https://rpc.blast.io'],
  [99901, 'Elysium', '0xe2e105d3f7209a9da11f83ccf3e7398a753823f1', 256083, 'https://elysium.kinetiq.xyz/explorer', null, null, 'https://rpc.elysium.kinetiq.xyz'],
  [7777777, 'Zora', '0x0575338e4c17006ae181b47900a84404247ca30f', 25434534, 'https://explorer.zora.energy', 'zora-mainnet', 'https://explorer.zora.energy', 'https://rpc.zora.energy'],
];

const alternateRpcNames = {
  1: 'eth', 10: 'optimism', 56: 'bsc', 130: 'unichain', 137: 'polygon', 143: 'monad',
  196: 'xlayer', 480: 'worldchain', 999: 'hyperliquid', 1868: 'soneium', 4217: 'tempo',
  4326: 'megaeth', 4663: 'robinhood', 5042: 'arc', 8453: 'base', 42161: 'arbitrum',
  42220: 'celo', 43114: 'avalanche', 57073: 'ink', 59144: 'linea', 81457: 'blast',
  99901: 'elysium', 7777777: 'zora',
};

export const staticManagers = deployments.map(([chainId, name, address, startBlock, explorer]) => ({
  chainId,
  name,
  address: address.toLowerCase(),
  startBlock,
  status: chainId === 81457 ? 'historical' : 'active',
  explorerUrl: `${explorer}/address/${address.toLowerCase()}`,
  source: chainId === 81457 ? officialManifest : deploymentFeed,
  ...(chainId === 81457 ? blastCheckpoint : {}),
  startSource: chainId === 999
    ? 'https://sourcify.dev/server/v2/contract/999/0x12D4Fd9C5DeDd00ab8a0bCe2CF0167bbf94b6B1F?fields=deployment'
    : (chainId === 99901 ? 'https://rpc.elysium.kinetiq.xyz' : officialManifest),
}));

const chainConfiguration = new Map(deployments.map(([chainId, , , , , dataset, explorer, rpc]) => [
  chainId, { dataset, explorer, rpc },
]));

export const managerKey = ({ chainId, address }) => `${chainId}:${address.toLowerCase()}`;
export const validAddress = (value) => typeof value === 'string' && /^0x[\da-f]{40}$/i.test(value);

export function normalizeManagers(feed, previous = []) {
  const managers = new Map(staticManagers.map((manager) => [managerKey(manager), manager]));
  for (const manager of previous) {
    if (!validAddress(manager.address)) continue;
    const key = managerKey(manager);
    managers.set(key, { ...managers.get(key), ...manager });
  }
  if (!Array.isArray(feed?.records)) return [...managers.values()];
  const active = new Set();
  for (const row of feed.records) {
    if (row.protocol !== 'v4' || row.contract !== 'PoolManager' || row.env !== 'mainnet') continue;
    if (!Number.isSafeInteger(row.chainId) || row.chainId <= 0 || !validAddress(row.address)) continue;
    const address = row.address.toLowerCase();
    const key = managerKey({ chainId: row.chainId, address });
    active.add(key);
    const current = managers.get(key);
    managers.set(key, {
      ...current,
      chainId: row.chainId,
      name: String(row.chain),
      address,
      startBlock: current?.startBlock ?? 0,
      startSource: current?.startSource ?? 'genesis',
      status: row.status === 'active' ? 'active' : 'historical',
      explorerUrl: row.explorerUrl ?? current?.explorerUrl,
      source: deploymentFeed,
    });
  }
  // A removed address may still have historical logs and a live chain.
  // Retain it even when a replacement or a registry omission appears.
  if (active.size) {
    for (const [key, manager] of managers) {
      if (!active.has(key) && manager.source === deploymentFeed) {
        managers.set(key, { ...manager, status: 'historical' });
      }
    }
  }
  return [...managers.values()];
}

export function chainSources(chainId, env = process.env) {
  const { dataset, explorer, rpc } = chainConfiguration.get(chainId) ?? {};
  const alternate = alternateRpcNames[chainId];
  return {
    dataset,
    blockscout: explorer ? `${explorer}/api/eth-rpc` : undefined,
    rpc: [...new Set([
      ...(env[`CENSUS_RPC_${chainId}`] ?? '').split(/[\s,]+/),
      rpc,
      chainId===4663 && 'https://robinhood.rpc.pinax.network',
      chainId===42161 && 'https://arbitrum.gateway.tenderly.co',
      chainId===42161 && 'https://arbitrum-one.rpc.sentio.xyz',
      chainId===8453 && 'https://base-rpc.publicnode.com',
      chainId===1 && 'https://eth.blockscout.com/api/eth-rpc',
      chainId===10 && 'https://optimism-rpc.publicnode.com',
      chainId===56 && 'https://bsc-rpc.publicnode.com',
      `https://${chainId}.rpc.thirdweb.com`,
      alternate && `https://${alternate}.drpc.org`,
    ].filter(Boolean))],
  };
}
