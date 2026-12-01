import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {AbiCoder, Interface, id, keccak256, parseEther} from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {reviewRoutedOrder} from '../../../commissioning-runtime/routed-order.mjs';
import {chooseProtocolRoute} from '../../../commissioning-runtime/protocol-route-choice.mjs';
import {addresses, profiles} from './profiles.mjs';
import {poolKeyType, transferDelta} from './routes.mjs';
import {verifySignature} from './verify.mjs';

const same = (left, right) => left.toLowerCase() === right.toLowerCase();
const coder = AbiCoder.defaultAbiCoder();
const launchEvents = new Interface([
  'event Initialize(bytes32 indexed id,address indexed currency0,address indexed currency1,uint24 fee,int24 tickSpacing,address hooks,uint160 sqrtPriceX96,int24 tick)',
  'event V3LaunchPrice(address indexed pool,uint160 anchorSqrtPriceX96,uint160 sqrtPriceX96,uint16 maxDriftBps,uint64 deadline)',
]);
const v3Swap = id('Swap(address,address,int256,int256,uint160,uint128,int24)');
const v4Swap = id('Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)');
const swapEvents = new Interface([
  'event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)',
  'event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)',
  'event FlowAccounted(bytes32 indexed poolId,int256 quoteDelta,uint256 protocolFee,int256 netOutflow)',
]);
const approvals = new Interface([
  'function approve(address spender,uint256 amount)',
  'function approve(address token,address spender,uint160 amount,uint48 expiration)',
]);
const errors = new Interface([
  'error WrappedError(address target,bytes4 selector,bytes reason,bytes details)',
  'error BudgetExceeded(int256 attemptedNetOutflow,uint256 budget)',
  'error V4TooLittleReceived(uint256 minAmountOutReceived,uint256 amountReceived)',
]);
const expectedArms = {
  originalSize: ['stock-fixed-100', 'stock-refreshed-100', 'banded-refreshed-100', 'banded-refreshed-085', 'banded-refreshed-030'],
  observedSize: ['stock-refreshed-100', 'banded-refreshed-085'],
};
const q192 = 2n ** 192n;

function exchange(amount, from, to, reference) {
  if (same(from, to)) return amount;
  const currencies = [reference.token0, reference.token1].map(token => token.toLowerCase()).sort();
  assert.deepEqual(currencies, [from, to].map(token => token.toLowerCase()).sort());
  const squared = BigInt(reference.sqrtPriceX96) ** 2n;
  return same(from, reference.token0) ? amount * squared / q192 : amount * q192 / squared;
}

function gasInQuote(wei, valuation) {
  return wei * BigInt(valuation.quotePerEthNumerator) / BigInt(valuation.quotePerEthDenominator);
}

function verifyTotals(summary, rows) {
  const safe = rows.filter(row => row.authorization);
  assert.equal(summary.transactions, rows.length);
  assert.equal(summary.safeTransactions, safe.length);
  assert.equal(summary.ownerSignatures, safe.reduce((count, row) => count + row.authorization.requiredOwnerSignatures, 0));
  assert.equal(BigInt(summary.gas), rows.reduce((gas, row) => gas + BigInt(row.receipt.gasUsed), 0n));
  assert.equal(BigInt(summary.feeWei), rows.reduce((fee, row) => fee + BigInt(row.receipt.gasUsed) * BigInt(row.receipt.effectiveGasPrice), 0n));
}

function decodedRefusal(trial, arm) {
  const data = trial.refusal.data;
  if (!data || data === '0x') return null;
  const wrapped = errors.parseError(data);
  if (!wrapped) return null;
  if (wrapped.name !== 'WrappedError') return wrapped;
  const nested = errors.parseError(wrapped.args.reason);
  if (nested?.name === 'BudgetExceeded') assert.ok(same(wrapped.args.target, arm.poolKey[4]));
  return nested;
}

function checkRow(row) {
  assert.equal(row.transaction.chainId, 31337);
  assert.equal(row.transaction.hash, row.receipt.transactionHash);
  assert.ok(same(row.transaction.from, row.receipt.from));
  if (row.transaction.to) assert.ok(same(row.transaction.to, row.receipt.to));
  else assert.equal(row.receipt.to, null);
}

