import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  AbiCoder, Contract, ContractFactory, getCreate2Address, id, keccak256, parseEther,
  solidityPackedKeccak256, toBeHex, zeroPadValue,
} from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {artifact} from '../../../commissioning-runtime/artifacts.mjs';
import {addresses as a} from './profiles.mjs';
import {poolKeyType, referenceState, token} from './routes.mjs';

const q96 = 2n ** 96n;
const flags = 0x2ac0n;
const coder = AbiCoder.defaultAbiCoder();
export const gas = {gasLimit:8_000_000};
export const artifactNames = {
  factory:'BandedIssuerMarketFactory',
  vault:'BandedIssuerVault',
  bonus:'ServicePerformanceEscrow',
};

export function upgradeArtifact(name) {
  return JSON.parse(readFileSync(new URL('../../../contracts/out/' + name + '.sol/' + name + '.json', import.meta.url)));
}

export async function deploy(send, signer, spec, label, group, args = []) {
  const contract = await new ContractFactory(spec.abi, spec.bytecode.object, signer).deploy(...args, gas);
  await send(label, group, contract.deploymentTransaction());
  return contract;
}

function mining(factory, initHash, safe, start) {
  for (let candidate = start; candidate < start + 2_000_000; candidate++) {
    const salt = zeroPadValue(toBeHex(candidate), 32);
    const domainSalt = safe ? solidityPackedKeccak256(['address','bytes32'], [safe, salt]) : salt;
    const hook = getCreate2Address(factory, domainSalt, initHash);
    if (BigInt(hook) % 0x4000n === flags) return {hook, salt};
  }
  throw new Error('No salt matches the required hook permissions');
}

export async function prepare(prerequisites, market, reference, profile, timestamp, {fee = market.fee, guarded = false} = {}) {
  const spacing = 60;
  const centre = Math.round(reference.reference.tick / spacing) * spacing;
  const lower = centre - 2400;
  const upper = centre + 2400;
  const band = {lower:centre - 1200, upper:centre + 1200};
  const [currency0, currency1] = [market.asset, profile.quote].sort();
  const assetFirst = currency0 === market.asset;
  const amount0 = assetFirst ? reference.assetCapital : reference.quoteCapital;
  const amount1 = assetFirst ? reference.quoteCapital : reference.assetCapital;
  const [sqrtLower, sqrtUpper] = await Promise.all([prerequisites.lens.sqrtAtTick(lower), prerequisites.lens.sqrtAtTick(upper)]);
  const price = reference.reference.sqrtPriceX96;
  const liquidity0 = (amount0 * 9n / 10n) * (price * sqrtUpper / q96) / (sqrtUpper - price);
  const liquidity1 = (amount1 * 9n / 10n) * q96 / (price - sqrtLower);
  const liquidity = liquidity0 < liquidity1 ? liquidity0 : liquidity1;
  assert.ok(liquidity > 0n);
  band.liquidityFloor = liquidity * 3n / 4n;
  const start = timestamp + 600;
  const end = start + 3600;
  const config = {asset:market.asset, quote:profile.quote, tickSpacing:spacing, minimumTick:centre - 4800,
    maximumTick:centre + 4800, liquidityLimit:liquidity * 3n, minimumFunding0:amount0,
    minimumFunding1:amount1, budget:reference.quoteCapital / 2n, validUntil:end + 3600, minFee:500, maxFee:10000};
  const launchReference = guarded ? {
    factory:a.v3Factory, pool:market.pool, poolFee:market.fee, anchorSqrtPriceX96:price, maxDriftBps:50, deadline:start + 120,
  } : null;
  return {config, band, lower, upper, liquidity, price, currency0, currency1, start, end, fee, launchReference,
    priceReference:reference.reference,
    amount0, amount1, assetCapital:reference.assetCapital, quoteCapital:reference.quoteCapital,
    retainer:parseEther(profile.retainer)};
}

export async function refreshReference(provider, market, quote, capital) {
  const head = await provider.getBlock('latest');
  const reference = await referenceState(provider, market, quote, head.number);
  return {...capital, reference:{...reference, block:head.number, blockHash:head.hash, timestamp:head.timestamp}};
}

