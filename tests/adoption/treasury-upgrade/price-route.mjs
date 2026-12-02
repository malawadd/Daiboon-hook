import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {Contract, Interface, id} from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {describeError} from '../../../commissioning-runtime/artifacts.mjs';
import {capture} from './fork.mjs';
import {addresses} from './profiles.mjs';
import {allowances, poolKeyType, swapParameters, token, transferDelta} from './routes.mjs';
import {indexPair, installedVersion} from './selected-route.mjs';

const routerABI = new Interface(['function execute(bytes commands,bytes[] inputs,uint256 deadline)']);
const v3Swap = id('Swap(address,address,int256,int256,uint160,uint128,int24)');
const v4Swap = id('Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)');
const same = (left, right) => left?.toLowerCase() === right?.toLowerCase();
const v3Quoter = '0x61ffe014ba17989e743c5f6cb21bf9697530b21e';
const v4Quoter = '0x52f0e24d1c21c8a0cb1e5a5dd6198556bd9e1203';
const v3QuoterABI = ['function quoteExactInputSingle(tuple(address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns(uint256,uint160,uint32,uint256)'];
const v4QuoterABI = [`function quoteExactInputSingle(tuple(${poolKeyType} key,bool zeroForOne,uint128 exactAmount,bytes hookData)) returns(uint256,uint256)`];

export async function restore(provider, checkpoint, run) {
  assert.equal((await provider.getBlock('latest')).hash, checkpoint.hash);
  const snapshot = await provider.send('evm_snapshot', []);
  try {
    return await run();
  } finally {
    assert.equal(await provider.send('evm_revert', [snapshot]), true);
    assert.equal((await provider.getBlock('latest')).hash, checkpoint.hash);
  }
}

export async function sdkAtOpening({provider, profile, asset, poolId, opening, gasPrice}) {
  const path = process.env.DAIBOON_ROUTE_SDK_DIR ?? new URL('./route-sdk/', import.meta.url);
  const require = createRequire(typeof path === 'string' ? resolve(path, 'package.json') : new URL('package.json', path));
  const sdk = require('@uniswap/smart-order-router');
  const dep = createRequire(require.resolve('@uniswap/smart-order-router'));
  const version = installedVersion(require, '@uniswap/smart-order-router');
  const routerSdkVersion = installedVersion(dep, '@uniswap/router-sdk');
  assert.equal(version, '4.31.10');
  assert.equal(routerSdkVersion, '2.8.0');
  const {Token, TradeType, Percent} = dep('@uniswap/sdk-core');
  const {Protocol} = dep('@uniswap/router-sdk');
  const {UniversalRouterVersion} = dep('@uniswap/universal-router-sdk');
  const {providers, BigNumber} = dep('ethers');
  const index = await indexPair({provider, profile, asset}, opening.number);
  assert.deepEqual(index.v4.map(row => row.id), [poolId]);
  const rpcUrl = provider._getConnection().url;
  assert.equal(new URL(rpcUrl).hostname, '127.0.0.1');
  assert.equal(Number(await provider.send('eth_chainId', [])), 31337);
  const rpc = new providers.StaticJsonRpcProvider(rpcUrl, 1);
  const options = {chainId:1, provider:rpc, v2SubgraphProvider:{getPools:async () => []},
    v3SubgraphProvider:{getPools:async () => index.v3}, v4SubgraphProvider:{getPools:async () => index.v4},
    gasPriceProvider:{getGasPrice:async () => ({gasPriceWei:BigNumber.from(gasPrice.toString())})}};
  let historicalV4Quoter = null;
  if (profile.block === 22020616) {
    historicalV4Quoter = '0x52f0e24d1c21c8a0cb1e5a5dd6198556bd9e1203';
    const multi = new sdk.UniswapMulticallProvider(1, rpc, 375000);
    const batch = {multicallChunk:12, gasLimitPerCall:705000, quoteMinSuccessRate:0.15};
    const retry = {multicallChunk:12, gasLimitOverride:1300000};
    options.multicall2Provider = multi;
    options.onChainQuoteProvider = new sdk.OnChainQuoteProvider(1, rpc, multi, undefined, () => batch, () => retry,
      () => retry, undefined, (mixed, hasV4, protocol) => mixed
        ? (hasV4 ? sdk.MIXED_ROUTE_QUOTER_V2_ADDRESSES[1] : sdk.MIXED_ROUTE_QUOTER_V1_ADDRESSES[1])
        : (protocol === Protocol.V4 ? historicalV4Quoter : sdk.NEW_QUOTER_V2_ADDRESSES[1]));
  }
  const coin = address => {
    const row = [index.v3[0].token0, index.v3[0].token1].find(item => same(item.id, address));
    return new Token(1, address, Number(row.decimals), row.symbol);
  };
  const protocols = [Protocol.V2, Protocol.V3, Protocol.V4, Protocol.MIXED];
  const router = new sdk.AlphaRouter(options);
  const slip = new Percent(50, 10000);
  return {version, routerSdkVersion, index, protocols, historicalV4Quoter, observationBlock:opening.hash,
    async route({currencyIn, currencyOut, amountIn, wallet, deadline, onlyV4 = false}) {
      const swapOptions = {type:sdk.SwapType.UNIVERSAL_ROUTER, version:UniversalRouterVersion.V2_0,
        recipient:wallet, slippageTolerance:slip, deadlineOrPreviousBlockhash:deadline};
      const config = {blockNumber:opening.number, protocols:onlyV4 ? [Protocol.V4] : protocols};
      const input = sdk.CurrencyAmount.fromRawAmount(coin(currencyIn), amountIn.toString());
      const route = await router.route(input, coin(currencyOut), TradeType.EXACT_INPUT, swapOptions, config);
      if (!route) return null;
      return {legs:route.route.map(leg => ({protocol:leg.protocol, pools:leg.poolIdentifiers, percent:leg.percent})),
        quote:route.quote.quotient.toString(), gasAdjustedQuote:route.quoteGasAdjusted.quotient.toString(),
        estimatedGas:route.estimatedGasUsed.toString(), quotedGasPrice:route.gasPriceWei.toString(),
        tradeModelMinimum:route.trade.minimumAmountOut(slip).quotient.toString(), params:route.methodParameters};
    }};
}

