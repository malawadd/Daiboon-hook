import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { AbiCoder, Interface, Transaction, id, keccak256, toUtf8Bytes } from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';

const coder = AbiCoder.defaultAbiCoder();
const token = new Interface(['function approve(address spender,uint256 amount)',
  'event Approval(address indexed owner,address indexed spender,uint256 value)',
  'event Transfer(address indexed from,address indexed to,uint256 value)']);
const router = new Interface(['function swap((address,address,uint24,int24,address),(bool,int256,uint160),uint256,uint256,uint256) returns (int256)']);
const poolManager = new Interface([
  'event Swap(bytes32 indexed poolId,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)',
]);
const hook = new Interface(['event FlowAccounted(bytes32 indexed poolId,int256 quoteDelta,uint256 protocolFee,int256 netOutflow)']);
const vault = new Interface(['event OperatorAccepted(address indexed previousOperator,address indexed newOperator,uint64 epoch)']);
const escrow = new Interface(['event Claimed(uint256 indexed id,address indexed provider,uint256 amount)']);
const transfer = id('Transfer(address,address,uint256)');
const matches = (actual, expected) => assert.equal(actual.toLowerCase(), expected.toLowerCase());
const number = (value) => Number(BigInt(value));
const input = '25000000';
const minimum = '24800000';
const registrationDigest = '00fee29e0df9ba81b383158f6e586e02ee82324dec210a8055550ecc1f198ec6';

function decodedEvent(receipt, address, abi, name) {
  const signature = abi.getEvent(name).topicHash;
  const entries = receipt.logs.filter(log => log.address.toLowerCase() === address.toLowerCase() && log.topics[0] === signature);
  assert.equal(entries.length, 1, name);
  return abi.parseLog(entries[0]).args;
}

function signedTransaction(record, wallet, target) {
  const { transaction: tx, receipt, block } = record;
  const signed = Transaction.from({
    chainId: tx.chainId, type: number(tx.type), nonce: number(tx.nonce), gasLimit: tx.gas,
    maxPriorityFeePerGas: tx.maxPriorityFeePerGas, maxFeePerGas: tx.maxFeePerGas,
    to: tx.to, value: tx.value, data: tx.input, accessList: tx.accessList,
    signature: { yParity: number(tx.yParity ?? tx.v), r: tx.r, s: tx.s },
  });
  assert.equal(signed.hash, tx.hash);
  matches(signed.from, wallet);
  matches(receipt.from, wallet);
  matches(signed.to, target);
  matches(receipt.to, target);
  assert.equal(signed.chainId, 31337n);
  assert.equal(signed.type, 2);
  assert.equal(signed.value, 0n);
  assert.equal(receipt.status, '0x1');
  assert(BigInt(receipt.gasUsed) > 0n && BigInt(receipt.gasUsed) <= signed.gasLimit);
  assert.equal(receipt.transactionHash, signed.hash);
  assert.equal(receipt.blockHash, block.hash);
  assert.equal(tx.blockHash, block.hash);
  assert.equal(receipt.blockNumber, block.number);
  assert.equal(tx.blockNumber, block.number);
  assert.equal(block.transactions[number(receipt.transactionIndex)], signed.hash);
  assert.equal(receipt.transactionIndex, tx.transactionIndex);
  for (const log of receipt.logs) {
    assert.equal(log.transactionHash, signed.hash);
    assert.equal(log.blockHash, block.hash);
    assert.equal(log.blockNumber, block.number);
    assert.equal(log.removed, false);
  }
  return signed;
}

function netTransfer(logs, contract, wallet) {
  return logs.filter(log => log.address.toLowerCase() === contract.toLowerCase() && log.topics[0] === transfer)
    .reduce((sum, log) => {
      const { args: { from, to, value } } = token.parseLog(log);
      return sum + (to.toLowerCase() === wallet.toLowerCase() ? value : 0n)
        - (from.toLowerCase() === wallet.toLowerCase() ? value : 0n);
    }, 0n);
}