function verifyFee(valuation, summary, rows) {
  const total = rows.reduce((gas, {receipt}) => gas + BigInt(receipt.gasUsed), 0n);
  const wei = total * BigInt(valuation.gasPrice);
  const quote = gasInQuote(wei, valuation);
  for (const {receipt} of rows) assert.equal(BigInt(receipt.effectiveGasPrice), BigInt(valuation.gasPrice));
  assert.equal(total, BigInt(summary.gas));
  assert.equal(wei, BigInt(summary.actualWei));
  assert.equal(wei, BigInt(summary.comparableWei));
  assert.equal(quote, BigInt(summary.actualQuote));
  assert.equal(quote, BigInt(summary.comparableQuote));
}

function verifySettlement(trial, route, pair, arm, order, wallet, checkpoint, approvalCosts, valuation) {
  const terms = {chainId:31337, router:addresses.router, wallet, asset:order.currencyIn, quote:order.currencyOut,
    amount:order.amountIn, minimumOut:order.holderFloor, timestamp:checkpoint.timestamp};
  if (trial.outcome !== 'settled' && trial.outcome !== 'reverted') {
    assert.equal(route, 'selected');
    assert.ok(['no-quote','quote-error','review-declined'].includes(trial.outcome));
    assert.equal(trial.row, undefined);
    if (trial.outcome === 'review-declined') {
      assert.ok(trial.quote && trial.legs.length && trial.error);
      const {to, calldata:data, value} = trial.params;
      assert.throws(() => reviewRoutedOrder({to,data,value}, terms), error => error.message === trial.error);
    }
    return;
  }
  const {row, debit, credit} = trial;
  checkRow(row);
  assert.ok(same(row.transaction.from, wallet));
  assert.ok(same(row.transaction.to, addresses.router));
  const reviewed = reviewRoutedOrder(row.transaction, terms);
  assert.equal(reviewed.minimumOut, trial.minimumOut);
  if (route === 'selected') {
    assert.deepEqual(reviewed, trial.review);
    assert.ok(same(row.transaction.to, trial.params.to));
    assert.equal(row.transaction.data, trial.params.calldata);
    assert.equal(BigInt(row.transaction.value), BigInt(trial.params.value));
  } else assert.equal(reviewed.minimumOut, order.holderFloor);
  assert.equal(transferDelta(row.receipt, order.currencyIn, wallet), -BigInt(debit));
  assert.equal(transferDelta(row.receipt, order.currencyOut, wallet), BigInt(credit));
  const before = trial.walletBalances.before.map(BigInt);
  const after = trial.walletBalances.after.map(BigInt);
  assert.equal(before[0] - after[0], BigInt(debit));
  assert.equal(after[1] - before[1], BigInt(credit));
  assert.equal(before[2] - after[2], BigInt(trial.gas.actualWei));
  assert.equal(before[0], BigInt(pair.holderBalances[order.currencyIn]));
  assert.equal(before[1], BigInt(pair.holderBalances[order.currencyOut]));
  const swaps = row.receipt.logs.filter(log => log.topics[0] === v3Swap || log.topics[0] === v4Swap);
  assert.deepEqual(swaps, trial.swaps);
  const settled = trial.outcome === 'settled';
  assert.equal(row.receipt.status, settled ? '0x1' : '0x0');
  assert.equal(debit, settled ? order.amountIn : '0');
  if (settled) {
    assert.ok(BigInt(credit) >= BigInt(reviewed.minimumOut));
    assert.equal(swaps.length, 1);
    const swap = swaps[0];
    const v4 = swap.topics[0] === v4Swap;
    const actual = v4 ? arm.poolId : pair.incumbent;
    const decoded = swapEvents.parseLog(swap).args;
    assert.ok(same(decoded.sender, addresses.router));
    assert.ok(same(swap.address, v4 ? addresses.manager : pair.incumbent));
    if (v4) {
      assert.equal(decoded.id, arm.poolId);
      assert.equal(decoded.fee, BigInt(arm.arm.fee));
    } else {
      assert.ok(same(decoded.recipient, wallet));
    }
    const zeroForOne = same(order.currencyIn, order.reference.token0);
    const [amountIn, amountOut] = zeroForOne ? [decoded.amount0, decoded.amount1] : [decoded.amount1, decoded.amount0];
    assert.equal(amountIn, BigInt(debit) * (v4 ? -1n : 1n));
    assert.equal(amountOut, BigInt(credit) * (v4 ? 1n : -1n));
    assert.deepEqual(trial.pools.map(pool => pool.toLowerCase()), [actual.toLowerCase()]);
    if (route === 'selected') {
      assert.equal(trial.legs.length, 1);
      assert.equal(trial.legs[0].protocol, v4 ? 'V4' : 'V3');
      assert.deepEqual(trial.legs[0].pools.map(pool => pool.toLowerCase()), [actual.toLowerCase()]);
    } else assert.equal(route, v4 ? 'v4' : 'v3');

    const flowTopic = swapEvents.getEvent('FlowAccounted').topicHash;
    const flows = row.receipt.logs.filter(log => same(log.address, arm.poolKey[4]) && log.topics[0] === flowTopic);
    assert.equal(flows.length, v4 ? 1 : 0);
    const start = BigInt(trial.issuerOutflowBefore);
    const end = BigInt(trial.issuerOutflowAfter);
    if (v4) {
      const flow = swapEvents.parseLog(flows[0]).args;
      assert.equal(flow.poolId, arm.poolId);
      assert.equal(flow.protocolFee, 0n);
      assert.equal(flow.quoteDelta, order.direction === 'sell' ? BigInt(credit) : -BigInt(debit));
      assert.equal(flow.netOutflow, end);
      assert.equal(end, start + flow.quoteDelta);
      assert.ok(end <= BigInt(arm.launch.config.budget));
    } else assert.equal(start, end);
  } else {
    assert.match(trial.refusal.reason, /./);
    assert.equal(credit, '0');
    assert.equal(swaps.length, 0);
    assert.equal(trial.issuerOutflowBefore, trial.issuerOutflowAfter);
    const failure = decodedRefusal(trial, arm);
    if (trial.refusal.reason === 'BudgetExceeded') assert.equal(failure?.name, 'BudgetExceeded');
    if (failure?.name === 'BudgetExceeded') {
      assert.equal(failure.args.budget, BigInt(arm.launch.config.budget));
      assert.ok(failure.args.attemptedNetOutflow > failure.args.budget);
    } else if (failure?.name === 'V4TooLittleReceived') {
      assert.equal(failure.args.minAmountOutReceived, BigInt(reviewed.minimumOut));
      assert.ok(failure.args.amountReceived < failure.args.minAmountOutReceived);
    }
  }
  verifyFee(valuation, trial.gas, [row]);
  const gross = exchange(BigInt(credit), order.currencyOut, order.quote, order.reference);
  const net = gross - BigInt(trial.gas.comparableQuote);
  assert.equal(BigInt(trial.grossProceedsInQuote), gross);
  assert.equal(BigInt(trial.netProceedsInQuote), net);
  assert.equal(BigInt(trial.netProceedsWithApprovalsInQuote), net - BigInt(approvalCosts.comparableQuote));
  const allInBuyCost = settled && order.direction === 'buy' ? BigInt(debit) + BigInt(trial.gas.comparableQuote) : null;
  assert.equal(trial.allInQuoteSpentForBuy, allInBuyCost?.toString() ?? null);
}

