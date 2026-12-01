import assert from 'node:assert/strict';
import {writeFileSync, mkdirSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';
import {json} from '../../../commissioning-runtime/artifacts.mjs';
import {profiles} from './profiles.mjs';
import {withFork, capture} from './fork.mjs';
import {readContext, createSafe, acquireFixtureFunds} from './context.mjs';
import {artifactNames, commission, platform, prepare, refreshReference, upgradeArtifact} from './commission.mjs';
import {operate} from './operations.mjs';
import {keccak256} from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';

export function makeRecorder(provider, receipts) {
  return async (label, group, transaction, expected) => {
    try {
      const row = await capture(provider, transaction, label, group, expected);
      receipts.push(row);
      return row;
    } catch (error) {
      throw new Error(label + ': ' + (error.shortMessage ?? error.message), {cause:error});
    }
  };
}

export function totals(rows) {
  return rows.reduce((result, row) => {
    result.transactions++;
    result.safeTransactions += Number(Boolean(row.authorization));
    result.ownerSignatures += row.authorization?.requiredOwnerSignatures ?? 0;
    result.gas += BigInt(row.receipt.gasUsed);
    result.feeWei += BigInt(row.receipt.gasUsed) * BigInt(row.receipt.effectiveGasPrice);
    return result;
  }, {transactions:0, safeTransactions:0, ownerSignatures:0, gas:0n, feeWei:0n});
}

async function runArm({provider, profile, context, signers, safe, arm, fixtureTimestamp}) {
  const [curator, primary, standby, trader] = signers;
  const receipts = [];
  const send = makeRecorder(provider, receipts);
  const owner = (...args) => safe.execute(send, ...args);
  const infrastructure = await platform(send, curator, primary, standby, arm);
  const launches = [];
  for (const [index, launchProfile] of profile.launches.entries()) {
    const reference = await refreshReference(provider, launchProfile, profile.quote, context.launchContexts[index]);
    const launch = await prepare(infrastructure, launchProfile, reference, profile, fixtureTimestamp + 6000 * index,
      {guarded:arm === 'improved'});
    const firstReceipt = receipts.length;
    const common = {send, provider, owner, safe, curator, primary, standby, trader, infrastructure, arm, launch, index};
    console.log(profile.label, arm, launchProfile.label);
    const market = await commission(common);
    const launchRows = receipts.slice(firstReceipt);
    const onboarding = totals(launchRows);
    let selectedRoute;
    if (process.env.DAIBOON_ROUTE_SDK_DIR) {
      const {probeSelected} = await import('./selected-route.mjs');
      const start = await provider.getBlock('latest');
      const snapshot = await provider.send('evm_snapshot', []);
      try {
        selectedRoute = await probeSelected({provider, holder:trader, profile, asset:launch.config.asset, poolKey:market.key,
          assetCapital:launch.assetCapital, quoteCapital:launch.quoteCapital, arm, forkRpcUrl:provider._getConnection().url,
          market, launch});
      } finally {
        assert.equal(await provider.send('evm_revert', [snapshot]), true);
        assert.equal((await provider.getBlock('latest')).hash, start.hash);
      }
    }
    const operations = await operate({...common, market});
    launches.push({
      label:launchProfile.label, poolId:market.poolId, poolKey:market.key, vault:market.vault.target, escrow:market.escrow.target,
      launch, onboarding, pool:market.openingPool, launchReceipt:market.launchReceipt, reserve:market.reserve, operations, selectedRoute,
      receipts:receipts.slice(firstReceipt).map(row => row.receipt.transactionHash),
    });
  }
  assert.equal(await infrastructure.directory.count(), BigInt(launches.length));
  assert.equal(new Set(launches.map(launch => launch.poolId)).size, launches.length);
  return {launches, oneTime:totals(receipts.filter(row => row.group === 'infrastructure')), receipts};
}

function match(arms) {
  return arms.stock.launches.map((stock, index) => {
    const improved = arms.improved.launches[index];
    assert.deepEqual(stock.pool, improved.pool);
    assert.deepEqual(stock.reserve, improved.reserve);
    assert.deepEqual(stock.operations.paid, improved.operations.paid);
    assert.deepEqual(stock.operations.recovered, improved.operations.recovered);
    assert.equal(stock.operations.unused, improved.operations.unused);
    const amounts = rows => rows.map(({currencyIn, currencyOut, debit, credit, liquidity, tick, sqrtPriceX96, fee}) =>
      ({currencyIn, currencyOut, debit, credit, liquidity, tick, sqrtPriceX96, fee}));
    assert.deepEqual(amounts(stock.operations.trades), amounts(improved.operations.trades));
    return {label:stock.label, stock:stock.onboarding, improved:improved.onboarding, pool:stock.pool,
      trades:amounts(stock.operations.trades), reserve:stock.reserve, paid:stock.operations.paid,
      returnedReserve:stock.operations.unused, recovery:stock.operations.recovered,
      bandProbe:{stock:stock.operations.bandProbe.receipt, improved:improved.operations.bandProbe.receipt,
        stockActiveLiquidity:stock.operations.bandProbe.after.activeLiquidity,
        improvedActiveLiquidity:improved.operations.bandProbe.after.activeLiquidity}};
  });
}

async function run(name, output) {
  const profile = profiles[name];
  assert.ok(profile, 'Unknown treasury profile ' + name);
  const data = await withFork(profile, async ({upstream, provider, pin, signers, owners}) => {
    const [curator,,, trader] = signers;
    const fixtureReceipts = [];
    const send = makeRecorder(provider, fixtureReceipts);
    const context = await readContext(profile, upstream, provider);
    for (const owner of owners) assert.ok(!context.authorization.owners.includes(owner.address));
    const safe = await createSafe(send, curator, owners, profile.threshold);
    assert.notEqual(safe.address.toLowerCase(), profile.treasury);
    const funding = await acquireFixtureFunds(send, profile, context, provider, curator, trader, safe.address);
    const opening = await provider.getBlock('latest');
    const args = {provider, profile, context, signers, safe, fixtureTimestamp:opening.timestamp};
    const arms = {};
    const requested = process.env.DAIBOON_TREASURY_ARM;
    for (const arm of requested ? [requested] : ['stock','improved']) {
      assert.ok(['stock','improved'].includes(arm));
      assert.equal((await provider.getBlock('latest')).hash, opening.hash);
      const snapshot = await provider.send('evm_snapshot', []);
      try {
        arms[arm] = await runArm({...args, arm});
      } finally {
        assert.equal(await provider.send('evm_revert', [snapshot]), true);
      }
    }
    const comparison = requested ? null : match(arms);
    const build = Object.fromEntries(Object.values(artifactNames).filter(artifactName => artifactName !== artifactNames.bonus)
      .map(artifactName => [artifactName, keccak256(upgradeArtifact(artifactName).bytecode.object)]));
    return {schemaVersion:1, mode:'synthetic-wallets-on-isolated-fork', network:{publicChainId:1, localSigningChainId:31337,
      client:await provider.send('web3_clientVersion', []), executionRules:'Cancun'}, build,
      profile:name, capturedAt:new Date().toISOString(), publicPin:{number:pin.number, hash:pin.hash, timestamp:pin.timestamp},
      forkCheckpoint:{number:opening.number, hash:opening.hash, timestamp:opening.timestamp},
      publicContext:context, syntheticSafe:{address:safe.address, approvedOwners:safe.approvedOwners, threshold:profile.threshold},
      originalFundingTokenAcquisitions:funding, fixtureReceipts, arms, comparison};
  });
  mkdirSync(dirname(output), {recursive:true});
  const evidence = json(data) + '\n';
  writeFileSync(output, output.endsWith('.gz') ? gzipSync(evidence) : evidence);
  console.log(name, 'wrote', output);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [profile, destination] = process.argv.slice(2);
    assert.ok(profile && destination, 'Usage: node tests/adoption/treasury-upgrade/run.mjs <fluence|vitadao> <output.json[.gz]>');
    await run(profile, resolve(destination));
  } catch (error) {
    for (let cause = error; cause; cause = cause.cause) {
      console.error(String(cause.shortMessage ?? cause.message).slice(0, 1200));
      if (cause.data) console.error('revert data:', cause.data);
      if (cause.receipt) console.error('receipt:', cause.receipt.hash, cause.receipt.status);
    }
    process.exitCode = 1;
  }
}
