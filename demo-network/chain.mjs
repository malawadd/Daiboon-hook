import { Contract, getCreate2Address, Interface, keccak256, solidityPackedKeccak256, toBeHex, ZeroAddress } from '../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { describeError, MAX_SQRT, MIN_SQRT } from '../commissioning-runtime/artifacts.mjs';
import { proportionalMinimum } from '../commissioning-runtime/mandate-options.mjs';
import {
  address, atoms, bind, call, check, creation, equalAddress, evidence, fundingOrder, hookDeployment, integer,
  LIVE_CHAIN_ID, LIVE_MANAGER, normalizedMarket, poolId, poolKey, positionLiquidity, Q96, readJson, TOKEN_UNIT, transactionFor, verifyChain,
} from './primitives.mjs';
import { LIVE_MANIFEST_PATH } from './live.mjs';

export { baseSepoliaProvider, readLiveSigners } from './live.mjs';

const BASE_SEPOLIA_QUOTER = '0x5e6B8B8AFA7e5CEF6C09dd2A67aBA9FB12C75623';
const QUOTERS = new Map([
  ['0x498581ff718922c3f8e6a244956af099b2652b2b', '0xE1A6C5803e3c44368b171BD680c7D32dfc92CA47'],
  ['0x1f98400000000000000000000000000000000004', '0xF885781cB68A0BE66AA2AC7eDa5Fe72Bde7dA907'],
]);
const QUOTER_ABI = [
  'function quoteExactInputSingle(tuple(tuple(address,address,uint24,int24,address),bool,uint128,bytes)) returns (uint256 amountOut,uint256 gasEstimate)',
  'function quoteExactOutputSingle(tuple(tuple(address,address,uint24,int24,address),bool,uint128,bytes)) returns (uint256 amountIn,uint256 gasEstimate)',
];
const SHARED_ACTIONS = new Set(['quote', 'trade', 'faucet', 'fee', 'handover', 'proposeStandby', 'accept', 'claim']);
const transferEvent = new Interface(['event Transfer(address indexed from,address indexed to,uint256 value)']);
const quoteError = new Interface(['error UnexpectedRevertBytes(bytes revertData)', 'error WrappedError(address target,bytes4 selector,bytes reason,bytes details)',
  'error BudgetExceeded(int256 attemptedNetOutflow,uint256 budget)']);

export async function readDemoManifest(path = LIVE_MANIFEST_PATH) {
  const manifest = await readJson(path);
  check(manifest.schemaVersion === 1 && manifest.status === 'active' && manifest.markets?.length, 'The selected demo deployment is not ready.');
  return manifest;
}

function pickMarket(manifest, id) {
  const entry = id ? manifest.markets.find(market => market.id === id || market.poolId === id) : manifest.markets[0];
  check(entry, 'Choose a market in this demo workspace.');
  return entry;
}

function mandateProviders(selection, roles) {
  const operator = address(selection?.operator ?? roles.operator);
  const standby = address(selection?.standby ?? roles.standby);
  check(!equalAddress(operator, standby), 'Choose distinct primary operator and standby wallets.');
  return { operator, standby };
}

async function verifyMandateProviders(registry, { operator, standby }, at) {
  const [primaryApproved, standbyApproved] = await Promise.all([registry.approved(operator, at), registry.approved(standby, at)]);
  check(primaryApproved, 'The selected primary operator needs approval in this market’s operator registry.');
  check(standbyApproved, 'The selected standby operator needs approval in this market’s operator registry.');
}

function agreementsRead(escrow, count, at) {
  check(count <= 512n, 'The market agreement history is too large for an interactive read.');
  return Promise.all(Array.from({ length: Number(count) }, async (_, id) => {
    const [agreement, earned] = await Promise.all([escrow.agreements(id, at), escrow.earned(id, at)]);
    const [provider, mandateId, total, paid, start, end, cancelledAt, accepted, cancelled] = agreement;
    return { id: String(id), provider, mandateId, total: String(total), paid: String(paid), start: Number(start), end: Number(end),
      cancelledAt: Number(cancelledAt), accepted, cancelled, earned: String(earned), claimable: String(earned - paid) };
  }));
}

function serializePolicy(policy, remainingAllowance, operating) {
  const [issuer, vault, budget, netOutflow, validUntil, minFee, maxFee, initialized, paused] = policy;
  return { issuer, vault, budget: String(budget), netOutflow: String(netOutflow), validUntil: Number(validUntil), minFee: Number(minFee),
    maxFee: Number(maxFee), initialized, paused, registered: vault !== ZeroAddress, remainingAllowance: String(remainingAllowance), operating };
}

function unpackDelta(packed, zeroForOne) {
  const amount0 = BigInt.asIntN(128, packed >> 128n), amount1 = BigInt.asIntN(128, packed);
  return { debit: zeroForOne ? -amount0 : -amount1, credit: zeroForOne ? amount1 : amount0 };
}

function exceededBudget(error) {
  let data = error?.data ?? error?.info?.error?.data;
  if (data && typeof data === 'object') data = data.data ?? data.result;
  for (let depth = 0; depth < 4 && typeof data === 'string'; depth++) {
    let decoded;
    try { decoded = quoteError.parseError(data); } catch { return false; }
    if (!decoded) return false;
    if (decoded.name === 'BudgetExceeded') return true;
    data = decoded.args.reason ?? decoded.args.revertData;
  }
  return false;
}

function squareRoot(value) {
  let root = 1n << BigInt(Math.ceil(value.toString(2).length / 2));
  for (;;) {
    const next = (root + value / root) / 2n;
    if (next >= root) return root;
    root = next;
  }
}

async function independentRegistration(factory, actor, asset, quote) {
  const [initHash, flags] = await Promise.all([factory.hookInitCodeHash(quote), factory.REQUIRED_HOOK_FLAGS()]);
  const start = BigInt(asset) & 0xffff_ffffn;
  for (let index = start; index < start + 2_000_000n; index++) {
    const salt = toBeHex(index, 32);
    const scopedSalt = solidityPackedKeccak256(['address', 'bytes32'], [actor, salt]);
    const hook = getCreate2Address(factory.target, scopedSalt, initHash);
    if ((BigInt(hook) & 0x3fffn) === flags) return { hook, salt };
  }
  throw new Error('No valid issuer hook salt was found.');
}

