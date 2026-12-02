import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  Contract, ContractFactory, JsonRpcProvider, ZeroAddress, getAddress, getCreate2Address, getCreateAddress,
  keccak256, solidityPackedKeccak256, toBeHex, toQuantity,
} from 'ethers';

const variants = {
  standard: { factory: 'IssuerMarketFactory', deployer: 'IssuerVaultDeployer' },
  banded: { factory: 'BandedIssuerMarketFactory', deployer: 'BandedIssuerVaultDeployer' },
  'banded-transient': { factory: 'TransientBandedIssuerMarketFactory', deployer: 'BandedIssuerVaultDeployer',
    deployerSource: 'BandedIssuerMarketFactory' },
};

// Original banded build from the private registration receipts, using Solidity 0.8.26
// via IR, Cancun and optimizer 200. The factory runtime is shared by both builds.
const bandedV1 = {
  deployer: {
    hash: '0xfaa4a28de50517981c6f14f194f6d5a4acef1576f7cddd1f3611a4ca73377d88',
    bytes: 21276,
    immutableOffsets: [71, 245],
  },
  vault: {
    hash: '0x6f9e843aa37625999c342428a8436f03f49e4b2aac4235845c74a9ecb70b27da',
    bytes: 18750,
    immutableOffsets: [
      883, 1091, 1493, 1701, 1899, 2076, 2383, 2717, 2967, 3014, 3213, 3339, 3880, 4057,
      5525, 5718, 6002, 6083, 6871, 7532, 8352, 8727, 8805, 9398, 9477, 10070, 10274,
      10329, 10646, 10848, 11053, 11384, 11530, 11614, 11749, 11793, 11956, 12052, 12240,
      12324, 12380, 12674, 12841, 13043, 13230, 13369, 13648, 13722, 14150, 14402, 14507,
      16032, 16151, 16344, 16468, 16523, 16642, 16932, 16977, 17053, 17094, 17143, 17190,
      17237, 17350, 17391, 17440, 18138, 18402, 18665,
    ],
  },
};

const v3FactoryAbi = ['function getPool(address token0, address token1, uint24 fee) view returns (address)'];
const v3PoolAbi = [
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool unlocked)',
  'function liquidity() view returns (uint128)',
];
const erc20MetadataAbi = ['function decimals() view returns (uint8)'];

async function readBuild(source, name) {
  const file = new URL(`../out/${source}.sol/${name}.json`, import.meta.url);
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`Build the contracts with npm --prefix contracts run build before using ${name}.`);
  }
}

export async function issuerMarketBuild(variant) {
  if (!Object.hasOwn(variants, variant)) throw new Error('Choose the standard, banded or banded-transient factory variant.');
  const { factory, deployer, deployerSource = factory } = variants[variant];
  const [factoryBuild, deployerBuild] = await Promise.all([readBuild(factory, factory), readBuild(deployerSource, deployer)]);
  return { factory: factoryBuild, deployer: deployerBuild };
}

function address(value, name) {
  const checked = getAddress(value);
  if (checked === ZeroAddress) throw new Error(`${name} must be a nonzero address.`);
  return checked;
}

function integer(value, name) {
  if (typeof value === 'bigint') return value;
  if (!(Number.isSafeInteger(value) || (typeof value === 'string' && /^-?[0-9]+$/.test(value)))) {
    throw new Error(`${name} must be a base-10 integer. Use a string for amounts.`);
  }
  return BigInt(value);
}

function boundedInteger(value, name, maximum) {
  const checked = integer(value, name);
  if (checked < 0n || checked > maximum) throw new Error(`${name} must be between 0 and ${maximum}.`);
  return checked;
}

function previewPrice(sqrtPriceX96, token0Decimals, token1Decimals) {
  if (token0Decimals === null || token1Decimals === null) return null;
  const numerator = sqrtPriceX96 ** 2n * 10n ** (token0Decimals + 18n);
  const denominator = (1n << 192n) * 10n ** token1Decimals;
  const scaled = numerator / denominator;
  const digits = scaled.toString().padStart(19, '0');
  const fraction = digits.slice(-18).replace(/0+$/, '');
  const decimal = fraction ? `${digits.slice(0, -18)}.${fraction}` : digits.slice(0, -18);
  return { token0Decimals, token1Decimals, token1PerToken0: scaled ? decimal : '<0.000000000000000001' };
}

