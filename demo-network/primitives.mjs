import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  AbiCoder, Contract, ContractFactory, getAddress, getCreate2Address, keccak256, toBeHex, toQuantity, ZeroAddress,
} from '../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { artifact, json } from '../commissioning-runtime/artifacts.mjs';

export const LIVE_CHAIN_ID = 84532;
export const LIVE_MANAGER = '0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408';
export const LIVE_EXPLORER = 'https://base-sepolia.blockscout.com';
export const Q96 = 2n ** 96n;
export const TOKEN_UNIT = 1_000_000n;
export const ROLE_NAMES = ['issuer', 'operator', 'standby', 'trader'];
export const ERC20 = ['function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)', 'function transfer(address,uint256) returns (bool)',
  'function symbol() view returns (string)', 'function decimals() view returns (uint8)'];
const ISSUER_FACTORY = [
  'function manager() view returns (address)', 'function registry() view returns (address)',
  'function vaultDeployer() view returns (address)', 'function hookInitCodeHash(address quote) view returns (bytes32)',
  'function REQUIRED_HOOK_FLAGS() view returns (uint160)',
  'function deployAndRegister((address asset,address quote,int24 tickSpacing,int24 minimumTick,int24 maximumTick,uint128 liquidityLimit,uint128 minimumFunding0,uint128 minimumFunding1,uint256 budget,uint64 validUntil,uint24 minFee,uint24 maxFee) config,bytes32 salt) returns (address hook,address vault)',
  'event MarketRegistered(bytes32 indexed poolId,address indexed issuer,address indexed vault,address hook)',
];

export function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function equalAddress(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
}

export function address(value) {
  const parsed = getAddress(value);
  check(parsed !== ZeroAddress, 'A nonzero wallet or contract address is required.');
  return parsed;
}

export function atoms(value, name, { zero = false, max = (1n << 120n) - 1n } = {}) {
  check(typeof value === 'string' && /^\d{1,78}$/.test(value), `${name} must be an integer string in token base units.`);
  const amount = BigInt(value);
  check(amount >= (zero ? 0n : 1n) && amount <= max, `${name} is outside the allowed range.`);
  return amount;
}

export function integer(value, name, min, max) {
  check(Number.isSafeInteger(value) && value >= min && value <= max, `${name} must be between ${min} and ${max}.`);
  return value;
}

export function bind(provider, name, target) {
  const abi = name === 'ERC20' ? ERC20 : (name === 'IssuerMarketFactory' ? ISSUER_FACTORY : artifact(name).abi);
  return new Contract(target, abi, provider);
}

export function call(contract, method, args = []) {
  return { to: contract.target, data: contract.interface.encodeFunctionData(method, args), value: '0x0' };
}

export async function creation(name, args) {
  const { abi, bytecode } = artifact(name);
  return { data: (await new ContractFactory(abi, bytecode.object).getDeployTransaction(...args)).data, value: '0x0' };
}

export function normalizedMarket(input = {}) {
  const name = String(input.name ?? 'Daiboon Commissioned Asset').trim();
  const symbol = String(input.symbol ?? 'dBA').trim();
  check(name.length >= 2 && name.length <= 60 && !/[\u0000-\u001f\u007f]/.test(name), 'Enter a market name of 2 to 60 characters.');
  check(/^[A-Za-z][A-Za-z0-9]{1,11}$/.test(symbol), 'Enter a 2 to 12 character asset symbol.');
  const assetInventory = atoms(input.assetInventory ?? '100000000000', 'assetInventory').toString();
  const quoteInventory = atoms(input.quoteInventory ?? '100000000000', 'quoteInventory').toString();
  const serviceBudget = atoms(input.serviceBudget ?? '3000000000', 'serviceBudget').toString();
  check(BigInt(serviceBudget) >= 10n, 'The service budget must cover primary and standby agreements.');
  const flowBudget = atoms(input.flowBudget ?? '20000000000', 'flowBudget', { zero: true }).toString();
  const minTick = integer(input.minTick ?? -12000, 'minimum tick', -887220, 887160);
  const maxTick = integer(input.maxTick ?? 12000, 'maximum tick', minTick + 60, 887220);
  const lower = integer(input.lower ?? -1200, 'liquidity lower tick', minTick, maxTick - 60);
  const upper = integer(input.upper ?? 1200, 'liquidity upper tick', lower + 60, maxTick);
  check([minTick, maxTick, lower, upper].every(tick => tick % 60 === 0), 'Ticks must align at 60-tick spacing.');
  const minFee = integer(input.minFee ?? 2500, 'minimum fee', 0, 100000);
  const maxFee = integer(input.maxFee ?? 3500, 'maximum fee', minFee, 100000);
  const initialFee = integer(input.initialFee ?? 3000, 'initial fee', minFee, maxFee);
  const serviceSeconds = integer(input.serviceSeconds ?? 60 * 60 * 24 * 28, 'service duration', 600, 31536000);
  const sqrtPriceX96 = atoms(input.sqrtPriceX96 ?? Q96.toString(), 'sqrtPriceX96', { max: (1n << 160n) - 1n }).toString();
  return { name, symbol, assetInventory, quoteInventory, serviceBudget, flowBudget, minTick, maxTick, lower, upper, minFee, maxFee, initialFee, sqrtPriceX96, serviceSeconds };
}

