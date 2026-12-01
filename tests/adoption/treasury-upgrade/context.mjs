import assert from 'node:assert/strict';
import {Contract, Interface, ZeroAddress, concat, parseEther} from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {addresses as a} from './profiles.mjs';
import {allowances, historicalSwap, pinnedCode, referenceState, swap, token, transferDelta} from './routes.mjs';

const safeFactoryABI = [
  'function createProxyWithNonce(address singleton,bytes initializer,uint256 saltNonce) returns(address proxy)',
  'event ProxyCreation(address indexed proxy,address singleton)',
];
const safeABI = new Interface([
  'function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)',
  'function getOwners() view returns(address[])', 'function getThreshold() view returns(uint256)', 'function nonce() view returns(uint256)',
  'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns(bytes32)',
  'function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures) payable returns(bool)',
  'event ExecutionSuccess(bytes32 txHash,uint256 payment)',
]);
const q192 = 2n ** 192n;

export async function readContext(profile, upstream, provider) {
  const historicalSafe = new Contract(profile.treasury, safeABI, provider);
  const at = {blockTag:profile.block};
  const [owners, threshold, nonce, treasuryQuoteBalance, deployments] = await Promise.all([
    historicalSafe.getOwners(at), historicalSafe.getThreshold(at), historicalSafe.nonce(at),
    token(profile.quote, provider).balanceOf(profile.treasury, at), pinnedCode(provider, profile.block),
  ]);
  assert.equal(owners.length, profile.owners);
  assert.equal(Number(threshold), profile.threshold);
  const launchContexts = [];
  for (const launch of profile.launches) {
    const [source, reference, treasuryAssetBalance, assetDecimals, quoteDecimals, publicTrade, tradeReceipt, fundingTransaction] = await Promise.all([
      upstream.send('eth_getTransactionReceipt', [launch.funding]), referenceState(provider, launch, profile.quote, profile.block),
      token(launch.asset, provider).balanceOf(profile.treasury, at), token(launch.asset, provider).decimals(at),
      token(profile.quote, provider).decimals(at),
      upstream.send('eth_getTransactionByHash', [launch.publicSwap]), upstream.send('eth_getTransactionReceipt', [launch.publicSwap]),
      upstream.send('eth_getTransactionByHash', [launch.funding]),
    ]);
    assert.ok(source && source.status === '0x1' && source.to.toLowerCase() === profile.treasury);
    const sourceTreasuryMovements = {
      asset:transferDelta(source, launch.asset, profile.treasury),
      quote:transferDelta(source, profile.quote, profile.treasury),
    };
    assert.ok(sourceTreasuryMovements.asset < 0n && sourceTreasuryMovements.quote < 0n);
    const ownerAtPin = launch.position ? await new Contract(a.v3Positions, [
      'function ownerOf(uint256) view returns(address)',
    ], provider).ownerOf(launch.position, at) : null;
    if (ownerAtPin) assert.equal(ownerAtPin.toLowerCase(), profile.treasury);
    assert.equal(assetDecimals, 18n);
    assert.equal(quoteDecimals, 18n);
    const quoteCapital = parseEther(profile.launchQuote);
    const priceSquared = reference.sqrtPriceX96 ** 2n;
    const assetCapital = launch.asset === reference.token0.toLowerCase()
      ? quoteCapital * q192 / priceSquared : quoteCapital * priceSquared / q192;
    assert.ok(publicTrade?.hash === launch.publicSwap && tradeReceipt?.status === '0x1');
    const fundingCall = safeABI.parseTransaction({data:fundingTransaction.input});
    assert.equal(fundingCall.name, 'execTransaction');
    const publicObservedRoute = {hash:publicTrade.hash, block:publicTrade.blockNumber, blockHash:publicTrade.blockHash,
      caller:publicTrade.from, entrypoint:publicTrade.to, selector:publicTrade.input.slice(0, 10),
      swap:historicalSwap(tradeReceipt, launch.pool)};
    launchContexts.push({label:launch.label, reference, treasuryAssetBalance, sourceTreasuryMovements, ownerAtPin, publicObservedRoute,
      source:{hash:source.transactionHash, blockHash:source.blockHash, block:source.blockNumber, from:source.from, to:source.to,
        status:source.status, safeExecutionTarget:fundingCall.args.to, safeExecutionOperation:Number(fundingCall.args.operation)},
      assetCapital, quoteCapital});
  }
  return {authorization:{publicTreasury:profile.treasury, owners:[...owners], threshold:Number(threshold), nonce},
    treasuryQuoteBalance, deployments, launchContexts};
}

