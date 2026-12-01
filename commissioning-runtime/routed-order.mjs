import { AbiCoder, Interface, dataLength, dataSlice, getAddress } from './vendor/ethers-6.16.0.mjs';

const router = new Interface(['function execute(bytes commands,bytes[] inputs,uint256 deadline)']);
const coder = AbiCoder.defaultAbiCoder();
const keyType = 'tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)';
const pathType = 'tuple(address intermediateCurrency,uint24 fee,int24 tickSpacing,address hooks,bytes hookData)[]';
const same = (left, right) => getAddress(left) === getAddress(right);

function requireOrder(condition, reason) {
  if (!condition) throw new Error(reason);
}

function v4Floor(input, {asset, quote, wallet, amount}) {
  const [actions, params] = coder.decode(['bytes','bytes[]'], input);
  requireOrder(params.length === 3, 'Expected three V4 swap and settlement actions.');
  if (actions === '0x060c0f') {
    const [order] = coder.decode([`tuple(${keyType} poolKey,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,bytes hookData)`], params[0]);
    const [settled, maxIn] = coder.decode(['address','uint256'], params[1]);
    const [taken, minOut] = coder.decode(['address','uint256'], params[2]);
    const {currency0, currency1} = order.poolKey;
    requireOrder(same(order.zeroForOne ? currency0 : currency1, asset) && same(settled, asset) &&
      same(order.zeroForOne ? currency1 : currency0, quote) && same(taken, quote), 'V4 settlement uses another token pair.');
    requireOrder(order.amountIn === amount && maxIn === amount, 'V4 settlement differs from the exact holder input.');
    // TAKE_ALL sends to the original caller and imposes its own minimum credit.
    return order.amountOutMinimum > minOut ? order.amountOutMinimum : minOut;
  }
  requireOrder(actions === '0x070b0e', 'Unsupported V4 settlement actions. Request a supported quote.');
  const [order] = coder.decode([`tuple(address currencyIn,${pathType} path,uint128 amountIn,uint128 amountOutMinimum)`], params[0]);
  const [settled, settleAmount, payerIsUser] = coder.decode(['address','uint256','bool'], params[1]);
  const [taken, recipient, takeAmount] = coder.decode(['address','address','uint256'], params[2]);
  requireOrder(same(order.currencyIn, asset) && same(settled, asset) &&
    order.path.length > 0 && same(order.path.at(-1).intermediateCurrency, quote) && same(taken, quote),
    'V4 settlement uses another token pair.');
  requireOrder(same(recipient, wallet) && payerIsUser && settleAmount === 0n && takeAmount === 0n,
    'Expected the holder to pay for and receive the complete V4 order.');
  requireOrder(order.amountIn === amount, 'The routed input differs from the order.');
  return order.amountOutMinimum;
}

function decodeOrder(calldata, terms) {
  const decoded = router.parseTransaction({data:calldata});
  requireOrder(decoded, 'Expected a deadline-bound Universal Router transaction.');
  const {commands, inputs, deadline} = decoded.args;
  requireOrder(inputs.length === 1, 'Unsupported router command sequence. Request a supported quote.');
  const amount = BigInt(terms.amount);
  requireOrder(amount > 0n, 'The holder input must be positive.');
  if (commands === '0x10') return {minimum:v4Floor(inputs[0], {...terms, amount}), deadline};
  requireOrder(commands === '0x00', 'Unsupported router command sequence. Request a supported quote.');
  const [recipient, amountIn, minimum, path, payerIsUser] = coder.decode(
    ['address','uint256','uint256','bytes','bool'], inputs[0]);
  const length = dataLength(path);
  requireOrder(length >= 43 && (length - 20) % 23 === 0 &&
    same(dataSlice(path, 0, 20), terms.asset) && same(dataSlice(path, length - 20), terms.quote),
    'V3 settlement uses another token pair.');
  requireOrder(same(recipient, terms.wallet) && payerIsUser && amountIn === amount,
    'The V3 recipient, payer or input differs from the holder order.');
  return {minimum, deadline};
}

export function decodeSelectedMinimum(calldata, terms) {
  return decodeOrder(calldata, terms).minimum;
}

// Trusted intent (including the holder minimum) is supplied separately from the router response.
export function reviewRoutedOrder(transaction, terms) {
  if (transaction.from != null) requireOrder(same(transaction.from, terms.wallet), 'The routed transaction is from another wallet.');
  if (terms.chainId != null) requireOrder(transaction.chainId != null && BigInt(transaction.chainId) === BigInt(terms.chainId),
    'The routed transaction is for a different chain.');
  requireOrder(same(transaction.to, terms.router) && BigInt(transaction.value) === 0n,
    'Expected the selected ERC-20 router and zero native value.');
  const {minimum, deadline} = decodeOrder(transaction.data, terms);
  requireOrder(BigInt(terms.minimumOut) > 0n, 'Enter a positive holder minimum.');
  requireOrder(deadline >= BigInt(terms.timestamp), 'The routed order has expired. Request a fresh quote.');
  requireOrder(minimum >= BigInt(terms.minimumOut),
    'The encoded minimum is below the holder minimum. Request a fresh quote.');
  return {minimumOut:String(minimum), deadline:String(deadline)};
}
