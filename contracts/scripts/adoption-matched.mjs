import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { register } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  AbiCoder, ContractFactory, Interface, MaxUint256, ZeroAddress, keccak256,
} from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {
  describeError, MIN_SQRT, MAX_SQRT,
} from '../../commissioning-runtime/artifacts.mjs';
import { foundryBinary } from './foundry-path.mjs';

register('../../commissioning-runtime/loader.mjs', import.meta.url);
const runtime = await import('./network.mjs');
const root = fileURLToPath(new URL('../../', import.meta.url));
const unit = 1_000_000n;
const start = 1_800_007_200;
const price = 2n ** 96n;
const ordinaryCap = 20_000n * unit;
const nonbindingCap = 2n ** 96n - 1n;
const inventory = 100_000n * unit;
const service = 3_000n * unit;
const bound = 2_400;
const setupGasLimit = 5_000_000;
const orderGasLimit = 1_500_000;
const orderGasPrice = 2_000_000_000n;
const fixture = {
  assetInventory: inventory, quoteInventory: inventory, serviceBudget: service,
  primaryBudget: service * 80n / 100n, standbyBudget: service * 20n / 100n,
  serviceSeconds: 86_400, serviceStartsBeforeBaseline: 20,
  cap: ordinaryCap, nonbindingCap, price, lower: -bound, upper: bound,
  deploymentBps: 9000, lpFee: 3000, protocolFee: 0, tickSpacing: 60, decimals: 6,
  orderGasPrice, orderGasLimit,
  costAssumptions: {ethQuoteMark: '3000', gasPriceGwei: ['1', '5', '20'], externalFees: 'Unmeasured'},
};
const armIds = ['hook-cap', 'nonbinding-cap', 'atomic-facility', 'hookless-facility', 'hookless-ephemeral'];
const gas = {gasLimit: setupGasLimit};
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const serialize = value => runtime.json(value) + '\n';
const resolve = relative => path.resolve(root, relative);
const compiled = resolve('contracts/out/MatchedExecution.sol');

function check(ok, problem) {
  if (!ok) throw new Error(problem);
}

function fixturesArtifact(name) {
  return JSON.parse(fs.readFileSync(path.join(compiled, `${name}.json`), 'utf8'));
}

function manifest() {
  const sources = [
    'contracts/scripts/adoption-matched.mjs', 'contracts/scripts/foundry-path.mjs',
    'contracts/scripts/network.mjs', 'contracts/test/MatchedExecution.sol',
    'contracts/foundry.toml', 'contracts/package-lock.json',
    'commissioning-runtime/artifacts.mjs', 'commissioning-runtime/loader.mjs',
    'commissioning-runtime/vendor/ethers-6.16.0.mjs', 'commissioning-runtime/artifacts/manifest.json',
    'workbench/clients/inventory.mjs', 'workbench/clients/passive.mjs', 'adoption/runner/public-smoke.json',
  ];
  const artifacts = fs.readdirSync(resolve('commissioning-runtime/artifacts')).filter(name => name !== 'manifest.json');
  return {
    fixture, armIds, anvil:{version:'1.7.1', sha256:sha256(fs.readFileSync(foundryBinary('anvil')))},
    sources: Object.fromEntries(sources.map(file => [file, sha256(fs.readFileSync(resolve(file)))])),
    artifacts: Object.fromEntries(artifacts.sort().map(name => [name, sha256(fs.readFileSync(resolve(`commissioning-runtime/artifacts/${name}`)))])),
    fixtureCreationBytecode: Object.fromEntries(['MatchedAtomicRouter','MatchedNativePosition','MatchedEphemeralRouter','MatchedEphemeralPosition']
      .map(name => [name, keccak256(fixturesArtifact(name).bytecode.object)])),
  };
}