export function poolKey(asset, quote, hook) {
  check(!equalAddress(asset, quote), 'The market requires two distinct currencies.');
  const currencies = BigInt(asset) < BigInt(quote) ? [asset, quote] : [quote, asset];
  return [...currencies, 0x800000, 60, hook];
}

export function poolId(key) {
  return keccak256(AbiCoder.defaultAbiCoder().encode(['tuple(address,address,uint24,int24,address)'], [key]));
}

export function fundingOrder(key, asset, config) {
  const funding = [config.assetInventory, config.quoteInventory];
  return equalAddress(key[0], asset) ? funding : funding.reverse();
}

export async function hookDeployment(factory, manager, curator, quote, saltStart = 0) {
  const { data } = await creation('MandateHook', [manager, curator, quote]);
  const codeHash = keccak256(data);
  for (let index = saltStart; index < saltStart + 2_000_000; index++) {
    const salt = toBeHex(index, 32);
    const hook = getCreate2Address(factory.target, salt, codeHash);
    if ((BigInt(hook) & 0x3fffn) === 0x2ac0n) return { hook, transaction: call(factory, 'deploy', [salt, data]) };
  }
  throw new Error('No valid hook salt was found.');
}

export function positionLiquidity(price, lo, hi, amount0, amount1) {
  const from0 = (a, b) => amount0 * (a * b / Q96) / (b - a);
  const from1 = (a, b) => amount1 * Q96 / (b - a);
  if (price <= lo) return from0(lo, hi);
  if (price >= hi) return from1(lo, hi);
  const left = from0(price, hi), right = from1(lo, price);
  return left < right ? left : right;
}

export async function readJson(path, optional = false) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function saveJson(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.tmp`;
  await writeFile(temp, JSON.stringify(JSON.parse(json(value)), null, 2) + '\n', { mode: 0o600, flush: true });
  await rename(temp, path);
}

export function transactionFor(chainId, actor, transaction) {
  return { ...transaction, from: actor, chainId: toQuantity(chainId) };
}

export async function verifyChain(provider, chainId, mode, manager) {
  check(Number(await provider.send('eth_chainId', [])) === chainId, `RPC chain ID differs from the requested ${chainId}.`);
  if (mode === 'live') {
    check(chainId === LIVE_CHAIN_ID && equalAddress(manager, LIVE_MANAGER), 'The live deployment is limited to Base Sepolia on its canonical PoolManager.');
    return;
  }
  const reservedForkId = chainId >= 0x44410000 && chainId <= 0x4441ffff;
  check(mode === 'fork' && (chainId === 31337 || reservedForkId), 'The local chain ID must be in the demo fork range.');
  check(String(await provider.send('web3_clientVersion', [])).toLowerCase().includes('anvil'), 'The rehearsal requires a dedicated Anvil fork.');
}

export function evidence(receipt, { label, role, chainId, l1Fee, explorer = chainId === LIVE_CHAIN_ID ? LIVE_EXPLORER : null }) {
  return {
    label, role, transactionHash: receipt.hash, blockNumber: receipt.blockNumber, blockHash: receipt.blockHash,
    from: receipt.from, to: receipt.to, contractAddress: receipt.contractAddress, status: receipt.status,
    gasUsed: receipt.gasUsed.toString(), effectiveGasPrice: receipt.gasPrice.toString(), l1Fee: l1Fee?.toString(),
    explorerUrl: explorer && `${explorer}/tx/${receipt.hash}`,
    logs: receipt.logs.map(log => ({ address: log.address, data: log.data, topics: [...log.topics], logIndex: log.index })),
  };
}
