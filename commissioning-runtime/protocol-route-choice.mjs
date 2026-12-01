import {reviewRoutedOrder} from './routed-order.mjs';
import {getAddress, ZeroAddress} from './vendor/ethers-6.16.0.mjs';

function integer(value, label, minimum = 1n) {
  const valid = typeof value === 'bigint' || Number.isSafeInteger(value) ||
    (typeof value === 'string' && /^(\d+|0x[\da-f]+)$/i.test(value));
  if (!valid || BigInt(value) < minimum) throw new Error(`${label} must be an integer of at least ${minimum}.`);
  return BigInt(value);
}

function address(value, label) {
  const result = getAddress(value);
  if (result === ZeroAddress) throw new Error(`${label} must be a nonzero address.`);
  return result;
}

function blockHash(value) {
  if (typeof value !== 'string' || !/^0x[\da-f]{64}$/i.test(value)) throw new Error('A canonical block hash is required.');
  return value.toLowerCase();
}

function requireMatch(record, checkpoint) {
  if (integer(record.chainId, 'Chain ID') !== checkpoint.chainId || blockHash(record.blockHash) !== checkpoint.hash) {
    throw new Error('This observation is from another chain or block.');
  }
}

/**
 * A protocol with its own frontend supplies trusted read-only quotes and estimates from the same block.
 * All output and gas marks use the output token's base units. Gas price is wei per unit of gas.
 * Deterministic refusals and unavailable evidence have different effects on the choice.
 */
export function chooseProtocolRoute({terms, checkpoint, gasMark, candidates}) {
  const chainId = integer(terms.chainId, 'Chain ID');
  const pinned = {chainId, hash:blockHash(checkpoint.hash)};
  if (integer(checkpoint.chainId, 'Checkpoint chain ID') !== chainId) throw new Error('The checkpoint chain differs from the holder order.');

  const intent = {asset:address(terms.asset, 'Input token'), quote:address(terms.quote, 'Output token'),
    wallet:address(terms.wallet, 'Holder'), router:address(terms.router, 'Router'),
    amount:integer(terms.amount, 'Holder input'), minimumOut:integer(terms.minimumOut, 'Holder minimum'),
    timestamp:integer(checkpoint.timestamp, 'Block timestamp', 0n)};
  if (intent.asset === intent.quote) throw new Error('The input and output tokens must differ.');

  const ids = candidates.map(candidate => candidate.id);
  if (ids.length < 2 || ids.some(id => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length) {
    throw new Error('Supply at least two routes with distinct identifiers.');
  }

  let gas;
  let gasError;
  try {
    requireMatch(gasMark, pinned);
    if (address(gasMark.outputToken, 'Gas mark output token') !== intent.quote) {
      throw new Error('The gas mark uses another output token.');
    }
    gas = {price:integer(gasMark.gasPriceWei, 'Gas price', 0n),
      numerator:integer(gasMark.outputRawNumerator, 'Output value for the gas mark'),
      denominator:integer(gasMark.weiDenominator, 'Wei value for the gas mark')};
  } catch (error) {
    gasError = gasMark ? error.message : 'The gas mark is unavailable.';
  }

  const reviewed = candidates.map(candidate => {
    const {id} = candidate;
    let amountOut;
    let estimatedGas;
    try {
      requireMatch(candidate, pinned);
      if (candidate.status === 'refused' || candidate.status === 'unknown') {
        if (typeof candidate.reason !== 'string' || !candidate.reason.trim()) throw new Error('The route status has no reason.');
        return {id,status:candidate.status,reason:candidate.reason};
      }
      if (candidate.status !== 'quoted') throw new Error('The route has no usable quote.');
      if (typeof candidate.transaction?.data !== 'string') throw new Error('The unsigned transaction is unavailable.');
      if (address(candidate.outputToken, 'Route output token') !== intent.quote) throw new Error('The route quote uses another output token.');
      amountOut = integer(candidate.amountOut, 'Quoted output');
      estimatedGas = integer(candidate.estimatedGas, 'Estimated gas');
    } catch (error) {
      return {id,status:'unknown',reason:error.message};
    }

    const {transaction} = candidate;
    let review;
    try {
      if (transaction.chainId !== undefined && integer(transaction.chainId, 'Transaction chain ID') !== chainId) {
        throw new Error('The transaction is for another chain.');
      }
      if (transaction.from !== undefined && address(transaction.from, 'Transaction sender') !== intent.wallet) {
        throw new Error('The transaction is for another holder.');
      }
      review = reviewRoutedOrder(transaction, intent);
      if (amountOut < BigInt(review.minimumOut)) throw new Error('The quote misses the minimum guaranteed by the transaction.');
    } catch (error) {
      return {id,status:'declined',reason:error.message,amountOut:String(amountOut)};
    }

    if (!gas) return {id,status:'unknown',reason:gasError,amountOut:String(amountOut)};
    const gasWei = estimatedGas * gas.price;
    const gasInOutput = (gasWei * gas.numerator + gas.denominator - 1n) / gas.denominator;
    return {id,status:'eligible',amountOut:String(amountOut),estimatedGas:String(estimatedGas),
      gasWei:String(gasWei),gasInOutput:String(gasInOutput),netOutput:String(amountOut - gasInOutput),review,
      transaction:{chainId:String(chainId),from:intent.wallet,to:intent.router,data:transaction.data,value:'0'}};
  });

  const ranked = reviewed.filter(row => row.status === 'eligible')
    .sort((left, right) => BigInt(right.netOutput) > BigInt(left.netOutput) ? 1 :
      BigInt(right.netOutput) < BigInt(left.netOutput) ? -1 : 0);
  const [first, second] = ranked;
  const minimumEstimatedNet = terms.minimumEstimatedNetOut == null ? null :
    integer(terms.minimumEstimatedNetOut, 'Minimum estimated output after gas', 0n);
  const comparison = {method:'first-party-direct',chainId:String(chainId),blockHash:pinned.hash,
    timestamp:String(intent.timestamp),outputToken:intent.quote,holderMinimum:String(intent.minimumOut),
    ...(minimumEstimatedNet === null ? {} : {minimumEstimatedNetOut:String(minimumEstimatedNet)}),
    gasMark:gas ? {gasPriceWei:String(gas.price),outputRawNumerator:String(gas.numerator),weiDenominator:String(gas.denominator)} : null,
    candidates:reviewed,selected:null};
  if (reviewed.some(row => row.status === 'unknown')) return {...comparison,outcome:'incomplete'};
  if (!first) return {...comparison,outcome:'no-route'};
  if (minimumEstimatedNet !== null && BigInt(first.netOutput) < minimumEstimatedNet)
    return {...comparison,outcome:'below-net-floor'};
  if (first.netOutput === second?.netOutput) return {...comparison,outcome:'tied'};
  return {...comparison,outcome:'selected',selected:first};
}