function normalizeRuntime(runtime, references) {
  const source = runtime.slice(2).split('');
  for (const { start, length } of references) source.fill('0', 2 * start, 2 * (start + length));
  return `0x${source.join('').toLowerCase()}`;
}

function knownBandedRuntime(runtime, { hash, bytes, immutableOffsets }) {
  if (runtime.length !== 2 + bytes * 2) return false;
  const references = immutableOffsets.map(start => ({ start, length: 32 }));
  return keccak256(normalizeRuntime(runtime, references)) === hash;
}

function checkRuntime(found, build, name) {
  const { object: expected, immutableReferences } = build.deployedBytecode;
  const references = Object.values(immutableReferences ?? {}).flat();
  if (found.length !== expected.length || normalizeRuntime(found, references) !== normalizeRuntime(expected, references)) {
    throw new Error(`The ${name} runtime does not match the selected local build.`);
  }
}

export async function prepareFactoryDeployment(profile) {
  const { factory } = await issuerMarketBuild(profile.variant);
  const chainId = integer(profile.chainId, 'chainId');
  const manager = address(profile.manager, 'manager');
  const registry = address(profile.registry, 'registry');
  const { data } = await new ContractFactory(factory.abi, factory.bytecode.object).getDeployTransaction(manager, registry);
  return { chainId, variant: profile.variant, manager, registry, transaction: { value: '0', data } };
}

export async function prepareMarketRegistration(provider, profile, market) {
  const build = await issuerMarketBuild(profile.variant);
  const chainId = integer(profile.chainId, 'chainId');
  const manager = address(profile.manager, 'manager');
  const registry = address(profile.registry, 'registry');
  const factory = address(profile.factory, 'factory');
  const issuer = address(market.issuer, 'issuer');
  const config = { asset: address(market.asset, 'asset'), quote: address(market.quote, 'quote') };
  for (const field of [
    'tickSpacing', 'minimumTick', 'maximumTick', 'liquidityLimit', 'minimumFunding0', 'minimumFunding1', 'budget',
    'validUntil', 'minFee', 'maxFee',
  ]) config[field] = integer(market[field], field);
  const band = profile.variant !== 'standard' ? {
    lower: integer(market.band?.lower, 'band.lower'),
    upper: integer(market.band?.upper, 'band.upper'),
    liquidityFloor: integer(market.band?.liquidityFloor, 'band.liquidityFloor'),
  } : null;
  if (!band && market.band !== undefined) throw new Error('Choose the banded factory variant to register an operating band.');

  const [rpcChain, block] = await Promise.all([
    provider.send('eth_chainId', []),
    provider.send('eth_getBlockByNumber', ['latest', false]),
  ]);
  if (BigInt(rpcChain) !== chainId) throw new Error('The RPC chain ID differs from the supplied factory profile.');
  const blockTag = block.number;
  const code = account => provider.send('eth_getCode', [account, blockTag]);
  const factoryCode = await code(factory);
  checkRuntime(factoryCode, build.factory, 'factory');
  const contract = new Contract(factory, build.factory.abi, provider);
  const [actualManager, actualRegistry, deployer, initHash, flags] = await Promise.all([
    contract.manager({ blockTag }), contract.registry({ blockTag }), contract.vaultDeployer({ blockTag }),
    contract.hookInitCodeHash(config.quote, { blockTag }), contract.REQUIRED_HOOK_FLAGS({ blockTag }),
  ]);
  if (manager !== actualManager || registry !== actualRegistry || deployer !== getCreateAddress({ from: factory, nonce: 1 })) {
    throw new Error('The factory manager, registry or first-created vault deployer differs from the expected profile.');
  }
  const deployerCode = await code(deployer);
  const legacyBanded = profile.variant === 'banded' && knownBandedRuntime(deployerCode, bandedV1.deployer);
  if (!legacyBanded) checkRuntime(deployerCode, build.deployer, 'vault deployer');
  const factoryWord = factory.slice(2).toLowerCase().padStart(64, '0');
  if (legacyBanded && !bandedV1.deployer.immutableOffsets.every(start =>
    deployerCode.slice(2 + start * 2, 2 + start * 2 + 64).toLowerCase() === factoryWord)) {
    throw new Error('The vault deployer is bound to a different factory.');
  }
  const vaultDeployer = new Contract(deployer, build.deployer.abi, provider);
  if (await vaultDeployer.factory({ blockTag }) !== factory) throw new Error('The vault deployer is bound to a different factory.');
  const buildVersion = profile.variant === 'banded' ? (legacyBanded ? 'banded-v1' : 'banded-v2') : profile.variant;

  const start = integer(market.saltStart ?? 0, 'saltStart');
  const end = start + 2_000_000n;
  if (start < 0n || end >= 2n ** 256n) throw new Error('saltStart is outside the searchable range.');
  for (let i = start; i < end; i++) {
    const salt = toBeHex(i, 32);
    const issuerSalt = solidityPackedKeccak256(['address', 'bytes32'], [issuer, salt]);
    const hook = getCreate2Address(factory, issuerSalt, initHash);
    if ((BigInt(hook) & 0x3fffn) !== flags || await code(hook) !== '0x') continue;

    const args = band ? [config, band, salt] : [config, salt];
    const data = contract.interface.encodeFunctionData('deployAndRegister', args);
    const result = await provider.send('eth_call', [{ from: issuer, to: factory, value: toQuantity(0), data }, blockTag]);
    const [simulatedHook] = contract.interface.decodeFunctionResult('deployAndRegister', result);
    if (simulatedHook !== hook) throw new Error('The simulation produced a different hook from the mined address.');
    const anchor = await provider.send('eth_getBlockByNumber', [blockTag, false]);
    if (anchor?.hash !== block.hash) throw new Error('The simulation block was reorganized. Prepare a fresh transaction.');
    return {
      chainId, variant: profile.variant, buildVersion, manager, registry, issuer, config, band, salt, hook,
      simulation: { blockNumber: Number(blockTag), blockHash: block.hash, factoryCodeHash: keccak256(factoryCode),
        deployerCodeHash: keccak256(deployerCode) },
      transaction: { to: factory, value: '0', data, operation: 0 },
    };
  }
  throw new Error('Hook salt search exhausted. Supply a higher saltStart.');
}