export function walletQuoteValue(amount, currency, {quote, reference}) {
  if (same(currency, quote)) return amount;
  const q192 = 1n << 192n;
  const squared = BigInt(reference.sqrtPriceX96) ** 2n;
  return same(currency, reference.token0) ? amount * squared / q192 : amount * q192 / squared;
}

export function convertGasToQuote(wei, {quotePerEthNumerator, quotePerEthDenominator}) {
  return wei * BigInt(quotePerEthNumerator) / BigInt(quotePerEthDenominator);
}

function costs(rows, valuation) {
  const gas = rows.reduce((total, {receipt}) => total + BigInt(receipt.gasUsed), 0n);
  const actualWei = rows.reduce((total, {receipt}) => total + BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice), 0n);
  const comparableWei = gas * valuation.gasPrice;
  return {gas, actualWei, actualQuote:convertGasToQuote(actualWei, valuation), comparableWei,
    comparableQuote:convertGasToQuote(comparableWei, valuation)};
}

function revertDetails(error, market) {
  const data = error.data ?? error.info?.error?.data?.data ?? error.info?.error?.data;
  let refusal = null;
  try {
    const wrapped = new Interface(['error WrappedError(address target,bytes4 selector,bytes reason,bytes details)']);
    const payload = wrapped.parseError(data)?.args.reason ?? data;
    refusal = market.hook.interface.parseError(payload)?.name ?? market.vault.interface.parseError(payload)?.name;
  } catch { /* The Universal Router and other venues can return their own errors. */ }
  return {reason:refusal ?? describeError(error), data:typeof data === 'string' ? data : null};
}

