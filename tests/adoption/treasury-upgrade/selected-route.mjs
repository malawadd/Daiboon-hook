import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { Contract, Interface, dataSlice, id } from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { addresses } from './profiles.mjs';
import { allowances, token, transferDelta } from './routes.mjs';

import { decodeSelectedMinimum, reviewRoutedOrder } from '../../../commissioning-runtime/routed-order.mjs';
export { decodeSelectedMinimum };

const initialize = new Interface(['event Initialize(bytes32 indexed id,address indexed currency0,address indexed currency1,uint24 fee,int24 tickSpacing,address hooks,uint160 sqrtPriceX96,int24 tick)']);
const v4Swap = id('Swap(bytes32,address,int128,int128,uint160,uint128,int24,uint24)');
const v3Swap = id('Swap(address,address,int256,int256,uint160,uint128,int24)');
const same = (left, right) => left?.toLowerCase() === right?.toLowerCase();

export function installedVersion(resolver, name) {
  for (let folder = dirname(resolver.resolve(name)); folder !== dirname(folder); folder = dirname(folder)) {
    const manifest = join(folder,'package.json');
    if (!existsSync(manifest)) continue;
    const metadata = JSON.parse(readFileSync(manifest,'utf8'));
    if (metadata.name === name) return metadata.version;
  }
  throw new Error(`Unable to verify the installed version of ${name}`);
}

export function verifySelectedSettlement(trial, { wallet, asset, quote, amount, poolId }) {
  const { receipt, transaction } = trial;
  assert.equal(Number(transaction.chainId), 31337);
  assert.ok(same(transaction.from, wallet) && same(receipt.from, wallet));
  assert.ok(same(transaction.to, addresses.router) && same(receipt.to, addresses.router));
  assert.equal(transaction.input, trial.calldata);
  assert.equal(BigInt(transaction.value), 0n);
  assert.equal(receipt.status, '0x1');
  assert.equal(transaction.hash, receipt.transactionHash);
  assert.equal(transaction.blockHash, receipt.blockHash);
  assert.equal(BigInt(trial.debit), BigInt(amount));
  assert.equal(transferDelta(receipt, asset, wallet), -BigInt(trial.debit));
  assert.equal(transferDelta(receipt, quote, wallet), BigInt(trial.credit));
  const tradeModelMinimum = trial.tradeModelMinimum ?? trial.minimum;
  assert.match(tradeModelMinimum, /^[0-9]+$/);
  const calldataMinimum = decodeSelectedMinimum(transaction.input, {wallet,asset,quote,amount}).toString();
  if (trial.tradeModelMinimum !== undefined || trial.calldataMinimum !== undefined) {
    assert.equal(trial.calldataMinimum, calldataMinimum);
  }
  assert.ok(BigInt(trial.credit) >= BigInt(calldataMinimum) && BigInt(trial.credit) > 0n,
    'Wallet credit is below the minimum encoded in Universal Router calldata');

  const expected = trial.legs.flatMap(leg => leg.pools).map(pool => pool.toLowerCase()).sort();
  assert.ok(expected.length > 0);
  const swaps = receipt.logs.filter(log => (
    same(log.address, addresses.manager) && log.topics[0] === v4Swap
  ) || (expected.includes(log.address.toLowerCase()) && log.topics[0] === v3Swap));
  const actual = swaps.map(log => {
    const v4 = log.topics[0] === v4Swap;
    assert.ok(same(dataSlice(log.topics[v4 ? 2 : 1], 12), addresses.router));
    return (v4 ? log.topics[1] : log.address).toLowerCase();
  }).sort();
  assert.deepEqual(actual, expected);
  return {choice:actual.includes(poolId.toLowerCase()) ? 'candidate-settled' : 'other-venue-settled', swaps,
    tradeModelMinimum,calldataMinimum};
}

