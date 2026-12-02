import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { artifact } from '../../../commissioning-runtime/artifacts.mjs';
import {
  Contract, ContractFactory, JsonRpcProvider, Wallet, ZeroAddress, concat, getBytes, getCreate2Address, hexlify,
  keccak256, toBeHex, zeroPadValue,
} from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { foundryBinary } from '../../../contracts/scripts/foundry-path.mjs';
import {
  issuerMarketBuild, prepareFactoryDeployment, prepareGuardedLaunch, prepareMarketRegistration,
} from '../../../contracts/scripts/issuer-market.mjs';

const { values: { out, transient } } = parseArgs({ options: { out: { type: 'string' }, transient: {type:'boolean'} } });
const release = new URL('../../../runtime-v14/', import.meta.url);
const gasLimit = 8_000_000;
const million = 1_000_000n;
const json = value => JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() : item, 2);
const escrowAbi = artifact('ServiceEscrow').abi;
const vaultAbi = artifact('IssuerVault').abi;
const hookAbi = artifact('MandateHook').abi;
const localSafeAbi = [
  'function getOwners() view returns (address[])', 'function getThreshold() view returns (uint256)',
  'function nonce() view returns (uint256)',
  'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns (bytes32)',
  'function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) payable returns (bool)',
  'event ExecutionSuccess(bytes32 indexed txHash,uint256 payment)',
];

async function deploy(signer, build, args = []) {
  const contract = await new ContractFactory(build.abi, build.bytecode.object, signer).deploy(...args, { gasLimit });
  const receipt = await contract.deploymentTransaction().wait();
  assert.equal(receipt.status, 1);
  return { contract, receipt };
}

function event(receipt, contract, name) {
  const topicHash = contract.interface.getEvent(name).topicHash;
  const logs = receipt.logs.filter(log => log.address === contract.target && log.topics[0] === topicHash);
  assert.equal(logs.length, 1, `Expected one ${name} event`);
  return contract.interface.parseLog(logs[0]).args;
}

function measurement(receipt, action) {
  assert.equal(receipt.status, 1);
  return { action, from: receipt.from, to: receipt.to, gas: receipt.gasUsed, hash: receipt.hash, blockHash: receipt.blockHash };
}

async function releaseSafeArtifact(name, abi) {
  const manifest = JSON.parse(await readFile(new URL('source-manifest.json', release), 'utf8'));
  const source = `operator-desk/safe-artifacts/${name}.hex`;
  const python = process.env.DAIBOON_V14_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const { stdout: bytes } = await promisify(execFile)(python, ['-c',
    'import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))',
    fileURLToPath(new URL('source.bundle', release)), source], { encoding: 'buffer', windowsHide: true });
  assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.files[source]);
  const hex = bytes.toString().trim();
  return { abi, bytecode: { object: hex.startsWith('0x') ? hex : `0x${hex}` } };
}

async function createSafe(relayer) {
  const [safeBuild, proxyBuild] = await Promise.all([
    releaseSafeArtifact('Safe', [...localSafeAbi, 'function setup(address[],uint256,address,bytes,address,address,uint256,address)']),
    releaseSafeArtifact('SafeProxyFactory', ['function createProxyWithNonce(address,bytes,uint256) returns (address)',
      'event ProxyCreation(address indexed proxy,address singleton)']),
  ]);
  const { contract: singleton } = await deploy(relayer, safeBuild);
  const { contract: proxyFactory } = await deploy(relayer, proxyBuild);
  const owners = [Wallet.createRandom(), Wallet.createRandom(), Wallet.createRandom()]
    .sort((a, b) => a.address.toLowerCase().localeCompare(b.address.toLowerCase()));
  const setup = singleton.interface.encodeFunctionData('setup', [owners.map(owner => owner.address), 2, ZeroAddress, '0x',
    ZeroAddress, ZeroAddress, 0, ZeroAddress]);
  const proxyTx = await (await proxyFactory.createProxyWithNonce(singleton.target, setup, 0, { gasLimit })).wait();
  const treasury = event(proxyTx, proxyFactory, 'ProxyCreation').proxy;
  const safe = new Contract(treasury, localSafeAbi, relayer);
  assert.equal(await safe.getThreshold(), 2n);
  assert.deepEqual([...await safe.getOwners()], owners.map(owner => owner.address));

  async function execute(transaction) {
    const nonce = await safe.nonce();
    const args = [transaction.to, transaction.value ?? 0, transaction.data, transaction.operation ?? 0, 0, 0, 0,
      ZeroAddress, ZeroAddress];
    const digest = await safe.getTransactionHash(...args, nonce);
    const signatures = concat(owners.slice(0, 2).map(owner => owner.signingKey.sign(digest).serialized));
    const receipt = await (await safe.execTransaction(...args, signatures, { gasLimit })).wait();
    assert.equal(event(receipt, safe, 'ExecutionSuccess').txHash, digest);
    assert.equal(await safe.nonce(), nonce + 1n);
    return receipt;
  }

  return { issuer: treasury, execute };
}

