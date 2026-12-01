import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {basename, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {AbiCoder, Interface, TypedDataEncoder, dataSlice, keccak256, recoverAddress} from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {addresses, profiles} from './profiles.mjs';
import {poolKeyType, transferDelta} from './routes.mjs';
import {verifySelectedSettlement} from './selected-route.mjs';

const lower = value => value.toLowerCase();
const safeABI = new Interface([
  'function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures)',
  'event ExecutionSuccess(bytes32 txHash,uint256 payment)',
]);
const safeType = {SafeTx:[
  {name:'to', type:'address'}, {name:'value', type:'uint256'}, {name:'data', type:'bytes'}, {name:'operation', type:'uint8'},
  {name:'safeTxGas', type:'uint256'}, {name:'baseGas', type:'uint256'}, {name:'gasPrice', type:'uint256'},
  {name:'gasToken', type:'address'}, {name:'refundReceiver', type:'address'}, {name:'nonce', type:'uint256'},
]};
const routes = new Interface(['function execute(bytes commands,bytes[] inputs,uint256 deadline)']);
const coder = AbiCoder.defaultAbiCoder();

export function verifySignature(row, safe) {
  assert.equal(lower(row.transaction.to), lower(safe.address));
  assert.equal(row.authorization.safe, safe.address);
  assert.equal(row.authorization.requiredOwnerSignatures, safe.threshold);
  const args = safeABI.parseTransaction({data:row.transaction.data}).args;
  const values = Object.fromEntries(safeType.SafeTx.slice(0, -1).map(({name}) => [name, args[name]]));
  const digest = TypedDataEncoder.hash({chainId:31337, verifyingContract:safe.address}, safeType,
    {...values, nonce:row.authorization.nonce});
  assert.equal(digest, row.authorization.digest);
  assert.equal(lower(values.to), lower(row.authorization.target));
  assert.equal(args.signatures.length, 2 + safe.threshold * 65 * 2);
  const signers = Array.from({length:safe.threshold}, (_, index) =>
    recoverAddress(digest, dataSlice(args.signatures, index * 65, (index + 1) * 65)));
  assert.deepEqual(signers, safe.approvedOwners);
  assert.equal(new Set(signers).size, safe.threshold);
  const safeLog = row.receipt.logs.find(log => lower(log.address) === lower(safe.address)
    && log.topics[0] === safeABI.getEvent('ExecutionSuccess').topicHash);
  assert.ok(safeLog);
  assert.equal(safeABI.parseLog(safeLog).args.txHash, digest);
}

function verifyLaunch(arm, launch, receipts) {
  const expectedPool = keccak256(coder.encode([poolKeyType], [launch.poolKey]));
  assert.equal(launch.poolId, expectedPool);
  const rows = launch.receipts.map(hash => receipts.get(hash));
  assert.ok(rows.every(Boolean));
  const onboarding = rows.filter(row => ['market-dependencies','onboarding'].includes(row.group));
  const safeTransactions = onboarding.filter(row => row.authorization);
  assert.equal(launch.onboarding.transactions, onboarding.length);
  assert.equal(launch.onboarding.safeTransactions, safeTransactions.length);
  assert.equal(launch.onboarding.ownerSignatures, safeTransactions.reduce((sum, row) => sum + row.authorization.requiredOwnerSignatures, 0));
  assert.equal(BigInt(launch.onboarding.gas), onboarding.reduce((sum, row) => sum + BigInt(row.receipt.gasUsed), 0n));
  for (const trade of launch.operations.trades) {
    const {receipt, transaction} = receipts.get(trade.hash);
    assert.equal(transaction.to, addresses.router);
    assert.equal(receipt.status, '0x1');
    const routed = routes.parseTransaction({data:transaction.data}).args;
    assert.equal(routed.commands, '0x10');
    const [actions, params] = coder.decode(['bytes', 'bytes[]'], routed.inputs[0]);
    assert.equal(actions, '0x060c0f');
    const [swap] = coder.decode([`tuple(${poolKeyType} poolKey,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,bytes hookData)`], params[0]);
    assert.equal(keccak256(coder.encode([poolKeyType], [swap.poolKey])), launch.poolId);
    assert.equal(swap.amountIn, BigInt(trade.debit));
    assert.equal(swap.amountOutMinimum, BigInt(trade.minOut));
    assert.equal(transferDelta(receipt, trade.currencyIn, transaction.from), -BigInt(trade.debit));
    assert.equal(transferDelta(receipt, trade.currencyOut, transaction.from), BigInt(trade.credit));
    assert.ok(BigInt(trade.credit) >= swap.amountOutMinimum);
  }
  assert.equal(BigInt(launch.reserve.amount), BigInt(launch.operations.paid.primary) + BigInt(launch.operations.paid.standby)
      + BigInt(launch.operations.unused));
  assert.equal(launch.reserve.amount, launch.reserve.balance);
  const band = launch.operations.bandProbe;
  assert.equal(receipts.get(band.receipt).receipt.status, arm === 'stock' ? '0x1' : '0x0');
  if (arm === 'stock') assert.equal(band.after.activeLiquidity, '0');
  else assert.deepEqual(band.before, band.after);
  assert.equal(BigInt(launch.operations.trades.length), 3n);
}

function verifySelectedRoute(launch, profile, index) {
  const selected = launch.selectedRoute;
  if (!selected) return [];
  const expected = profile.launches[index];
  assert.equal(selected.sdkVersion, '4.31.10');
  assert.equal(selected.routerSdkVersion, '2.8.0');
  assert.equal(selected.normalCustomerRoute, 'unverified');
  assert.equal(selected.forkBlock, profile.block);
  assert.equal(selected.asset, expected.asset);
  assert.equal(selected.quote, profile.quote);
  assert.equal(BigInt(selected.amount), BigInt(launch.launch.assetCapital) / 100n);
  assert.deepEqual(selected.index.v3.map(pool => pool.id), [expected.pool]);
  const candidate = selected.index.v4.find(pool => pool.id === launch.poolId);
  assert.ok(candidate);
  assert.equal(candidate.liquidity, launch.pool.liquidity);
  const key = [candidate.token0.id,candidate.token1.id,candidate.feeTier,candidate.tickSpacing,candidate.hooks];
  assert.equal(keccak256(coder.encode([poolKeyType], [key])), launch.poolId);
  assert.deepEqual(selected.trials.map(trial => trial.mode), ['default', 'v4-enabled']);
  return selected.trials.map(trial => {
    if (trial.mode === 'v4-enabled') {
      assert.deepEqual(trial.protocols, ['V2','V3','V4','MIXED']);
      assert.ok(trial.v4OnlyControl);
      if (trial.v4OnlyControl.legs) {
        assert.ok(trial.v4OnlyControl.legs.every(leg => leg.protocol === 'V4'));
        const quotedPools = trial.v4OnlyControl.legs.flatMap(leg => leg.pools.map(lower));
        assert.ok(quotedPools.every(id => selected.index.v4.some(pool => lower(pool.id) === id)));
        if (quotedPools.length === 1 && quotedPools[0] === lower(launch.poolId)) {
          assert.equal(selected.amount,launch.operations.trades[0].debit);
          assert.equal(trial.v4OnlyControl.quoted,launch.operations.trades[0].credit);
        }
      }
    }
    if (trial.choice.endsWith('-settled')) {
      const verified = verifySelectedSettlement(trial, {...selected,poolId:launch.poolId});
      assert.equal(verified.choice, trial.choice);
      assert.deepEqual(verified.swaps, trial.swaps);
      return {choice:trial.choice, minimums:{
        launch: launch.label, mode: trial.mode, transactionHash: trial.transaction.hash,
        tradeModelMinimum: verified.tradeModelMinimum, calldataMinimum: verified.calldataMinimum,
      }};
    } else if (trial.choice === 'settlement-reverted') {
      assert.equal(trial.receipt.status,'0x0');
      assert.equal(trial.receipt.transactionHash,trial.transaction.hash);
    } else {
      assert.ok(trial.choice === 'no-quote' || (trial.choice === 'probe-error' && trial.error));
    }
    return {choice:trial.choice};
  });
}

export function verify(data, {routeMinimums = []} = {}) {
  const profile = profiles[data.profile];
  assert.equal(data.publicPin.hash, profile.hash);
  assert.equal(data.publicPin.number, profile.block);
  assert.equal(data.network.publicChainId, 1);
  assert.equal(data.network.localSigningChainId, 31337);
  assert.equal(data.publicContext.authorization.threshold, profile.threshold);
  assert.equal(data.syntheticSafe.threshold, profile.threshold);
  assert.notEqual(lower(data.syntheticSafe.address), profile.treasury);
  const routing = {};
  for (const [arm, result] of Object.entries(data.arms)) {
    const rows = [...data.fixtureReceipts, ...result.receipts];
    const receipts = new Map(rows.map(row => [row.receipt.transactionHash, row]));
    assert.equal(result.launches.length, 2);
    assert.notEqual(result.launches[0].poolId, result.launches[1].poolId);
    assert.equal(rows.length, receipts.size);
    for (const row of rows) {
      assert.equal(row.transaction.chainId, 31337);
      assert.equal(row.transaction.hash, row.receipt.transactionHash);
      assert.notEqual(lower(row.transaction.from), profile.treasury);
      if (row.transaction.to) assert.notEqual(lower(row.transaction.to), profile.treasury);
      if (row.authorization) verifySignature(row, data.syntheticSafe);
    }
    for (const [index, launch] of result.launches.entries()) {
      verifyLaunch(arm, launch, receipts);
      for (const {choice, minimums} of verifySelectedRoute(launch, profile, index)) {
        routing[choice] = (routing[choice] ?? 0) + 1;
        if (minimums) routeMinimums.push({arm, ...minimums});
      }
    }
  }
  if (data.comparison) {
    for (const [index, stock] of data.arms.stock.launches.entries()) {
      const improved = data.arms.improved.launches[index];
      assert.deepEqual(stock.pool, improved.pool);
      for (const key of ['paid','unused','recovered']) assert.deepEqual(stock.operations[key], improved.operations[key]);
      for (const [tradeIndex, trade] of stock.operations.trades.entries()) {
        for (const key of ['debit','credit','fee']) assert.equal(trade[key], improved.operations.trades[tradeIndex][key]);
      }
    }
  }
  return {profile:data.profile, launches:Object.values(data.arms).flatMap(arm => arm.launches).length, matched:Boolean(data.comparison), routing};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const exportMinimums = process.argv.includes('--route-minimums');
  const sources = [];
  for (const path of process.argv.slice(2).filter(arg => arg !== '--route-minimums')) {
    const file = readFileSync(path);
    const data = JSON.parse(path.endsWith('.gz') ? gunzipSync(file) : file);
    const routeMinimums = [];
    const summary = verify(data, {routeMinimums});
    if (exportMinimums) {
      sources.push({archive:basename(path),sha256:createHash('sha256').update(file).digest('hex'),profile:data.profile,routeMinimums});
    } else {
      console.log(JSON.stringify(summary));
    }
  }
  if (exportMinimums) console.log(JSON.stringify({schemaVersion:1,sources},null,2));
}
