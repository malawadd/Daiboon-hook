import { setTimeout as delay } from 'node:timers/promises';
import {
  Contract, ContractFactory, getCreateAddress, keccak256, parseEther, Transaction,
} from '../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { MIN_SQRT, MAX_SQRT } from '../commissioning-runtime/artifacts.mjs';
import {
  address, bind, call, check, creation, equalAddress, evidence, fundingOrder, hookDeployment,
  LIVE_CHAIN_ID, LIVE_EXPLORER, normalizedMarket, poolId, poolKey, positionLiquidity, readJson, ROLE_NAMES,
  saveJson, TOKEN_UNIT, verifyChain,
} from './primitives.mjs';

export const LIVE_ROLE_FUNDING = parseEther('0.0025');
export const LIVE_COST_LIMIT = parseEther('0.015');
const LIVE_RESERVE = parseEther('0.02');
const LIVE_MAX_FEE = 60_000_000n;
const L1_ORACLE = '0x420000000000000000000000000000000000000F';

export async function forecastLiveDeployment(provider, deployer, manager) {
  await verifyChain(provider, LIVE_CHAIN_ID, 'live', manager);
  const [balance, fees, code] = await Promise.all([provider.getBalance(deployer), provider.getFeeData(), provider.getCode(manager)]);
  check(code !== '0x', 'The canonical Base Sepolia PoolManager has no runtime code.');
  check(fees.maxFeePerGas !== null && fees.maxFeePerGas <= LIVE_MAX_FEE, 'Base Sepolia gas fees exceed the deployment ceiling.');
  const gasEnvelope = 30_000_000n * fees.maxFeePerGas;
  const l1Envelope = parseEther('0.002');
  const forecast = LIVE_ROLE_FUNDING * BigInt(ROLE_NAMES.length) + gasEnvelope + l1Envelope;
  check(forecast <= LIVE_COST_LIMIT && balance >= forecast + LIVE_RESERVE, 'The deployer does not have enough Base Sepolia ETH for the forecast and retained reserve.');
  return { balance, gasEnvelope, l1Envelope, forecast, gasPrice: fees.gasPrice, maxFeePerGas: fees.maxFeePerGas, managerCodeHash: keccak256(code) };
}

async function confirmed(provider, hash) {
  for (let count = 0; count < 120; count++) {
    const receipt = await provider.getTransactionReceipt(hash);
    if (receipt && (await provider.getBlock(receipt.blockNumber))?.hash === receipt.blockHash) return receipt;
    await delay(1500);
  }
  throw new Error(`Transaction ${hash} has no canonical receipt yet. Resume the original deployment to continue.`);
}

function fundingLabel(role) {
  return `Fund ${role} with Base Sepolia ETH`;
}

function ledgerCost(rows) {
  return rows.reduce((total, receipt) => total + (BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice) + BigInt(receipt.l1Fee ?? 0) + BigInt(receipt.nativeValue ?? 0)), 0n);
}

