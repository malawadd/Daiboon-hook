const clankerDocs = 'https://github.com/clanker-devco/DOCS/blob/main/references/deployed-contracts.md';
const clankerV4 = 'https://github.com/clanker-devco/v4-contracts#deployed-contracts';
const flaunchDocs = 'https://github.com/flayerlabs/flaunchgg-contracts#deployment-addresses';
const v4Hooks = 'https://github.com/Uniswap/v4-hooks-public#deployments';
const doppler = 'https://github.com/whetstoneresearch/doppler/blob/main/Deployments.md#base-8453';
const routing = 'https://github.com/Uniswap/routing-api/blob/main/lib/util/hooksAddressesAllowlist.ts';
const registry = (chain, address) => `https://github.com/Uniswap/hooklist/blob/main/hooks/${chain}/${address.toLowerCase()}.json`;

export const BASE = 8453;
export const BASE_POOL_MANAGER = '0x498581ff718922c3f8e6a244956af099b2652b2b';
export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
export const FLETH = '0x000000000d564d5be76f7f0d28fe52605afc7cf8';
export const CLANKER_FACTORY = '0xe85a59c628f7d27878aceb4bf3b35733630083a9';
export const CLANKER_V5_HOOK = '0x5e320ea6278107968c119942e57d876c5f922acc';
export const CLANKER_V5_ESCROW = '0x5dd237d1f716c65426ccd2fae82b95109825fa61';

const explorers = new Map([
  [1, 'https://etherscan.io'],
  [10, 'https://optimistic.etherscan.io'],
  [56, 'https://bscscan.com'],
  [130, 'https://uniscan.xyz'],
  [143, 'https://monadscan.com'],
  [196, 'https://www.oklink.com/xlayer'],
  [4663, 'https://explorer.chain.robinhood.com'],
  [5042, 'https://arcscan.app'],
  [8453, 'https://basescan.org'],
  [42161, 'https://arbiscan.io'],
  [99901, 'https://elyscan.live'],
]);

export function explorerLink(chainId, type, value) {
  const explorer = explorers.get(chainId);
  return explorer ? `${explorer}/${type}/${value}` : null;
}

function profile(chainId, address, name, family, category, description, sourceUrl, adapter, revenueMethod) {
  return {
    chainId, address, name, family, category, description, sourceUrl,
    explorerUrl: explorerLink(chainId, 'address', address),
    revenueCoverage: adapter ? 'supported' : 'unsupported',
    ...(adapter ? { adapter, revenueMethod } : {}),
  };
}

const clankerV4Description = 'Token launches with directional or dynamic LP fees and a separate Clanker callback fee.';
const clankerV4Method = 'Claims transfer fees from the hook’s PoolManager balance to the Clanker factory. One claim can settle fees from several pools.';
const flaunchDescription = 'Token launches with a fair-launch phase, an internal swap pool, and fees routed to creators, the BidWall or treasury, and the platform.';
const flaunchMethod = 'Pool distributions are attributed to recipients using the PositionManager and FeeEscrow logs. Escrow credit records distribution before withdrawal.';