function verifyOrder(capture, label, wallet, side, exactInput, floor) {
  const order = capture.settlements[label];
  matches(order.wallet, wallet);
  assert.equal(order.side, side);
  assert.equal(order.exactInputRaw, exactInput);
  assert.equal(order.minimumRaw, floor);
  const from = side === 'sell' ? 'asset' : 'quote';
  const to = side === 'sell' ? 'quote' : 'asset';
  const { approval, swap, before, after } = order;
  const addresses = capture.contracts;
  const approvalTx = signedTransaction(approval, wallet, addresses[from]);
  const swapTx = signedTransaction(swap, wallet, addresses.router);
  assert.equal(swapTx.nonce, approvalTx.nonce + 1);
  assert.equal(before.nonce, swapTx.nonce);
  assert.equal(after.nonce, before.nonce + 1);
  assert(number(approval.block.number) < number(swap.block.number));
  const approved = token.decodeFunctionData('approve', approvalTx.data);
  matches(approved.spender, addresses.router);
  assert.equal(approved.amount, BigInt(exactInput));
  assert.equal(approval.receipt.logs.length, 1);
  matches(approval.receipt.logs[0].address, addresses[from]);
  const approvalEvent = token.parseLog(approval.receipt.logs[0]);
  assert.equal(approvalEvent.name, 'Approval');
  matches(approvalEvent.args.owner, wallet);
  matches(approvalEvent.args.spender, addresses.router);
  assert.equal(approvalEvent.args.value, approved.amount);
  const [key, params, maximum, signedFloor, deadline] = router.decodeFunctionData('swap', swapTx.data);
  assert.equal(keccak256(coder.encode(['tuple(address,address,uint24,int24,address)'], [key])), capture.pool);
  matches(key[4], addresses.hook);
  assert.deepEqual([addresses.asset.toLowerCase(), addresses.quote.toLowerCase()].sort(), key.slice(0, 2).map(a => a.toLowerCase()));
  const zeroForOne = key[0].toLowerCase() === addresses[from].toLowerCase();
  assert.equal(params[0], zeroForOne);
  assert.equal(params[1], -BigInt(exactInput));
  assert.equal(params[2], zeroForOne ? 4295128740n : 1461446703485210103287273052203988822378723970341n);
  assert.equal(maximum, BigInt(exactInput));
  assert.equal(signedFloor, BigInt(floor));
  assert.equal(signedFloor, BigInt(swap.minimum));
  assert.equal(deadline, BigInt(swap.deadline));
  assert(BigInt(swap.block.timestamp) <= deadline);
  const debit = -netTransfer(swap.receipt.logs, addresses[from], wallet);
  const credit = netTransfer(swap.receipt.logs, addresses[to], wallet);
  assert.equal(debit, BigInt(exactInput));
  assert(credit >= signedFloor);
  assert.equal(BigInt(before.balancesRaw[from]) - BigInt(after.balancesRaw[from]), debit);
  assert.equal(BigInt(after.balancesRaw[to]) - BigInt(before.balancesRaw[to]), credit);
  const { poolId, sender, amount0, amount1 } = decodedEvent(swap.receipt, addresses.manager, poolManager, 'Swap');
  assert.equal(poolId, capture.pool);
  matches(sender, addresses.router);
  assert.deepEqual([amount0, amount1], zeroForOne ? [-debit, credit] : [credit, -debit]);
  const flow = decodedEvent(swap.receipt, addresses.hook, hook, 'FlowAccounted');
  assert.equal(flow.poolId, capture.pool);
  assert.equal(flow.quoteDelta, side === 'sell' ? credit : -debit);
  assert.equal(flow.protocolFee, 0n);
  assert.equal(swap.submitted.status, 'filled');
  assert.equal(swap.submitted.verified_at_execution, true);
  assert.equal(swap.submitted.block_hash, swap.block.hash);
  assert.equal(swap.submitted.pool_id, capture.pool);
  assert.equal(swap.submitted.output_credited, String(credit));
  assert.equal(swap.submitted.input_debited, exactInput);
  assert.equal(swap.previewRaw, String(credit));
  return { inputRaw: String(debit), floorRaw: floor, proceedsRaw: String(credit), surplusRaw: String(credit - signedFloor),
    quoteDeltaRaw: String(flow.quoteDelta), netQuoteOutflowRaw: String(flow.netOutflow),
    transaction: swapTx.hash, block: number(swap.block.number), gas: number(swap.receipt.gasUsed),
    minimumInSignedBytes: String(signedFloor), deadlineSlackSeconds: number(deadline) - number(swap.block.timestamp) };
}