function validate(tape) {
  const uint = value => typeof value === 'string' && /^\d{1,78}$/.test(value) && BigInt(value) <= MaxUint256;
  check(tape.schemaVersion === 1 && Array.isArray(tape.cohorts) && tape.cohorts.length === 2, 'Expected two v1 cohorts');
  check(new Set(tape.cohorts.map(c => c.id)).size === 2, 'Cohorts require distinct ids');
  for (const cohort of tape.cohorts) {
    const orders = cohort.orders;
    check(['ordinary','one-sided'].includes(cohort.id) && Array.isArray(orders) && orders.length >= 2, 'Invalid cohort');
    let previous = 1;
    const ids = new Set();
    for (const order of orders) {
      const {id, atSeconds, deadlineSeconds, direction, amount, exactInput, maxInput, minOutput} = order;
      check(typeof id === 'string' && id.length > 0 && !ids.has(id), `Duplicate or missing order id in ${cohort.id}`);
      check(Number.isInteger(atSeconds) && atSeconds >= previous + 2 && atSeconds <= 3600, `Invalid attempt time for ${id}`);
      check(Number.isInteger(deadlineSeconds) && deadlineSeconds >= 0 && deadlineSeconds <= 86400, `Invalid deadline for ${id}`);
      check(['quoteIn','quoteOut'].includes(direction) && typeof exactInput === 'boolean', `Invalid order direction for ${id}`);
      check(uint(amount) && BigInt(amount) > 0n && BigInt(amount) < 2n ** 127n && uint(maxInput) && uint(minOutput), `Invalid raw token amount for ${id}`);
      previous = atSeconds;
      ids.add(id);
    }
  }
}

async function availablePort() {
  const listener = net.createServer();
  await new Promise((ok, fail) => listener.once('error', fail).listen(0, '127.0.0.1', ok));
  const port = listener.address().port;
  await new Promise((ok, fail) => listener.close(error => error ? fail(error) : ok()));
  return port;
}