export const profiles = [
  profile(BASE, CLANKER_V5_HOOK, 'Clanker v5 Tax Launch Hook', 'Clanker', 'Launch',
    'Buy and sell taxes fund the Clanker fee, creator rewards, and optional integrator rewards, holder dividends and burns.',
    clankerDocs, 'clanker-v5', 'Credits identify a pool and role. Escrow withdrawals settle one recipient and asset across pools.'),
  ...[
    ['0x34a45c6b61876d739400bd71228cbcbd4f53e8cc', 'Clanker v4.0 Dynamic Fee Hook'],
    ['0xdd5eeaff7bd481ad55db083062b13a3cdf0a68cc', 'Clanker v4.0 Static Fee Hook'],
    ['0xd60d6b218116cfd801e28f78d011a203d2b068cc', 'Clanker v4.1 Dynamic Fee Hook'],
    ['0xb429d62f8f3bffb98cdb9569533ea23bf0ba28cc', 'Clanker v4.1 Static Fee Hook'],
  ].map(([address, name]) => profile(BASE, address, name, 'Clanker', 'Launch', clankerV4Description, clankerV4, 'clanker-v4', clankerV4Method)),
  ...[
    [130, '0x9b37a43422d7bbd4c8b231be11e50ad1ace828cc', 'Clanker v4.0 Dynamic Fee Hook'],
    [130, '0xbc6e5abda425309c2534bc2bc92562f5419ce8cc', 'Clanker v4.0 Static Fee Hook'],
    [42161, '0xfd213be7883db36e1049dc42f5bd6a0ec66b68cc', 'Clanker v4.0 Dynamic Fee Hook'],
    [42161, '0xf7ac669593d2d9d01026fa5b756dd5b4f7aaa8cc', 'Clanker v4.0 Static Fee Hook'],
  ].map(([chain, address, name]) => profile(chain, address, name, 'Clanker', 'Launch', clankerV4Description, clankerV4)),
  ...[
    ['0x51bba15255406cfe7099a42183302640ba7dafdc', 'Flaunch PositionManager v1', '0x51bba15255406cfe7099a42183302640ba7dafdc', '0x66681f10ba90496241a25e33380004f30dfd8aa8'],
    ['0xf785bb58059fab6fb19bdda2cb9078d9e546efdc', 'Flaunch PositionManager v2'],
    ['0xb903b0ab7bcee8f5e4d8c9b10a71aac7135d6fdc', 'Flaunch PositionManager v3'],
    ['0x23321f11a6d44fd1ab790044fdfde5758c902fdc', 'Flaunch PositionManager v4', '0x72e6f7948b1b1a343b477f39aabd2e35e6d27dde', '0x7f22353d1634223a802d1c1ea5308ddf5dd0ef9c'],
  ].map(([address, name, escrow, bidWall]) => ({
    ...profile(BASE, address, name, 'Flaunch', 'Launch', flaunchDescription,
      `https://sourcify.dev/#/lookup/${address}/${BASE}`, escrow ? 'flaunch-distribution' : null, flaunchMethod),
    ...(escrow ? { escrow, bidWall } : {}),
  })),
  ...[
    [1, '0xb741a710e456fc6d7f76c88f5c56b27d05e8a5dc'],
    [42161, '0xcab62e007ab6656877ab556cea330de27ae025dc'],
    [BASE, '0x588c683ecc450f8b2aadb13d7f63792b840425dc'],
    [4663, '0x8d346f24278c5cd786309161aacf0c2bbe4c25dc'],
  ].map(([chain, address]) => profile(chain, address, 'Flaunch PositionManager v1.3', 'Flaunch', 'Launch', flaunchDescription, flaunchDocs)),
  ...[BASE, 1].map(chain => profile(chain, '0xbdf938149ac6a781f94faa0ed45e6a0e984c6544', 'Doppler Hook Initializer', 'Doppler', 'Launch',
    'Starts liquidity bootstrapping and manages market phases for launches.', doppler)),
  ...[
    ['0x892d3c2b4abeaaf67d52a7b29783e2161b7cad40', 'Doppler Multicurve Initializer Hook'],
    ['0xbb7784a4d481184283ed89619a3e3ed143e1adc0', 'Doppler Decay Multicurve Initializer Hook'],
    ['0xaa096f558f3d4c9226de77e7cc05f18e180b2544', 'Doppler Hook Initializer'],
  ].map(([address, name]) => profile(BASE, address, name, 'Doppler', 'Launch',
    'Bootstraps liquidity with a launch-specific curve and fee configuration.', registry('base', address))),
  {
    ...profile(99901, '0x6b1216a40b65c83e9c9e18a562c446697b8cf8ec', 'Shared Elysium Launch Hook', 'Shared launch infrastructure', 'Launch',
      'A token launch hook attached to pools on Elysium’s Uniswap v4 PoolManager. AskHook lists it as the launch hook in Montra’s on-chain registry.',
      'https://docs.askhook.fun/reference/network#montra'),
    supportingSources: ['https://docs.bitquery.io/docs/blockchain/elysium/elysium-launchpads-api/#launchpad-contracts-on-elysium'],
  },
  ...[BASE, 1].map(chain => profile(chain, '0xf9527fb5a34ac6fbc579e4fbc3bf292ed57d4880', 'Arrakis Private Hook', 'Arrakis', 'Liquidity management',
    'Hook for pool positions managed through the Arrakis private-liquidity framework.', routing)),
  ...[
    ['0xa1ebdd5ca6470bbd67114331387f2dda7bfad040', 'Zora Post Hook v1'],
    ['0x9ea932730a7787000042e34390b8e435dd839040', 'Zora Post Hook v1.1.2'],
    ['0xff74be9d3596ea7a33bb4983dd7906fb34135040', 'Zora Post Hook v2.2'],
    ['0x2b15a16b3ef024005ba899bb51764fcd58cf9040', 'Zora Post Hook v2.2.1'],
    ['0xc8d077444625eb300a427a6dfb2b1dbf9b159040', 'Zora Post Hook v2.3.0'],
    ['0xf6d0a13609bb5779bc5d639f2ba3bfda83d4d0c0', 'Zora Post Hook v2.4.0'],
    ['0x448d57cf3cd68a4a56c931da6abec381d23f90c0', 'Zora Post Hook v2.6.0'],
    ['0xd61a675f8a0c67a73dc3b54fb7318b4d91409040', 'Zora Creator Hook v1.1.2'],
    ['0x1258e5f3c71ca9dce95ce734ba5759532e46d040', 'Zora Creator Hook v2.2.1'],
  ].map(([address, name]) => profile(BASE, address, name, 'Zora', 'Launch',
    'Applies Zora’s pool rules and reward handling for post or creator coin markets.', routing)),
  ...[
    [1, 'ethereum', '0x0000000aa232009084bd71a5797d089aa4edfad4', 'Angstrom'],
    [BASE, 'base', '0x631352aaa9d6554848af674106bcd8bb9e59a5cf', 'Angstrom Hook'],
  ].map(([chain, slug, address, name]) => profile(chain, address, name, 'Angstrom', 'MEV and fees',
    'Uses bundle settlement and execution rules to manage order flow and LP rewards.', registry(slug, address))),
  ...[
    [1, '0x0000113dcf4add69999fad8f20f2b63f979bfcc0', 'StablePairHook', 'Time-decaying fees for pairs expected to track the same price.'],
    [42161, '0x630e9cac0fff557bd3a01daa111ed253c771bcc0', 'StablePairHook', 'Time-decaying fees for pairs expected to track the same price.'],
    [196, '0x630e9cac0fff557bd3a01daa111ed253c771bcc0', 'StablePairHook', 'Time-decaying fees for pairs expected to track the same price.'],
    [1, '0x000022ec4ebd6b12294396e852e4c3876b253cc0', 'VolatilePairHook', 'Directional fees respond to price moves and trade sequencing.'],
    [4663, '0x987e330f00b79864a07fe81dfac344d0078abcc0', 'VolatilePairHook', 'Directional fees respond to price moves and trade sequencing.'],
  ].map(([chain, address, name, description]) => profile(chain, address, name, 'Uniswap Labs', 'MEV and fees', description, v4Hooks)),
  ...[
    [1, '0x57991106cb7aa27e2771beda0d6522f68524a888'],
    [10, '0x480dafdb4d6092ef3217595b75784ec54b52e888'],
    [130, '0x730b109bad65152c67ecc94eb8b0968603dba888'],
    [BASE, '0xb08211d57032dd10b1974d4b876851a7f7596888'],
    [42161, '0x2a4adf825bd96598487dbb6b2d8d882a4eb86888'],
  ].map(([chain, address]) => ({
    ...profile(chain, address, 'Uniswap Labs WETH Hook', 'Uniswap Labs', 'Wrapping',
      'Wraps and unwraps ETH and WETH at 1:1 through the pool.', v4Hooks),
    revenueCoverage: 'fee-free-by-design',
    revenueMethod: 'The published implementation charges zero callback fees for wrapping and unwrapping.',
  })),
];