function observe(capture, label, status, code, amount = input, floor = minimum) {
  const { request, observation: row, headBefore, headAfter, observedBlock } = capture.checks[label];
  assert.deepEqual(headBefore, headAfter);
  assert.equal(request.id, capture.commission);
  assert.equal(request.direction, 'asset_to_quote');
  assert.equal(request.amount, amount);
  assert.equal(request.minimum_out, floor);
  assert.equal(row.status, status, label);
  assert.equal(row.code, code, label);
  assert.equal(row.minimum_out, floor);
  assert.equal(row.requested_in, amount);
  assert.equal(row.direction, 'asset_to_quote');
  assert.equal(row.evidence, 'block_simulation');
  assert.equal(row.route, 'direct_pool');
  assert.equal(row.pool_id, capture.pool);
  assert.equal(row.network, capture.network);
  matches(row.router, capture.contracts.router);
  matches(row.token_in, capture.contracts.asset);
  matches(row.token_out, capture.contracts.quote);
  if (request.wallet) matches(row.wallet, request.wallet);
  if (observedBlock) {
    assert.equal(row.block_hash, request.block_hash ?? headBefore.hash);
    assert.equal(row.block_hash, observedBlock.hash);
    assert.equal(row.block, number(observedBlock.number));
    assert.equal(row.timestamp, number(observedBlock.timestamp));
  } else {
    assert.equal(code, 'BLOCK_UNAVAILABLE');
    assert.equal(row.block, null);
    assert.equal(row.block_hash, null);
    assert.equal(row.requested_block_hash, request.block_hash);
  }
  if (code === 'FULL_INPUT' || code === 'BELOW_MINIMUM') {
    assert.equal(row.amount_in, amount);
    assert(BigInt(row.amount_out) > 0n);
    assert.equal(BigInt(row.amount_out) >= BigInt(floor), status === 'met');
  } else {
    assert.equal(row.amount_in, null);
    assert.equal(row.amount_out, null);
  }
  return row;
}

function verifyComparison(capture, label, order) {
  const legacy = capture.legacyQuotes[label];
  const service = observe(capture, label, 'met', 'FULL_INPUT');
  assert.equal(legacy.status, 'quoted');
  assert.equal(legacy.amount, input);
  assert.equal(legacy.commission_id, capture.commission);
  assert.equal(legacy.customer_direction, service.direction);
  matches(legacy.token_in, service.token_in);
  matches(legacy.token_out, service.token_out);
  matches(legacy.router, service.router);
  assert.equal(legacy.amount_out, order.proceedsRaw);
  assert.equal(service.amount_out, order.proceedsRaw);
  assert.equal(legacy.pool_id, service.pool_id);
  assert.equal(legacy.block, service.block);
  assert.equal(legacy.block_hash, service.block_hash);
  assert.equal(capture.settlements[label].swap.sourceBlock, service.block_hash);
  assert.equal(order.block, service.block + 1);
  const legacyMs = capture.http.find(action => action.label === `${label}-legacy`).elapsedMs;
  const serviceMs = capture.http.find(action => action.label === label).elapsedMs;
  return { ...order, blockChecked: service.block, blockHashChecked: service.block_hash,
    operator: service.operator, quoteOutRaw: legacy.amount_out, simulatedOutRaw: service.amount_out,
    observedMinusReceiptRaw: String(BigInt(service.amount_out) - BigInt(order.proceedsRaw)),
    legacy: { quotedHttpRequests: 1, clientFloorComparisons: 1, elapsedMs: legacyMs },
    serviceCheck: { observationHttpRequests: 1, clientFloorComparisons: 0, elapsedMs: serviceMs } };
}

function tamperTests(capture) {
  const changed = {
    'simulated-proceeds': sample => { sample.checks.primary.observation.amount_out = '24800000'; },
    'replayed-block': sample => { sample.checks['historical-replay'].observation.block = sample.checks['after-race'].observation.block; },
    'signed-calldata': sample => {
      const tx = sample.settlements.primary.swap.transaction;
      tx.input = `${tx.input.slice(0, -2)}${tx.input.endsWith('ff') ? 'fe' : 'ff'}`;
    },
    'recovery-transfer': sample => { sample.recall.afterRaw.quote = '1'; },
    'stale-nonce': sample => { sample.refusals.stale.laterState.nonce += 1; },
    'outflow-reset': sample => { sample.operations.replace.netOutflowRaw = '0'; },
  };
  for (const [label, mutate] of Object.entries(changed)) {
    const sample = structuredClone(capture);
    mutate(sample);
    assert.throws(() => verify(sample), undefined, label);
  }
  return Object.keys(changed);
}