async function preSignChoices({provider, checkpoint, wallet, order, market, launch, valuation, params}) {
  const {chooseProtocolRoute} = await import('../../../commissioning-runtime/protocol-route-choice.mjs');
  assert.equal((await provider.getBlock('latest')).hash, checkpoint.hash);
  const {currencyIn, currencyOut, amountIn, holderFloor, quote, reference} = order;
  const chainId = 31337;
  const context = {chainId, blockHash:checkpoint.hash};
  const at = {blockTag:checkpoint.number};
  async function candidate(route, quoter, abi, args) {
    const transaction = {to:params[route].to, data:params[route].calldata, value:params[route].value};
    const entry = {...context, id:route, outputToken:currencyOut, transaction, quoter};
    let estimatedGas;
    try {
      estimatedGas = await provider.estimateGas({...transaction, from:wallet});
    } catch (error) {
      return {...entry, status:error.code === 'CALL_EXCEPTION' ? 'refused' : 'unknown', reason:revertDetails(error, market).reason};
    }
    try {
      const result = await new Contract(quoter, abi, provider).quoteExactInputSingle.staticCall(args, at);
      return {...entry, status:'quoted', amountOut:result[0].toString(), estimatedGas:estimatedGas.toString()};
    } catch (error) {
      return {...entry, status:'unknown', reason:revertDetails(error, market).reason};
    }
  }
  const candidates = await Promise.all([
    candidate('v3', v3Quoter, v3QuoterABI, [currencyIn, currencyOut, amountIn, launch.fee, 0]),
    candidate('v4', v4Quoter, v4QuoterABI, [market.key, same(currencyIn, market.key[0]), amountIn, '0x']),
  ]);
  assert.equal((await provider.getBlock('latest')).hash, checkpoint.hash);
  const q192 = 1n << 192n;
  const squared = reference.sqrtPriceX96 ** 2n;
  const [outNumerator, outDenominator] = same(currencyOut, quote) ? [1n, 1n]
    : (same(quote, reference.token0) ? [squared, q192] : [q192, squared]);
  const gasMark = {...context, outputToken:currencyOut, gasPriceWei:valuation.gasPrice.toString(),
    outputRawNumerator:(valuation.quotePerEthNumerator * outNumerator).toString(),
    weiDenominator:(valuation.quotePerEthDenominator * outDenominator).toString()};
  const terms = {chainId, router:addresses.router, wallet, asset:currencyIn, quote:currencyOut,
    amount:amountIn.toString(), minimumOut:holderFloor.toString()};
  return {candidates, gasMark, choice:chooseProtocolRoute({terms,
    checkpoint:{chainId, hash:checkpoint.hash, timestamp:checkpoint.timestamp}, gasMark, candidates})};
}

async function settle({provider, holder, wallet, order, market, launch, valuation, approvalCosts, params, route, minOut}) {
  assert.ok(same(params.to, addresses.router));
  assert.equal(BigInt(params.value), 0n);
  const transaction = {to:params.to, data:params.calldata, value:0n};
  const {currencyIn, currencyOut, amountIn} = order;
  const balances = () => Promise.all([token(currencyIn, provider).balanceOf(wallet),
    token(currencyOut, provider).balanceOf(wallet), provider.getBalance(wallet)]);
  const checked = () => market.hook.policies(market.poolId);
  const [before, capBefore] = await Promise.all([balances(), checked()]);
  let refusal = null;
  try {
    await provider.call({...transaction, from:wallet, gasLimit:3_000_000n});
  } catch (error) {
    if (error.code !== 'CALL_EXCEPTION') throw error;
    refusal = revertDetails(error, market);
  }
  const row = await capture(provider, holder.sendTransaction({...transaction, gasLimit:3_000_000n, gasPrice:valuation.gasPrice}),
    `Holder submits ${order.direction} to ${route}`, 'price-routing', refusal ? 0 : 1);
  const [after, capAfter] = await Promise.all([balances(), checked()]);
  const debit = before[0] - after[0];
  const credit = after[1] - before[1];
  assert.equal(debit, refusal ? 0n : amountIn);
  assert.equal(transferDelta(row.receipt, currencyIn, wallet), -debit);
  assert.equal(transferDelta(row.receipt, currencyOut, wallet), credit);
  assert.ok(refusal ? credit === 0n : credit >= minOut && credit > 0n);
  const swaps = row.receipt.logs.filter(log => (same(log.address, addresses.manager) && log.topics[0] === v4Swap)
    || (same(log.address, launch.pool) && log.topics[0] === v3Swap));
  const pools = swaps.map(log => log.topics[0] === v4Swap ? log.topics[1] : log.address);
  if (refusal) {
    assert.equal(swaps.length, 0);
    assert.equal(capAfter.netOutflow, capBefore.netOutflow);
  } else {
    assert.ok(pools.length > 0);
    if (route === 'v3') assert.deepEqual(pools, [launch.pool]);
    if (route === 'v4') assert.deepEqual(pools, [market.poolId]);
  }
  const fee = costs([row], valuation);
  assert.equal(before[2] - after[2], fee.actualWei);
  const gross = walletQuoteValue(credit, currencyOut, order);
  return {outcome:refusal ? 'reverted' : 'settled', refusal, row, pools, swaps, debit, credit, minimumOut:minOut,
    walletBalances:{before, after}, issuerOutflowBefore:capBefore.netOutflow, issuerOutflowAfter:capAfter.netOutflow,
    gas:fee, grossProceedsInQuote:gross, netProceedsInQuote:gross - fee.comparableQuote,
    netProceedsWithApprovalsInQuote:gross - fee.comparableQuote - approvalCosts.comparableQuote,
    allInQuoteSpentForBuy:order.direction === 'buy' && !refusal ? debit + fee.comparableQuote : null};
}

