import assert from 'node:assert/strict';
import {mkdirSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {dirname, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {keccak256, parseEther, toQuantity} from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {json} from '../../../commissioning-runtime/artifacts.mjs';
import {artifactNames, commission, platform, prepare, refreshReference, upgradeArtifact} from './commission.mjs';
import {acquireFixtureFunds, createSafe, readContext} from './context.mjs';
import {withFork} from './fork.mjs';
import {addresses, profiles} from './profiles.mjs';
import {compareOrder, restore, sdkAtOpening, walletQuoteValue} from './price-route.mjs';
import {makeRecorder, totals} from './run.mjs';
import {allowances, referenceState, swap, token} from './routes.mjs';

const q192 = 1n << 192n;
const baselineArms = [
  {id:'stock-fixed-100', design:'stock', opening:'public-pin', fee:10000},
  {id:'stock-refreshed-100', design:'stock', opening:'refreshed', fee:10000},
  {id:'banded-refreshed-100', design:'improved', opening:'guarded', fee:10000},
  {id:'banded-refreshed-085', design:'improved', opening:'guarded', fee:8500},
  {id:'banded-refreshed-030', design:'improved', opening:'guarded', fee:3000},
];

const checkpoint = ({number, hash, timestamp}) => ({number, hash, timestamp});

function historicalOrder(launch, state) {
  const publicSwap = state.publicObservedRoute;
  const assetFirst = launch.asset === state.reference.token0.toLowerCase();
  const [assetDelta, quoteDelta] = assetFirst ? [publicSwap.swap.amount0, publicSwap.swap.amount1]
    : [publicSwap.swap.amount1, publicSwap.swap.amount0];
  assert.ok(assetDelta > 0n && quoteDelta < 0n);
  return {type:'observed sale and synthetic quote-input mirror', assetIn:assetDelta, quoteOut:-quoteDelta,
    transaction:publicSwap.hash, block:Number(publicSwap.block), pool:publicSwap.swap.pool};
}

function makeOrders({cohort, launch, quote, live, config, historical}) {
  const budget = config.quoteCapital / 2n;
  const quotePerAsset = BigInt(live.reference.sqrtPriceX96) ** 2n;
  const assetFor = quoteAmount => launch.asset === live.reference.token0.toLowerCase()
    ? quoteAmount * q192 / quotePerAsset : quoteAmount * quotePerAsset / q192;
  const sizes = cohort === 'observed-size' ? [
    {size:'observed-size', sell:historical.assetIn, buy:historical.quoteOut, floorBps:7500n},
  ] : [
    {size:'ordinary', sell:config.assetCapital / 100n, buy:config.quoteCapital / 100n, floorBps:9500n},
    {size:'near-cap', sell:assetFor(budget * 95n / 100n), buy:budget * 95n / 100n, floorBps:8700n},
  ];
  return sizes.flatMap(({size, sell, buy, floorBps}) => ['sell', 'buy'].map(direction => {
    const sale = direction === 'sell';
    const amountIn = sale ? sell : buy;
    const currencyIn = sale ? launch.asset : quote;
    const currencyOut = sale ? quote : launch.asset;
    const reference = live.reference;
    const benchmarkInputInQuote = walletQuoteValue(amountIn, currencyIn, {quote, reference});
    const referenceOutput = sale ? benchmarkInputInQuote : assetFor(amountIn);
    return {size, direction, amountIn, currencyIn, currencyOut, quote, reference, benchmarkInputInQuote, referenceOutput,
      holderFloorBpsOfSpot:floorBps, holderFloor:referenceOutput * floorBps / 10_000n, allowanceMarkBps:benchmarkInputInQuote * 10_000n / budget};
  }));
}

export async function historicalGasPrice({profile, upstream, pin, provider}) {
  const {baseFeePerGas, reward} = await upstream.send('eth_feeHistory', ['0x1', toQuantity(pin.number), [50]]);
  const baseFee = BigInt(baseFeePerGas[0]);
  const medianPriorityFee = BigInt(reward[0][0]);
  assert.equal(baseFee, pin.baseFeePerGas);
  const gasPrice = baseFee + medianPriorityFee;
  let quotePool = null;
  let quotePerEthNumerator = 1n;
  let quotePerEthDenominator = 1n;
  if (profile.quote !== addresses.weth) {
    quotePool = await referenceState(provider, {asset:addresses.weth, pool:profile.quoteAcquisitionPool,
      fee:profile.quoteAcquisitionFee}, profile.quote, pin.number);
    const squared = quotePool.sqrtPriceX96 ** 2n;
    [quotePerEthNumerator, quotePerEthDenominator] = quotePool.token0.toLowerCase() === addresses.weth ? [squared, q192] : [q192, squared];
  }
  return {gasPrice, source:'eth_feeHistory at pinned Ethereum block, base fee plus gas-weighted median priority fee',
    block:pin.number, blockHash:pin.hash, baseFee, medianPriorityFee, quote:profile.quote, quotePool,
    conversion:quotePool ? 'canonical WETH/quote V3 pre-fixture spot at pinned Ethereum block, valued without swap spread' : 'ETH and WETH redeem 1:1',
    quotePerEthNumerator, quotePerEthDenominator};
}

export async function fundObservedSize({provider, profile, send, curator, holder, launches, context}) {
  const funding = [];
  const group = 'observed-size-fixture';
  const head = await provider.getBlock('latest');
  const deadline = head.timestamp + 7200;
  const weth = token(addresses.weth, curator);
  const wallet = await holder.getAddress();
  const wrapAmount = parseEther(profile.quote === addresses.weth ? '5' : '0.08');
  await send('Wrap additional seeded fork-only ETH for the observed-size cohort', group, weth.deposit({value:wrapAmount}));
  async function buy(currencyIn, currencyOut, amountIn, routeFee, routePool) {
    await allowances(send, curator, currencyIn, amountIn, deadline, group);
    funding.push(await swap(send, curator, {label:'Purchase observed-size holder fixture tokens', group,
      currencyIn, currencyOut, amountIn, minOut:1n, routeFee, routePool, deadline}));
  }
  if (profile.quote !== addresses.weth) {
    await buy(addresses.weth, profile.quote, wrapAmount, profile.quoteAcquisitionFee, profile.quoteAcquisitionPool);
  }
  let neededQuote = 0n;
  for (const [index, launch] of launches.entries()) {
    const observed = historicalOrder(launch, context.launchContexts[index]);
    const holderAsset = token(launch.asset, holder);
    const shortfall = observed.assetIn - await holderAsset.balanceOf(wallet);
    const acquisition = profile.quote === addresses.weth ? parseEther('3.35') : observed.quoteOut * 140n / 100n;
    if (shortfall > 0n) {
      await buy(profile.quote, launch.asset, acquisition, launch.fee, launch.pool);
      const tokenAsset = holderAsset.connect(curator);
      assert.ok(await tokenAsset.balanceOf(await curator.getAddress()) >= shortfall, 'Purchased holder fixture is undersized');
      await send('Transfer observed sale amount to holder', group, tokenAsset.transfer(wallet, shortfall));
    }
    if (observed.quoteOut > neededQuote) neededQuote = observed.quoteOut;
  }
  const quoteToken = token(profile.quote, curator);
  const quoteShortfall = neededQuote - await quoteToken.balanceOf(wallet);
  if (quoteShortfall > 0n) await send('Transfer observed quote-size mirror amount to holder', group, quoteToken.transfer(wallet, quoteShortfall));
  return funding;
}

async function pairArms({provider, profile, context, cohort, source, signers, safe, valuation, launches, include, ordersOnly, directionsOnly}) {
  const [curator, primary, standby, holder] = signers;
  const results = [];
  for (const [index, launchProfile] of launches.entries()) {
    const marketContext = context.launchContexts[index];
    const live = await refreshReference(provider, launchProfile, profile.quote, marketContext);
    const historical = historicalOrder(launchProfile, marketContext);
    const orders = makeOrders({cohort, launch:launchProfile, quote:profile.quote, live, config:marketContext, historical})
      .filter(order => (!ordersOnly || order.size === ordersOnly) && (!directionsOnly || order.direction === directionsOnly));
    assert.ok(orders.length);
    const wallet = await holder.getAddress();
    const holderBalances = Object.fromEntries(await Promise.all([launchProfile.asset, profile.quote].map(async currency =>
      [currency, await token(currency, provider).balanceOf(wallet)])));
    for (const order of orders) assert.ok(holderBalances[order.currencyIn] >= order.amountIn, 'Start checkpoint lacks holder funds');
    const pair = {label:launchProfile.label, incumbent:launchProfile.pool, historicalOrder:historical,
      fixedPinReference:{...marketContext.reference, block:profile.block, blockHash:profile.hash},
      liveReference:live.reference, holderBalances, arms:{}};
    for (const arm of include) {
      console.log(profile.label, cohort, launchProfile.label, arm.id);
      pair.arms[arm.id] = await restore(provider, source, async () => {
        const receipts = [];
        const send = makeRecorder(provider, receipts);
        const owner = (...args) => safe.execute(send, ...args);
        const infrastructure = await platform(send, curator, primary, standby, arm.design);
        const ready = await provider.getBlock('latest');
        const reference = arm.opening === 'public-pin' ? {...marketContext, reference:pair.fixedPinReference} : live;
        const launch = await prepare(infrastructure, launchProfile, reference, profile, ready.timestamp,
          {fee:arm.fee, guarded:arm.opening === 'guarded'});
        const market = await commission({send, provider, owner, safe, curator, primary, standby, trader:holder,
          infrastructure, arm:arm.design, launch, index});
        const opening = await provider.getBlock('latest');
        const {route, ...sdkMetadata} = await sdkAtOpening({provider, profile, asset:launchProfile.asset, poolId:market.poolId, opening,
          gasPrice:valuation.gasPrice});
        const trials = [];
        for (const order of orders) {
          trials.push(await compareOrder({provider, holder, opening, order, sdk:{route}, market, launch:launchProfile, valuation}));
          const row = trials.at(-1);
          console.log(' ', order.size, order.direction, row.trials.v3.outcome, row.trials.v4.outcome,
            row.trials.selected.legs?.map(leg => leg.protocol).join(',') ?? '', row.trials.selected.outcome);
        }
        const build = rows => totals(receipts.filter(row => rows.includes(row.group)));
        return {arm, opening:checkpoint(opening), launch, launchReceipt:market.launchReceipt, pool:market.openingPool,
          poolId:market.poolId, poolKey:market.key, vault:market.vault.target, fixedRetainer:market.reserve,
          onboarding:build(['market-dependencies','onboarding']), infrastructure:build(['infrastructure']), receipts,
          sdk:sdkMetadata, orders:trials};
      });
    }
    results.push(pair);
  }
  return results;
}

export async function runPriceTrials(name, output) {
  const profile = profiles[name];
  assert.ok(profile, `Unknown treasury profile ${name}`);
  // Fluence's second commissioning repeats the same FLT/WETH venue. The ordinary lifecycle retains both launches.
  const launches = profile.launches.filter((launch, index) => profile.launches.findIndex(row => row.pool === launch.pool) === index);
  const requestedArm = process.env.DAIBOON_PRICE_ARM;
  const requestedCohort = process.env.DAIBOON_PRICE_COHORT;
  const ordersOnly = process.env.DAIBOON_PRICE_SIZE;
  const include = arms => requestedArm ? arms.filter(arm => arm.id === requestedArm) : arms;
  assert.ok(!requestedArm || baselineArms.some(arm => arm.id === requestedArm));
  assert.ok(!requestedCohort || ['original-size','observed-size'].includes(requestedCohort));
  const data = await withFork(profile, async ({upstream, provider, pin, signers, owners}) => {
    const [curator,,, holder] = signers;
    const fixtureReceipts = [];
    const send = makeRecorder(provider, fixtureReceipts);
    const context = await readContext(profile, upstream, provider);
    const valuation = await historicalGasPrice({profile, upstream, pin, provider});
    const safe = await createSafe(send, curator, owners, profile.threshold);
    assert.notEqual(safe.address.toLowerCase(), profile.treasury);
    const initialAcquisition = await acquireFixtureFunds(send, profile, context, provider, curator, holder, safe.address);
    const initial = await provider.getBlock('latest');
    const common = {provider, profile, context, signers, safe, valuation, launches, ordersOnly};
    const cohorts = {};
    if (requestedCohort !== 'observed-size') {
      cohorts.originalSize = {checkpoint:checkpoint(initial), acquisition:initialAcquisition,
        launches:await pairArms({...common, cohort:'original-size', source:initial, include:include(baselineArms)})};
    }
    if (requestedCohort !== 'original-size') {
      const observedArms = baselineArms.filter(arm => ['stock-refreshed-100','banded-refreshed-085'].includes(arm.id));
      const additionalAcquisition = await fundObservedSize({provider, profile, send, curator, holder, launches, context});
      const funded = await provider.getBlock('latest');
      cohorts.observedSize = {checkpoint:checkpoint(funded), acquisition:additionalAcquisition,
        launches:await pairArms({...common, cohort:'observed-size', source:funded, include:include(observedArms)})};
    }
    return {schemaVersion:1, scope:'Fork-only exact-input swaps with a bounded SDK pool index', name,
      network:{publicChainId:1, signingChainId:31337, client:await provider.send('web3_clientVersion', []), executionRules:'Cancun'},
      publicPin:checkpoint(pin), gasValuation:valuation, sourceContext:context, fixtureReceipts,
      build:Object.fromEntries(Object.values(artifactNames).filter(artifactName => artifactName !== artifactNames.bonus)
        .map(artifactName => [artifactName, keccak256(upgradeArtifact(artifactName).bytecode.object)])),
      syntheticSafe:{address:safe.address, approvedOwners:safe.approvedOwners, threshold:profile.threshold}, cohorts};
  });
  saveReport(output, data);
  console.log(name, 'wrote', output);
}

export function saveReport(output, data) {
  mkdirSync(dirname(output), {recursive:true});
  const temporary = output + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(JSON.parse(json(data)), null, 2) + '\n', {flag:'wx'});
    renameSync(temporary, output);
  } finally {
    rmSync(temporary, {force:true});
  }
}