export function createDemoChain({ provider, manifest }) {
  const { chainId, mode, contracts, roles, explorer } = manifest;
  const shared = Object.fromEntries(Object.entries(contracts).map(([key, item]) => [key, bind(provider, item.artifact, item.address)]));
  const quoterAddress = contracts.quoter?.address ?? (equalAddress(manifest.manager, LIVE_MANAGER) ? BASE_SEPOLIA_QUOTER : QUOTERS.get(manifest.manager.toLowerCase()));
  const quoter = quoterAddress && new Contract(quoterAddress, QUOTER_ABI, provider);
  let verification;

  function verify() {
    verification ??= (async () => {
      await verifyChain(provider, chainId, mode, manifest.manager);
      const definitions = [...Object.values(contracts), ...manifest.markets.flatMap(entry => Object.values(entry.contracts))];
      const [anchor, ...runtimes] = await Promise.all([provider.getBlock(manifest.anchorBlock), ...definitions.map(item => provider.getCode(item.address))]);
      check(anchor?.hash === manifest.anchorHash, 'The deployment anchor is missing from this chain.');
      definitions.forEach((item, index) => check(runtimes[index] !== '0x' && keccak256(runtimes[index]) === item.codeHash, `${item.artifact} runtime differs from the deployment manifest.`));
      if (contracts.issuerFactory) {
        const record = contracts.issuerFactory;
        check(keccak256(await provider.getCode(record.vaultDeployer)) === record.vaultDeployerCodeHash, 'The independent issuer vault deployer runtime differs from the deployment manifest.');
      }
    })().catch(error => { verification = null; throw error; });
    return verification;
  }

  function actorAddress(actor) {
    return address(roles[actor] ?? actor);
  }

  function marketContracts(entry) {
    const own = Object.fromEntries(Object.entries(entry.contracts).map(([key, item]) => [key, bind(provider, item.artifact, item.address)]));
    const suite = { ...shared };
    for (const key of ['registry', 'router', 'lens']) {
      if (entry[key] && !equalAddress(shared[key].target, entry[key])) suite[key] = bind(provider, contracts[key].artifact, entry[key]);
    }
    return { ...suite, ...own, quote: equalAddress(shared.quote.target, entry.quote) ? shared.quote : bind(provider, 'ERC20', entry.quote) };
  }

  async function marketSnapshot(entry, actor, block) {
    const c = marketContracts(entry);
    const at = { blockTag: block.number };
    const [pool, policy, remaining, operating, launched, operator, fallback, proposedOperator, proposedFallback, epoch, totalLiquidity,
      positions, currentAgreementId, fallbackAgreementId, count, reserved, vaultAsset, vaultQuote, escrowQuote, termsHash, acceptedTermsHash] = await Promise.all([
      c.lens.poolState(entry.poolKey, at), c.hook.policies(entry.poolId, at), c.hook.remainingAllowance(entry.poolId, at),
      c.hook.isOperating(entry.poolId, at), c.vault.launched(at), c.vault.operator(at), c.vault.fallbackOperator(at), c.vault.proposedOperator(at),
      c.vault.proposedFallback(at), c.vault.operatorEpoch(at), c.vault.totalLiquidity(at), c.vault.getPositions(at), c.vault.serviceAgreementId(at),
      c.vault.fallbackAgreementId(at), c.escrow.nextAgreementId(at), c.escrow.reserved(at), c.asset.balanceOf(entry.vault, at),
      c.quote.balanceOf(entry.vault, at), c.quote.balanceOf(entry.escrow, at), c.vault.termsHash(at), c.vault.operatorTermsHash(at),
    ]);
    const agreements = await agreementsRead(c.escrow, count, at);
    const actorBalances = actor ? await Promise.all([
      provider.getBalance(actor, block.number), c.asset.balanceOf(actor, at), c.quote.balanceOf(actor, at),
    ]) : null;
    const coverage = id => {
      const agreement = agreements[Number(id)];
      return Boolean(agreement && agreement.accepted && !agreement.cancelled && agreement.start <= block.timestamp && block.timestamp < agreement.end && escrowQuote >= reserved);
    };
    const eligible = operator !== ZeroAddress && await c.registry.approved(operator, at);
    return {
      ...entry,
      pool: { sqrtPriceX96: String(pool.sqrtPriceX96), tick: Number(pool.tick), protocolFee: Number(pool.protocolFee), lpFee: Number(pool.lpFee), activeLiquidity: String(pool.liquidity) },
      policy: serializePolicy(policy, remaining, operating),
      vault: { operator, fallback, proposedOperator, proposedFallback, epoch: String(epoch), launched, totalLiquidity: String(totalLiquidity),
        managementReady: eligible && coverage(currentAgreementId) && termsHash === acceptedTermsHash,
        positions: positions.map(position => ({ id: position.id, lower: Number(position.lower), upper: Number(position.upper), liquidity: String(position.liquidity) })) },
      service: { currentAgreementId: String(currentAgreementId), fallbackAgreementId: String(fallbackAgreementId), reserved: String(reserved), agreements,
        standbyReady: fallback !== ZeroAddress && coverage(fallbackAgreementId), activeCoverage: coverage(currentAgreementId) },
      balances: { vault: { asset: String(vaultAsset), quote: String(vaultQuote) }, escrow: { quote: String(escrowQuote) }, actor: actorBalances && {
        address: actor, native: String(actorBalances[0]), eth: String(actorBalances[0]), asset: String(actorBalances[1]), quote: String(actorBalances[2]),
      } },
      stage: launched ? (policy.paused ? (totalLiquidity === 0n ? 'recovered' : 'paused') : (totalLiquidity > 0n ? 'active' : 'launched')) :
        (operator !== ZeroAddress ? 'accepted' : (count ? 'commissioned' : 'issued')),
      blockNumber: block.number, blockTimestamp: block.timestamp, blockHash: block.hash,
    };
  }

  async function snapshot(actor) {
    await verify();
    const account = actor ? actorAddress(actor) : null;
    const block = await provider.getBlock('latest');
    const markets = await Promise.all(manifest.markets.map(entry => marketSnapshot(entry, account, block)));
    check((await provider.getBlock(block.number))?.hash === block.hash, 'The chain reorganized while reading the market. Refresh the snapshot.');
    return { chainId, mode, roles, manager: manifest.manager, blockNumber: block.number, blockTimestamp: block.timestamp, blockHash: block.hash, markets, receipts: manifest.receipts ?? [] };
  }

  async function checkedReceipt(transaction, hash) {
    check(typeof hash === 'string' && /^0x[\da-f]{64}$/i.test(hash), 'Enter a transaction hash on the selected chain.');
    const [receipt, tx] = await Promise.all([provider.getTransactionReceipt(hash), provider.getTransaction(hash)]);
    check(receipt && tx && receipt.status === 1 && receipt.blockHash === tx.blockHash && (await provider.getBlock(receipt.blockNumber))?.hash === receipt.blockHash,
      'The successful transaction is not confirmed on the selected chain yet.');
    check(Number(tx.chainId) === chainId && equalAddress(tx.from, transaction.from)
      && (tx.to ? equalAddress(tx.to, transaction.to) : !transaction.to)
      && tx.data.toLowerCase() === transaction.data.toLowerCase()
      && tx.value === BigInt(transaction.value), 'The confirmed transaction does not match the prepared signer, destination, calldata and value.');
    return receipt;
  }

  async function issueStep(request, actor, block) {
    const source = request.market ? pickMarket(manifest, request.market) : manifest.markets[0];
    const quote = source.quote;
    const quoteDecimals = integer(source.quoteDecimals, 'quote decimals', 0, 36);
    const scale = 10n ** BigInt(quoteDecimals);
    const mandate = mandateProviders({ operator: request.operator ?? request.draft?.mandate?.operator, standby: request.standby ?? request.draft?.mandate?.standby }, roles);
    if (request.draft?.mandate) {
      check(equalAddress(mandate.operator, request.draft.mandate.operator) && equalAddress(mandate.standby, request.draft.mandate.standby),
        'Keep the original primary and standby wallets when continuing this issuance.');
    }
    const requested = { ...request, ...mandate, quoteInventory: request.quoteInventory ?? String(100000n * scale), serviceBudget: request.serviceBudget ?? String(3000n * scale),
      flowBudget: request.flowBudget ?? String(20000n * scale) };
    let config = normalizedMarket(requested);
    const draft = { ...(request.draft ?? { receipts: [], validUntil: block.timestamp + config.serviceSeconds + 172800 }), mandate };
    const factory = shared.issuerFactory;
    const steps = factory ? 3 : 5;
    check(Array.isArray(draft.receipts) && draft.receipts.length <= steps && new Set(draft.receipts).size === draft.receipts.length, 'The issuance draft has invalid steps.');
    const validUntil = integer(draft.validUntil, 'mandate expiry', block.timestamp + 60, block.timestamp + config.serviceSeconds + 172800);
    const registry = marketContracts(source).registry;
    if (draft.receipts.length <= (factory ? 1 : 4)) {
      const at = { blockTag: block.number };
      if (factory) check(equalAddress(await factory.registry(at), registry.target), 'Select a market using the issuer factory’s operator registry.');
      await verifyMandateProviders(registry, mandate, at);
    }
    const entry = { name: config.name, symbol: config.symbol, quoteSymbol: source.quoteSymbol, issuer: actor, config: { ...config, ...mandate }, mandate, currencyChainId: chainId,
      quote, assetDecimals: 6, quoteDecimals, protected: false, testAsset: true, testQuote: source.testQuote, contracts: {}, sourceMarket: source.id,
      router: source.router ?? shared.router.target, lens: source.lens ?? shared.lens.target, registry: registry.target };

    async function deployedDefinition(artifactName, deployed, receipt) {
      const runtime = await provider.getCode(deployed, receipt.blockNumber);
      check(runtime !== '0x', `${artifactName} has no runtime on the selected chain.`);
      return { address: deployed, artifact: artifactName, codeHash: keccak256(runtime), blockNumber: receipt.blockNumber, transactionHash: receipt.hash };
    }

    async function stage(index, label, transaction, artifactName, predictedAddress) {
      const prepared = { action: 'issue', actor, market: null, label, transaction: transactionFor(chainId, actor, transaction), draft, step: index, steps,
        issueRequest: requested };
      if (index >= draft.receipts.length) return { prepared };
      const receipt = await checkedReceipt(prepared.transaction, draft.receipts[index]);
      if (!artifactName) return { receipt };
      const deployed = address(predictedAddress ?? receipt.contractAddress);
      return { deployed, definition: await deployedDefinition(artifactName, deployed, receipt) };
    }

    const asset = await stage(0, 'Issue finite test asset to the connected issuer',
      await creation('LaunchAsset', [config.name, config.symbol, actor, BigInt(config.assetInventory) * 4n]), 'LaunchAsset');
    if (asset.prepared) return asset.prepared;
    entry.asset = asset.deployed;
    entry.contracts.asset = asset.definition;
    if (quoteDecimals !== 6) {
      const rawShift = BigInt(entry.asset) < BigInt(entry.quote) ? quoteDecimals - 6 : 6 - quoteDecimals;
      const center = Math.floor(rawShift * Math.log(10) / Math.log1p(0.0001) / 60) * 60;
      const squaredPrice = rawShift > 0 ? Q96 ** 2n * 10n ** BigInt(rawShift) : Q96 ** 2n / 10n ** BigInt(-rawShift);
      config = normalizedMarket({ ...requested, minTick: request.minTick ?? center - 12000, maxTick: request.maxTick ?? center + 12000,
        lower: request.lower ?? center - 1200, upper: request.upper ?? center + 1200, sqrtPriceX96: request.sqrtPriceX96 ?? String(squareRoot(squaredPrice)) });
      entry.config = { ...config, ...mandate };
    }
    const registration = factory ? await independentRegistration(factory, actor, entry.asset, entry.quote) : null;
    const mined = registration ?? await hookDeployment(shared.factory, manifest.manager, actor, entry.quote, Number(BigInt(entry.asset) & 0xffff_ffffn));
    entry.hook = mined.hook;
    entry.poolKey = poolKey(entry.asset, entry.quote, mined.hook);
    entry.poolId = poolId(entry.poolKey);
    entry.id = entry.poolId;
    const minimumFunding = fundingOrder(entry.poolKey, entry.asset, config);
    if (factory) {
      const args = [entry.asset, entry.quote, 60, config.minTick, config.maxTick, 2n ** 119n, ...minimumFunding, config.flowBudget, validUntil, config.minFee, config.maxFee];
      const result = await stage(1, 'Register the issuer market through the standard factory', call(factory, 'deployAndRegister', [args, registration.salt]));
      if (result.prepared) return result.prepared;
      const event = result.receipt.logs.filter(log => equalAddress(log.address, factory.target)).map(log => factory.interface.parseLog(log))
        .find(log => log?.name === 'MarketRegistered');
      check(event && event.args.poolId === entry.poolId && equalAddress(event.args.issuer, actor) && equalAddress(event.args.hook, entry.hook),
        'The issuer factory receipt does not identify this issuer, hook and pool.');
      entry.vault = event.args.vault;
      entry.contracts.hook = await deployedDefinition('MandateHook', entry.hook, result.receipt);
      entry.contracts.vault = await deployedDefinition('IssuerVault', entry.vault, result.receipt);
    } else {
      const hook = await stage(1, 'Deploy dedicated permission-mined V14 hook', mined.transaction, 'MandateHook', mined.hook);
      if (hook.prepared) return hook.prepared;
      entry.contracts.hook = hook.definition;
      const vault = await stage(2, 'Deploy issuer-controlled inventory vault', await creation('IssuerVault', [manifest.manager, actor, entry.registry,
        entry.poolKey, config.minTick, config.maxTick, 2n ** 119n, ...minimumFunding]), 'IssuerVault');
      if (vault.prepared) return vault.prepared;
      entry.vault = vault.deployed;
      entry.contracts.vault = vault.definition;
    }
    const escrow = await stage(factory ? 2 : 3, 'Deploy separate service compensation escrow', await creation('ServiceEscrow', [actor, entry.quote]), 'ServiceEscrow');
    if (escrow.prepared) return escrow.prepared;
    entry.escrow = escrow.deployed;
    entry.contracts.escrow = escrow.definition;
    if (!factory) {
      const hookContract = bind(provider, 'MandateHook', entry.hook);
      const result = await stage(4, 'Register the exact market and issuer outflow policy', call(hookContract, 'registerPool', [entry.poolKey, entry.vault,
        config.flowBudget, validUntil, config.minFee, config.maxFee]));
      if (result.prepared) return result.prepared;
    }
    return { action: 'issue', actor, complete: true, market: entry, draft };
  }

  async function prepare(request) {
    await verify();
    const action = String(request.action);
    const actor = actorAddress(request.actor ?? (action === 'quote' ? roles.trader : undefined));
    const block = await provider.getBlock('latest');
    if (action === 'issue') return issueStep(request, actor, block);
    const entry = pickMarket(manifest, request.market);
    if (entry.protected) check(SHARED_ACTIONS.has(action), 'This action is available on issuer-owned markets and local rehearsals.');
    const c = marketContracts(entry);
    const at = { blockTag: block.number };
    const basic = { action, actor, market: entry.id };
    const prepareCall = (label, contract, method, args, extra = {}) => ({ ...basic, label,
      transaction: transactionFor(chainId, actor, call(contract, method, args)), ...extra });
    const done = (extra = {}) => ({ ...basic, complete: true, ...extra });
    const requireIssuer = () => check(equalAddress(entry.issuer, actor), 'Only the market issuer can sign this action.');

    if (action === 'faucet') {
      check(entry.testQuote, 'This market uses a real-asset fork quote rather than an open test faucet.');
      const amount = atoms(request.amount ?? String(500n * TOKEN_UNIT), 'faucet amount', { max: 5000n * TOKEN_UNIT });
      return prepareCall('Mint disposable test quote to the signing wallet', c.quote, 'mint', [actor, amount]);
    }
    if (action === 'quote' || action === 'trade') {
      const direction = request.direction ?? request.side;
      check(['buy', 'sell', 'quoteIn', 'quoteOut'].includes(direction), 'Choose buy or sell.');
      const buy = direction === 'buy' || direction === 'quoteIn';
      const maxAmount = entry.protected ? 1000n * 10n ** BigInt(buy ? entry.quoteDecimals : entry.assetDecimals) : (1n << 120n) - 1n;
      const amount = atoms(request.amount, 'trade input', { max: maxAmount });
      const original = request.requestedAmount === undefined ? amount : atoms(request.requestedAmount, 'original input', { max: maxAmount });
      const reduced = request.requestedAmount !== undefined;
      check(!reduced || (!buy && original > amount), 'The cap offer requires a smaller explicitly selected sell amount.');
      const zeroForOne = equalAddress(entry.poolKey[0], buy ? entry.quote : entry.asset);
      const token = buy ? c.quote : c.asset;
      const deadline = Math.min(request.deadline ? integer(request.deadline, 'trade deadline', block.timestamp + 1, block.timestamp + 600) : block.timestamp + 300, block.timestamp + 300);
      const params = [zeroForOne, -amount, zeroForOne ? MIN_SQRT : MAX_SQRT];
      const [allowance, balance, remaining] = await Promise.all([token.allowance(actor, c.router.target, at), token.balanceOf(actor, at), c.hook.remainingAllowance(entry.poolId, at)]);
      if (!quoter && allowance < amount && action === 'trade') {
        check(!reduced, 'This chain does not expose an allowance-independent cap quote.');
        check(balance >= amount, 'The signing wallet does not hold enough input tokens.');
        return prepareCall('Approve the exact swap input', token, 'approve', [c.router.target, amount], { phase: 'approve' });
      }
      const tolerance = integer(request.slippageBps ?? 50, 'slippage in basis points', 0, 300);
      const terms = { direction: buy ? 'buy' : 'sell', deadline,
        inputToken: buy ? 'quote' : 'asset', outputToken: buy ? 'asset' : 'quote', inputSymbol: buy ? entry.quoteSymbol : entry.symbol,
        outputSymbol: buy ? entry.symbol : entry.quoteSymbol, inputDecimals: buy ? entry.quoteDecimals : entry.assetDecimals,
        outputDecimals: buy ? entry.assetDecimals : entry.quoteDecimals, poolId: entry.poolId, blockNumber: block.number, blockHash: block.hash,
        allowance: String(allowance), balance: String(balance), remainingOutflow: String(remaining) };
      const originalFloor = request.originalMinimumOut === undefined ? null : atoms(request.originalMinimumOut, 'original minimum output');
      const slippageFloor = output => (output * BigInt(10000 - tolerance) + 9999n) / 10000n;
      const reducedFloor = (output, input) => {
        const proportional = originalFloor === null ? 0n : proportionalMinimum(original, originalFloor, input);
        const current = slippageFloor(output);
        return proportional > current ? proportional : current;
      };

      async function probe(input) {
        try {
          if (quoter) {
            const [output] = await quoter.quoteExactInputSingle.staticCall([entry.poolKey, zeroForOne, input, '0x'], { ...at, from: actor });
            return { output };
          }
          const probeParams = [zeroForOne, -input, params[2]];
          const packed = await c.router.swap.staticCall(entry.poolKey, probeParams, input, 0, deadline, { ...at, from: actor });
          const { debit, credit } = unpackDelta(packed, zeroForOne);
          check(debit === input, 'The pool cannot fill the exact input.');
          return { output: credit };
        } catch (error) {
          if (!buy && exceededBudget(error)) return { overCap: true };
          throw new Error(`The selected v4 pool refused the quote. ${describeError(error)}`);
        }
      }

      const attempted = await probe(original);
      if (!reduced && attempted.overCap) {
        let capOffer;
        if (quoter && remaining > 0n && remaining < 2n ** 127n && balance > 0n) {
          let candidate;
          try {
            [candidate] = await quoter.quoteExactOutputSingle.staticCall([entry.poolKey, zeroForOne, remaining, '0x'], { ...at, from: actor });
          } catch (error) {
            if (!exceededBudget(error)) throw new Error(`The cap boundary could not be quoted. ${describeError(error)}`);
          }
          if (candidate >= original) candidate = original - 1n;
          if (candidate > balance) candidate = balance;
          for (let trial = 0; trial < 5 && candidate > 0n; trial++) {
            const result = await probe(candidate);
            if (!result.overCap && result.output > 0n && reducedFloor(result.output, candidate) <= result.output) {
              capOffer = { ...terms, amountIn: String(candidate), amountOut: String(result.output), minOutput: String(reducedFloor(result.output, candidate)),
                requestedAmount: String(original), unfilledAmount: String(original - candidate), originalMinimumOut: originalFloor?.toString() };
              break;
            }
            candidate = trial === 0 && result.overCap ? candidate * 999n / 1000n : candidate / 2n;
          }
        }
        const quote = { ...terms, status: 'cap-limited', requestedAmount: String(original), capOffer: capOffer ?? null };
        return done({ quote, capOffer: quote.capOffer });
      }
      if (reduced) check(attempted.overCap, 'The original order is no longer above the cap. Refresh before selecting an alternative.');
      const accepted = reduced ? await probe(amount) : attempted;
      check(!accepted.overCap && accepted.output > 0n, 'The pool cannot fill the selected exact input within the current cap.');
      const output = accepted.output;
      const floor = reduced ? reducedFloor(output, amount) : slippageFloor(output);
      const reviewed = request.minOutput ?? request.minimumOut ?? (reduced ? undefined : request.originalMinimumOut);
      const minOutput = reviewed === undefined ? floor : atoms(reviewed, 'minimum output');
      check(minOutput * 10000n >= output * 9700n && minOutput <= output
        && (!reduced || originalFloor === null || minOutput >= proportionalMinimum(original, originalFloor, amount)),
      'The reviewed minimum output is outside the current slippage limit. Refresh the quote.');
      const quote = { ...terms, status: 'quoted', amountIn: String(amount), amountOut: String(output), minOutput: String(minOutput),
        ...(reduced ? { requestedAmount: String(original), unfilledAmount: String(original - amount), originalMinimumOut: originalFloor?.toString() } : {}) };
      if (action === 'quote') return done({ quote });
      check(balance >= amount, 'The signing wallet does not hold enough input tokens.');
      if (allowance < amount) return prepareCall('Approve the exact swap input', token, 'approve', [c.router.target, amount], { quote, phase: 'approve' });
      const args = [entry.poolKey, params, amount, minOutput, deadline];
      const settled = await c.router.swap.staticCall(...args, { ...at, from: actor });
      check(unpackDelta(settled, zeroForOne).debit === amount, 'The signing wallet cannot settle the full quoted input.');
      return prepareCall('Settle the exact-input Uniswap v4 order', c.router, 'swap', args, { quote, phase: 'swap' });
    }
    if (action === 'fund') {
      requireIssuer();
      check(!await c.vault.launched(at), 'This funding workflow applies before the first launch.');
      const mandate = mandateProviders(entry.mandate ?? entry.config, roles);
      await verifyMandateProviders(c.registry, mandate, at);
      const { operator, standby } = mandate;
      const [controller, count, service] = await Promise.all([c.escrow.controller(at), c.escrow.nextAgreementId(at), c.vault.serviceEscrow(at)]);
      const [primaryTerms, standbyTerms] = await Promise.all([
        count > 0n ? c.escrow.agreements(0, at) : null, count > 1n ? c.escrow.agreements(1, at) : null,
      ]);
      check(!primaryTerms || (equalAddress(primaryTerms.provider, operator) && primaryTerms.mandateId === entry.poolId),
        'The existing primary compensation must match this market and its selected operator.');
      check(!standbyTerms || (equalAddress(standbyTerms.provider, standby) && standbyTerms.mandateId === entry.poolId),
        'The existing standby compensation must match this market and its selected standby.');
      const amounts = [entry.config.assetInventory, entry.config.quoteInventory, entry.config.serviceBudget].map(BigInt);
      const deposits = [
        [c.asset, c.vault, amounts[0], 'asset inventory'], [c.quote, c.vault, amounts[1], 'quote inventory'], [c.quote, c.escrow, amounts[2], 'service escrow'],
      ];
      for (const [token, target, amount, label] of deposits) {
        const held = await token.balanceOf(target.target, at);
        if (held >= amount) continue;
        const needed = amount - held;
        const balance = await token.balanceOf(actor, at);
        if (balance < needed) {
          check(entry.testQuote && token === c.quote, `The issuer must supply ${label} to continue.`);
          return prepareCall(`Mint disposable quote for ${label}`, token, 'mint', [actor, needed - balance]);
        }
        if (await token.allowance(actor, target.target, at) < needed) return prepareCall(`Approve ${label}`, token, 'approve', [target.target, needed]);
        return prepareCall(`Fund ${label}`, target, 'fund', target === c.vault ? [token.target, needed] : [needed]);
      }
      if (controller === ZeroAddress) return prepareCall('Bind the escrow to this vault', c.escrow, 'setController', [entry.vault]);
      const standbyPayment = amounts[2] / 5n;
      if (count === 0n) {
        const start = block.timestamp + 180;
        return prepareCall('Reserve independent primary service terms', c.escrow, 'createAgreement', [entry.poolId, operator, amounts[2] - standbyPayment, start, start + entry.config.serviceSeconds]);
      }
      if (count === 1n) {
        return prepareCall('Reserve independent standby service terms', c.escrow, 'createAgreement', [entry.poolId, standby, standbyPayment, primaryTerms.start, primaryTerms.end]);
      }
      if (service === ZeroAddress) return prepareCall('Configure primary service compensation', c.vault, 'configureService', [entry.escrow, 0]);
      if (await c.vault.operator(at) === ZeroAddress && await c.vault.proposedOperator(at) === ZeroAddress) {
        return prepareCall('Offer the exact primary mandate', c.vault, 'proposeOperator', [operator]);
      }
      if (await c.vault.fallbackOperator(at) === ZeroAddress && await c.vault.proposedFallback(at) === ZeroAddress) {
        return prepareCall('Offer the exact standby mandate', c.vault, 'proposeFallback', [standby, 1]);
      }
      return done({ funded: true });
    }
    if (action === 'accept') {
      const [primary, fallback, primaryId, fallbackId, active, acceptedFallback] = await Promise.all([
        c.vault.proposedOperator(at), c.vault.proposedFallback(at), c.vault.serviceAgreementId(at), c.vault.fallbackAgreementId(at),
        c.vault.operator(at), c.vault.fallbackOperator(at),
      ]);
      if (equalAddress(actor, active) || equalAddress(actor, acceptedFallback)) return done({ accepted: true });
      const isPrimary = equalAddress(actor, primary);
      check(isPrimary || equalAddress(actor, fallback), 'This wallet has no pending mandate offer in this market.');
      const id = isPrimary ? primaryId : fallbackId;
      const offer = await c.escrow.agreements(id, at);
      if (!offer.accepted) return prepareCall('Accept the offered service compensation', c.escrow, 'acceptAgreement', [id]);
      return prepareCall(`Accept the exact ${isPrimary ? 'primary' : 'standby'} mandate`, c.vault, isPrimary ? 'acceptOperator' : 'acceptFallback', []);
    }
    if (action === 'launch') {
      requireIssuer();
      if (await c.vault.launched(at)) return done({ launched: true });
      const offer = await c.escrow.agreements(await c.vault.serviceAgreementId(at), at);
      check(offer.accepted && await c.vault.operator(at) !== ZeroAddress, 'The primary operator must accept this mandate first.');
      check(Number(offer.start) <= block.timestamp, `Service coverage starts at ${new Date(Number(offer.start) * 1000).toISOString()}.`);
      return prepareCall('Initialize the approved Uniswap v4 market', c.vault, 'launch', [entry.config.sqrtPriceX96, entry.config.initialFee]);
    }
    if (action === 'fee') {
      check(equalAddress(actor, await c.vault.operator(at)), 'Only the active operator can use the demo fee control.');
      const policy = await c.hook.policies(entry.poolId, at);
      const fee = integer(request.fee, 'LP fee in millionths', Number(policy.minFee), Number(policy.maxFee));
      if (BigInt(fee) === (await c.lens.poolState(entry.poolKey, at)).lpFee) return done({ fee });
      return prepareCall('Update the active LP fee within the issuer bounds', c.vault, 'setFee', [fee]);
    }
    if (action === 'liquidity') {
      check(equalAddress(actor, await c.vault.operator(at)), 'The current accepted operator signs liquidity changes.');
      const position = await c.lens.poolState(entry.poolKey, at);
      check(position.sqrtPriceX96 > 0n, 'Launch the pool before placing liquidity.');
      const lower = integer(request.lower ?? entry.config.lower, 'position lower tick', entry.config.minTick, entry.config.maxTick - 60);
      const upper = integer(request.upper ?? entry.config.upper, 'position upper tick', lower + 60, entry.config.maxTick);
      const deployBps = integer(request.deployBps ?? 8000, 'inventory allocation in basis points', 100, 9000);
      check(lower % 60 === 0 && upper % 60 === 0 && lower <= position.tick && position.tick < upper, 'The chosen ticks must be aligned and contain the current price.');
      const token0 = equalAddress(entry.poolKey[0], entry.asset) ? c.asset : c.quote;
      const token1 = token0 === c.asset ? c.quote : c.asset;
      const [lo, hi, balance0, balance1] = await Promise.all([
        c.lens.sqrtAtTick(lower, at), c.lens.sqrtAtTick(upper, at), token0.balanceOf(entry.vault, at), token1.balanceOf(entry.vault, at),
      ]);
      const cap0 = balance0 * BigInt(deployBps) / 10000n, cap1 = balance1 * BigInt(deployBps) / 10000n;
      const liquidity = positionLiquidity(position.sqrtPriceX96, lo, hi, cap0, cap1);
      check(liquidity > 0n, 'The vault does not hold enough idle inventory for this position.');
      return prepareCall('Add concentrated liquidity within the mandate', c.vault, 'modifyPositions', [[[lower, upper, liquidity, cap0, cap1, 0, 0]]]);
    }
    if (action === 'handover') {
      requireIssuer();
      const [fallback, id] = await Promise.all([c.vault.fallbackOperator(at), c.vault.fallbackAgreementId(at)]);
      check(fallback !== ZeroAddress && await c.escrow.covers(id, entry.poolId, fallback, at), 'Accept and start coverage under a funded standby offer before handover.');
      return prepareCall('Activate the funded standby on the same pool', c.vault, 'activateFallback', [], { standby: fallback });
    }
    if (action === 'proposeStandby') {
      requireIssuer();
      const [active, standby, pending, count, reserved, balance, current] = await Promise.all([
        c.vault.operator(at), c.vault.fallbackOperator(at), c.vault.proposedFallback(at), c.escrow.nextAgreementId(at),
        c.escrow.reserved(at), c.quote.balanceOf(c.escrow.target, at), c.vault.serviceAgreementId(at),
      ]);
      check(count > 0n && active !== ZeroAddress, 'Activate the initial mandate before reserving replacement standby terms.');
      if (standby !== ZeroAddress || pending !== ZeroAddress) return done({ standby, pending });
      const mandate = mandateProviders(entry.protected ? null : entry.mandate ?? entry.config, roles);
      check(equalAddress(active, mandate.operator) || equalAddress(active, mandate.standby), 'The active operator must belong to this market’s commissioned provider pair.');
      const candidate = equalAddress(active, mandate.operator) ? mandate.standby : mandate.operator;
      check(await c.registry.approved(candidate, at), 'The alternate operator needs current approval in this market’s operator registry.');
      const [last, activeTerm] = await Promise.all([c.escrow.agreements(count - 1n, at), c.escrow.agreements(current, at)]);
      if (count - 1n !== current && equalAddress(last.provider, candidate) && last.mandateId === entry.poolId && !last.cancelled
        && (last.accepted || Number(last.start) > block.timestamp + 10)) {
        return prepareCall('Propose the funded alternate standby', c.vault, 'proposeFallback', [candidate, count - 1n]);
      }
      const desired = BigInt(entry.config.serviceBudget) / 5n;
      const available = balance - reserved;
      check(available >= desired && desired > 0n && Number(activeTerm.end) > block.timestamp + 240, 'The escrow lacks enough unreserved funds or coverage for a new standby term.');
      const start = block.timestamp + 180;
      return prepareCall('Reserve a new funded standby offer', c.escrow, 'createAgreement', [entry.poolId, candidate, desired, start, activeTerm.end]);
    }
    if (action === 'claim') {
      const agreements = await agreementsRead(c.escrow, await c.escrow.nextAgreementId(at), at);
      const claim = request.agreementId === undefined ? agreements.find(offer => equalAddress(offer.provider, actor) && BigInt(offer.claimable) > 0n)
        : agreements.find(offer => offer.id === String(request.agreementId));
      check(claim && equalAddress(claim.provider, actor), 'This wallet has no earned service payment available.');
      if (BigInt(claim.claimable) === 0n) return done({ claimable: '0' });
      return prepareCall('Claim vested service compensation', c.escrow, 'claim', [claim.id], { amount: claim.claimable });
    }
    requireIssuer();
    if (action === 'pause' || action === 'resume') return prepareCall(action === 'pause' ? 'Pause this issuer-owned market' : 'Resume this issuer-owned market',
      c.hook, 'setPaused', [entry.poolId, action === 'pause']);
    if (action === 'recover') {
      const [policy, liquidity] = await Promise.all([c.hook.policies(entry.poolId, at), c.vault.totalLiquidity(at)]);
      if (!policy.paused) return prepareCall('Pause swaps for issuer recovery', c.hook, 'setPaused', [entry.poolId, true]);
      if (liquidity > 0n) return prepareCall('Close the positions into the issuer vault', c.vault, 'closeAllPositions', [
        atoms(request.minReceive0 ?? '0', 'minimum currency0', { zero: true }), atoms(request.minReceive1 ?? '0', 'minimum currency1', { zero: true }),
      ]);
      const [count, active] = await Promise.all([c.escrow.nextAgreementId(at), c.vault.operator(at)]);
      if (active !== ZeroAddress) return prepareCall('Revoke authority and stop future primary accrual', c.vault, 'revokeOperator', []);
      const agreements = await agreementsRead(c.escrow, count, at);
      const pending = agreements.find(offer => !offer.cancelled);
      if (pending) return prepareCall('End the remaining service accrual and preserve earned claims', c.escrow, 'cancelAgreement', [pending.id]);
      return done({ recovered: true });
    }
    if (action === 'withdraw') {
      check(['asset', 'quote'].includes(request.token), 'Choose the asset or quote inventory.');
      const token = request.token === 'asset' ? c.asset : c.quote;
      const balance = await token.balanceOf(c.vault.target, at);
      const amount = request.amount === undefined ? balance : atoms(request.amount, 'withdrawal amount', { max: balance });
      if (amount === 0n) return done({ amount: '0' });
      return prepareCall('Return idle inventory to the issuer wallet', c.vault, 'withdraw', [token.target, amount, actor]);
    }
    if (action === 'refund') {
      const [balance, reserved] = await Promise.all([c.quote.balanceOf(c.escrow.target, at), c.escrow.reserved(at)]);
      const amount = request.amount === undefined ? balance - reserved : atoms(request.amount, 'refund amount', { max: balance - reserved });
      if (amount === 0n) return done({ amount: '0' });
      return prepareCall('Refund unreserved service funds to the issuer', c.escrow, 'refundUnreserved', [amount]);
    }
    throw new Error('Choose a supported market action.');
  }

  async function confirm(prepared, hash) {
    await verify();
    check(prepared?.transaction, 'Prepare the action before confirming its receipt.');
    const receipt = await checkedReceipt(prepared.transaction, hash);
    const role = Object.keys(roles).find(name => equalAddress(roles[name], prepared.actor)) ?? 'connected-wallet';
    const row = evidence(receipt, { label: prepared.label, role, chainId, explorer });
    let draft;
    let market;
    let settlement;
    if (prepared.action === 'issue') {
      draft = { ...prepared.draft, receipts: [...prepared.draft.receipts, row.transactionHash] };
      if (draft.receipts.length === prepared.steps) {
        const issue = await issueStep({ ...prepared.issueRequest, draft }, prepared.actor, await provider.getBlock('latest'));
        market = issue.market;
      }
    }
    if (prepared.action === 'trade' && prepared.phase === 'swap') {
      const entry = pickMarket(manifest, prepared.market);
      const c = marketContracts(entry);
      const quote = prepared.quote;
      const input = quote.inputToken === 'quote' ? entry.quote : entry.asset;
      const output = quote.outputToken === 'asset' ? entry.asset : entry.quote;
      const transfer = transferEvent.getEvent('Transfer').topicHash;
      const transfers = receipt.logs.filter(log => log.topics[0] === transfer && (equalAddress(log.address, input) || equalAddress(log.address, output)));
      let debit = 0n, credit = 0n;
      for (const log of transfers) {
        const { from, to, value } = transferEvent.parseLog(log).args;
        if (equalAddress(log.address, input) && equalAddress(from, prepared.actor) && equalAddress(to, manifest.manager)) debit += value;
        if (equalAddress(log.address, output) && equalAddress(from, manifest.manager) && equalAddress(to, prepared.actor)) credit += value;
      }
      const swapTopic = c.manager.interface.getEvent('Swap').topicHash;
      const swap = receipt.logs.find(log => equalAddress(log.address, manifest.manager) && log.topics[0] === swapTopic && log.topics[1] === entry.poolId);
      const flowTopic = c.hook.interface.getEvent('FlowAccounted').topicHash;
      const flow = receipt.logs.find(log => equalAddress(log.address, entry.hook) && log.topics[0] === flowTopic && log.topics[1] === entry.poolId);
      const flowArgs = flow && c.hook.interface.parseLog(flow)?.args;
      const swapArgs = swap && c.manager.interface.parseLog(swap)?.args;
      const zeroForOne = equalAddress(input, entry.poolKey[0]);
      const settledDebit = swapArgs && -(zeroForOne ? swapArgs.amount0 : swapArgs.amount1);
      const settledCredit = swapArgs && (zeroForOne ? swapArgs.amount1 : swapArgs.amount0);
      settlement = {
        amountIn: String(debit), amountOut: String(credit), poolId: entry.poolId,
        reviewedAmountIn: quote.amountIn, reviewedMinOutput: quote.minOutput,
        requestedAmount: quote.requestedAmount ?? quote.amountIn,
        unfilledAmount: debit <= BigInt(quote.requestedAmount ?? quote.amountIn) ? String(BigInt(quote.requestedAmount ?? quote.amountIn) - debit) : '0',
        exactInput: debit === BigInt(quote.amountIn), minimumMet: credit >= BigInt(quote.minOutput),
        reconciled: debit === settledDebit && credit === settledCredit && Boolean(flowArgs),
        inputToken: quote.inputToken, outputToken: quote.outputToken,
        netOutflowBefore: flowArgs && String(flowArgs.netOutflow - flowArgs.quoteDelta - flowArgs.protocolFee),
        netOutflowAfter: flowArgs && String(flowArgs.netOutflow), protocolFee: flowArgs && String(flowArgs.protocolFee),
      };
      row.settlement = settlement;
    }
    return { prepared, receipt: row, draft, market, settlement };
  }

  async function executePrepared(prepared, signer, { feeLimit } = {}) {
    await verify();
    if (!prepared.transaction) return { prepared, result: prepared };
    check(equalAddress(prepared.actor, await signer.getAddress()) && !equalAddress(prepared.actor, roles.deployer), 'Use the prepared signing wallet for this action.');
    const transaction = { ...prepared.transaction, chainId };
    delete transaction.from;
    const populated = await signer.populateTransaction(transaction);
    check(Number(populated.chainId) === chainId && (feeLimit === undefined || populated.gasLimit * (populated.maxFeePerGas ?? populated.gasPrice) <= BigInt(feeLimit)),
      'The prepared transaction exceeds the configured signing budget.');
    const tx = await signer.sendTransaction(populated);
    try {
      await tx.wait(1, 60_000);
    } catch {
      // Look up the broadcast transaction instead of risking a duplicate call.
      if (!await provider.getTransactionReceipt(tx.hash)) throw new Error(`Transaction ${tx.hash} was submitted. Confirm that hash before retrying.`);
    }
    return confirm(prepared, tx.hash);
  }

  async function execute(request, signer, options) {
    return executePrepared(await prepare(request), signer, options);
  }

  return { snapshot, prepare, execute, executePrepared, confirm };
}