export async function platform(send, curator, primary, standby, arm) {
  const registry = await deploy(send, curator, artifact('OperatorRegistry'), 'Deploy operator registry', 'infrastructure', [await curator.getAddress()]);
  const lens = await deploy(send, curator, artifact('MarketLens'), 'Deploy V14 market lens', 'infrastructure', [a.manager]);
  const directory = await deploy(send, curator, artifact('MarketDirectory'), 'Deploy V14 indexed directory', 'infrastructure',
    [await curator.getAddress(), a.manager]);
  const factory = arm === 'stock'
    ? await deploy(send, curator, artifact('HookFactory'), 'Deploy stock hook deployer', 'infrastructure')
    : await deploy(send, curator, upgradeArtifact(artifactNames.factory), 'Deploy reusable issuer market factory', 'infrastructure',
      [a.manager, registry.target]);
  for (const operator of [primary, standby]) {
    await send('Approve fixture provider in registry', 'infrastructure', registry.setApproved(await operator.getAddress(), true, gas));
  }
  return {registry, lens, directory, factory};
}

async function nextHook(provider, factory, initHash, safe, nonce) {
  const start = nonce * 2_000_000;
  const match = mining(factory, initHash, safe, start);
  assert.equal(await provider.getCode(match.hook), '0x', 'Choose an unused launch salt');
  return match;
}

async function register({send, provider, owner, safe, curator, infrastructure, arm, launch, index, hookArtifact}) {
  const {factory, registry} = infrastructure;
  const {config, band, currency0, currency1} = launch;
  let hook;
  let vault;
  if (arm === 'stock') {
    const hookSpec = hookArtifact ?? artifact('MandateHook');
    const initCode = (await new ContractFactory(hookSpec.abi, hookSpec.bytecode.object, curator)
      .getDeployTransaction(a.manager, await curator.getAddress(), config.quote)).data;
    const match = await nextHook(provider, factory.target, keccak256(initCode), null, index);
    await send('Curator deploys dedicated mandate hook', 'market-dependencies', factory.deploy(match.salt, initCode, gas));
    hook = new Contract(match.hook, hookSpec.abi, curator);
    const key = [currency0, currency1, 0x800000, config.tickSpacing, hook.target];
    vault = await deploy(send, curator, artifact('IssuerVault'), 'Curator deploys dedicated issuer vault', 'market-dependencies',
      [a.manager, safe.address, registry.target, key, config.minimumTick, config.maximumTick, config.liquidityLimit,
        config.minimumFunding0, config.minimumFunding1]);
    await send('Curator registers the new pool mandate', 'market-dependencies',
      hook.registerPool(key, vault.target, config.budget, config.validUntil, config.minFee, config.maxFee, gas));
  } else {
    const {hook:prediction, salt} = await nextHook(provider, factory.target, await factory.hookInitCodeHash(config.quote),
      safe.address, index);
    assert.equal(await factory.predictHook(safe.address, config.quote, salt), prediction);
    const row = await owner('Synthetic Safe deploys and registers its own market', 'market-dependencies', factory,
      'deployAndRegister', [config, band, salt]);
    const topic = factory.interface.getEvent('MarketRegistered').topicHash;
    const event = row.receipt.logs.find(log => log.address.toLowerCase() === factory.target.toLowerCase() && log.topics[0] === topic);
    assert.ok(event, 'Missing factory MarketRegistered log');
    const registered = factory.interface.parseLog(event).args;
    assert.equal(registered.issuer, safe.address);
    assert.equal(registered.hook, prediction);
    hook = new Contract(prediction, artifact('MandateHook').abi, curator);
    vault = new Contract(registered.vault, upgradeArtifact(artifactNames.vault).abi, curator);
    assert.equal(await vault.poolId(), registered.poolId);
  }
  const poolId = await vault.poolId();
  const key = [currency0, currency1, 0x800000, config.tickSpacing, hook.target];
  assert.equal(keccak256(coder.encode([poolKeyType], [key])), poolId);
  assert.equal(await vault.issuer(), safe.address);
  assert.equal((await hook.policies(poolId)).budget, config.budget);
  return {vault, hook, key, poolId};
}