async function openLocalChain(directory) {
  const port = await availablePort();
  const rpc = `http://127.0.0.1:${port}`;
  const anvil = foundryBinary('anvil');
  const child = spawn(anvil, [
    '--host', '127.0.0.1', '--port', String(port), '--chain-id', '31337',
    '--hardfork', 'cancun', '--gas-limit', '60000000', '--timestamp', '1800000000', '--silent',
  ], {stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true});
  let diagnostic = '';
  child.stderr.on('data', chunk => { diagnostic += chunk; });
  child.once('error', error => { diagnostic += error.message; });
  try {
    for (let attempt = 0; attempt < 80; attempt++) {
      try {
        const response = await fetch(rpc, {
          method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({jsonrpc:'2.0', id:1, method:'eth_blockNumber', params:[]}),
        });
        if ((await response.json()).result === '0x0') break;
      } catch { /* startup polling */ }
      check(child.exitCode === null && attempt < 79, `Anvil did not start: ${diagnostic}`);
      await delay(100);
    }
    process.env.OMO_NETWORK_RPC = rpc;
    process.env.OMO_NETWORK_DIR = directory;
    return {ctx: await runtime.connect(), child};
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function next(ctx, timestamp, mine = false) {
  await ctx.provider.send('evm_setNextBlockTimestamp', [timestamp]);
  if (mine) await ctx.provider.send('evm_mine', []);
}

async function rawReceipt(ctx, hash) {
  const [rpc, transaction] = await Promise.all([
    ctx.provider.send('eth_getTransactionReceipt', [hash]),
    ctx.provider.send('eth_getTransactionByHash', [hash]),
  ]);
  check(rpc && transaction, `Missing raw transaction or receipt ${hash}`);
  const block = await ctx.provider.send('eth_getBlockByHash', [rpc.blockHash, false]);
  return {
    status: Number(rpc.status), transactionHash: rpc.transactionHash, blockNumber: Number(rpc.blockNumber),
    blockHash: rpc.blockHash, blockTimestamp: Number(block.timestamp), gasUsed: BigInt(rpc.gasUsed).toString(),
    effectiveGasPrice: BigInt(rpc.effectiveGasPrice).toString(), logs: rpc.logs,
    from: rpc.from, to: rpc.to, transaction, rawReceipt: rpc, block,
  };
}

async function receiptsFor(ctx, recorded) {
  return Promise.all(recorded.map(async row => ({label: row.label, role: row.role, ...await rawReceipt(ctx, row.transactionHash)})));
}

async function deployFixture(ctx, name, role, args) {
  const artifact = fixturesArtifact(name);
  let contract;
  await runtime.tx(ctx, `Deploy ${name}`, role, async () => {
    contract = await new ContractFactory(artifact.abi, artifact.bytecode.object, ctx.signers[role]).deploy(...args);
    return contract.deploymentTransaction();
  });
  return contract;
}

const poolKeyType = 'tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)';
const poolIdFor = key => keccak256(AbiCoder.defaultAbiCoder().encode([poolKeyType], [key]));

async function provisionService(ctx, branch) {
  const {c, baseline, poolId, owner, escrow, position, native, meta} = branch;
  const startTime = baseline - fixture.serviceStartsBeforeBaseline;
  const endTime = startTime + fixture.serviceSeconds;
  const issuer = ctx.signers[owner];
  await runtime.tx(ctx, 'Set authorized escrow controller', owner, () => escrow.connect(issuer).setController(position.target));
  await runtime.tx(ctx, 'Reserve funded primary retainer', owner,
    () => escrow.connect(issuer).createAgreement(poolId, ctx.roles.operator, fixture.primaryBudget, startTime, endTime));
  await runtime.tx(ctx, 'Reserve funded standby retainer', owner,
    () => escrow.connect(issuer).createAgreement(poolId, ctx.roles.fallback, fixture.standbyBudget, startTime, endTime));
  if (native) {
    for (const [id, role] of ['operator', 'fallback'].entries()) {
      await runtime.tx(ctx, 'Provider accepts funded native comparator service', role,
        () => escrow.connect(ctx.signers[role]).acceptAgreement(id));
    }
  } else {
    await runtime.tx(ctx, 'Bind primary service agreement', owner, () => c.vault.connect(issuer).configureService(escrow.target, 0));
    await runtime.tx(ctx, 'Propose primary exact mandate', owner, () => c.vault.connect(issuer).proposeOperator(ctx.roles.operator));
    await runtime.tx(ctx, 'Propose standby exact mandate', owner, () => c.vault.connect(issuer).proposeFallback(ctx.roles.fallback, 1));
    meta.commission = {primary:'operator', standby:'fallback', start:startTime, end:endTime, primaryAgreementId:'0', standbyAgreementId:'1'};
    await runtime.accept(ctx, meta, {role:'operator'});
    await runtime.accept(ctx, meta, {role:'fallback'});
  }
}

async function prepare(ctx, meta, facility, id, baseline) {
  const ephemeral = id === 'hookless-ephemeral';
  const native = ephemeral || id === 'hookless-facility';
  const atomic = native || id === 'atomic-facility';
  const key = native ? [...meta.poolKey.slice(0, 2), fixture.lpFee, fixture.tickSpacing, ZeroAddress] : meta.poolKey;
  const poolId = poolIdFor(key);
  const {c} = runtime.bind(ctx, meta);
  const owner = meta.config.issuerRole;
  const issuer = ctx.signers[owner];
  const quoteIs0 = key[0].toLowerCase() === c.quote.target.toLowerCase();
  const [low, high] = await Promise.all([c.lens.sqrtAtTick(-bound), c.lens.sqrtAtTick(bound)]);
  const deploy = inventory * BigInt(fixture.deploymentBps) / 10_000n;
  const amount0Liquidity = deploy * high / (high - price);
  const amount1Liquidity = deploy * price / (price - low);
  const liquidity = amount0Liquidity < amount1Liquidity ? amount0Liquidity : amount1Liquidity;
  let position = c.vault;
  if (ephemeral) {
    position = await deployFixture(ctx, 'MatchedEphemeralPosition', owner,
      [c.manager.target, facility.target, ctx.roles.operator, key, -bound, bound, liquidity]);
  } else if (native) {
    position = await deployFixture(ctx, 'MatchedNativePosition', owner, [c.manager.target, ctx.roles.operator, key]);
  }
  const branch = {id, native, atomic, ephemeral, baseline, key, poolId, quoteIs0, position, c, owner, meta, liquidity,
    router: atomic ? facility : c.router, facility, escrow:c.escrow};
  if (native) {
    for (const token of [c.asset, c.quote]) {
      await runtime.tx(ctx, 'Move prefunded inventory to issuer for native position', owner,
        () => c.vault.connect(issuer).withdraw(token.target, inventory, ctx.roles[owner], gas));
      await runtime.tx(ctx, ephemeral ? 'Issuer funds the isolated ephemeral position holder' : 'Issuer approves native position funding', owner,
        () => ephemeral ? token.connect(issuer).transfer(position.target, inventory) : token.connect(issuer).approve(position.target, inventory));
    }
  } else {
    meta.config.flowBudget = (id === 'hook-cap' ? ordinaryCap : nonbindingCap).toString();
    await runtime.approve(ctx, meta, {role: 'curator'});
  }
  await provisionService(ctx, branch);
  if (atomic) {
    await runtime.tx(ctx, 'Set matching router-enforced quote allowance', 'curator', () => facility.configure(key, ordinaryCap));
  }
  if (ephemeral) {
    await runtime.tx(ctx, 'Bind funded test position to its one protected router', 'curator',
      () => facility.configurePosition(key, position.target));
  }

  await next(ctx, baseline - 10);
  await runtime.tx(ctx, native ? 'Initialize canonical hookless v4 pool' : 'Issuer initializes actual V14 hooked market', owner,
    () => native ? c.manager.connect(issuer).initialize(key, price, gas) : c.vault.connect(issuer).launch(price, fixture.lpFee, gas));
  const [epoch, termsHash, nonce] = native ? [] : await Promise.all([
    c.vault.operatorEpoch(), c.vault.termsHash(), c.vault.planNonce(),
  ]);
  await next(ctx, baseline - 9);
  const operator = ctx.signers.operator;
  await runtime.tx(ctx, ephemeral ? 'Accepted primary activates the fixed staged range' : 'Accepted primary places the matched concentrated position', 'operator',
    () => ephemeral ? position.connect(operator).enable(gas) : native ? position.connect(operator).modify(-bound, bound, liquidity, gas) :
      c.vault.connect(operator).executePlan(runtime.digest({poolId, liquidity}), epoch,
        termsHash, baseline + 60, nonce, fixture.lpFee,
        [[-bound, bound, liquidity, inventory, inventory, 0, 0]], gas));
  return branch;
}

async function marketState(ctx, branch) {
  const {c, native, atomic, key, poolId, owner, escrow, position, facility, quoteIs0} = branch;
  const block = await ctx.provider.getBlock('latest');
  const at = {blockTag: block.number};
  const subjects = {
    trader: ctx.roles.trader, issuer: ctx.roles[owner], primary: ctx.roles.operator,
    standby: ctx.roles.fallback, poolManager: c.manager.target, position: position.target, escrow: escrow.target,
  };
  const [pool, hook, facilityPolicy, protocolQuoteFees, protocolAssetFees, operator,
    balances, agreements, reserved, authority, positions, staging] = await Promise.all([
    c.lens.poolState(key, at), native ? null : c.hook.policies(poolId, at),
    atomic ? facility.policies(poolId, at) : null,
    c.manager.protocolFeesAccrued(c.quote.target, at), c.manager.protocolFeesAccrued(c.asset.target, at),
    position.operator(at),
    Promise.all(Object.entries(subjects).map(async ([role, address]) => {
      const [quote, asset] = await Promise.all([c.quote.balanceOf(address, at), c.asset.balanceOf(address, at)]);
      return [role, {address, quote, asset}];
    })),
    Promise.all([0,1].map(async id => {
      const [detail, earned] = await Promise.all([escrow.agreements(id, at), escrow.earned(id, at)]);
      return {id, provider:detail.provider, total:detail.total, paid:detail.paid, earned,
        accepted:detail.accepted, cancelled:detail.cancelled, cancelledAt:Number(detail.cancelledAt)};
    })),
    escrow.reserved(at),
    native ? null : Promise.all([c.vault.operatorEpoch(at), c.vault.fallbackOperator(at), c.vault.termsHash(at), c.vault.operatorTermsHash(at)]),
    native ? null : c.vault.getPositions(at),
    branch.ephemeral ? Promise.all([position.enabled(at), position.staged(at), position.cumulativeFees0(at), position.cumulativeFees1(at)]) : null,
  ]);
  const principalLiquidity = branch.closed || branch.ephemeral ? 0n : branch.liquidity;
  const [principal0, principal1] = await c.lens.amountsForLiquidity(pool.sqrtPriceX96, -bound, bound, principalLiquidity, at);
  const quotedBalances = Object.fromEntries(balances);
  const principalQuote = quoteIs0 ? principal0 : principal1;
  const principalAsset = quoteIs0 ? principal1 : principal0;
  return {
    blockNumber:block.number, blockHash:block.hash, blockTimestamp:block.timestamp,
    pool:{sqrtPriceX96:pool.sqrtPriceX96, tick:Number(pool.tick), lpFee:Number(pool.lpFee),
      protocolFee:Number(pool.protocolFee), activeLiquidity:pool.liquidity},
    hookPolicy:hook && {budget:hook.budget, netOutflow:hook.netOutflow, initialized:hook.initialized, paused:hook.paused},
    facilityPolicy:facilityPolicy && {budget:facilityPolicy.budget, netOutflow:facilityPolicy.netOutflow, configured:facilityPolicy.configured},
    netOutflow:facilityPolicy?.netOutflow ?? hook?.netOutflow ?? null, protocolQuoteFees, protocolAssetFees,
    balances:quotedBalances,
    inventory:{principalQuote, principalAsset,
      totalQuote:principalQuote + quotedBalances.position.quote + quotedBalances.issuer.quote,
      totalAsset:principalAsset + quotedBalances.position.asset + quotedBalances.issuer.asset,
      valuation:'Position principal is a lens mark. Recovery receipts and balance deltas give exact inventory including accrued fees.'},
    authority:{operator, epoch:authority?.[0] ?? null, fallback:authority?.[1] ?? null,
      termsHash:authority?.[2] ?? null, acceptedTermsHash:authority?.[3] ?? null,
      positions:positions?.map(p => ({id:p.id, lower:p.lower, upper:p.upper, liquidity:p.liquidity})) ?? null},
    service:{reserved, agreements},
    staging:staging && {enabled:staging[0], staged:staging[1], fee0:staging[2], fee1:staging[3]},
  };
}

const errors = new Interface([
  'error WrappedError(address target, bytes4 selector, bytes reason, bytes details)',
  'error BudgetExceeded(int256 attemptedNetOutflow, uint256 budget)', 'error Slippage()', 'error Expired()',
]);

async function explainRevert(ctx, hash) {
  const trace = await ctx.provider.send('debug_traceTransaction', [hash, {disableMemory:true, disableStorage:true, disableStack:true}]);
  const raw = trace.returnValue ?? '';
  const revertData = raw.startsWith('0x') ? raw : `0x${raw}`;
  let reason = revertData;
  for (let i = 0; i < 3; i++) {
    let parsed;
    try { parsed = errors.parseError(reason); } catch { /* some core errors are not in the test ABI */ }
    if (parsed?.name === 'WrappedError') { reason = parsed.args.reason; continue; }
    if (parsed) return {revertData, reason:parsed.name, args:parsed.args.map(String)};
    break;
  }
  return {revertData, reason:describeError({data:revertData, message:'Unknown revert selector'})};
}

async function runOrder(ctx, branch, order, router = branch.router) {
  const {c, baseline, key, quoteIs0} = branch;
  const {amount, exactInput, atSeconds, deadlineSeconds} = order;
  const zeroForOne = order.direction === 'quoteIn' ? quoteIs0 : !quoteIs0;
  const params = [zeroForOne, exactInput ? -BigInt(amount) : BigInt(amount), zeroForOne ? MIN_SQRT : MAX_SQRT];
  const before = await marketState(ctx, branch);
  const deadline = baseline + deadlineSeconds;
  await next(ctx, baseline + atSeconds);
  const sent = await runtime.tx(ctx, `Attempt ${order.id}`, 'trader',
    () => router.connect(ctx.signers.trader).swap(key, params, order.maxInput, order.minOutput, deadline,
      {gasLimit:orderGasLimit, gasPrice:orderGasPrice, type:0}), {allowRevert:true});
  const [receipt, after, failure] = await Promise.all([
    rawReceipt(ctx, sent.transactionHash), marketState(ctx, branch),
    sent.status === 0 ? explainRevert(ctx, sent.transactionHash) : null,
  ]);
  check(receipt.blockTimestamp === baseline + atSeconds, `Order ${order.id} mined at the wrong timestamp`);
  const inputToken = order.direction === 'quoteIn' ? 'quote' : 'asset';
  const outputToken = order.direction === 'quoteIn' ? 'asset' : 'quote';
  const input = before.balances.trader[inputToken] - after.balances.trader[inputToken];
  const output = after.balances.trader[outputToken] - before.balances.trader[outputToken];
  const onTime = receipt.blockTimestamp <= deadline;
  const full = exactInput ? input === BigInt(amount) : output === BigInt(amount);
  const signedQuoteOutflow = order.direction === 'quoteIn' ? -input : output;
  const protocolQuoteFees = after.protocolQuoteFees - before.protocolQuoteFees;
  const classification = !onTime ? 'late' : receipt.status === 0 ? 'failed' :
    input === 0n || output === 0n ? 'empty' : full ? 'full' : 'partial';
  check(receipt.status !== 0 || input === 0n && output === 0n, `Failed order ${order.id} moved inventory`);
  if (receipt.status === 0) {
    check(after.pool.sqrtPriceX96 === before.pool.sqrtPriceX96 && after.pool.activeLiquidity === before.pool.activeLiquidity
      && after.netOutflow === before.netOutflow, `Failed order ${order.id} changed the pool or active policy ledger`);
  }
  check(receipt.status !== 1 || onTime && input <= BigInt(order.maxInput) && output >= BigInt(order.minOutput), `Order ${order.id} broke its customer bounds`);
  if (receipt.status === 1 && router.target === branch.router.target) {
    check(after.netOutflow - before.netOutflow === signedQuoteOutflow + protocolQuoteFees, `Order ${order.id} ledger differs from settled flow`);
  }
  if (branch.ephemeral) {
    check(!before.staging.staged && !after.staging.staged && before.pool.activeLiquidity === 0n && after.pool.activeLiquidity === 0n,
      `Order ${order.id} left funded sponsor liquidity between calls`);
  }
  const gasUsed = BigInt(receipt.gasUsed);
  return {order, receipt, before, after, input, output, inputToken, outputToken, classification, failure,
    onTime, full, deadline, signedQuoteOutflow, protocolQuoteFees,
    payer:ctx.roles.trader, recipient:ctx.roles.trader, router:router.target,
    executionGasCostWei:gasUsed * BigInt(receipt.effectiveGasPrice),
    gasQuoteRawAtScenarios:Object.fromEntries(fixture.costAssumptions.gasPriceGwei.map(gwei =>
      [gwei, gasUsed * BigInt(gwei) * BigInt(fixture.costAssumptions.ethQuoteMark) * unit / 1_000_000_000n])),
  };
}

async function handover(ctx, branch, at) {
  const {owner, c, native, position, escrow} = branch;
  const offset = ctx.receipts.length;
  const before = await marketState(ctx, branch);
  await next(ctx, at);
  if (native) {
    await runtime.tx(ctx, 'Issuer cancels outgoing primary retainer', owner, () => escrow.connect(ctx.signers[owner]).cancelAgreement(0, gas));
    await next(ctx, at + 1);
    await runtime.tx(ctx, 'Issuer assigns native position authority to retained standby', owner,
      () => position.connect(ctx.signers[owner]).reassign(ctx.roles.fallback, gas));
  } else {
    await runtime.tx(ctx, 'Issuer activates the accepted V14 standby', owner, () => c.vault.connect(ctx.signers[owner]).activateFallback(gas));
  }
  const after = await marketState(ctx, branch);
  check(after.authority.operator === ctx.roles.fallback, 'Handover did not install the stand-by');
  check(after.netOutflow === before.netOutflow && after.pool.sqrtPriceX96 === before.pool.sqrtPriceX96
    && after.pool.activeLiquidity === before.pool.activeLiquidity, 'Handover changed the live pool or quote accounting');
  return {before, after, receipts:await receiptsFor(ctx, ctx.receipts.slice(offset))};
}

async function recover(ctx, branch, final) {
  const {owner, c, native, ephemeral, position, escrow, liquidity, quoteIs0} = branch;
  const issuer = ctx.signers[owner];
  const offset = ctx.receipts.length;
  await next(ctx, final.blockTimestamp + 1);
  const close = await runtime.tx(ctx, ephemeral ? 'Issuer withdraws outside-pool holdings and disables staging' : 'Issuer closes the matched position',
    owner, () => ephemeral ? position.connect(issuer).withdrawAll(gas) : native ?
      position.connect(issuer).modify(-bound, bound, -liquidity, gas) : c.vault.connect(issuer).closeAllPositions(0, 0, gas));
  const closeReceipt = await rawReceipt(ctx, close.transactionHash);
  branch.closed = true;
  const closeState = await marketState(ctx, branch);
  let fee0, fee1;
  if (ephemeral) {
    fee0 = closeState.staging.fee0;
    fee1 = closeState.staging.fee1;
  } else if (native) {
    const settled = closeReceipt.logs.filter(l => l.address.toLowerCase() === position.target.toLowerCase())
      .map(l => position.interface.parseLog(l)).find(l => l?.name === 'PositionSettled');
    fee0 = settled.args.fee0;
    fee1 = settled.args.fee1;
  } else {
    [fee0, fee1] = await Promise.all([c.vault.collectedFees0(), c.vault.collectedFees1()]);
    for (const [token, name] of [[c.asset,'asset'], [c.quote,'quote']]) {
      await runtime.tx(ctx, `Issuer withdraws recovered ${name}`, owner,
        () => c.vault.connect(issuer).withdraw(token.target, closeState.balances.position[name], ctx.roles[owner], gas));
    }
  }
  const inventorySettled = await marketState(ctx, branch);
  await next(ctx, final.blockTimestamp + 10);
  await runtime.tx(ctx, 'Issuer cancels the retained standby service after its last coverage window', owner, () => native ?
    escrow.connect(issuer).cancelAgreement(1, gas) : c.vault.connect(issuer).revokeOperator(gas));
  for (const [id, role] of ['operator','fallback'].entries()) {
    await runtime.tx(ctx, 'Provider claims earned retainer', role, () => escrow.connect(ctx.signers[role]).claim(id, gas));
  }
  const balanceToRefund = await c.quote.balanceOf(escrow.target) - await escrow.reserved();
  await runtime.tx(ctx, 'Issuer refunds unreserved service escrow', owner, () => escrow.connect(issuer).refundUnreserved(balanceToRefund, gas));
  return {closeState, inventorySettled, recovered:await marketState(ctx, branch), balanceToRefund,
    collectedQuoteFees: quoteIs0 ? fee0 : fee1, collectedAssetFees: quoteIs0 ? fee1 : fee0,
    receipts:await receiptsFor(ctx, ctx.receipts.slice(offset))};
}

async function rewind(ctx, action) {
  const offset = ctx.receipts.length;
  const checkpoint = await ctx.provider.send('evm_snapshot', []);
  try { return await action(); }
  finally {
    check(await ctx.provider.send('evm_revert', [checkpoint]), 'Failed to restore experiment fixture');
    ctx.receipts.length = offset;
  }
}

async function replay(ctx, branch, cohort, preflight) {
  const {baseline, c, poolId, key, meta} = branch;
  const initial = await marketState(ctx, branch);
  const orders = [];
  for (const order of cohort.orders) orders.push(await runOrder(ctx, branch, order));
  await next(ctx, baseline + cohort.orders.at(-1).atSeconds + 10, true);
  const final = await marketState(ctx, branch);
  const recovery = await recover(ctx, branch, final);
  const descriptor = {poolId, poolKey:key, poolManager:c.manager.target, hook:branch.native ? null : c.hook.target,
    quote:c.quote.target, asset:c.asset.target, payer:ctx.roles.trader, recipient:ctx.roles.trader,
    router:branch.router.target, position:branch.position.target, escrow:c.escrow.target,
    issuer:ctx.roles[branch.owner], epochStart:baseline, quoteIs0:branch.quoteIs0, market:meta.symbol,
    grossPositionLiquidity:branch.liquidity, ephemeralLiquidity:branch.ephemeral};
  const gasUsed = orders.reduce((total, order) => total + BigInt(order.receipt.gasUsed), 0n);
  const allEarned = state => state.service.agreements.reduce((sum, a) => sum + a.earned, 0n);
  return {id:branch.id, descriptor, ...descriptor, ...preflight, initial, orders, final, recovery, metrics:{
    traderGasUsed:gasUsed, serviceEarnedAtBeginning:allEarned(initial), serviceEarnedAtEnd:allEarned(final),
    serviceEarnedDuringOrders:allEarned(final) - allEarned(initial),
    servicePaidAfterRecovery: recovery.recovered.service.agreements.reduce((sum, a) => sum + a.paid, 0n),
  }};
}

async function observeOrdinaryRoute(ctx, branch) {
  return rewind(ctx, async () => {
    const order = {id:'alternate-ordinary-route', atSeconds:5, deadlineSeconds:20, direction:'quoteOut',
      exactInput:false, amount:(21_000n * unit).toString(), maxInput:(30_000n * unit).toString(), minOutput:(21_000n * unit).toString()};
    return runOrder(ctx, branch, order, branch.c.router);
  });
}

async function runCohort(ctx, meta, facility, stagedFacility, cohort, index) {
  const baseline = start + index * 20000;
  const touched = ctx.receipts.length;
  const nativeCommon = async (id, router) => {
    const branch = await prepare(ctx, meta, router, id, baseline);
    const serviceHandover = await handover(ctx, branch, baseline - 7);
    await next(ctx, baseline - 1, true);
    await next(ctx, baseline, true);
    const setupReceipts = await receiptsFor(ctx, ctx.receipts.slice(touched));
    const ordinaryRouteProbe = await observeOrdinaryRoute(ctx, branch);
    return replay(ctx, branch, cohort, {serviceHandover, setupReceipts, ordinaryRouteProbe});
  };
  const hooked = await rewind(ctx, async () => {
    const live = await prepare(ctx, meta, facility, 'hook-cap', baseline);
    const serviceHandover = await handover(ctx, live, baseline - 7);
    await runtime.tx(ctx, 'Configure the experimental route for the same V14 pool', 'curator', () => facility.configure(live.key, ordinaryCap, gas));
    const commonSnapshot = await marketState(ctx, live);
    const sharedSetup = await receiptsFor(ctx, ctx.receipts.slice(touched));
    const arms = [];
    for (const id of armIds.slice(0,3)) {
      const branch = {...live, id, atomic:id === 'atomic-facility', router:id === 'atomic-facility' ? facility : live.c.router};
      const result = await rewind(ctx, async () => {
        let capIntervention = null;
        if (id === 'hook-cap') {
          await next(ctx, baseline - 1, true);
        } else {
          await next(ctx, baseline - 1);
          const tx = await runtime.tx(ctx, 'Issuer changes only the current quote-outflow budget', branch.owner,
            () => branch.c.hook.connect(ctx.signers[branch.owner]).setBudget(branch.poolId, nonbindingCap, gas));
          capIntervention = await rawReceipt(ctx, tx.transactionHash);
        }
        await next(ctx, baseline, true);
        const ordinaryRouteProbe = await observeOrdinaryRoute(ctx, branch);
        return replay(ctx, branch, cohort, {serviceHandover, capIntervention, ordinaryRouteProbe});
      });
      arms.push(result);
    }
    return {arms, commonSnapshot, sharedSetup};
  });
  const diagnostic = await rewind(ctx, () => nativeCommon('hookless-facility', facility));
  const staged = await rewind(ctx, () => nativeCommon('hookless-ephemeral', stagedFacility));
  return {id:cohort.id, epochStart:baseline, commonSnapshot:hooked.commonSnapshot, hookedSetupReceipts:hooked.sharedSetup,
    arms:[...hooked.arms, diagnostic, staged]};
}

async function run(inputPath, outputPath) {
  const input = fs.readFileSync(inputPath);
  const tape = JSON.parse(input);
  validate(tape);
  const release = manifest();
  const temporary = resolve('.daiboon');
  fs.mkdirSync(temporary, {recursive:true});
  const directory = fs.mkdtempSync(path.join(temporary, 'matched-v14-'));
  const {ctx, child} = await openLocalChain(directory);
  try {
    await runtime.bootstrap(ctx);
    const {c} = runtime.bind(ctx);
    const facility = await deployFixture(ctx, 'MatchedAtomicRouter', 'curator', [c.manager.target, c.quote.target]);
    const stagedFacility = await deployFixture(ctx, 'MatchedEphemeralRouter', 'curator', [c.manager.target, c.quote.target]);
    const markets = [];
    for (const [index, cohort] of tape.cohorts.entries()) {
      const {marketId} = await runtime.createMarket(ctx, {config:{name:`Local matched market ${cohort.id}`,
        symbol:index === 0 ? 'mONE' : 'mTWO', issuerRole:index === 0 ? 'issuer' : 'issuer2',
        quoteInventory:inventory.toString(), assetInventory:inventory.toString(), serviceBudget:service.toString(),
        flowBudget:ordinaryCap.toString(), serviceSeconds:fixture.serviceSeconds, initialFee:fixture.lpFee}});
      const meta = runtime.marketMeta(ctx, marketId);
      await runtime.fund(ctx, meta, {role:meta.config.issuerRole});
      const {asset} = runtime.bind(ctx, meta).c;
      const issuerRole = meta.config.issuerRole;
      const unallocated = await asset.balanceOf(ctx.roles[issuerRole]);
      await runtime.tx(ctx, 'Allocate the remaining finite synthetic issuance to the shared test payer', issuerRole,
        () => asset.connect(ctx.signers[issuerRole]).transfer(ctx.roles.trader, unallocated));
      for (const token of [c.quote, asset]) {
        for (const router of [facility, stagedFacility]) {
          await runtime.tx(ctx, 'Trader approves atomic alternative on the same wallet', 'trader',
            () => token.connect(ctx.signers.trader).approve(router.target, MaxUint256));
        }
      }
      markets.push(meta);
    }
    const sharedSetupReceipts = await receiptsFor(ctx, ctx.receipts);
    const cohorts = [];
    for (const [index, cohort] of tape.cohorts.entries()) {
      process.stderr.write(`Running ${cohort.id} on isolated Anvil\n`);
      cohorts.push(await runCohort(ctx, markets[index], facility, stagedFacility, cohort, index));
    }
    const results = {schemaVersion:1, chainId:31337, clientVersion:ctx.clientVersion, inputSha256:sha256(input),
      manifestSha256:sha256(serialize(release)), fixture, contracts:ctx.network.contracts, release, sharedSetupReceipts, cohorts};
    fs.mkdirSync(path.dirname(outputPath), {recursive:true});
    fs.writeFileSync(outputPath, serialize(results));
  } finally {
    ctx.provider.destroy();
    child.kill();
  }
}

const args = process.argv.slice(2);
if (args[0] === '--manifest' && args.length <= 2) {
  const contents = serialize(manifest());
  if (args[1]) fs.writeFileSync(path.resolve(args[1]), contents);
  else process.stdout.write(contents);
} else if (args.length === 2) {
  await run(path.resolve(args[0]), path.resolve(args[1]));
} else {
  throw new Error('Supply TAPE.json RECEIPTS.json or --manifest');
}