export async function compareOrder({provider, holder, opening, order, sdk, market, launch, valuation}) {
  return restore(provider, opening, async () => {
    const wallet = await holder.getAddress();
    const deadline = opening.timestamp + 1200;
    const approvalReceipts = [];
    const record = async (...args) => approvalReceipts.push(await capture(provider, args[2], args[0], args[1]));
    await allowances(record, holder, order.currencyIn, order.amountIn, deadline, 'price-routing-approval',
      {gasPrice:valuation.gasPrice});
    const approvalCosts = costs(approvalReceipts, valuation);
    const checkpoint = await provider.getBlock('latest');
    const common = {provider, holder, wallet, order, market, launch, valuation, approvalCosts};
    const trials = {};
    const paramsByRoute = {};
    for (const route of ['v3', 'v4']) {
      const {command, input} = swapParameters({...order, owner:wallet, minOut:order.holderFloor, routeFee:launch.fee,
        key:route === 'v4' ? market.key : null});
      paramsByRoute[route] = {to:addresses.router, value:'0x0', calldata:routerABI.encodeFunctionData('execute', [command, [input], deadline])};
    }
    const preSign = await preSignChoices({...common, checkpoint, params:paramsByRoute});
    for (const route of ['v3', 'v4']) {
      trials[route] = await restore(provider, checkpoint,
        () => settle({...common, params:paramsByRoute[route], route, minOut:order.holderFloor}));
    }
    let selected = null;
    try {
      selected = await sdk.route({...order, wallet, deadline});
      trials.selected = selected ? {outcome:'quoted', ...selected} : {outcome:'no-quote'};
    } catch (error) {
      const hostname = provider._getConnection().url;
      trials.selected = {outcome:'quote-error', error:String(error.shortMessage ?? error.reason ?? error.message)
        .replaceAll(hostname, '[loopback]').slice(0, 700)};
    }
    if (selected) {
      const {reviewRoutedOrder} = await import('../../../commissioning-runtime/routed-order.mjs');
      const {params} = selected;
      let review;
      try {
        review = reviewRoutedOrder({to:params.to, data:params.calldata, value:params.value}, {router:addresses.router,
          wallet, asset:order.currencyIn, quote:order.currencyOut, amount:order.amountIn.toString(),
          minimumOut:order.holderFloor.toString(), timestamp:checkpoint.timestamp});
      } catch (error) {
        trials.selected = {...trials.selected, outcome:'review-declined', error:error.message};
      }
      if (review) {
        const settlement = await restore(provider, checkpoint,
          () => settle({...common, route:'selected', params, minOut:BigInt(review.minimumOut)}));
        if (settlement.outcome === 'settled') {
          const pools = selected.legs.flatMap(leg => leg.pools).map(pool => pool.toLowerCase()).sort();
          assert.deepEqual(settlement.pools.map(pool => pool.toLowerCase()).sort(), pools);
        }
        trials.selected = {...selected, ...settlement, review};
      }
    }
    const chosen = preSign.choice.selected;
    const actual = chosen ? trials[chosen.id] : null;
    const matched = actual?.outcome === 'settled' && trials.selected.outcome === 'settled';
    const netDifferenceVsSdk = matched ? actual.netProceedsInQuote - trials.selected.netProceedsInQuote : null;
    return {order, wallet, checkpoint:{number:checkpoint.number, hash:checkpoint.hash, timestamp:checkpoint.timestamp},
      branchRestored:true, approvalReceipts, approvalCosts, trials,
      preSign:{...preSign, matchedSettlement:actual?.row.transaction.hash ?? null, netDifferenceVsSdk}};
  });
}
