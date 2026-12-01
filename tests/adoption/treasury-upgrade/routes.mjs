import assert from 'node:assert/strict';
import {
  AbiCoder, Contract, Interface, keccak256, solidityPacked,
} from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {addresses as a} from './profiles.mjs';
import {codeHash} from './fork.mjs';

export const poolKeyType = 'tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)';
export const erc20 = new Interface([
  'function balanceOf(address owner) view returns(uint256)', 'function decimals() view returns(uint8)',
  'function approve(address spender,uint256 amount)', 'function transfer(address recipient,uint256 amount)',
  'function deposit() payable', 'event Transfer(address indexed from,address indexed to,uint256 value)',
]);
const routerABI = ['function execute(bytes commands,bytes[] inputs,uint256 deadline)'];
const permitABI = [
  'function approve(address token,address spender,uint160 amount,uint48 expiration)',
];
const v3PoolABI = [
  'function factory() view returns(address)', 'function token0() view returns(address)', 'function token1() view returns(address)',
  'function fee() view returns(uint24)', 'function liquidity() view returns(uint128)',
  'function slot0() view returns(uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint8 protocolFee,bool)',
];
const v4ABI = new Interface([
  'event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)',
]);
const v3Events = new Interface([
  'event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)',
]);
export function historicalSwap(receipt, routePool) {
  const swapLog = receipt.logs.find(log => same(log.address, routePool)
    && log.topics[0] === v3Events.getEvent('Swap').topicHash);
  assert.ok(swapLog, 'Historical route lacks a swap at the reference pool');
  const {sender, recipient, amount0, amount1, sqrtPriceX96, tick} = v3Events.parseLog(swapLog).args;
  return {pool:routePool, sender, recipient, amount0, amount1, sqrtPriceX96, tick, logIndex:swapLog.logIndex, swapLog};
}
const coder = AbiCoder.defaultAbiCoder();
const same = (left, right) => left.toLowerCase() === right.toLowerCase();
export const knownRouterHash = '0x6a5f46971b50c6e1b7eef97902311444e479d734e4f80ad88367783cf373fe7f';

export function token(contract, runner) {
  return new Contract(contract, erc20, runner);
}

export async function referenceState(provider, {pool:address, asset, fee}, quote, blockTag) {
  const pool = new Contract(address, v3PoolABI, provider);
  const factory = new Contract(a.v3Factory, ['function getPool(address,address,uint24) view returns(address)'], provider);
  const at = {blockTag};
  const [factoryAddress, canonical, token0, token1, lpFee, liquidity, spot] = await Promise.all([
    pool.factory(at), factory.getPool(asset, quote, fee, at), pool.token0(at), pool.token1(at), pool.fee(at),
    pool.liquidity(at), pool.slot0(at),
  ]);
  assert.ok(same(factoryAddress, a.v3Factory));
  assert.ok(same(canonical, address));
  assert.deepEqual([token0.toLowerCase(), token1.toLowerCase()], [asset, quote].sort());
  assert.equal(Number(lpFee), fee);
  assert.ok(liquidity > 0n);
  return {address, token0, token1, lpFee:Number(lpFee), liquidity, sqrtPriceX96:spot.sqrtPriceX96, tick:Number(spot.tick),
    protocolFeeConfig:Number(spot.protocolFee)};
}

export function transferDelta(receipt, currency, account) {
  let movement = 0n;
  for (const log of receipt.logs) {
    if (!same(log.address, currency) || log.topics[0] !== erc20.getEvent('Transfer').topicHash) continue;
    const {from, to, value} = erc20.parseLog(log).args;
    if (same(from, account)) movement -= value;
    if (same(to, account)) movement += value;
  }
  return movement;
}

export async function pinnedCode(provider, height) {
  const names = ['weth', 'manager', 'router', 'permit2', 'v3Factory', 'safeFactory', 'safeSingleton'];
  const entries = await Promise.all(names.map(async name => [name, {address:a[name], runtimeHash:await codeHash(provider, a[name], height)}]));
  const deployments = Object.fromEntries(entries);
  assert.equal(deployments.router.runtimeHash, knownRouterHash);
  assert.equal(deployments.safeFactory.runtimeHash, '0x337d7f54be11b6ed55fef7b667ea5488db53db8320a05d1146aa4bd169a39a9b');
  assert.equal(deployments.safeSingleton.runtimeHash, '0xbba688fbdb21ad2bb58bc320638b43d94e7d100f6f3ebaab0a4e4de6304b1c2e');
  return deployments;
}

export async function allowances(send, signer, currency, amount, deadline, group, overrides = {}) {
  const permit2 = new Contract(a.permit2, permitABI, signer);
  await send('Approve Permit2 token allowance', group, token(currency, signer).approve(a.permit2, amount, overrides));
  await send('Approve exact Universal Router allowance', group, permit2.approve(currency, a.router, amount, deadline, overrides));
}

export function swapParameters(order) {
  const {owner, currencyIn, currencyOut, amountIn, minOut, key, routeFee} = order;
  if (!key) {
    const path = solidityPacked(['address', 'uint24', 'address'], [currencyIn, routeFee, currencyOut]);
    return {command:'0x00', input:coder.encode(['address', 'uint256', 'uint256', 'bytes', 'bool'],
      [owner, amountIn, minOut, path, true])};
  }
  const swap = coder.encode([`tuple(${poolKeyType} poolKey,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,bytes hookData)`],
    [[key, same(currencyIn,key[0]), amountIn, minOut, '0x']]);
  const settle = coder.encode(['address', 'uint256'], [currencyIn, amountIn]);
  const take = coder.encode(['address', 'uint256'], [currencyOut, minOut]);
  return {command:'0x10', input:coder.encode(['bytes', 'bytes[]'], ['0x060c0f', [swap, settle, take]])};
}

export async function swap(send, signer, order) {
  const router = new Contract(a.router, routerABI, signer);
  const owner = await signer.getAddress();
  const {currencyIn, currencyOut, amountIn, minOut, key, deadline, group, routePool, label} = order;
  const {command, input} = swapParameters({...order, owner});
  const balances = () => Promise.all([token(currencyIn, signer).balanceOf(owner), token(currencyOut, signer).balanceOf(owner)]);
  const [beforeIn, beforeOut] = await balances();
  const row = await send(label, group, router.execute(command, [input], deadline, {gasLimit:800_000}));
  const [afterIn, afterOut] = await balances();
  const debit = beforeIn - afterIn;
  const credit = afterOut - beforeOut;
  assert.equal(debit, amountIn);
  assert.ok(credit >= minOut && credit > 0n);
  assert.equal(transferDelta(row.receipt, currencyIn, owner), -debit);
  assert.equal(transferDelta(row.receipt, currencyOut, owner), credit);
  const abi = key ? v4ABI : v3Events;
  const match = row.receipt.logs.filter(log => same(log.address, key ? a.manager : routePool)
    && log.topics[0] === abi.getEvent('Swap').topicHash);
  assert.equal(match.length, 1);
  const log = abi.parseLog(match[0]).args;
  assert.ok(same(log.sender, a.router));
  const poolId = key ? keccak256(coder.encode([poolKeyType], [key])) : null;
  if (key) assert.equal(log.id, poolId);
  return {
    hash:row.receipt.transactionHash, route:command, poolId, routePool:routePool ?? a.manager,
    currencyIn, currencyOut, debit, credit, minOut, deadline, liquidity:log.liquidity, tick:Number(log.tick),
    sqrtPriceX96:log.sqrtPriceX96, fee:key ? Number(log.fee) : order.routeFee,
  };
}