export async function commission(args) {
  const {send, provider, owner, safe, curator, primary, standby, infrastructure, launch, index} = args;
  const {directory, lens} = infrastructure;
  const {vault, hook, key, poolId} = await register(args);
  const escrow = await deploy(send, curator, artifact('ServiceEscrow'), 'Deploy separate fixed service escrow', 'market-dependencies',
    [safe.address, launch.config.quote]);
  const group = 'onboarding';
  for (const [currency, amount] of [[launch.currency0, launch.amount0], [launch.currency1, launch.amount1]]) {
    await owner('Approve inventory only', group, token(currency, curator), 'approve', [vault.target, amount]);
    await owner('Fund issuer vault inventory', group, vault, 'fund', [currency, amount]);
  }
  await owner('Approve fixed compensation separately', group, token(launch.config.quote, curator), 'approve',
    [escrow.target, launch.retainer]);
  await owner('Fund fixed compensation separately', group, escrow, 'fund', [launch.retainer]);
  await owner('Bind escrow controller', group, escrow, 'setController', [vault.target]);
  const primaryRetainer = launch.retainer * 4n / 5n;
  await owner('Reserve primary fixed compensation', group, escrow, 'createAgreement',
    [poolId, await primary.getAddress(), primaryRetainer, launch.start, launch.end]);
  await owner('Reserve standby fixed compensation', group, escrow, 'createAgreement',
    [poolId, await standby.getAddress(), launch.retainer - primaryRetainer, launch.start, launch.end]);
  await owner('Configure primary service', group, vault, 'configureService', [escrow.target, 0]);
  await owner('Propose primary operator', group, vault, 'proposeOperator', [await primary.getAddress()]);
  await owner('Propose standby operator', group, vault, 'proposeFallback', [await standby.getAddress(), 1]);
  await send('Primary accepts fixed compensation', group, escrow.connect(primary).acceptAgreement(0, gas));
  await send('Primary accepts exact terms', group, vault.connect(primary).acceptOperator(gas));
  await send('Standby accepts fixed compensation', group, escrow.connect(standby).acceptAgreement(1, gas));
  await send('Standby accepts exact terms', group, vault.connect(standby).acceptFallback(gas));
  assert.equal(await escrow.reserved(), launch.retainer);
  const reserve = {amount:launch.retainer, balance:await token(launch.config.quote, curator).balanceOf(escrow.target),
    primary:primaryRetainer, standby:launch.retainer - primaryRetainer};
  assert.equal(reserve.amount, reserve.balance);
  await provider.send('evm_setNextBlockTimestamp', [launch.start + 5]);
  const guarded = launch.launchReference;
  const launchRow = guarded
    ? await owner('Launch at guarded canonical V3 reference', group, vault, 'launchAtV3Reference', [launch.fee, [
      guarded.factory, guarded.pool, guarded.poolFee, guarded.anchorSqrtPriceX96, guarded.maxDriftBps, guarded.deadline,
    ]])
    : await owner('Launch approved market', group, vault, 'launch', [launch.price, launch.fee]);
  const initialized = await lens.poolState(key);
  if (guarded) {
    const block = Number(launchRow.receipt.blockNumber);
    const reference = await referenceState(provider, {pool:guarded.pool, asset:launch.config.asset, fee:guarded.poolFee}, launch.config.quote, block);
    assert.equal(initialized.sqrtPriceX96, reference.sqrtPriceX96);
  } else assert.equal(initialized.sqrtPriceX96, launch.price);
  await send('Place identical initial provider inventory', group, vault.connect(primary).modifyPositions(
    [[launch.lower, launch.upper, launch.liquidity, launch.amount0, launch.amount1, 0, 0]], gas));
  const configHash = keccak256(coder.encode(['bytes32', 'uint256'], [poolId, index]));
  await send('Publish standard directory entry', group, directory.register(id('market-' + index), launch.config.asset,
    vault.target, escrow.target, configHash, gas));
  const opening = await lens.poolState(key);
  const openingPool = {liquidity:opening.liquidity, sqrtPriceX96:opening.sqrtPriceX96, tick:opening.tick,
    fee:opening.lpFee, protocolFee:opening.protocolFee};
  assert.equal(openingPool.liquidity, launch.liquidity);
  assert.equal(openingPool.sqrtPriceX96, initialized.sqrtPriceX96);
  assert.equal(openingPool.protocolFee, 0n);
  return {vault, hook, key, poolId, escrow, reserve, openingPool, launchReceipt:launchRow.receipt.transactionHash};
}