export async function fundDepth({provider, send, curator, safe, profile, launch, context}) {
  const group = 'depth-sensitivity-fixture';
  const quoteCapital = parseEther('250');
  const acquisitionInput = parseEther('310');
  const quote = token(profile.quote, curator);
  const asset = token(launch.asset, curator);
  const wallet = await curator.getAddress();
  assert.ok(await quote.balanceOf(wallet) >= quoteCapital - context.quoteCapital + acquisitionInput);
  const deadline = (await provider.getBlock('latest')).timestamp + 7200;
  const before = await refreshReference(provider, launch, profile.quote, context);
  await allowances(send, curator, profile.quote, acquisitionInput, deadline, group);
  const acquisition = await swap(send, curator, {label:'Acquire extra treasury asset against pinned V3 venue', group,
    currencyIn:profile.quote, currencyOut:launch.asset, amountIn:acquisitionInput, minOut:1n, routeFee:launch.fee,
    routePool:launch.pool, deadline});
  const after = await refreshReference(provider, launch, profile.quote, context);
  const squared = after.reference.sqrtPriceX96 ** 2n;
  const assetCapital = launch.asset === after.reference.token0.toLowerCase()
    ? quoteCapital * q192 / squared : quoteCapital * squared / q192;
  const additionalAsset = assetCapital - context.assetCapital;
  const additionalQuote = quoteCapital - context.quoteCapital;
  assert.ok(await asset.balanceOf(wallet) >= additionalAsset);
  await send('Transfer extra purchased asset principal to synthetic treasury', group, asset.transfer(safe.address, additionalAsset));
  await send('Transfer extra quote principal to synthetic treasury', group, quote.transfer(safe.address, additionalQuote));
  return {capital:{assetCapital, quoteCapital}, acquisition,
    referenceBeforePurchase:before.reference, referenceAfterPurchase:after.reference, additionalAsset, additionalQuote};
}