/** Persist the exact single deployment and resume transaction-by-transaction after interruption. */
export async function deployDemo({ provider, chainId, manager, signers, manifestPath, pendingPath, mode, market = {}, advanceClock, provisionInventory, explorer, issuerFactoryBuild }) {
  await verifyChain(provider, chainId, mode, manager);
  const roles = Object.fromEntries(await Promise.all(['deployer', ...ROLE_NAMES].map(async role => [role, address(await signers[role].getAddress())])));
  check(new Set(Object.values(roles).map(value => value.toLowerCase())).size === 5, 'Use independent deployer, issuer, primary, standby and trader accounts.');
  check(mode !== 'live' || (pendingPath && !market.asset && !market.quote && !advanceClock && !provisionInventory), 'Live deployments use the pinned test-token and public-chain workflow.');
  check(manifestPath, 'Configure a durable deployment manifest path.');
  const config = normalizedMarket(market);
  const externalAsset = market.asset && address(market.asset.address);
  const externalQuote = market.quote && address(market.quote.address);
  const assetDecimals = Number(market.asset?.decimals ?? 6);
  const quoteDecimals = Number(market.quote?.decimals ?? 6);
  const configKey = keccak256(new TextEncoder().encode(JSON.stringify({ config, externalAsset, externalQuote, assetDecimals, quoteDecimals })));
  const url = explorer ?? (mode === 'live' ? LIVE_EXPLORER : null);
  const code = await provider.getCode(manager);
  check(code !== '0x', 'The pinned PoolManager has no runtime code.');
  let record = await readJson(manifestPath, true);
  if (record) {
    const anchor = await provider.getBlock(record.anchorBlock);
    check(record.chainId === chainId && record.mode === mode && equalAddress(record.manager, manager)
      && record.configKey === configKey && anchor?.hash === record.anchorHash && keccak256(code) === record.contracts.manager.codeHash
      && Object.keys(roles).every(role => equalAddress(roles[role], record.roles[role])), 'The existing deployment belongs to different settings, signers or chain history.');
    if (record.status === 'active' && (!issuerFactoryBuild || record.contracts.issuerFactory)) return record;
  } else {
    if (mode === 'live') await forecastLiveDeployment(provider, roles.deployer, manager);
    const anchor = await provider.getBlock('latest');
    record = {
      schemaVersion: 1, chainId, mode, status: 'deploying', manager, explorer: url, roles, configKey,
      contracts: { manager: { artifact: 'PoolManager', address: manager, codeHash: keccak256(code) } },
      markets: [], receipts: [], anchorBlock: anchor.number, anchorHash: anchor.hash,
    };
    await saveJson(manifestPath, record);
  }
  const save = () => saveJson(manifestPath, record);
  const oracle = mode === 'live' ? new Contract(
    L1_ORACLE, ['function getL1Fee(bytes) view returns (uint256)'], provider,
  ) : null;

  async function send(label, role, transaction) {
    const prior = record.receipts.find(row => row.label === label);
    if (prior) {
      check(prior.status === 1 && (await provider.getBlock(prior.blockNumber))?.hash === prior.blockHash, `Receipt for ${label} is missing or has reverted. Inspect the recorded transaction.`);
      return prior;
    }
    let pending = pendingPath && await readJson(pendingPath, true);
    if (pending && record.receipts.some(row => row.transactionHash === pending.hash)) pending = null;
    check(!pending || pending.label === label, `Resolve the outstanding ${pending?.label} transaction before starting ${label}.`);
    if (!pending) {
      const signer = signers[role];
      const value = BigInt(transaction.value ?? 0);
      if (mode === 'live') {
        const tx = await signer.populateTransaction(transaction);
        check(BigInt(tx.chainId) === BigInt(chainId) && tx.maxFeePerGas <= LIVE_MAX_FEE, 'The signer has an unexpected chain ID or fee ceiling.');
        tx.gasLimit = tx.gasLimit * 13n / 10n + 2100n;
        const raw = await signer.signTransaction(tx);
        const parsed = Transaction.from(raw);
        check(equalAddress(parsed.from, roles[role]) && parsed.chainId === BigInt(LIVE_CHAIN_ID), 'Unexpected signer or wrong chain on the signed deployment transaction.');
        const l1Max = (await oracle.getL1Fee(raw)) * 2n;
        const maximum = tx.gasLimit * tx.maxFeePerGas + l1Max + value;
        check(ledgerCost(record.receipts) + maximum <= LIVE_COST_LIMIT, 'The deployment has reached its Base Sepolia ETH budget.');
        check(await provider.getBalance(roles[role]) >= maximum + (role === 'deployer' ? LIVE_RESERVE : 0n), `The ${role} has insufficient Base Sepolia ETH for this transaction.`);
        pending = { label, hash: parsed.hash, raw, nonce: parsed.nonce, value: value.toString() };
        await saveJson(pendingPath, pending);
      } else {
        const sent = await signer.sendTransaction(transaction);
        pending = { label, hash: sent.hash, value: value.toString() };
        if (pendingPath) await saveJson(pendingPath, pending);
      }
    }
    if (mode === 'live' && !await provider.getTransaction(pending.hash) && !await provider.getTransactionReceipt(pending.hash)) {
      check(await provider.getTransactionCount(roles[role], 'pending') <= pending.nonce, `The ${role} nonce changed while ${pending.hash} was outstanding. Inspect the original transaction.`);
      const expected = Transaction.from(pending.raw);
      check(expected.hash === pending.hash && expected.chainId === BigInt(LIVE_CHAIN_ID) && equalAddress(expected.from, roles[role]), 'The private pending journal contains a different signed transaction.');
      try {
        const result = await provider.broadcastTransaction(pending.raw);
        check(result.hash === pending.hash, 'The RPC returned a different hash for the signed packet.');
      } catch (error) {
        if (!await provider.getTransaction(pending.hash) && !await provider.getTransactionReceipt(pending.hash)) {
          // Some public RPCs have already admitted the packet but have not indexed it for reads yet.
          if (!/already known|already imported/i.test(error.shortMessage ?? '')) throw new Error(`Could not submit recorded transaction ${pending.hash} for ${label}. Resume using the original journal.`);
        }
      }
    }
    const receipt = await confirmed(provider, pending.hash);
    const rawReceipt = mode === 'live' ? await provider.send('eth_getTransactionReceipt', [receipt.hash]) : null;
    const row = { ...evidence(receipt, { label, role, chainId, explorer: url, l1Fee: rawReceipt?.l1Fee ? BigInt(rawReceipt.l1Fee) : undefined }), nativeValue: pending.value };
    record.receipts.push(row);
    await save();
    check(receipt.status === 1, `${label} reverted in ${receipt.hash}.`);
    return row;
  }

  async function deployment(name, artifactName, args, role, collection = record.contracts) {
    if (collection[name]) return collection[name].address;
    const row = await send(`Deploy ${name}`, role, await creation(artifactName, args));
    collection[name] = await definition(artifactName, row.contractAddress, row);
    await save();
    return row.contractAddress;
  }

  async function definition(artifact, deployed, row) {
    const runtime = await provider.getCode(deployed);
    check(runtime !== '0x', `${artifact} has no runtime code at its recorded address.`);
    return { artifact, address: deployed, codeHash: keccak256(runtime), blockNumber: row?.blockNumber, transactionHash: row?.transactionHash };
  }

  async function ensureIssuerFactory(registryAddress) {
    if (!issuerFactoryBuild || record.contracts.issuerFactory) return;
    const { factory, deployer } = await issuerFactoryBuild('standard');
    const request = await new ContractFactory(factory.abi, factory.bytecode.object).getDeployTransaction(manager, registryAddress);
    const row = await send('Deploy standard independent issuer market factory', 'deployer', request);
    const deployed = new Contract(row.contractAddress, factory.abi, provider);
    const [actualManager, actualRegistry, vaultDeployer] = await Promise.all([deployed.manager(), deployed.registry(), deployed.vaultDeployer()]);
    check(equalAddress(manager, actualManager) && equalAddress(registryAddress, actualRegistry)
      && equalAddress(vaultDeployer, getCreateAddress({ from: row.contractAddress, nonce: 1 })), 'The issuer factory is bound to an unexpected manager, registry or deployer.');
    for (const [artifact, build, deployedAddress] of [['IssuerMarketFactory', factory, row.contractAddress], ['IssuerVaultDeployer', deployer, vaultDeployer]]) {
      const bytecode = build.deployedBytecode;
      const mask = runtime => {
        const characters = runtime.toLowerCase().split('');
        for (const { start, length } of Object.values(bytecode.immutableReferences ?? {}).flat()) characters.fill('0', 2 + start * 2, 2 + (start + length) * 2);
        return characters.join('');
      };
      check(mask(await provider.getCode(deployedAddress)) === mask(bytecode.object), `${artifact} differs from the compiled standard runtime.`);
    }
    record.contracts.issuerFactory = { ...await definition('IssuerMarketFactory', row.contractAddress, row), vaultDeployer,
      vaultDeployerCodeHash: keccak256(await provider.getCode(vaultDeployer)) };
    if (mode === 'live') record.totalAuthorizedTestEthWei = ledgerCost(record.receipts).toString();
    await save();
  }

  if (record.status === 'active') {
    await ensureIssuerFactory(record.contracts.registry.address);
    return record;
  }

  if (mode === 'live') {
    for (const role of ROLE_NAMES) await send(fundingLabel(role), 'deployer', { to: roles[role], value: LIVE_ROLE_FUNDING });
  }
  const registry = bind(provider, 'OperatorRegistry', await deployment('registry', 'OperatorRegistry', [roles.deployer], 'deployer'));
  await ensureIssuerFactory(registry.target);
  const factory = bind(provider, 'HookFactory', await deployment('factory', 'HookFactory', [], 'deployer'));
  if (externalQuote && !record.contracts.quote) {
    record.contracts.quote = await definition('ERC20', externalQuote);
    await save();
  }
  const quote = bind(provider, externalQuote ? 'ERC20' : 'DemoERC20', await deployment('quote', 'DemoERC20', ['Daiboon Test Dollar', 'dUSD', 6], 'deployer'));
  const router = bind(provider, 'DemoSwapRouter', await deployment('router', 'DemoSwapRouter', [manager], 'deployer'));
  const lens = bind(provider, 'MarketLens', await deployment('lens', 'MarketLens', [manager], 'deployer'));
  for (const role of ['operator', 'standby']) {
    await send(`Approve registry ${role}`, 'deployer', call(registry, 'setApproved', [roles[role], true]));
  }

  const entry = record.markets[0] ?? {
    id: market.id ?? (mode === 'live' ? 'base-sepolia-demo' : 'fork-demo'),
    name: config.name, symbol: config.symbol, quoteSymbol: market.quote?.symbol ?? 'dUSD', issuer: roles.issuer, quote: quote.target,
    assetDecimals, quoteDecimals, config, contracts: {}, protected: mode === 'live', testAsset: !externalAsset, testQuote: !externalQuote,
  };
  record.markets[0] = entry;
  if (externalAsset && !entry.contracts.asset) {
    entry.contracts.asset = await definition('ERC20', externalAsset);
    await save();
  }
  entry.asset = await deployment('asset', 'LaunchAsset', [config.name, config.symbol, roles.issuer, BigInt(config.assetInventory) * 4n], 'issuer', entry.contracts);
  if (!entry.contracts.hook) {
    const mined = await hookDeployment(factory, manager, roles.issuer, quote.target);
    const row = await send('Deploy permission-mined V14 hook', 'issuer', mined.transaction);
    entry.contracts.hook = await definition('MandateHook', mined.hook, row);
    await save();
  }
  entry.hook = entry.contracts.hook.address;
  entry.poolKey = poolKey(entry.asset, entry.quote, entry.hook);
  entry.poolId = poolId(entry.poolKey);
  const [minimum0, minimum1] = fundingOrder(entry.poolKey, entry.asset, config);
  entry.vault = await deployment('vault', 'IssuerVault', [manager, roles.issuer, registry.target, entry.poolKey, config.minTick, config.maxTick,
    2n ** 119n, minimum0, minimum1], 'issuer', entry.contracts);
  entry.escrow = await deployment('escrow', 'ServiceEscrow', [roles.issuer, quote.target], 'issuer', entry.contracts);
  await save();

  const { asset, hook, vault, escrow } = Object.fromEntries(Object.entries(entry.contracts).map(([key, row]) => [key, bind(provider, row.artifact, row.address)]));
  await provisionInventory?.({ provider, signers, roles, asset, quote, config });
  const assetAmount = BigInt(config.assetInventory), quoteAmount = BigInt(config.quoteInventory), serviceBudget = BigInt(config.serviceBudget);
  if (!externalQuote) {
    await send('Mint disposable issuer quote inventory and escrow funding', 'issuer', call(quote, 'mint', [roles.issuer, quoteAmount + serviceBudget]));
    await send('Mint disposable trader quote', 'trader', call(quote, 'mint', [roles.trader, quoteAmount / 10n]));
  }
  if (!externalAsset) await send('Allocate finite demonstration asset to trader', 'issuer', call(asset, 'transfer', [roles.trader, assetAmount / 20n]));
  for (const [token, name, amount, target, method] of [
    [asset, 'asset inventory', assetAmount, vault, 'fund'], [quote, 'quote inventory', quoteAmount, vault, 'fund'],
    [quote, 'separate service escrow', serviceBudget, escrow, 'fund'],
  ]) {
    await send(`Approve ${name}`, 'issuer', call(token, 'approve', [target.target, amount]));
    await send(`Fund ${name}`, 'issuer', call(target, method, target === vault ? [token.target, amount] : [amount]));
  }
  const termDelay = mode === 'live' ? 150 : 60;
  if (!entry.terms) {
    const start = (await provider.getBlock('latest')).timestamp + termDelay;
    entry.terms = { start, end: start + config.serviceSeconds, primaryAgreementId: '0', standbyAgreementId: '1' };
    await save();
  }
  const { start, end } = entry.terms;
  await send('Register exact issuer policy and quote budget', 'issuer', call(hook, 'registerPool', [entry.poolKey, vault.target, config.flowBudget, end + 86400, config.minFee, config.maxFee]));
  await send('Bind escrow controller to exact issuer vault', 'issuer', call(escrow, 'setController', [vault.target]));
  const standbyPayment = serviceBudget / 5n;
  await send('Reserve primary service retainer', 'issuer', call(escrow, 'createAgreement', [entry.poolId, roles.operator, serviceBudget - standbyPayment, start, end]));
  await send('Reserve independent standby availability retainer', 'issuer', call(escrow, 'createAgreement', [entry.poolId, roles.standby, standbyPayment, start, end]));
  await send('Configure exact primary service terms', 'issuer', call(vault, 'configureService', [escrow.target, 0]));
  await send('Propose primary mandate', 'issuer', call(vault, 'proposeOperator', [roles.operator]));
  await send('Propose standby mandate', 'issuer', call(vault, 'proposeFallback', [roles.standby, 1]));
  for (const [role, agreementId, method] of [['operator', 0, 'acceptOperator'], ['standby', 1, 'acceptFallback']]) {
    await send(`${role} accepts its prepaid agreement`, role, call(escrow, 'acceptAgreement', [agreementId]));
    await send(`${role} accepts exact vault mandate`, role, call(vault, method));
  }

  if ((await provider.getBlock('latest')).timestamp < start && advanceClock) await advanceClock(start);
  while ((await provider.getBlock('latest')).timestamp < start) await delay(2000);
  await send('Issuer launches the canonical Uniswap v4 pool', 'issuer', call(vault, 'launch', [config.sqrtPriceX96, config.initialFee]));
  const [lo, hi] = await Promise.all([lens.sqrtAtTick(config.lower), lens.sqrtAtTick(config.upper)]);
  const price = BigInt(config.sqrtPriceX96);
  check(lo < price && price < hi, 'The chosen position does not surround the opening price.');
  const [budget0, budget1] = [minimum0, minimum1].map(amount => BigInt(amount) * 8n / 10n);
  const liquidity = positionLiquidity(price, lo, hi, budget0, budget1);
  check(liquidity > 0n, 'Inventory cannot place positive active liquidity.');
  await send('Primary places active concentrated liquidity', 'operator', call(vault, 'modifyPositions', [[[config.lower, config.upper, liquidity, budget0, budget1, 0, 0]]]));

  if (mode === 'live') {
    const quoteIs0 = equalAddress(entry.poolKey[0], quote.target);
    for (const [token, direction, zeroForOne] of [[quote, 'buy', quoteIs0], [asset, 'sell', !quoteIs0]]) {
      const amount = 12n * TOKEN_UNIT;
      await send(`Trader approves exact ${direction} input`, 'trader', call(token, 'approve', [router.target, amount]));
      const deadline = (await provider.getBlock('latest')).timestamp + 300;
      await send(`Trader settles ${direction} through the V14 pool`, 'trader', call(router, 'swap', [entry.poolKey, [zeroForOne, -amount, zeroForOne ? MIN_SQRT : MAX_SQRT], amount, amount * 9n / 10n, deadline]));
    }
    if (!entry.handoverEvidence) {
      const handoverPrior = record.receipts.find(row => row.label === 'Issuer activates funded standby on the unchanged pool');
      const before = handoverPrior ? (await hook.policies(entry.poolId, { blockTag: handoverPrior.blockNumber - 1 })).netOutflow : (await hook.policies(entry.poolId)).netOutflow;
      const row = await send('Issuer activates funded standby on the unchanged pool', 'issuer', call(vault, 'activateFallback'));
      const after = (await hook.policies(entry.poolId, { blockTag: row.blockNumber })).netOutflow;
      check(before === after && equalAddress(await vault.operator({ blockTag: row.blockNumber }), roles.standby), 'Handover evidence differs from the expected identity or ledger.');
      entry.handoverEvidence = { transactionHash: row.transactionHash, previousOperator: roles.operator, activeOperator: roles.standby, poolId: entry.poolId, netOutflowBefore: before.toString(), netOutflowAfter: after.toString() };
      const standbyStart = (await provider.getBlock('latest')).timestamp + termDelay;
      entry.terms.returnOffer = { id: '2', start: standbyStart, end, total: standbyPayment.toString() };
      await save();
    }
    const next = entry.terms.returnOffer;
    await send('Reserve new standby terms for the former primary', 'issuer', call(escrow, 'createAgreement', [entry.poolId, roles.operator, next.total, next.start, next.end]));
    await send('Propose former primary as the next standby', 'issuer', call(vault, 'proposeFallback', [roles.operator, next.id]));
    await send('Former primary accepts new standby compensation', 'operator', call(escrow, 'acceptAgreement', [next.id]));
    await send('Former primary accepts new exact standby mandate', 'operator', call(vault, 'acceptFallback'));
    await send('Former primary claims earned service compensation', 'operator', call(escrow, 'claim', [0]));
    if ((await provider.getBlock('latest')).timestamp < next.start) {
      // The live fallback becomes executable at the displayed coverage start.
      entry.nextStandbyStart = next.start;
    }
  }

  const state = await lens.poolState(entry.poolKey);
  check(state.liquidity > 0n && await vault.launched() && await hook.isOperating(entry.poolId), 'The deployment is missing active, tradable hooked liquidity.');
  entry.activeLiquidityAtDeployment = state.liquidity.toString();
  record.status = 'active';
  record.completedAtBlock = (await provider.getBlock('latest')).number;
  if (mode === 'live') record.totalAuthorizedTestEthWei = ledgerCost(record.receipts).toString();
  await save();
  return record;
}
