import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  Contract, Interface, Wallet, keccak256, parseEther,
} from '../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {artifact, MIN_SQRT, MAX_SQRT} from '../commissioning-runtime/artifacts.mjs';
import {createDemoChain} from './chain.mjs';
import {createForkManager, forkNetworks} from './forks.mjs';

const swapEvents = new Interface([
  'event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)',
  'event FlowAccounted(bytes32 indexed poolId,int256 quoteDelta,uint256 protocolFee,int256 netOutflow)',
]);
const erc20 = ['function balanceOf(address) view returns (uint256)', 'function approve(address,uint256) returns (bool)'];
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

async function settle(provider, signer, managerAddress, market, side, amountIn) {
  const swapRouter = new Contract(market.router, artifact('DemoSwapRouter').abi, signer);
  const input = new Contract(side === 'sell' ? market.asset : market.quote, erc20, signer);
  const output = new Contract(side === 'sell' ? market.quote : market.asset, erc20, signer);
  assert.equal((await (await input.approve(market.router, amountIn)).wait()).status, 1);
  const zeroForOne = same(market.poolKey[0], input.target);
  const order = [zeroForOne, -amountIn, zeroForOne ? MIN_SQRT : MAX_SQRT];
  const deadline = (await provider.getBlock('latest')).timestamp + 300;
  const quoted = await swapRouter.swap.staticCall(market.poolKey, order, amountIn, 1, deadline);
  const quotedOutput = BigInt.asIntN(128, zeroForOne ? quoted : quoted >> 128n);
  assert.ok(quotedOutput > 0n);
  const [beforeIn, beforeOut] = await Promise.all([input.balanceOf(signer.address), output.balanceOf(signer.address)]);
  const tx = await swapRouter.swap(market.poolKey, order, amountIn, quotedOutput * 99n / 100n || 1n, deadline);
  const receipt = await tx.wait();
  assert.equal(receipt.status, 1);
  assert.equal((await provider.getBlock(receipt.blockNumber)).hash, receipt.blockHash);
  const [afterIn, afterOut] = await Promise.all([input.balanceOf(signer.address), output.balanceOf(signer.address)]);
  assert.equal(beforeIn - afterIn, amountIn);
  assert.equal(afterOut - beforeOut, quotedOutput);
  const matched = (address, event) => receipt.logs.filter(log => same(log.address, address) && log.topics[0] === swapEvents.getEvent(event).topicHash)
    .map(log => swapEvents.parseLog(log).args);
  const [swapped] = matched(managerAddress, 'Swap');
  assert.equal(swapped.id, market.poolId);
  const [flow] = matched(market.hook, 'FlowAccounted');
  assert.equal(flow.poolId, market.poolId);
  assert.equal(flow.quoteDelta, side === 'sell' ? quotedOutput : -amountIn);
  return {side, hash: receipt.hash, blockNumber: receipt.blockNumber, blockHash: receipt.blockHash,
    amountIn: amountIn.toString(), amountOut: quotedOutput.toString(), gasUsed: receipt.gasUsed.toString(),
    quoteDelta: flow.quoteDelta.toString(), netOutflow: flow.netOutflow.toString(), fee: swapped.fee.toString()};
}