export async function prepareGuardedLaunch(provider, profile, launch) {
  if (!['banded', 'banded-transient'].includes(profile.variant)) throw new Error('Reference-priced launch requires a vault from a banded build.');
  const build = await readBuild('BandedIssuerVault', 'BandedIssuerVault');
  const chainId = integer(profile.chainId, 'chainId');
  const manager = address(profile.manager, 'manager');
  const registry = address(profile.registry, 'registry');
  const factory = address(profile.v3Factory, 'v3Factory');
  const issuer = address(launch.issuer, 'issuer');
  const vault = address(launch.vault, 'vault');
  const pool = address(launch.referencePool, 'referencePool');
  const poolFee = boundedInteger(launch.referenceFee, 'referenceFee', (1n << 24n) - 1n);
  const fee = boundedInteger(launch.fee, 'fee', (1n << 24n) - 1n);
  const maxDriftBps = boundedInteger(launch.maxDriftBps, 'maxDriftBps', 9999n);
  const deadline = boundedInteger(launch.deadline, 'deadline', (1n << 64n) - 1n);

  const [rpcChain, block] = await Promise.all([
    provider.send('eth_chainId', []), provider.send('eth_getBlockByNumber', ['latest', false]),
  ]);
  if (BigInt(rpcChain) !== chainId) throw new Error('The RPC chain ID differs from the supplied factory profile.');
  if (deadline <= BigInt(block.timestamp)) throw new Error('Choose a launch deadline after the current block timestamp.');
  const at = { blockTag: block.number };
  const vaultCode = await provider.send('eth_getCode', [vault, block.number]);
  if (knownBandedRuntime(vaultCode, bandedV1.vault)) {
    throw new Error('This banded-v1 vault supports explicit-price launch. Use launch(sqrtPriceX96, fee) on this vault or register a banded-v2 vault for a guarded launch.');
  }
  checkRuntime(vaultCode, build, 'banded vault');
  const contract = new Contract(vault, build.abi, provider);
  const [actualIssuer, actualManager, actualRegistry, key, poolId] = await Promise.all([
    contract.issuer(at), contract.manager(at), contract.registry(at), contract.key(at), contract.poolId(at),
  ]);
  if (issuer !== actualIssuer || manager !== actualManager || registry !== actualRegistry) {
    throw new Error('The vault issuer, manager or registry differs from the supplied launch profile.');
  }

  const [token0, token1] = key;
  const referenceFactory = new Contract(factory, v3FactoryAbi, provider);
  if (await referenceFactory.getPool(token0, token1, poolFee, at) !== pool) {
    throw new Error('The configured V3 factory has a different pool for the vault pair and reference fee.');
  }
  const referencePool = new Contract(pool, v3PoolAbi, provider);
  const decimals = token => new Contract(token, erc20MetadataAbi, provider).decimals(at).catch(() => null);
  const [slot0, liquidity, token0Decimals, token1Decimals] = await Promise.all([
    referencePool.slot0(at), referencePool.liquidity(at), decimals(token0), decimals(token1),
  ]);
  if (liquidity === 0n || !slot0.unlocked) throw new Error('The selected V3 pool has no available active liquidity.');
  const priceReference = { factory, pool, poolFee, anchorSqrtPriceX96: slot0.sqrtPriceX96, maxDriftBps, deadline };
  const data = contract.interface.encodeFunctionData('launchAtV3Reference', [fee, priceReference]);
  let simulatedPrice;
  try {
    simulatedPrice = await contract.launchAtV3Reference.staticCall(fee, priceReference, { ...at, from: issuer });
  } catch (error) {
    const revert = typeof error.data === 'string' ? contract.interface.parseError(error.data)?.name : undefined;
    if (revert === 'NotOperating') {
      throw new Error('The vault needs its minimum inventory and an active accepted service agreement before launch.', { cause: error });
    }
    throw error;
  }
  if (simulatedPrice !== slot0.sqrtPriceX96) throw new Error('The vault simulation returned a different reference price.');
  const confirmed = await provider.send('eth_getBlockByNumber', [block.number, false]);
  if (confirmed?.hash !== block.hash) throw new Error('The preview block was reorganized. Prepare a fresh transaction.');
  return {
    chainId, manager, registry, issuer, vault, poolId, token0, token1, fee,
    priceReference,
    previewPrice: previewPrice(slot0.sqrtPriceX96, token0Decimals, token1Decimals),
    simulation: { blockNumber: Number(block.number), blockHash: block.hash, timestamp: Number(block.timestamp),
      vaultCodeHash: keccak256(vaultCode), referenceTick: slot0.tick, referenceLiquidity: liquidity },
    transaction: { to: vault, value: '0', data, operation: 0 },
  };
}

async function main([mode, profilePath, marketPath]) {
  if (!profilePath || !['deployment', 'registration', 'guarded-launch'].includes(mode) || (mode !== 'deployment' && !marketPath)) {
    throw new Error('Run node contracts/scripts/issuer-market.mjs with deployment PROFILE.json, registration PROFILE.json MARKET.json, or guarded-launch PROFILE.json LAUNCH.json.');
  }
  const profile = JSON.parse(await readFile(profilePath, 'utf8'));
  let result;
  if (mode === 'deployment') {
    result = await prepareFactoryDeployment(profile);
  } else {
    const rpc = process.env.DAIBOON_ISSUER_MARKET_RPC;
    if (!rpc) throw new Error('Set DAIBOON_ISSUER_MARKET_RPC to the RPC endpoint for the factory profile.');
    const provider = new JsonRpcProvider(rpc);
    try {
      const input = JSON.parse(await readFile(marketPath, 'utf8'));
      result = mode === 'registration'
        ? await prepareMarketRegistration(provider, profile, input)
        : await prepareGuardedLaunch(provider, profile, input);
    } finally {
      provider.destroy();
    }
  }
  console.log(JSON.stringify(result, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.shortMessage ?? error.message);
    process.exitCode = 1;
  });
}