export function verify(capture) {
  assert.equal(capture.version, 1);
  assert.equal(capture.chainId, 31337);
  assert.equal(capture.synthetic, true);
  assert.equal(capture.registrationSha256, registrationDigest);
  assert.match(capture.releaseDigest, /^[0-9a-f]{64}$/);
  assert.match(capture.signerDigest, /^[0-9a-f]{64}$/);
  const { holder, rival } = capture.wallets;
  assert.notEqual(holder.toLowerCase(), rival.toLowerCase());
  if (capture.coverageWindow) {
    const window = capture.coverageWindow;
    const proof = JSON.parse(window.preimage);
    assert.equal(window.digest, keccak256(toUtf8Bytes(window.preimage)));
    for (const [key, value] of Object.entries(proof)) assert.deepEqual(window[key], value);
    assert.equal(proof.pool_id, capture.pool);
    matches(proof.wallet, holder);
    assert.equal(proof.samples[0].code, 'NO_LIQUIDITY');
    assert.equal(proof.samples.at(-1).code, 'PAUSED');
    assert.ok(proof.samples.some(row => row.status === 'met'));
    assert.ok(new Set(proof.samples.map(row => row.operator)).size > 1);
  }
  const entered = verifyOrder(capture, 'holder-entry', holder, 'buy', '125000000', '120000000');
  const primary = verifyComparison(capture, 'primary', verifyOrder(capture, 'primary', holder, 'sell', input, minimum));
  const moved = verifyOrder(capture, 'rival-move', rival, 'buy', '250000000', '240000000');
  const standby = verifyComparison(capture, 'standby', verifyOrder(capture, 'standby', holder, 'sell', input, minimum));
  assert(entered.block < primary.block && primary.block < moved.block && moved.block < standby.block);
  assert.equal(observe(capture, 'high-floor', 'missed', 'BELOW_MINIMUM', input, '25500000').amount_out, primary.proceedsRaw);
  observe(capture, 'hook-limit', 'missed', 'OUTFLOW_LIMIT', '5000000000', '1');
  observe(capture, 'unknown-block', 'unknown', 'BLOCK_UNAVAILABLE');
  observe(capture, 'unseeded', 'missed', 'NO_LIQUIDITY');
  observe(capture, 'recovery', 'missed', 'PAUSED');
  for (const name of ['unseeded', 'recovery']) assert.equal(capture.legacyQuotes[name].status, 'refused');
  if (capture.legacyQuotes['hook-limit']) {
    assert.equal(capture.legacyQuotes['hook-limit'].status, 'refused');
    assert.equal(capture.legacyQuotes['hook-limit'].code, 'OUTFLOW_LIMIT');
  }
  const before = observe(capture, 'before-race', 'met', 'FULL_INPUT');
  const replay = observe(capture, 'historical-replay', 'met', 'FULL_INPUT');
  const after = observe(capture, 'after-race', 'met', 'FULL_INPUT');
  const outage = observe(capture, 'outage', 'met', 'FULL_INPUT');
  assert.deepEqual(before, { ...replay, requested_block_hash: null });
  assert.equal(after.block, moved.block);
  assert.notEqual(before.block_hash, after.block_hash);
  assert.notEqual(before.amount_out, after.amount_out);
  assert.equal(outage.block_hash, after.block_hash);
  assert.equal(outage.operator, primary.operator);
  const { stale, 'wrong-wallet': wrongWallet, 'high-floor-prepare': rejectedFloor } = capture.refusals;
  for (const denial of [stale, wrongWallet, rejectedFloor]) {
    assert(denial.result.error);
    assert.deepEqual(denial.laterState, denial.priorState);
  }
  assert.equal(stale.sourceBlock, before.block_hash);
  assert.equal(stale.head.hash, after.block_hash);
  assert.equal(stale.getTransactionByHash, null);
  assert.equal(wrongWallet.attemptedWallet, rival);
  assert.equal(wrongWallet.signer, holder);
  assert.equal(wrongWallet.transaction, primary.transaction);
  assert.equal(wrongWallet.getTransactionByHash, null);
  assert(capture.refusals['former-operator'].reason);
  assert(capture.refusals['recovery-prepare'].error);
  assert(capture.refusals['private-finance'].error);
  assert(capture.refusals['cross-site-check'].error);
  const { launch, outage: incident, replace, close } = capture.operations;
  assert.equal(launch.liquidityRaw, '0');
  assert.equal(incident.pool, replace.pool);
  assert.equal(replace.pool, capture.pool);
  let outflow = 0n;
  for (const order of [entered, primary, moved, standby]) {
    outflow += BigInt(order.quoteDeltaRaw);
    assert.equal(order.netQuoteOutflowRaw, String(outflow));
  }
  assert.equal(moved.netQuoteOutflowRaw, incident.netOutflowRaw);
  assert.equal(incident.netOutflowRaw, replace.netOutflowRaw);
  assert.equal(standby.netQuoteOutflowRaw, close.netOutflowRaw);
  assert.equal(replace.epoch, incident.epoch + 1);
  matches(replace.operator, incident.standby);
  matches(standby.operator, replace.operator);
  assert.notEqual(primary.operator, standby.operator);
  assert.equal(replace.receipts.length, 1);
  assert.equal(replace.receipts[0].status, '0x1');
  matches(replace.receipts[0].from, capture.issuer);
  matches(replace.receipts[0].to, capture.contracts.vault);
  const takeover = decodedEvent(replace.receipts[0], capture.contracts.vault, vault, 'OperatorAccepted');
  matches(takeover.previousOperator, primary.operator);
  matches(takeover.newOperator, standby.operator);
  assert.equal(takeover.epoch, BigInt(replace.epoch));
  assert.equal(close.liquidityRaw, '0');
  assert.equal(close.inventory.totalAsset, '0');
  assert.equal(close.inventory.totalQuote, '0');
  assert.equal(close.paused, true);
  const recall = capture.recall;
  const assetIncrease = BigInt(recall.afterRaw.asset) - BigInt(recall.beforeRaw.asset);
  const quoteIncrease = BigInt(recall.afterRaw.quote) - BigInt(recall.beforeRaw.quote);
  const closeLogs = close.receipts.flatMap(receipt => receipt.logs);
  assert.equal(netTransfer(closeLogs, capture.contracts.asset, capture.issuer), assetIncrease);
  assert.equal(netTransfer(closeLogs, capture.contracts.quote, capture.issuer), quoteIncrease);
  assert.equal(assetIncrease, BigInt(recall.result.withdrawals.asset));
  assert.equal(quoteIncrease, BigInt(recall.result.withdrawals.quote) + BigInt(recall.result.refund));
  assert(assetIncrease > 0n && quoteIncrease > 0n);
  assert.equal(recall.finalStatus, 'closed');
  assert.equal(recall.finalEscrowRaw, '0');
  assert.equal(recall.finalUnpaidRaw, '0');
  let paid = 0n;
  for (const command of Object.values(capture.operations).filter(operation => operation.action === 'claim')) {
    assert.equal(command.receipts.length, 1);
    const [receipt] = command.receipts;
    assert.equal(receipt.status, '0x1');
    const { provider, amount } = decodedEvent(receipt, capture.contracts.escrow, escrow, 'Claimed');
    matches(provider, command.role === 'operator' ? primary.operator : standby.operator);
    matches(receipt.from, provider);
    assert.equal(netTransfer(receipt.logs, capture.contracts.quote, provider), amount);
    paid += amount;
  }
  assert.equal(paid, BigInt(close.service.unpaid));
  assert.equal(paid + BigInt(recall.result.refund), BigInt(capture.operations.provision.service.escrow_balance));
  return {
    status: 'verified', scope: 'Private direct-pool rehearsal', registrationSha256: registrationDigest,
    pool: capture.pool, holder, rival, primary, standby, entry: entered, rivalMove: moved,
    stale: { transaction: stale.transaction, reason: stale.result.error, priorBlock: before.block, newBlock: after.block,
      pinnedProceedsRaw: before.amount_out, freshProceedsRaw: after.amount_out, transactionMined: false },
    refusals: Object.fromEntries(Object.entries(capture.checks).filter(([, { observation }]) => observation.status !== 'met')
      .map(([name, { observation }]) => [name, observation.code])),
    recall: { assetRaw: String(assetIncrease), liquidityQuoteRaw: recall.result.withdrawals.quote,
      escrowRefundRaw: recall.result.refund, paidClaimsRaw: String(paid), finalEscrowRaw: recall.finalEscrowRaw, finalUnpaidRaw: recall.finalUnpaidRaw },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const capture = args.find(arg => arg !== '--self-test');
  assert(capture, 'Usage: node tests/adoption/holder-service/execution-verify.mjs CAPTURE.json [--self-test]');
  const registration = readFileSync(new URL('./execution-registration.md', import.meta.url));
  const commitment = JSON.parse(readFileSync(new URL('./execution-commitment.json', import.meta.url)));
  assert.equal(commitment.registrationFile, 'execution-registration.md');
  assert.equal(commitment.registrationSha256, registrationDigest);
  assert.equal(createHash('sha256').update(registration).digest('hex'), registrationDigest);
  const file = readFileSync(capture);
  const bytes = capture.endsWith('.gz') ? gunzipSync(file) : file;
  const sample = JSON.parse(bytes);
  const result = { ...verify(sample), captureSha256: createHash('sha256').update(bytes).digest('hex') };
  if (args.includes('--self-test')) result.rejectedTampering = tamperTests(sample);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