async function issueWithOwnWallet(manager, fork, source, otherMarket) {
  const wallet = Wallet.createRandom();
  const supplier = Wallet.createRandom();
  assert.ok(!Object.values(fork.roles).some(role => same(role, wallet.address)));
  assert.ok(!Object.values(fork.roles).some(role => same(role, supplier.address)));
  assert.notEqual(supplier.address, wallet.address);
  await manager.fund(fork.id, {marketId: source.marketId, address: wallet.address});
  await manager.fund(fork.id, {marketId: source.marketId, address: supplier.address});
  const issue = {
    action: 'issue', market: source.marketId, name: 'Connected issuer rehearsal', symbol: 'dOWN',
    actor: wallet.address, assetInventory: '5000000', quoteInventory: parseEther('5').toString(),
    serviceBudget: parseEther('0.2').toString(), flowBudget: parseEther('1').toString(),
    operator: supplier.address, standby: fork.roles.standby,
  };
  await assert.rejects(createDemoChain(manager.context(fork.id, source.marketId)).prepare(issue), /approval|approved/i);
  const approval = await manager.approveSupplier(fork.id, {marketId: source.marketId, address: supplier.address});
  assert.equal(approval.address, supplier.address);
  assert.equal(approval.approved, true);
  assert.equal(approval.alreadyApproved, false);
  const provider = manager.context(fork.id).provider;
  const approvedHead = await provider.getBlockNumber();
  const repeated = await manager.approveSupplier(fork.id, {marketId: source.marketId, address: supplier.address});
  assert.deepEqual(repeated, {...approval, alreadyApproved: true});
  assert.equal(await provider.getBlockNumber(), approvedHead);
  const sourceManifest = manager.context(fork.id, source.marketId).manifest;
  assert.equal(sourceManifest.contracts.registry.address, approval.registry);
  const approvalRows = sourceManifest.receipts.filter(receipt => receipt.transactionHash === approval.receiptHash);
  assert.equal(approvalRows.length, 1);
  assert.equal(approvalRows[0].from, fork.roles.deployer);
  assert.equal(approvalRows[0].supplier, supplier.address);
  const unrelated = manager.context(fork.id, otherMarket).manifest.contracts.registry.address;
  assert.notEqual(unrelated, approval.registry);
  assert.equal(await new Contract(unrelated, artifact('OperatorRegistry').abi, provider).approved(supplier.address), false);

  let market, draft;
  for (let step = 0; step < 5; step++) {
    const result = await manager.withFork(fork.id, async ctx => {
      const chain = createDemoChain(ctx);
      const prepared = await chain.prepare({...issue, draft});
      assert.equal(prepared.step, step);
      const confirmed = await chain.executePrepared(prepared, wallet.connect(ctx.provider));
      assert.equal(confirmed.receipt.from, wallet.address);
      if (confirmed.market) market = await ctx.registerIssued(confirmed.market, confirmed.draft);
      return confirmed;
    }, {persist: true});
    draft = result.draft;
  }
  assert.equal(market.issuer, wallet.address);
  assert.equal(market.quoteDecimals, 18);
  assert.equal(market.quote, source.tokens[1].address);
  assert.equal(market.sourceMarket, source.marketId);
  assert.deepEqual(market.mandate, {operator: supplier.address, standby: fork.roles.standby});
  const faucet = await manager.fund(fork.id, {marketId: market.id, address: wallet.address});
  assert.equal(faucet.balances.length, 1);
  assert.equal(faucet.balances[0].after, parseEther('5.2').toString());
  const rows = {};
  async function finish(action, role, maxSteps, inputs = {}) {
    for (let step = 0; step < maxSteps; step++) {
      const {receipt, prepared} = await manager.withFork(fork.id, async ctx => {
        const walletForRole = {owner: wallet, supplier}[role];
        const signer = walletForRole?.connect(ctx.provider) ?? ctx.signers[role];
        const chain = createDemoChain(ctx);
        const result = await chain.execute({action, actor: signer.address, market: market.id, ...inputs}, signer);
        if (result.receipt) assert.equal(result.receipt.from, signer.address);
        return result;
      }, {persist: true, marketId: market.id});
      if (prepared.complete) return;
      assert.equal(receipt.status, 1);
      (rows[action] ??= []).push(receipt.transactionHash);
      if (['liquidity', 'handover', 'claim'].includes(action)) return;
    }
    assert.fail(`The independent wallet could not complete ${action}.`);
  }
  await finish('fund', 'owner', 14);
  const [offered] = (await createDemoChain(manager.context(fork.id, market.id)).snapshot()).markets;
  assert.equal(offered.vault.proposedOperator, supplier.address);
  assert.equal(offered.service.agreements[0].provider, supplier.address);
  await finish('accept', 'supplier', 3);
  await finish('accept', 'standby', 3);
  await manager.withFork(fork.id, async ctx => {
    const [state] = (await createDemoChain(ctx).snapshot()).markets;
    const timestamp = state.service.agreements[0].start;
    await ctx.provider.send('evm_setNextBlockTimestamp', [timestamp]);
    await ctx.provider.send('evm_mine', []);
  }, {persist: true, marketId: market.id});
  await finish('launch', 'owner', 2);
  await finish('liquidity', 'supplier', 1);
  await finish('fee', 'supplier', 2, {fee: 3100});
  const [active] = (await createDemoChain(manager.context(fork.id, market.id)).snapshot(wallet.address)).markets;
  assert.equal(active.stage, 'active');
  assert.equal(active.vault.operator, supplier.address);
  assert.equal(active.vault.fallback, fork.roles.standby);
  assert.equal(active.pool.lpFee, 3100);
  assert.ok(active.service.standbyReady);
  assert.ok(BigInt(active.pool.activeLiquidity) > 0n);
  const trade = await manager.withFork(fork.id, ({provider, signers}) =>
    settle(provider, signers.trader, fork.manager, market, 'buy', parseEther('0.01')), {persist: true, marketId: market.id});
  await manager.withFork(fork.id, async ({provider}) => {
    await provider.send('evm_increaseTime', [3600]);
    await provider.send('evm_mine', []);
  }, {persist: true});
  await finish('handover', 'owner', 1);
  const [handedOver] = (await createDemoChain(manager.context(fork.id, market.id)).snapshot()).markets;
  assert.equal(handedOver.poolId, market.id);
  assert.equal(handedOver.vault.operator, fork.roles.standby);
  await finish('proposeStandby', 'owner', 3);
  const [fallbackOffer] = (await createDemoChain(manager.context(fork.id, market.id)).snapshot()).markets;
  assert.equal(fallbackOffer.vault.proposedFallback, supplier.address);
  const quoteToken = new Contract(market.quote, erc20, provider);
  const beforeClaim = await quoteToken.balanceOf(supplier.address);
  await finish('claim', 'supplier', 1, {agreementId: '0'});
  const compensation = await quoteToken.balanceOf(supplier.address) - beforeClaim;
  assert.ok(compensation > 0n);
  await finish('recover', 'owner', 6);
  await finish('withdraw', 'owner', 2, {token: 'asset'});
  await finish('withdraw', 'owner', 2, {token: 'quote'});
  const [closed] = (await createDemoChain(manager.context(fork.id, market.id)).snapshot(wallet.address)).markets;
  assert.equal(closed.stage, 'recovered');
  assert.equal(closed.balances.vault.asset, '0');
  assert.equal(closed.balances.vault.quote, '0');
  assert.equal(BigInt(closed.service.agreements[0].paid), compensation);
  return {marketId: market.id, owner: wallet.address, sourceMarket: source.marketId, supplier: supplier.address,
    supplierApproval: {...approval, blockHash: approvalRows[0].blockHash},
    quote: market.quoteToken, receives: faucet.balances[0].after, issuance: draft.receipts, lifecycle: rows, trade,
    accruedCompensationPaid: closed.service.agreements[0].paid, inventoryRecovered: closed.stage === 'recovered'};
}

