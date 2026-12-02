import { Interface, Transaction, getAddress } from '../../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';

const directRouter = new Interface([
  'function swap((address,address,uint24,int24,address),(bool,int256,uint160),uint256,uint256,uint256) returns (int256)',
]);
const token = new Interface(['function approve(address,uint256) returns (bool)']);
const same = (a,b) => getAddress(a) === getAddress(b);

export function reviewWalletTicket(intent, wallet, order) {
  const tx = Transaction.from(intent.unsignedTransaction);
  const buy = order.direction === 'quote_to_asset';
  const input = buy ? wallet.quoteToken : wallet.asset;
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(intent.expiresAt) || now >= intent.expiresAt)
    throw new Error('This signing ticket has expired. Prepare a fresh quote.');
  if (tx.chainId !== 31337n || tx.type !== 2 || tx.value !== 0n || tx.unsignedHash !== intent.unsignedHash ||
      intent.network !== wallet.network || intent.poolId !== wallet.poolId || !same(intent.customer, wallet.customer) ||
      intent.direction !== (buy ? 'quoteIn' : 'quoteOut') || intent.amount !== order.amount) {
    throw new Error('This ticket differs from your wallet or order. Prepare a fresh quote.');
  }
  if (order.requested_amount) {
    const terms = intent.cap_authorization;
    if (!terms || terms.requested_amount !== order.requested_amount || terms.amount !== order.amount ||
        terms.minimum_out !== order.minimum_out || terms.block_hash !== order.source_block_hash ||
        terms.original_minimum_out !== order.original_minimum_out ||
        intent.sourceBlock !== order.source_block_hash || terms.block !== intent.sourceNumber ||
        BigInt(terms.unfilled_amount) !== BigInt(order.requested_amount) - BigInt(order.amount)) {
      throw new Error('The ticket differs from the reduced sale you authorized. Prepare a fresh quote.');
    }
  }
  if (intent.step === 'approve') {
    if (!same(tx.to, input) || tx.data !== token.encodeFunctionData('approve', [wallet.router,order.amount]))
      throw new Error('The approval differs from the selected token, spender or input. Prepare a fresh ticket.');
    return null;
  }
  if (intent.step !== 'swap' || !same(tx.to, wallet.router)) throw new Error('Unexpected wallet transaction.');
  const decoded = directRouter.decodeFunctionData('swap', tx.data);
  const minimum = decoded[3], deadline = decoded[4];
  if (deadline < BigInt(Math.max(now, wallet.chainClock ?? 0)))
    throw new Error('The swap deadline has passed. Prepare a fresh quote.');
  const priceDirection = same(wallet.poolKey[0],input);
  const limit = priceDirection ? 4295128740n : 1461446703485210103287273052203988822378723970341n;
  const expectedBytes = directRouter.encodeFunctionData('swap', [wallet.poolKey,
    [priceDirection, -BigInt(order.amount), limit], order.amount, minimum, deadline]);
  if (minimum <= 0n || minimum < BigInt(order.minimum_out ?? '0') || minimum > BigInt(intent.output)) {
    throw new Error('The encoded output guarantee does not meet your order. Prepare a fresh quote.');
  }
  if (order.requested_amount && String(minimum) !== order.minimum_out) {
    throw new Error('The encoded minimum differs from your reduced sale minimum. Prepare a fresh quote.');
  }
  if (tx.data !== expectedBytes || String(minimum) !== intent.minimum || deadline !== BigInt(intent.deadline)) {
    throw new Error('The signing ticket differs from its calldata. Prepare a fresh quote.');
  }
  return String(minimum);
}