function verifyOrder(data, pair, arm, {order, wallet, checkpoint, branchRestored, approvalReceipts, approvalCosts, preSign, trials}) {
  assert.deepEqual(order.reference, pair.liveReference);
  assert.equal(branchRestored, true);
  assert.equal(approvalReceipts.length, 2);
  approvalReceipts.forEach(checkRow);
  assert.equal(approvalReceipts.at(-1).receipt.blockHash, checkpoint.hash);
  assert.equal(BigInt(approvalReceipts[0].receipt.blockNumber), BigInt(arm.opening.number) + 1n);
  assert.equal(checkpoint.number, arm.opening.number + 2);
  for (const row of approvalReceipts) {
    assert.equal(row.receipt.status, '0x1');
    assert.ok(same(row.transaction.from, wallet));
    assert.equal(BigInt(row.transaction.value), 0n);
  }
  const [tokenApproval, permitApproval] = approvalReceipts.map(row => row.transaction);
  assert.ok(same(tokenApproval.to, order.currencyIn));
  assert.ok(same(permitApproval.to, addresses.permit2));
  const [permit2, tokenAmount] = approvals.parseTransaction({data:tokenApproval.data}).args;
  assert.ok(same(permit2, addresses.permit2));
  assert.equal(tokenAmount, BigInt(order.amountIn));
  const [token, spender, permitAmount, deadline] = approvals.parseTransaction({data:permitApproval.data}).args;
  assert.ok(same(token, order.currencyIn) && same(spender, addresses.router));
  assert.equal(permitAmount, BigInt(order.amountIn));
  assert.equal(deadline, BigInt(arm.opening.timestamp + 1200));
  verifyFee(data.gasValuation, approvalCosts, approvalReceipts);
  const terms = {chainId:31337, router:addresses.router, wallet, asset:order.currencyIn, quote:order.currencyOut,
    amount:order.amountIn, minimumOut:order.holderFloor};
  const chooser = chooseProtocolRoute({terms, checkpoint:{chainId:31337, ...checkpoint}, gasMark:preSign.gasMark, candidates:preSign.candidates});
  assert.equal(preSign.choice.method, 'first-party-direct');
  assert.equal(preSign.choice.outcome, chooser.outcome);
  assert.deepEqual(preSign.choice.candidates, chooser.candidates);
  assert.deepEqual(preSign.choice.selected, chooser.selected);
  const priceSquared = BigInt(order.reference.sqrtPriceX96) ** 2n;
  const [numerator, denominator] = same(order.currencyOut, order.quote) ? [1n, 1n]
    : same(order.currencyOut, order.reference.token1) ? [priceSquared, q192] : [q192, priceSquared];
  assert.equal(preSign.gasMark.chainId, 31337);
  assert.equal(preSign.gasMark.blockHash, checkpoint.hash);
  assert.ok(same(preSign.gasMark.outputToken, order.currencyOut));
  assert.equal(preSign.gasMark.gasPriceWei, data.gasValuation.gasPrice);
  const markedNumerator = BigInt(data.gasValuation.quotePerEthNumerator) * numerator;
  const markedDenominator = BigInt(data.gasValuation.quotePerEthDenominator) * denominator;
  assert.equal(BigInt(preSign.gasMark.outputRawNumerator), markedNumerator);
  assert.equal(BigInt(preSign.gasMark.weiDenominator), markedDenominator);
  assert.deepEqual(preSign.candidates.map(candidate => candidate.id), ['v3', 'v4']);
  for (const candidate of preSign.candidates) {
    const settled = trials[candidate.id];
    if (candidate.status === 'quoted') {
      assert.equal(settled.outcome, 'settled');
      assert.equal(candidate.amountOut, settled.credit);
    }
    if (candidate.status === 'refused') assert.equal(settled.outcome, 'reverted');
    assert.equal(candidate.transaction.data, settled.row.transaction.data);
    const reviewed = preSign.choice.candidates.find(route => route.id === candidate.id);
    if (reviewed.status === 'eligible') {
      const exactWei = BigInt(candidate.estimatedGas) * BigInt(data.gasValuation.gasPrice);
      const ceiling = (exactWei * markedNumerator + markedDenominator - 1n) / markedDenominator;
      assert.equal(BigInt(reviewed.gasWei), exactWei);
      assert.equal(BigInt(reviewed.gasInOutput), ceiling);
      assert.equal(BigInt(reviewed.netOutput), BigInt(candidate.amountOut) - ceiling);
    }
  }
  for (const [route, trial] of Object.entries(trials)) {
    verifySettlement(trial, route, pair, arm, order, wallet, checkpoint, approvalCosts, data.gasValuation);
    if (trial.row) {
      assert.equal(BigInt(trial.row.receipt.blockNumber), BigInt(checkpoint.number) + 1n);
      assert.equal(BigInt(trial.issuerOutflowBefore), 0n);
    }
  }
  assert.deepEqual(trials.v3.walletBalances.before, trials.v4.walletBalances.before);
  if (trials.selected.walletBalances) assert.deepEqual(trials.v3.walletBalances.before, trials.selected.walletBalances.before);
  const chosen = chooser.selected ? trials[chooser.selected.id] : undefined;
  assert.equal(preSign.matchedSettlement, chosen?.row.transaction.hash ?? null);
  const netDifference = chosen?.outcome === 'settled' && trials.selected.outcome === 'settled'
    ? BigInt(chosen.netProceedsInQuote) - BigInt(trials.selected.netProceedsInQuote) : null;
  assert.equal(preSign.netDifferenceVsSdk, netDifference?.toString() ?? null);
}