export async function createSafe(send, relayer, owners, threshold) {
  const factory = new Contract(a.safeFactory, safeFactoryABI, relayer);
  const init = safeABI.encodeFunctionData('setup', [owners.map(owner => owner.address), threshold,
    ZeroAddress, '0x', ZeroAddress, ZeroAddress, 0, ZeroAddress]);
  const predicted = await factory.createProxyWithNonce.staticCall(a.safeSingleton, init, 1);
  await send('Create synthetic multisig from pinned Safe factory', 'fixture',
    factory.createProxyWithNonce(a.safeSingleton, init, 1, {gasLimit:1_500_000}));
  const safe = new Contract(predicted, safeABI, relayer);
  assert.equal(await safe.getThreshold(), BigInt(threshold));
  assert.deepEqual([...await safe.getOwners()], owners.map(owner => owner.address));
  return {
    address:safe.target, approvedOwners:owners.slice(0, threshold).map(owner => owner.address),
    async execute(send, label, group, target, method, params) {
      const data = target.interface.encodeFunctionData(method, params);
      const safeArgs = [target.target, 0, data, 0, 0, 0, 0, ZeroAddress, ZeroAddress];
      const nonce = await safe.nonce();
      const digest = await safe.getTransactionHash(...safeArgs, nonce);
      const signatures = concat(owners.slice(0, threshold).map(owner => owner.signingKey.sign(digest).serialized));
      const row = await send(label, group, safe.execTransaction(...safeArgs, signatures, {gasLimit:15_000_000}));
      const events = row.receipt.logs.filter(log => log.address.toLowerCase() === safe.target.toLowerCase()
        && log.topics[0] === safeABI.getEvent('ExecutionSuccess').topicHash);
      assert.equal(events.length, 1);
      assert.equal(safeABI.parseLog(events[0]).args.txHash, digest);
      row.authorization = {safe:safe.target, digest, nonce, requiredOwnerSignatures:threshold, target:target.target, method};
      return row;
    },
  };
}

export async function acquireFixtureFunds(send, profile, context, provider, relayer, trader, syntheticSafe) {
  const group = 'fixture';
  const deadline = BigInt((await provider.getBlock('latest')).timestamp + 86_400);
  const funds = [];
  const weth = token(a.weth, relayer);
  const quote = token(profile.quote, relayer);
  const maybeQuotePool = profile.quoteAcquisitionPool;
  await send('Wrap seeded fork-only ETH', group, weth.deposit({value:parseEther(profile.seedETH)}));
  const v3 = async (label, currencyIn, currencyOut, amountIn, routeFee, routePool, receiver = relayer) => {
    await allowances(send, receiver, currencyIn, amountIn, deadline, group);
    funds.push(await swap(send, receiver, {label, group, currencyIn, currencyOut, amountIn, minOut:1n, routeFee, routePool, deadline}));
  };
  if (maybeQuotePool) {
    await referenceState(provider, {pool:maybeQuotePool, asset:a.weth, fee:profile.quoteAcquisitionFee}, profile.quote, profile.block);
    await v3('Acquire real quote-token units using seeded fork ETH', a.weth, profile.quote, parseEther(profile.seedETH),
      profile.quoteAcquisitionFee, maybeQuotePool);
  }
  const retainer = parseEther(profile.retainer);
  const saltFunds = new Map();
  let totalSafeQuote = 0n;
  let totalTraderQuote = 0n;
  for (const [index, launch] of profile.launches.entries()) {
    const {assetCapital, quoteCapital} = context.launchContexts[index];
    totalSafeQuote += quoteCapital + retainer;
    totalTraderQuote += quoteCapital;
    if (!saltFunds.has(launch.asset)) await v3('Acquire fork-local ' + launch.label.split('/')[0], profile.quote, launch.asset,
      parseEther(launch.acquisitionInput), launch.fee, launch.pool);
    const asset = token(launch.asset, relayer);
    assert.ok(await asset.balanceOf(await relayer.getAddress()) >= assetCapital + assetCapital / 2n);
    await send('Transfer acquired asset to synthetic treasury', group, asset.transfer(syntheticSafe, assetCapital));
    await send('Transfer acquired asset to synthetic trader', group, asset.transfer(await trader.getAddress(), assetCapital / 2n));
    saltFunds.set(launch.asset, true);
  }
  assert.ok(await quote.balanceOf(await relayer.getAddress()) >= totalSafeQuote + totalTraderQuote);
  await send('Transfer market principal plus distinct service reserve to synthetic treasury', group, quote.transfer(syntheticSafe, totalSafeQuote));
  await send('Fund synthetic trader separately', group, quote.transfer(await trader.getAddress(), totalTraderQuote));
  return funds;
}
