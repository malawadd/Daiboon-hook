import assert from 'node:assert/strict';
import {id, ZeroAddress} from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {allowances, swap, token, transferDelta} from './routes.mjs';
import {gas} from './commission.mjs';

async function evidence(lens, market) {
  const [pool, liquidity, policy, nonce, operator, activeAgreement] = await Promise.all([
    lens.poolState(market.key), market.vault.totalLiquidity(), market.hook.policies(market.poolId), market.vault.planNonce(),
    market.vault.operator(), market.vault.serviceAgreementId(),
  ]);
  return {activeLiquidity:pool.liquidity, totalLiquidity:liquidity, sqrtPriceX96:pool.sqrtPriceX96,
    tick:pool.tick, fee:pool.lpFee, outflow:policy.netOutflow, nonce, operator, activeAgreement};
}

async function signedPlan(vault, provider, nonce, label, fee, changes = []) {
  return [id(label), await vault.operatorEpoch(), await vault.termsHash(), (await provider.getBlock('latest')).timestamp + 300,
    nonce, fee, changes];
}

async function compareBand(send, provider, primary, lens, market, launch, arm) {
  const before = await evidence(lens, market);
  const rollback = await provider.send('evm_snapshot', []);
  try {
    const zero = [0n, 0n, 0n, 0n];
    const outside = [[launch.lower, launch.upper, -launch.liquidity, ...zero],
      [launch.upper, launch.config.maximumTick, launch.liquidity / 4n, launch.amount0, launch.amount1, 0, 0]];
    const args = await signedPlan(market.vault, provider, before.nonce, 'Test elected range outside the service band', launch.fee, outside);
    let refusal = null;
    if (arm !== 'stock') {
      try {
        await market.vault.connect(primary).executePlan.staticCall(...args);
      } catch (error) {
        refusal = market.vault.interface.parseError(error.data);
      }
      assert.equal(refusal?.name, 'BelowBandFloor');
    }
    const row = await send('Provider tries an authorized position move outside the specified band', 'band-probe',
      market.vault.connect(primary).executePlan(...args, gas), arm === 'stock' ? 1 : 0);
    const after = await evidence(lens, market);
    if (arm === 'stock') {
      assert.equal(after.activeLiquidity, 0n);
      assert.equal(after.totalLiquidity, launch.liquidity / 4n);
      assert.equal(after.nonce, before.nonce + 1n);
    } else assert.deepEqual(after, before);
    return {before, after, receipt:row.receipt.transactionHash, refusal:refusal ?
      {name:refusal.name, args:[...refusal.args]} : null, branchRestored:true};
  } finally {
    assert.equal(await provider.send('evm_revert', [rollback]), true);
    assert.deepEqual(await evidence(lens, market), before);
  }
}

export async function operate({send, provider, owner, safe, curator, primary, standby, trader, infrastructure, market, launch, arm}) {
  const {vault, escrow, key} = market;
  const {lens} = infrastructure;
  const bandProbe = await compareBand(send, provider, primary, lens, market, launch, arm);
  const deadline = BigInt(launch.start + 1800);
  const {asset, quote} = launch.config;
  const sale = launch.assetCapital / 100n;
  const purchase = launch.quoteCapital / 100n;
  await allowances(send, trader, asset, sale * 2n, deadline, 'holder-authorizations');
  await allowances(send, trader, quote, purchase, deadline, 'holder-authorizations');
  const trade = (label, currencyIn, currencyOut, amountIn, minOut) =>
    swap(send, trader, {label, group:'holder-trades', currencyIn, currencyOut, amountIn, minOut, deadline, key});
  const sell = await trade('Sell through canonical v4 Universal Router', asset, quote, sale, launch.quoteCapital / 200n);
  const buy = await trade('Buy through canonical v4 Universal Router', quote, asset, purchase, launch.assetCapital / 200n);
  const nonce = await vault.planNonce();
  const plan = await signedPlan(vault, provider, nonce, 'Lower the trading fee within the accepted bounds', 9000);
  await send('Provider updates LP fee within the accepted mandate', 'operator-service', vault.connect(primary).executePlan(...plan, gas));
  assert.equal((await lens.poolState(key)).lpFee, 9000n);
  assert.equal(await vault.planNonce(), nonce + 1n);

  await provider.send('evm_setNextBlockTimestamp', [launch.start + 900]);
  const handover = await owner('Activate already accepted standby', 'continuity', vault, 'activateFallback', []);
  assert.equal(await vault.operator(), await standby.getAddress());
  assert.equal(await vault.serviceAgreementId(), 1n);
  assert.equal(await escrow.earned(0), market.reserve.primary / 4n);
  await send('Standby exercises the same exact fee authority', 'continuity', vault.connect(standby).setFee(9000, gas));
  const standbySale = await trade('Settle another holder sale after handover', asset, quote, sale, launch.quoteCapital / 200n);

  const primaryPayout = await send('Primary collects vested fixed compensation', 'settlement', escrow.connect(primary).claim(0, gas));
  await provider.send('evm_setNextBlockTimestamp', [launch.end + 1]);
  const standbyPayout = await send('Standby collects vested fixed compensation at term end', 'settlement', escrow.connect(standby).claim(1, gas));
  const payee = async (row, providerSigner) => transferDelta(row.receipt, quote, await providerSigner.getAddress());
  const paid = {primary:await payee(primaryPayout, primary), standby:await payee(standbyPayout, standby)};
  assert.equal(paid.primary, market.reserve.primary / 4n);
  assert.equal(paid.standby, market.reserve.standby);
  assert.equal(await escrow.reserved(), 0n);
  const unused = market.reserve.amount - paid.primary - paid.standby;
  const refunded = await owner('Refund unearned service reserve to issuer', 'settlement', escrow, 'refundUnreserved', [unused]);
  assert.equal(transferDelta(refunded.receipt, quote, safe.address), unused);

  await owner('Issuer removes its own full position after service expiry', 'recovery', vault, 'modifyPositions',
    [[[launch.lower, launch.upper, -launch.liquidity, 0, 0, 0, 0]]]);
  assert.equal(await vault.totalLiquidity(), 0n);
  const recovered = {};
  for (const [name, currency] of [['asset', asset], ['quote', quote]]) {
    const amount = await token(currency, curator).balanceOf(vault.target);
    const row = await owner('Recover ' + name + ' inventory to issuer Safe', 'recovery', vault, 'withdraw',
      [currency, amount, safe.address]);
    assert.equal(transferDelta(row.receipt, currency, safe.address), amount);
    assert.equal(await token(currency, curator).balanceOf(vault.target), 0n);
    recovered[name] = amount;
  }
  assert.notEqual(await vault.operator(), ZeroAddress);
  assert.equal(await token(quote, curator).balanceOf(escrow.target), 0n);
  return {trades:[sell, buy, standbySale], handover:{transaction:handover.receipt.transactionHash,
    operator:await standby.getAddress()}, paid, unused, recovered, bandProbe};
}