function verifyLaunch(data, pair, arm) {
  const poolId = keccak256(coder.encode([poolKeyType], [arm.poolKey]));
  assert.equal(arm.poolId, poolId);
  assert.equal(arm.sdk.observationBlock, arm.opening.hash);
  assert.equal(arm.sdk.version, '4.31.10');
  assert.equal(arm.sdk.routerSdkVersion, '2.8.0');
  assert.deepEqual(arm.sdk.protocols, ['V2','V3','V4','MIXED']);
  assert.deepEqual(arm.sdk.index.v3.map(pool => pool.id), [pair.incumbent]);
  assert.deepEqual(arm.sdk.index.v4.map(pool => pool.id), [poolId]);
  const launch = arm.receipts.find(row => row.transaction.hash === arm.launchReceipt);
  const init = launch.receipt.logs.find(log => same(log.address, addresses.manager) && log.topics[0] === launchEvents.getEvent('Initialize').topicHash);
  const decoded = launchEvents.parseLog(init).args;
  assert.equal(decoded.id, poolId);
  assert.equal(decoded.sqrtPriceX96.toString(), arm.pool.sqrtPriceX96);
  assert.deepEqual([decoded.currency0, decoded.currency1].map(token => token.toLowerCase()), arm.poolKey.slice(0, 2).map(token => token.toLowerCase()));
  assert.equal(decoded.fee, 0x800000n);
  assert.equal(decoded.tickSpacing, BigInt(arm.poolKey[3]));
  assert.ok(same(decoded.hooks, arm.poolKey[4]));
  assert.equal(BigInt(decoded.hooks) & 0x3fffn, 0x2ac0n);
  assert.equal(BigInt(arm.pool.fee), BigInt(arm.arm.fee));
  assert.equal(arm.pool.liquidity, arm.launch.liquidity);
  assert.equal(arm.pool.protocolFee, '0');
  const fixed = arm.arm.opening === 'public-pin';
  const source = fixed ? pair.fixedPinReference : pair.liveReference;
  assert.deepEqual(arm.launch.priceReference, source);
  assert.equal(arm.pool.sqrtPriceX96, source.sqrtPriceX96);
  assert.equal(launch.authorization.method, arm.arm.opening === 'guarded' ? 'launchAtV3Reference' : 'launch');
  if (arm.arm.opening === 'guarded') {
    const event = launch.receipt.logs.find(log => same(log.address, arm.vault) && log.topics[0] === launchEvents.getEvent('V3LaunchPrice').topicHash);
    const price = launchEvents.parseLog(event).args;
    assert.ok(same(price.pool, pair.incumbent));
    assert.equal(price.sqrtPriceX96.toString(), arm.pool.sqrtPriceX96);
    assert.equal(price.anchorSqrtPriceX96.toString(), arm.launch.price);
    assert.equal(price.maxDriftBps, 50n);
    assert.equal(price.deadline, BigInt(arm.launch.start + 120));
  }
  for (const row of arm.receipts) {
    checkRow(row);
    assert.equal(row.receipt.status, '0x1');
    if (row.authorization) verifySignature(row, data.syntheticSafe);
  }
  verifyTotals(arm.onboarding, arm.receipts.filter(row => ['market-dependencies','onboarding'].includes(row.group)));
  verifyTotals(arm.infrastructure, arm.receipts.filter(row => row.group === 'infrastructure'));
  for (const order of arm.orders) verifyOrder(data, pair, arm, order);
  return arm.orders.reduce((counts, {trials, preSign}) => {
    for (const [key, trial] of Object.entries(trials)) {
      const bucket = [key, trial.outcome, key === 'selected' ? trial.legs?.map(leg => leg.protocol).join('+') : null]
        .filter(Boolean).join(' ');
      counts[bucket] = (counts[bucket] ?? 0) + 1;
      const failure = trial.outcome === 'reverted' ? decodedRefusal(trial, arm) : null;
      if (failure) {
        const cause = `${key} reverted ${failure.name}`;
        counts[cause] = (counts[cause] ?? 0) + 1;
      }
    }
    const choice = `chooser ${preSign.choice.selected?.id ?? preSign.choice.outcome}`;
    counts[choice] = (counts[choice] ?? 0) + 1;
    if (preSign.netDifferenceVsSdk !== null) {
      const result = BigInt(preSign.netDifferenceVsSdk);
      const compared = result === 0n ? 'chooser tied SDK' : result > 0n ? 'chooser beat SDK' : 'SDK beat chooser';
      counts[compared] = (counts[compared] ?? 0) + 1;
    }
    return counts;
  }, {});
}