test('every pinned preset settles both directions on the canonical manager and resumes from disk', {timeout: 360000}, async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'daiboon-fork-matrix-'));
  const first = createForkManager({dataDir});
  let reopened;
  try {
    const checks = await Promise.allSettled(forkNetworks().map(async network => {
      const fork = await first.start({network: network.id, label: `${network.name} market matrix`});
      assert.equal(fork.pin.hash, network.pin.hash);
      assert.notEqual(fork.chainId, network.chainId);
      assert.equal(fork.manager, network.manager);
      const rows = [];
      for (const preset of network.presets) {
        const market = await first.deploy(fork.id, {preset: preset.id});
        assert.equal(market.baseToken.address, preset.baseToken.address);
        assert.equal(market.quoteToken.address, preset.quoteToken.address);
        assert.equal(market.reference.blockHash, network.pin.hash);
        assert.ok(BigInt(market.activeLiquidityAtDeployment) > 0n);
        const caseResult = await first.withFork(fork.id, async ({provider, signers, manifest}) => {
          assert.equal(Number(await provider.send('eth_chainId', [])), fork.chainId);
          const pool = new Contract(market.lens, artifact('MarketLens').abi, provider);
          assert.ok((await pool.poolState(market.poolKey)).liquidity > 0n);
          const initialize = manifest.receipts.find(receipt => receipt.label === 'Issuer launches the canonical Uniswap v4 pool');
          assert.ok(initialize.logs.some(log => same(log.address, network.manager) && log.topics.includes(market.poolId)));
          const sale = await settle(provider, signers.trader, network.manager, market, 'sell', BigInt(market.reference.amountIn));
          const buy = await settle(provider, signers.trader, network.manager, market, 'buy', BigInt(market.reference.amountOut));
          return {initialize: initialize.transactionHash, sale, buy};
        }, {persist: true, marketId: market.id});
        rows.push({preset: preset.id, marketId: market.id, tokens: [market.baseToken, market.quoteToken], hook: market.hook,
          reference: market.reference, funding: market.funding, activeLiquidity: market.activeLiquidityAtDeployment, ...caseResult});
        console.log(`${network.name} ${preset.label} buy and sell settled`);
      }
      assert.equal(new Set(rows.map(row => row.marketId)).size, network.presets.length);
      let custom, independentIssue;
      if (network.id === 'base') {
        const pair = network.presets[3];
        const customInputs = {baseToken: pair.baseToken.address, quoteToken: pair.quoteToken.address,
          openingPrice: '1700', name: 'Explicit custom market', assetAmount: '2', quoteAmount: '3400', serviceBudget: '40'};
        const preview = await first.preview(fork.id, customInputs);
        assert.equal(preview.price, '1700.0');
        assert.equal(preview.priceSource, 'explicit');
        assert.equal(preview.assetInventory, '2000000000000000000');
        assert.equal(preview.quoteInventory, '3400000000');
        assert.equal(preview.capital.totalQuote, '3440.0');
        const deployed = await first.deploy(fork.id, customInputs);
        assert.ok(BigInt(deployed.activeLiquidityAtDeployment) > 0n);
        custom = {id: deployed.id, price: preview.price, capital: preview.capital, activeLiquidity: deployed.activeLiquidityAtDeployment};
        independentIssue = await issueWithOwnWallet(first, fork, rows.find(row => row.preset === 'cbeth-weth'), rows[0].marketId);
      }
      const aggregate = await createDemoChain(first.context(fork.id)).snapshot(fork.roles.trader);
      assert.equal(aggregate.markets.length, network.presets.length + (custom ? 2 : 0));
      assert.ok(aggregate.markets.filter(market => !market.testAsset).every(market => market.stage === 'active'));
      return {fork, rows, custom, independentIssue, stopped: await first.stop(fork.id)};
    }));
    const failures = checks.filter(result => result.status === 'rejected');
    assert.equal(failures.length, 0, failures.map(result => result.reason.stack).join('\n'));
    const results = checks.map(result => result.value);
    assert.notEqual(results[0].fork.chainId, results[1].fork.chainId);
    assert.notEqual(results[0].fork.roles.issuer, results[1].fork.roles.issuer);
    await first.close();
    reopened = createForkManager({dataDir});
    const resumes = await Promise.all(results.map(async ({fork, stopped, rows, independentIssue}) => {
      const restored = await reopened.resume(fork.id);
      assert.deepEqual(restored.head, stopped.head);
      assert.deepEqual(restored.roles, stopped.roles);
      assert.deepEqual(restored.markets.map(market => market.id), stopped.markets.map(market => market.id));
      const {provider, signers} = reopened.context(fork.id);
      for (const row of rows) {
        for (const swap of [row.sale, row.buy]) {
          const receipt = await provider.getTransactionReceipt(swap.hash);
          assert.equal(receipt?.blockHash, swap.blockHash);
          assert.equal(Number((await provider.getTransaction(swap.hash)).chainId), fork.chainId);
        }
      }
      if (independentIssue) {
        assert.equal((await provider.getTransactionReceipt(independentIssue.trade.hash)).blockHash, independentIssue.trade.blockHash);
        const issue = reopened.market(fork.id, independentIssue.marketId);
        assert.equal(issue.issuer, independentIssue.owner);
        assert.equal(issue.mandate.operator, independentIssue.supplier);
        const {supplier, supplierApproval: approval} = independentIssue;
        const approvalReceipt = await provider.getTransactionReceipt(approval.receiptHash);
        assert.equal(approvalReceipt.blockHash, approval.blockHash);
        assert.equal(await new Contract(approval.registry, artifact('OperatorRegistry').abi, provider).approved(supplier), true);
        assert.deepEqual(await reopened.approveSupplier(fork.id, {marketId: independentIssue.sourceMarket, address: supplier}), {
          address: approval.address, marketId: approval.marketId, registry: approval.registry, approved: true,
          receiptHash: approval.receiptHash, alreadyApproved: true,
        });
        assert.equal(reopened.context(fork.id, independentIssue.sourceMarket).manifest.receipts
          .filter(receipt => receipt.transactionHash === approval.receiptHash).length, 1);
      }
      const sender = signers.trader;
      const unsigned = {type: 0, chainId: fork.chainId, nonce: await provider.getTransactionCount(sender.address),
        to: sender.address, value: 0, gasPrice: (await provider.getFeeData()).gasPrice, gasLimit: 21000n};
      return {restored, raw: await sender.signTransaction(unsigned)};
    }));
    await assert.rejects(reopened.context(resumes[1].restored.id).provider.broadcastTransaction(resumes[0].raw));
    assert.equal(await reopened.context(resumes[1].restored.id).provider.getTransaction(keccak256(resumes[0].raw)), null);
    if (process.env.DAIBOON_FORK_EVIDENCE) {
      const evidence = results.map(({fork, rows, custom, independentIssue}, i) => ({
        network: fork.network, sourceChainId: fork.sourceChainId, sourcePin: fork.pin, signingChainId: fork.chainId,
        poolManager: fork.manager, markets: rows, custom, independentIssue, restoredHead: resumes[i].restored.head,
      }));
      await writeFile(process.env.DAIBOON_FORK_EVIDENCE, JSON.stringify({
        mode: 'isolated Anvil forks', crossForkReplayRejected: true, networks: evidence,
      }, null, 2) + '\n');
    }
  } finally {
    await Promise.allSettled([first.close(), reopened?.close()]);
    await rm(dataDir, {recursive: true, force: true});
  }
});