async function runDepthSensitivity(output) {
  const profile = profiles.vitadao;
  const launches = profile.launches.slice(0, 1);
  const data = await withFork(profile, async ({upstream, provider, pin, signers, owners}) => {
    const [curator,,, holder] = signers;
    const fixtureReceipts = [];
    const send = makeRecorder(provider, fixtureReceipts);
    const context = await readContext(profile, upstream, provider);
    const valuation = await historicalGasPrice({profile, upstream, pin, provider});
    const safe = await createSafe(send, curator, owners, profile.threshold);
    const initialAcquisition = await acquireFixtureFunds(send, profile, context, provider, curator, holder, safe.address);
    const holderAcquisition = await fundObservedSize({provider, profile, send, curator, holder, launches, context});
    const depthFunding = await fundDepth({provider, send, curator, safe, profile, launch:launches[0], context:context.launchContexts[0]});
    const funded = await provider.getBlock('latest');
    const args = {provider, profile, context, cohort:'observed-size', source:funded, signers, safe, valuation, launches,
      include:baselineArms.filter(arm => arm.id === 'banded-refreshed-085'), ordersOnly:'observed-size', directionsOnly:'sell'};
    const baseline = await pairArms(args);
    const expanded = await pairArms({...args, context:{...context,
      launchContexts:[{...context.launchContexts[0], ...depthFunding.capital}]}});
    const [shallow, deep] = [baseline, expanded].map(pairs => pairs[0].arms['banded-refreshed-085'].orders[0]);
    assert.equal(shallow.order.holderFloor, deep.order.holderFloor);
    assert.equal(shallow.trials.v3.credit, deep.trials.v3.credit);
    assert.equal(shallow.trials.v3.gas.gas, deep.trials.v3.gas.gas);
    return {schemaVersion:1, scope:'Fork-only VitaDAO sale sensitivity to actual additional principal and sale allowance',
      name:'vitadao', network:{publicChainId:1, signingChainId:31337, client:await provider.send('web3_clientVersion', []),
        executionRules:'Cancun'}, publicPin:checkpoint(pin), gasValuation:valuation, sourceContext:context, fixtureReceipts,
      syntheticSafe:{address:safe.address, approvedOwners:safe.approvedOwners, threshold:profile.threshold},
      initialAcquisition, holderAcquisition, depthFunding, cohorts:{baselineDepth:{checkpoint:checkpoint(funded), launches:baseline},
        expandedDepth:{checkpoint:checkpoint(funded), launches:expanded}}};
  });
  saveReport(output, data);
  console.log('vitadao depth sensitivity wrote', output);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [name, destination, option] = process.argv.slice(2);
    assert.ok(name && destination?.endsWith('.json') && (!option || option === '--depth' && name === 'vitadao'),
      'Usage: node tests/adoption/treasury-upgrade/launch-price.mjs <fluence|vitadao> <output.json> [--depth for vitadao]');
    if (option) await runDepthSensitivity(resolve(destination));
    else await runPriceTrials(name, resolve(destination));
  } catch (error) {
    for (let cause = error; cause; cause = cause.cause) {
      console.error(String(cause.shortMessage ?? cause.message).slice(0, 1600));
      if (cause.data) console.error('revert data:', cause.data);
    }
    process.exitCode = 1;
  }
}