function verifyOrderSize(profile, market, pair, data, arm, cohort, complete, expandedCapital) {
  const context = data.sourceContext.launchContexts.find(row => row.label === market.label);
  const history = context.publicObservedRoute;
  assert.equal(history.hash, market.publicSwap);
  assert.equal(history.swap.swapLog.transactionHash, market.publicSwap);
  assert.ok(same(history.swap.swapLog.address, pair.incumbent));
  assert.equal(Number(history.swap.swapLog.blockNumber), pair.historicalOrder.block);
  assert.equal(pair.historicalOrder.transaction, history.hash);
  assert.ok(same(pair.historicalOrder.pool, pair.incumbent));
  const historical = swapEvents.parseLog(history.swap.swapLog).args;
  const assetFirst = same(market.asset, context.reference.token0);
  const assetIn = assetFirst ? historical.amount0 : historical.amount1;
  const quoteOut = assetFirst ? -historical.amount1 : -historical.amount0;
  assert.ok(assetIn > 0n && quoteOut > 0n);
  assert.equal(BigInt(pair.historicalOrder.assetIn), assetIn);
  assert.equal(BigInt(pair.historicalOrder.quoteOut), quoteOut);

  const quoteCapital = parseEther(expandedCapital ? '250' : profile.launchQuote);
  const valuation = expandedCapital ? data.depthFunding.referenceAfterPurchase : pair.fixedPinReference;
  const assetCapital = exchange(quoteCapital, profile.quote, market.asset, valuation);
  const cap = quoteCapital / 2n;
  assert.equal(BigInt(arm.launch.config.budget), cap);
  assert.equal(BigInt(arm.launch.assetCapital), assetCapital);
  assert.equal(BigInt(arm.launch.quoteCapital), quoteCapital);
  assert.equal(BigInt(arm.launch.retainer), parseEther(profile.retainer));
  assert.equal(arm.fixedRetainer.amount, arm.launch.retainer);
  assert.deepEqual([BigInt(arm.launch.amount0), BigInt(arm.launch.amount1)],
    assetFirst ? [assetCapital, quoteCapital] : [quoteCapital, assetCapital]);

  const normal = cohort === 'originalSize';
  const requiredOrder = normal ? ['ordinary sell','ordinary buy','near-cap sell','near-cap buy']
    : ['observed-size sell','observed-size buy'];
  const proposedOrder = arm.orders.map(({order}) => `${order.size} ${order.direction}`);
  if (complete) assert.deepEqual(proposedOrder, requiredOrder);
  else assert.ok(proposedOrder.length && proposedOrder.every(key => requiredOrder.includes(key)));

  const nearQuote = cap * 95n / 100n;
  for (const {order} of arm.orders) {
    const sale = order.direction === 'sell';
    assert.ok(same(order.quote, profile.quote));
    assert.ok(same(order.currencyIn, sale ? market.asset : profile.quote));
    assert.ok(same(order.currencyOut, sale ? profile.quote : market.asset));
    const [size, pct] = {
      ordinary: [sale ? assetCapital / 100n : quoteCapital / 100n, 9500n],
      'near-cap': [sale ? exchange(nearQuote, profile.quote, market.asset, pair.liveReference) : nearQuote, 8700n],
      'observed-size': [sale ? assetIn : quoteOut, 7500n],
    }[order.size];
    const referenceOutput = exchange(size, order.currencyIn, order.currencyOut, pair.liveReference);
    const inputInQuote = exchange(size, order.currencyIn, profile.quote, pair.liveReference);
    assert.equal(BigInt(order.amountIn), size);
    assert.equal(BigInt(order.holderFloorBpsOfSpot), pct);
    assert.equal(BigInt(order.referenceOutput), referenceOutput);
    assert.equal(BigInt(order.benchmarkInputInQuote), inputInQuote);
    assert.equal(BigInt(order.holderFloor), referenceOutput * pct / 10000n);
    assert.equal(BigInt(order.allowanceMarkBps), inputInQuote * 10000n / cap);
    assert.ok(BigInt(pair.holderBalances[order.currencyIn]) >= size);
  }
}