async function deployLegacyHook(curator, factory, manager, quote) {
  const { data } = await new ContractFactory(hookAbi, artifact('MandateHook').bytecode.object)
    .getDeployTransaction(manager, await curator.getAddress(), quote);
  const hash = keccak256(data);
  for (let i = 0n; ; ++i) {
    const salt = toBeHex(i, 32);
    const address = getCreate2Address(factory.target, salt, hash);
    if ((BigInt(address) & 0x3fffn) !== 0x2ac0n || await curator.provider.getCode(address) !== '0x') continue;
    const receipt = await (await factory.deploy(salt, data, { gasLimit })).wait();
    assert.equal(event(receipt, factory, 'Deployed').deployed, address);
    return { hook: new Contract(address, hookAbi, curator), receipt };
  }
}

async function compare(provider) {
  const [curator, eoa, primary, standby, relayer] = await Promise.all([0, 1, 2, 3, 4].map(index => provider.getSigner(index)));
  const [curatorAddress, primaryAddress, standbyAddress, eoaAddress] = await Promise.all(
    [curator, primary, standby, eoa].map(signer => signer.getAddress()));
  const safe = await createSafe(relayer);
  const { contract: manager } = await deploy(curator, artifact('PoolManager'), [curatorAddress]);
  const { contract: registry } = await deploy(curator, artifact('OperatorRegistry'), [curatorAddress]);
  const { contract: asset } = await deploy(curator, artifact('DemoERC20'), ['Issuer asset', 'ASSET', 6]);
  const { contract: quote } = await deploy(curator, artifact('DemoERC20'), ['Quote token', 'QUOTE', 6]);
  const { contract: legacyFactory, receipt: legacyFactoryReceipt } = await deploy(curator, artifact('HookFactory'));
  await (await registry.setApproved(primaryAddress, true)).wait();
  await (await registry.setApproved(standbyAddress, true)).wait();
  const now = (await provider.getBlock('latest')).timestamp;
  const config = { asset: asset.target, quote: quote.target, tickSpacing: 60, minimumTick: -12_000, maximumTick: 12_000,
    liquidityLimit: 1_000_000n * million, minimumFunding0: 100_000n * million, minimumFunding1: 100_000n * million,
    budget: 20_000n * million, validUntil: now + 86400, minFee: 500, maxFee: 20_000 };
  const baseProfile = { chainId: 31337, manager: manager.target, registry: registry.target };
  const result = { chainId: 31337, compareStage: 'Hook and vault deployment plus hook policy registration',
    setup: { curatedHookFactory: measurement(legacyFactoryReceipt, 'Deploy generic CREATE2 factory') },
    curated: [], standardSafe: [], standardEOA: [], bandedSafe: [] };

  for (let i = 0; i < 2; i++) {
    const { hook, receipt: hookReceipt } = await deployLegacyHook(curator, legacyFactory, manager.target, quote.target);
    const key = [[asset.target, quote.target].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1),
      [0x800000, config.tickSpacing, hook.target]].flat();
    const { contract: vault, receipt: vaultReceipt } = await deploy(curator, artifact('IssuerVault'), [manager.target,
      safe.issuer, registry.target, key, config.minimumTick, config.maximumTick, config.liquidityLimit,
      config.minimumFunding0, config.minimumFunding1]);
    const registration = [key, vault.target, config.budget, config.validUntil, config.minFee, config.maxFee];
    const calldata = hook.interface.encodeFunctionData('registerPool', registration);
    await assert.rejects(provider.call({ from: safe.issuer, to: hook.target, data: calldata }));
    const receipt = await (await hook.registerPool(...registration)).wait();
    const registered = event(receipt, hook, 'Registered');
    assert.equal(registered.issuer, safe.issuer);
    result.curated.push({ issuer: safe.issuer, poolId: registered.poolId, hook: hook.target, vault: vault.target,
      transactions: [measurement(hookReceipt, 'Curator deploys hook'), measurement(vaultReceipt, 'Curator deploys vault'),
        measurement(receipt, 'Curator registers mandate')],
      dedicatedGas: hookReceipt.gasUsed + vaultReceipt.gasUsed + receipt.gasUsed, reusableHookGas: vaultReceipt.gasUsed + receipt.gasUsed });
  }

  async function deployVariant(variant) {
    const profile = { ...baseProfile, variant };
    const { transaction } = await prepareFactoryDeployment(profile);
    const receipt = await (await relayer.sendTransaction({ ...transaction, gasLimit })).wait();
    result.setup[variant] = measurement(receipt, `Deploy ${variant} issuer market factory`);
    return { ...profile, factory: receipt.contractAddress };
  }

  async function register(profile, issuer, send, band, expectedVersion = band ? 'banded-v2' : 'standard') {
    const build = await issuerMarketBuild(profile.variant);
    const plan = await prepareMarketRegistration(provider, profile, { ...config, issuer, ...(band ? { band } : {}) });
    assert.equal(plan.buildVersion, expectedVersion);
    const receipt = await send(plan.transaction);
    const factory = new Contract(profile.factory, build.factory.abi, provider);
    const registered = event(receipt, factory, 'MarketRegistered');
    const vault = new Contract(registered.vault, vaultAbi, provider);
    const hook = new Contract(registered.hook, hookAbi, provider);
    assert.equal(registered.issuer, issuer);
    assert.equal(registered.hook, plan.hook);
    assert.equal(await hook.curator(), profile.factory);
    assert.equal(await vault.issuer(), issuer);
    assert.equal(await vault.poolId(), registered.poolId);
    const policy = await hook.policies(registered.poolId);
    assert.equal(policy.issuer, issuer);
    assert.equal(policy.vault, registered.vault);
    assert.equal(policy.budget, config.budget);
    assert.equal(policy.initialized, false);
    return { issuer, poolId: registered.poolId, hook: registered.hook, vault: registered.vault, salt: plan.salt,
      transaction: measurement(receipt, 'Issuer authorizes hook and vault creation and mandate registration') };
  }

  const standard = await deployVariant('standard');
  for (let i = 0; i < 2; i++) {
    result.standardSafe.push(await register(standard, safe.issuer, safe.execute));
    result.standardEOA.push(await register(standard, eoaAddress, async ({ to, value, data }) =>
      (await eoa.sendTransaction({ to, value, data, gasLimit })).wait()));
  }
  const banded = await deployVariant('banded');
  const band = { lower: -6000, upper: 6000, liquidityFloor: 100_000n * million };
  result.bandedSafe.push(await register(banded, safe.issuer, safe.execute, band));
  const all = [...result.curated, ...result.standardSafe, ...result.standardEOA, ...result.bandedSafe];
  if (transient) {
    const optimized = await deployVariant('banded-transient');
    result.transientSafe = await register(optimized, safe.issuer, safe.execute, band, 'banded-transient');
    all.push(result.transientSafe);
    await assert.rejects(prepareMarketRegistration(provider,{...optimized,variant:'banded'},
      {...config,issuer:safe.issuer,band}), /factory runtime/);
  }
  assert.equal(new Set(all.map(item => item.poolId)).size, all.length);

  const selected = transient ? result.transientSafe : result.standardSafe[1];
  const vault = new Contract(selected.vault, vaultAbi, provider);
  const hook = new Contract(selected.hook, hookAbi, provider);
  const { contract: escrow } = await deploy(relayer, { abi: escrowAbi, bytecode: artifact('ServiceEscrow').bytecode }, [safe.issuer, quote.target]);
  const originalAsset = 100_000n * million;
  const originalQuote = 103_000n * million;
  await (await asset.mint(safe.issuer, originalAsset)).wait();
  await (await quote.mint(safe.issuer, originalQuote)).wait();
  const recorded = [];
  async function act(contract, method, args, signer = null) {
    const receipt = signer ? await (await contract.connect(signer)[method](...args)).wait()
      : await safe.execute({ to: contract.target, data: contract.interface.encodeFunctionData(method, args) });
    recorded.push(measurement(receipt, method));
  }
  await act(asset, 'approve', [vault.target, originalAsset]);
  await act(quote, 'approve', [vault.target, originalAsset]);
  await act(vault, 'fund', [asset.target, originalAsset]);
  await act(vault, 'fund', [quote.target, originalAsset]);
  await act(quote, 'approve', [escrow.target, originalQuote - originalAsset]);
  await act(escrow, 'fund', [originalQuote - originalAsset]);
  await act(escrow, 'setController', [vault.target]);
  const serviceStart = (await provider.getBlock('latest')).timestamp + 3600;
  await act(escrow, 'createAgreement', [selected.poolId, primaryAddress, 2400n * million, serviceStart, serviceStart + 7200]);
  await act(escrow, 'createAgreement', [selected.poolId, standbyAddress, 600n * million, serviceStart, serviceStart + 7200]);
  await act(escrow, 'acceptAgreement', [0], primary);
  await act(escrow, 'acceptAgreement', [1], standby);
  await act(vault, 'configureService', [escrow.target, 0]);
  await act(vault, 'proposeOperator', [primaryAddress]);
  await act(vault, 'proposeFallback', [standbyAddress, 1]);
  await act(vault, 'acceptOperator', [], primary);
  await act(vault, 'acceptFallback', [], standby);
  await provider.send('evm_setNextBlockTimestamp', [serviceStart]);
  await provider.send('evm_mine', []);
  await act(vault, 'launch', [2n ** 96n, 3000]);
  await act(vault, 'modifyPositions', [[[-6000, 6000, 300_000n * million, originalAsset, originalAsset, 0, 0]]], primary);
  assert.equal(await vault.operator(), primaryAddress);
  if (transient) {
    const {contract:router} = await deploy(curator,artifact('DemoSwapRouter'),[manager.target]);
    const exact = 25n * million;
    await (await asset.mint(eoaAddress,exact)).wait();
    await (await asset.connect(eoa).approve(router.target,exact)).wait();
    const zeroForOne = BigInt(asset.target) < BigInt(quote.target);
    const limit = zeroForOne ? 4295128740n : 1461446703485210103287273052203988822378723970341n;
    const before = await quote.balanceOf(eoaAddress);
    const receipt = await (await router.connect(eoa).swap([...(await vault.key())],[zeroForOne,-exact,limit],
      exact,24n*million,serviceStart+100,{gasLimit})).wait();
    const earned = (await quote.balanceOf(eoaAddress)) - before;
    assert.equal(event(receipt,hook,'FlowAccounted').quoteDelta,earned);
    assert.equal((await hook.policies(selected.poolId)).netOutflow,earned);
    result.transientHolderSale = {credited:earned,transaction:measurement(receipt,'Holder sells through the optimized pool')};
  }
  await provider.send('evm_setNextBlockTimestamp', [serviceStart + 120]);
  await act(vault, 'activateFallback', []);
  assert.equal(await vault.operator(), standbyAddress);
  await act(vault, 'setFee', [4000], standby);
  await act(hook, 'setPaused', [selected.poolId, true]);
  await act(vault, 'closeAllPositions', [1, 1]);
  const [assetAtVault, quoteAtVault] = await Promise.all([asset.balanceOf(vault.target), quote.balanceOf(vault.target)]);
  await act(vault, 'withdraw', [asset.target, assetAtVault, safe.issuer]);
  await act(vault, 'withdraw', [quote.target, quoteAtVault, safe.issuer]);
  assert.equal(await vault.totalLiquidity(), 0n);
  assert.equal(await asset.balanceOf(vault.target), 0n);
  assert.equal(await quote.balanceOf(vault.target), 0n);
  await provider.send('evm_setNextBlockTimestamp', [serviceStart + 240]);
  await act(vault, 'revokeOperator', []);
  const available = await quote.balanceOf(escrow.target) - await escrow.reserved();
  await act(escrow, 'refundUnreserved', [available]);
  const claims = await Promise.all([escrow.earned(0), escrow.earned(1)]);
  assert.ok(claims.every(amount => amount > 0n));
  assert.equal(await quote.balanceOf(escrow.target), claims[0] + claims[1]);
  await act(escrow, 'claim', [0], primary);
  await act(escrow, 'claim', [1], standby);
  assert.equal(await quote.balanceOf(escrow.target), 0n);
  result[transient ? 'transientSafeLifecycle' : 'standardSafeLifecycle'] = { poolId: selected.poolId, receipts: recorded, inventoryReturned: { assetAtVault, quoteAtVault },
    service: { refund: available, primary: claims[0], standby: claims[1] } };

  // The two factory runtimes are identical. Link the retained original deployer
  // at the factory's child address to reproduce the first banded deployment.
  const bandedBuild = await issuerMarketBuild('banded');
  const bandedFactory = new Contract(banded.factory, bandedBuild.factory.abi, provider);
  const deployerAddress = await bandedFactory.vaultDeployer();
  const legacyRuntime = getBytes((await readFile(new URL('banded-v1-deployer.hex', import.meta.url), 'utf8')).trim());
  const factoryWord = getBytes(zeroPadValue(banded.factory, 32));
  const factoryGetterOffset = 71;
  const factoryCallerOffset = 245;
  legacyRuntime.set(factoryWord, factoryGetterOffset);
  legacyRuntime.set(factoryWord, factoryCallerOffset);
  const prepareLegacy = () => prepareMarketRegistration(provider, banded, { ...config, issuer: safe.issuer, band });
  async function replaceDeployer(code) {
    await provider.send('anvil_setCode', [deployerAddress, hexlify(code)]);
    await provider.send('evm_mine', []);
  }

  const wrongFactory = legacyRuntime.slice();
  wrongFactory[factoryCallerOffset + factoryWord.length - 1] ^= 1;
  await replaceDeployer(wrongFactory);
  await assert.rejects(prepareLegacy, /vault deployer is bound to a different factory/);
  const unknownRuntime = legacyRuntime.slice();
  unknownRuntime[unknownRuntime.length - 1] ^= 1;
  await replaceDeployer(unknownRuntime);
  await assert.rejects(prepareLegacy, /vault deployer runtime does not match the selected local build/);
  await replaceDeployer(legacyRuntime);
  const originalBanded = await register(banded, safe.issuer, safe.execute, band, 'banded-v1');
  assert.notEqual(originalBanded.poolId, result.bandedSafe[0].poolId);
  await assert.rejects(prepareGuardedLaunch(provider, { ...banded, v3Factory: manager.target }, {
    issuer: safe.issuer, vault: originalBanded.vault, referencePool: quote.target, referenceFee: 500, fee: 3000,
    maxDriftBps: 25, deadline: (await provider.getBlock('latest')).timestamp + 300,
  }), /banded-v1 vault supports explicit-price launch/);
  result.bandedV1Safe = originalBanded;
  return result;
}

