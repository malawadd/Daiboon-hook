import { AbiCoder, Interface, getAddress, solidityPacked } from './vendor/ethers-6.16.0.mjs';

const coder = AbiCoder.defaultAbiCoder();
const router = new Interface(['function execute(bytes commands,bytes[] inputs,uint256 deadline)']);
const poolKeyType = 'tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)';
const routerBalance = '0x0000000000000000000000000000000000000002';
const deployments = {
  'ethereum-v2': { chainId: 1, router: '0x66a9893cc07d91d95644aedd05d03f95e1dba8af' },
  'base-v2.1.2': { chainId: 8453, router: '0xd6145b2d3f379919e8cdeda7b97e37c4b2ca9c40' },
};
const maxSwapInput = 1n << 127n;
const maxMinimum = 1n << 128n;

function requireOrder(condition, message) {
  if (!condition) throw new Error(message);
}

function positive(value, max, label) {
  requireOrder(typeof value === 'bigint' || typeof value === 'string' && /^[1-9][0-9]*$/.test(value),
    `${label} must be a positive integer in base units.`);
  const amount = BigInt(value);
  requireOrder(amount > 0n && amount < max, `${label} is outside its supported bounds.`);
  return amount;
}

function address(value) {
  const normalized = getAddress(value);
  requireOrder(BigInt(normalized) > 2n, 'Use a nonzero address distinct from Universal Router recipient constants.');
  return normalized;
}

function poolLeg(key, asset, quote, amount, minimum, aggregate, hookRequired) {
  requireOrder(Array.isArray(key) && key.length === 5, 'Supply the complete V4 pool key.');
  const [currency0,currency1,fee,tickSpacing,hooks] = key;
  const first = address(currency0), second = address(currency1), hook = getAddress(hooks);
  const zeroForOne = first === asset && second === quote;
  requireOrder(BigInt(first) < BigInt(second) && (zeroForOne || first === quote && second === asset),
    'The V4 leg does not match the exact ERC-20 pair.');
  requireOrder(!hookRequired || BigInt(hook) > 2n, 'Use the hooked pool as the capped leg.');
  requireOrder(amount < maxSwapInput, 'The V4 leg exceeds its supported input size.');
  const swapType = `tuple(${poolKeyType},bool,uint128,uint128,${aggregate ? 'uint256,' : ''}bytes)`;
  const swap = [[first,second,fee,tickSpacing,hook], zeroForOne, amount, minimum, ...(aggregate ? [0n] : []), '0x'];
  return coder.encode(['bytes','bytes[]'], [aggregate ? '0x060c0e' : '0x060c0f', [
    coder.encode([swapType], [swap]),
    coder.encode(['address','uint256'], [asset, amount]),
    aggregate
      ? coder.encode(['address','address','uint256'], [quote, routerBalance, 0n])
      : coder.encode(['address','uint256'], [quote, minimum]),
  ]]);
}

// The caller supplies the reviewed pool keys and fallback path from its own quote.
// This builds an unsigned transaction and performs no network or allowance operations.
export function composeAtomicSplit(terms) {
  const { profile, fallback } = terms;
  const aggregate = profile === 'base-v2.1.2';
  const deployment = deployments[profile];
  requireOrder(aggregate || profile === 'ethereum-v2', 'Choose a supported Universal Router deployment profile.');
  const from = address(terms.wallet), to = address(terms.router);
  requireOrder(to.toLowerCase() === deployment.router && [deployment.chainId,31337].includes(terms.chainId),
    'The router or chain differs from the selected deployment profile.');
  const asset = address(terms.asset), quote = address(terms.quote);
  requireOrder(asset !== quote && from !== to, 'Supply distinct input and output tokens and the holder’s own recipient.');
  const total = positive(terms.amount, 1n << 160n, 'Original input');
  const cappedAmount = positive(terms.cappedAmount, maxSwapInput, 'Capped input');
  requireOrder(cappedAmount < total, 'Both split legs must have positive input.');
  const fallbackAmount = total - cappedAmount;
  const minimum = positive(terms.minimumOut, maxMinimum, 'Original minimum');
  const deadline = positive(terms.deadline, 1n << 256n, 'Deadline');
  const cappedMinimum = aggregate ? 0n : positive(terms.cappedMinimum, minimum, 'Capped leg minimum');
  const fallbackMinimum = aggregate ? 0n : minimum - cappedMinimum;
  const inputs = [poolLeg(terms.poolKey, asset, quote, cappedAmount, cappedMinimum, aggregate, true)];
  const recipient = aggregate ? routerBalance : from;
  let commands = '0x10';
  if (fallback.protocol === 'v4') {
    requireOrder(getAddress(fallback.poolKey[4]) !== getAddress(terms.poolKey[4])
      || BigInt(fallback.poolKey[2]) !== BigInt(terms.poolKey[2]) || BigInt(fallback.poolKey[3]) !== BigInt(terms.poolKey[3]),
    'Choose a fallback pool distinct from the capped pool.');
    inputs.push(poolLeg(fallback.poolKey, asset, quote, fallbackAmount, fallbackMinimum, aggregate, false));
    commands += '10';
  } else {
    requireOrder(fallback.protocol === 'v3', 'Choose a V3 path or a distinct V4 pool as the fallback.');
    const tokens = fallback.tokens.map(address);
    requireOrder(tokens.length >= 2 && tokens[0] === asset && tokens.at(-1) === quote,
      'The fallback path does not match the exact ERC-20 pair.');
    const fees = fallback.fees;
    requireOrder(fees.length === tokens.length - 1, 'Supply one V3 fee per hop.');
    const path = solidityPacked(['address', ...fees.flatMap(() => ['uint24','address'])],
      [tokens[0], ...fees.flatMap((fee, index) => [fee,tokens[index + 1]])]);
    const types = ['address','uint256','uint256','bytes','bool', ...(aggregate ? ['uint256[]'] : [])];
    inputs.push(coder.encode(types, [recipient, fallbackAmount, fallbackMinimum, path, true, ...(aggregate ? [[]] : [])]));
    commands += '00';
  }
  if (aggregate) {
    commands += '04';
    inputs.push(coder.encode(['address','address','uint256'], [quote, from, minimum]));
  }
  return { from, to, chainId: terms.chainId, data: router.encodeFunctionData('execute', [commands, inputs, deadline]), value: '0' };
}

export function reviewAtomicSplit(transaction, terms, timestamp) {
  const expected = composeAtomicSplit(terms);
  requireOrder(BigInt(terms.deadline) >= BigInt(timestamp), 'The router transaction deadline has passed.');
  requireOrder(address(transaction.from) === expected.from && address(transaction.to) === expected.to &&
    BigInt(transaction.chainId) === BigInt(expected.chainId) && BigInt(transaction.value) === 0n &&
    transaction.data.toLowerCase() === expected.data,
  'The router transaction differs from the reviewed split or holder terms.');
  return { amountIn: String(terms.amount), minimumOut: String(terms.minimumOut), deadline: String(terms.deadline) };
}