function verifyContext(data) {
  const profile = profiles[data.name];
  const valuation = data.gasValuation;
  assert.equal(data.publicPin.number, profile.block);
  assert.equal(data.publicPin.hash, profile.hash);
  assert.equal(data.network.publicChainId, 1);
  assert.equal(data.network.signingChainId, 31337);
  assert.equal(data.syntheticSafe.threshold, profile.threshold);
  assert.ok(!same(data.syntheticSafe.address, profile.treasury));
  assert.equal(valuation.block, profile.block);
  assert.equal(valuation.blockHash, profile.hash);
  assert.equal(BigInt(valuation.gasPrice), BigInt(valuation.baseFee) + BigInt(valuation.medianPriorityFee));
  assert.ok(same(valuation.quote, profile.quote));
  if (same(profile.quote, addresses.weth)) {
    assert.equal(valuation.quotePool, null);
    assert.equal(valuation.quotePerEthNumerator, '1');
    assert.equal(valuation.quotePerEthDenominator, '1');
  } else {
    const {quotePool} = valuation;
    assert.ok(same(quotePool.address, profile.quoteAcquisitionPool));
    assert.equal(quotePool.lpFee, profile.quoteAcquisitionFee);
    assert.deepEqual([quotePool.token0, quotePool.token1].map(address => address.toLowerCase()).sort(),
      [addresses.weth, profile.quote].sort());
    const [numerator, denominator] = same(quotePool.token0, addresses.weth)
      ? [BigInt(quotePool.sqrtPriceX96) ** 2n, q192] : [q192, BigInt(quotePool.sqrtPriceX96) ** 2n];
    assert.equal(BigInt(valuation.quotePerEthNumerator), numerator);
    assert.equal(BigInt(valuation.quotePerEthDenominator), denominator);
  }
  data.fixtureReceipts.forEach(checkRow);
  return profile;
}