const listener = net.createServer();
await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
const { port } = listener.address();
await new Promise(resolve => listener.close(resolve));
const anvil = spawn(process.env.DAIBOON_V14_ANVIL || foundryBinary('anvil'),
  ['--host', '127.0.0.1', '--port', String(port), '--chain-id', '31337', '--hardfork', 'cancun', '--silent'],
  { stdio: 'ignore', windowsHide: true });
let startupError;
anvil.once('error', error => { startupError = error; });
const url = `http://127.0.0.1:${port}`;
const provider = new JsonRpcProvider(url, 31337, { staticNetwork: true, cacheTimeout: -1, pollingInterval: 100 });
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (startupError) throw startupError;
    assert.equal(anvil.exitCode, null);
    try {
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }), signal: AbortSignal.timeout(500) });
      ready = (await response.json()).result === '0x7a69';
      if (ready) break;
    } catch {}
    await delay(100);
  }
  assert.ok(ready && /anvil/i.test(await provider.send('web3_clientVersion', [])), 'Disposable private Anvil did not start');
  const summary = json(await compare(provider));
  if (out) await writeFile(out, `${summary}\n`, { flag: 'wx' });
  console.log(summary);
} catch (error) {
  console.error(error.stack ?? String(error));
  process.exitCode = 1;
} finally {
  provider.destroy();
  anvil.kill();
}