export async function indexPair({provider, profile, asset}, height) {
  const incumbent = profile.launches.find(row => same(row.asset, asset));
  assert.ok(incumbent, 'Expected a pinned incumbent pool for the selected asset');
  const coins = [asset, profile.quote].sort((a,b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  const at = {blockTag:height};
  const [token0, token1] = await Promise.all(coins.map(async address => {
    const contract = new Contract(address,['function symbol() view returns(string)','function decimals() view returns(uint8)'],provider);
    const [symbol, decimals] = await Promise.all([contract.symbol(at), contract.decimals(at)]);
    return {id:address.toLowerCase(), decimals:String(decimals), symbol};
  }));
  const logs = await provider.getLogs({ address:addresses.manager, fromBlock:profile.block + 1, toBlock:height,
    topics:initialize.encodeFilterTopics('Initialize',[null,...coins]) });
  const view = new Contract('0x7ffe42c4a5deea5b0fec41c94c136cf115597227', [
    'function getSlot0(bytes32) view returns (uint160,int24,uint24,uint24)',
    'function getLiquidity(bytes32) view returns (uint128)',
  ],provider);
  const v4 = await Promise.all(logs.map(async log => {
    const init = initialize.parseLog(log).args;
    const [[,,,fee],liq] = await Promise.all([view.getSlot0(init.id,at),view.getLiquidity(init.id,at)]);
    return {id:init.id,token0,token1,feeTier:String(init.fee),lpFee:String(fee),hooks:init.hooks,tickSpacing:String(init.tickSpacing),
      liquidity:String(liq),initializeTransaction:log.transactionHash};
  }));
  const v3 = [{id:incumbent.pool, token0,token1,feeTier:String(incumbent.fee),
    liquidity:String(await new Contract(incumbent.pool,['function liquidity() view returns(uint128)'],provider).liquidity(at))}];
  // Common token pair and price at opening. Liquidity units give a reproducible ranking within the pair.
  // These values are ranking weights for the bounded fixture index, not an external USD valuation.
  for (const row of [...v3,...v4]) row.tvlUSD = row.tvlETH = Number(row.liquidity) / 1e18;
  return {v3,v4};
}

export async function probeSelected(args) {
  const {provider, holder, profile, asset, assetCapital, forkRpcUrl, market} = args;
  assert.equal(new URL(forkRpcUrl).hostname,'127.0.0.1');
  assert.equal(Number(await provider.send('eth_chainId',[])),31337);
  const require = createRequire(resolve(process.env.DAIBOON_ROUTE_SDK_DIR, 'package.json'));
  const sdk = require('@uniswap/smart-order-router');
  const dep = createRequire(require.resolve('@uniswap/smart-order-router'));
  const sdkVersion = installedVersion(require,'@uniswap/smart-order-router');
  const routerSdkVersion = installedVersion(dep,'@uniswap/router-sdk');
  assert.equal(sdkVersion,'4.31.10');
  assert.equal(routerSdkVersion,'2.8.0');
  const {Token, TradeType, Percent} = dep('@uniswap/sdk-core');
  const {Protocol} = dep('@uniswap/router-sdk');
  const {UniversalRouterVersion} = dep('@uniswap/universal-router-sdk');
  const {providers} = dep('ethers');
  const height = await provider.getBlock('latest');
  const index = await indexPair(args,height.number);
  assert.ok(index.v4.some(row => same(row.id, market.poolId)), 'The bounded index must contain the candidate pool');
  const amount = assetCapital / 100n, wallet = await holder.getAddress(), deadline = height.timestamp + 1200;
  const [input, output] = [asset, profile.quote].map(address => {
    const currency = [index.v3[0].token0,index.v3[0].token1].find(row => same(row.id,address));
    return new Token(1,address,Number(currency.decimals),currency.symbol);
  });
  const trials = [];
  const evidenceContext = {wallet,asset,quote:profile.quote,amount,poolId:market.poolId};
  for (const mode of ['default','v4-enabled']) {
    const before = await provider.send('evm_snapshot',[]);
    const entry = {mode, choice:'unobserved'};
    trials.push(entry);
    try {
      const rpc = new providers.StaticJsonRpcProvider(forkRpcUrl,1);
      const options = {chainId:1,provider:rpc, v2SubgraphProvider:{getPools:async()=>[]},
        v3SubgraphProvider:{getPools:async()=>index.v3},v4SubgraphProvider:{getPools:async()=>index.v4}};
      // The historic Fluence block predates the SDK's default v4 quoter deployment.
      if (mode === 'v4-enabled' && profile.block === 22020616) {
        const multi = new sdk.UniswapMulticallProvider(1,rpc,375000);
        const batch = {multicallChunk:12,gasLimitPerCall:705000,quoteMinSuccessRate:0.15};
        const retry = {multicallChunk:12,gasLimitOverride:1300000};
        options.multicall2Provider=multi;
        options.onChainQuoteProvider = new sdk.OnChainQuoteProvider(1,rpc,multi,undefined,()=>batch,()=>retry,()=>retry,undefined,
          (mixed,hasV4,protocol) => mixed ? (hasV4 ? sdk.MIXED_ROUTE_QUOTER_V2_ADDRESSES[1] : sdk.MIXED_ROUTE_QUOTER_V1_ADDRESSES[1])
          : protocol === Protocol.V4 ? '0x52f0e24d1c21c8a0cb1e5a5dd6198556bd9e1203' : sdk.NEW_QUOTER_V2_ADDRESSES[1]);
        entry.historicalV4Quoter='0x52f0e24d1c21c8a0cb1e5a5dd6198556bd9e1203';
      }
      const router = new sdk.AlphaRouter(options);
      const config = {blockNumber:height.number};
      if (mode === 'v4-enabled') config.protocols=[Protocol.V2,Protocol.V3,Protocol.V4,Protocol.MIXED];
      const slip = new Percent(50,10000);
      const swapOptions = {type:sdk.SwapType.UNIVERSAL_ROUTER,version:UniversalRouterVersion.V2_0,
        recipient:wallet,slippageTolerance:slip,deadlineOrPreviousBlockhash:deadline};
      const route = config => router.route(sdk.CurrencyAmount.fromRawAmount(input,String(amount)),output,TradeType.EXACT_INPUT,
        swapOptions,config);
      const legs = quote => quote.route.map(leg => ({protocol:leg.protocol,pools:leg.poolIdentifiers,percent:leg.percent}));
      const failure = error => String(error.shortMessage ?? error.reason ?? error.message).replaceAll(forkRpcUrl,'[loopback]').slice(0,700);
      if (mode === 'v4-enabled') {
        entry.protocols = config.protocols;
        try {
          const control = await route({...config, protocols:[Protocol.V4]});
          entry.v4OnlyControl = control ? {legs:legs(control), quoted:control.quote.quotient.toString()}
            : {outcome:'no-quote'};
        } catch (error) {
          entry.v4OnlyControl = {outcome:'quote-error', error:failure(error)};
        }
      }
      const quote = await route(config);
      if (!quote) { entry.choice='no-quote'; continue; }
      entry.legs=legs(quote);
      entry.quoted=quote.quote.quotient.toString();
      entry.tradeModelMinimum=quote.trade.minimumAmountOut(slip).quotient.toString();
      const tx = quote.methodParameters;
      assert.ok(same(tx.to,addresses.router) && BigInt(tx.value)===0n);
      entry.calldata=tx.calldata;
      // The legacy scenario accepts up to 50 bps below its quote. New callers
      // can supply an independently registered holder minimum in output units.
      entry.holderMinimum=String(args.minimumOut ?? BigInt(entry.quoted) * 9950n / 10000n);
      const envelope={to:tx.to,data:tx.calldata,value:tx.value};
      const terms={...evidenceContext,router:addresses.router,minimumOut:entry.holderMinimum};
      entry.calldataMinimum=reviewRoutedOrder(envelope,{...terms,timestamp:height.timestamp}).minimumOut;
      const fund = async (label, group, sent) => (await sent).wait();
      await allowances(fund,holder,asset,amount,deadline,'routing');
      const balances = () => Promise.all([token(asset,provider).balanceOf(wallet),token(profile.quote,provider).balanceOf(wallet)]);
      const initial=await balances();
      reviewRoutedOrder(envelope,{...terms,timestamp:(await provider.getBlock('latest')).timestamp});
      const sent=await holder.sendTransaction({to:tx.to,data:tx.calldata,value:0n,gasLimit:3_000_000n});
      try { await sent.wait(); } catch (error) { if (!error.receipt) throw error; }
      [entry.receipt,entry.transaction]=await Promise.all([
        provider.send('eth_getTransactionReceipt',[sent.hash]),provider.send('eth_getTransactionByHash',[sent.hash]),
      ]);
      const final=await balances();
      Object.assign(entry,{debit:String(initial[0]-final[0]),credit:String(final[1]-initial[1])});
      Object.assign(entry,verifySelectedSettlement(entry,evidenceContext));
    } catch (error) {
      entry.choice=entry.receipt?.status === '0x0' ? 'settlement-reverted' : 'probe-error';
      entry.error=String(error.shortMessage ?? error.reason ?? error.message).replaceAll(forkRpcUrl,'[loopback]').slice(0,700);
    } finally {
      assert.equal(await provider.send('evm_revert',[before]),true);
    }
  }
  return {scope:'fork Â· published AlphaRouter Â· bounded index of fork-initialized v4 and historical direct v3 pair',
    sdkVersion,routerSdkVersion,normalCustomerRoute:'unverified',forkBlock:profile.block,
    observationBlock:height.hash,wallet,asset,quote:profile.quote,amount:String(amount),index,trials};
}