export function verifyLaunchPrice(data, {complete = true} = {}) {
  const profile = verifyContext(data);
  if (complete) assert.deepEqual(Object.keys(data.cohorts), Object.keys(expectedArms));
  const uniqueMarkets = profile.launches.filter((market, index) => profile.launches.findIndex(row => row.pool === market.pool) === index);
  return Object.fromEntries(Object.entries(data.cohorts).map(([name, cohort]) => {
    assert.ok(Object.hasOwn(expectedArms, name));
    if (complete) assert.deepEqual(cohort.launches.map(pair => pair.label), uniqueMarkets.map(market => market.label));
    return [name, cohort.launches.map(pair => {
      const market = uniqueMarkets.find(row => row.label === pair.label);
      assert.ok(market && same(pair.incumbent, market.pool));
      assert.equal(pair.liveReference.blockHash, cohort.checkpoint.hash);
      assert.equal(pair.liveReference.block, cohort.checkpoint.number);
      assert.equal(pair.fixedPinReference.blockHash, profile.hash);
      const arms = Object.entries(pair.arms);
      assert.ok(arms.length > 0);
      if (complete) assert.deepEqual(arms.map(([id]) => id), expectedArms[name]);
      const first = arms[0][1];
      for (const [armId, arm] of arms) {
        assert.ok(expectedArms[name].includes(armId));
        assert.equal(armId, arm.arm.id);
        const fee = armId.endsWith('030') ? 3000 : armId.endsWith('085') ? 8500 : 10000;
        assert.equal(arm.arm.fee, fee);
        assert.deepEqual(arm.orders.map(order => order.order), first.orders.map(order => order.order));
        verifyOrderSize(profile, market, pair, data, arm, name, complete);
      }
      const stock = pair.arms['stock-refreshed-100'];
      const banded = pair.arms['banded-refreshed-100'];
      if (stock && banded) {
        assert.deepEqual(stock.pool, banded.pool);
        const outputs = arm => arm.orders.map(({trials:{v4}}) => [v4.outcome, v4.debit, v4.credit]);
        assert.deepEqual(outputs(stock), outputs(banded));
      }
      return {pair:pair.label, arms:Object.fromEntries(arms.map(([id, arm]) => [id, verifyLaunch(data, pair, arm)]))};
    })];
  }));
}

export function verifyDepthSensitivity(data) {
  const profile = verifyContext(data);
  assert.equal(data.name, 'vitadao');
  const market = profile.launches[0];
  assert.deepEqual(Object.keys(data.cohorts), ['baselineDepth', 'expandedDepth']);
  const {baselineDepth:baseline, expandedDepth:expanded} = data.cohorts;
  assert.deepEqual(baseline.checkpoint, expanded.checkpoint);
  const {depthFunding} = data;
  const buy = depthFunding.acquisition;
  const receipt = data.fixtureReceipts.find(row => row.transaction.hash === buy.hash);
  assert.ok(receipt && same(receipt.transaction.to, addresses.router));
  assert.equal(receipt.receipt.status, '0x1');
  assert.equal(receipt.receipt.blockHash, depthFunding.referenceAfterPurchase.blockHash);
  assert.equal(BigInt(buy.debit), parseEther('310'));
  assert.equal(transferDelta(receipt.receipt, profile.quote, receipt.transaction.from), -BigInt(buy.debit));
  assert.equal(transferDelta(receipt.receipt, market.asset, receipt.transaction.from), BigInt(buy.credit));
  const swap = receipt.receipt.logs.find(log => same(log.address, market.pool) && log.topics[0] === v3Swap);
  const observation = swapEvents.parseLog(swap).args;
  assert.equal(observation.sqrtPriceX96.toString(), depthFunding.referenceAfterPurchase.sqrtPriceX96);
  assert.ok(same(buy.routePool, market.pool));
  for (const [currency, amount] of [[market.asset, depthFunding.additionalAsset], [profile.quote, depthFunding.additionalQuote]]) {
    const transfers = data.fixtureReceipts.filter(row => row.group === 'depth-sensitivity-fixture');
    const total = transfers.reduce((sum, row) => sum + transferDelta(row.receipt, currency, data.syntheticSafe.address), 0n);
    assert.equal(total, BigInt(amount));
  }
  const cohorts = [baseline, expanded].map((cohort, index) => {
    assert.equal(cohort.launches.length, 1);
    const pair = cohort.launches[0];
    assert.equal(pair.label, market.label);
    assert.ok(same(pair.incumbent, market.pool));
    assert.equal(pair.liveReference.blockHash, cohort.checkpoint.hash);
    assert.equal(pair.liveReference.sqrtPriceX96, depthFunding.referenceAfterPurchase.sqrtPriceX96);
    assert.deepEqual(Object.keys(pair.arms), ['banded-refreshed-085']);
    const arm = pair.arms['banded-refreshed-085'];
    assert.equal(arm.arm.fee, 8500);
    assert.equal(arm.orders.length, 1);
    assert.equal(arm.orders[0].order.direction, 'sell');
    verifyOrderSize(profile, market, pair, data, arm, 'observedSize', false, index === 1);
    return {pair, arm, counts:verifyLaunch(data, pair, arm)};
  });
  const [shallow, deep] = cohorts;
  assert.deepEqual(shallow.pair.liveReference, deep.pair.liveReference);
  assert.deepEqual(shallow.pair.holderBalances, deep.pair.holderBalances);
  assert.equal(shallow.arm.pool.sqrtPriceX96, deep.arm.pool.sqrtPriceX96);
  assert.ok(BigInt(deep.arm.pool.liquidity) > BigInt(shallow.arm.pool.liquidity));
  for (const token of ['asset','quote']) {
    const key = `${token}Capital`;
    assert.equal(deep.arm.launch[key], depthFunding.capital[key]);
    const additional = BigInt(deep.arm.launch[key]) - BigInt(shallow.arm.launch[key]);
    assert.equal(additional, BigInt(token === 'asset' ? depthFunding.additionalAsset : depthFunding.additionalQuote));
  }
  const matchedOrder = ({arm}) => {
    const {allowanceMarkBps, ...terms} = arm.orders[0].order;
    return terms;
  };
  assert.deepEqual(matchedOrder(shallow), matchedOrder(deep));
  const baselineIncumbent = shallow.arm.orders[0].trials.v3;
  const expandedIncumbent = deep.arm.orders[0].trials.v3;
  assert.equal(baselineIncumbent.outcome, expandedIncumbent.outcome);
  assert.equal(baselineIncumbent.credit, expandedIncumbent.credit);
  assert.deepEqual(baselineIncumbent.gas, expandedIncumbent.gas);
  return {baselineDepth:shallow.counts, expandedDepth:deep.counts};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const paths = process.argv.slice(2).filter(arg => arg !== '--allow-partial');
  const complete = !process.argv.includes('--allow-partial');
  assert.ok(paths.length, 'Provide retained launch-price JSON evidence paths');
  for (const path of paths) {
    const data = JSON.parse(readFileSync(path));
    const results = data.depthFunding ? verifyDepthSensitivity(data) : verifyLaunchPrice(data,{complete});
    console.log(JSON.stringify({profile:data.name, complete, ...results}));
  }
}
