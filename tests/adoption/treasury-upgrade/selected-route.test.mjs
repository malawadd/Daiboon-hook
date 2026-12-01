import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {gunzipSync} from 'node:zlib';
import {AbiCoder, Interface, toBeHex} from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {erc20} from './routes.mjs';
import {decodeSelectedMinimum, verifySelectedSettlement} from './selected-route.mjs';
import {verify} from './verify.mjs';
import {reviewRoutedOrder} from '../../../commissioning-runtime/routed-order.mjs';

const evidence = new URL('./evidence/', import.meta.url);
const derived = JSON.parse(readFileSync(new URL('selected-route-minimums.json', evidence), 'utf8'));
const coder = AbiCoder.defaultAbiCoder();

test('the wallet requires a new route when real calldata falls short of the holder floor', () => {
  const source = JSON.parse(gunzipSync(readFileSync(new URL('selected-fluence.json.gz', evidence))));
  const launch = source.arms.stock.launches[0];
  const route = launch.selectedRoute;
  const order = route.trials[0], tx = order.transaction;
  const envelope = {to:tx.to, data:tx.input, value:tx.value};
  const terms = {...route, router:tx.to, minimumOut:order.minimum, timestamp:source.forkCheckpoint.timestamp};
  assert.throws(() => reviewRoutedOrder(envelope, terms), /below the holder minimum/);
  terms.minimumOut = '199679951643663';
  const verified = reviewRoutedOrder(envelope, terms);
  assert.equal(verified.minimumOut, terms.minimumOut);
  assert.throws(() => reviewRoutedOrder(envelope, {...terms,timestamp:BigInt(verified.deadline)+1n}), /expired/);
});

test('all retained minima match the original route receipts and transaction bytes', () => {
  const minima = [];
  for (const source of derived.sources) {
    const file = readFileSync(new URL(source.archive, evidence));
    assert.equal(createHash('sha256').update(file).digest('hex'), source.sha256);
    const routeMinimums = [];
    assert.deepEqual(verify(JSON.parse(gunzipSync(file)), {routeMinimums}).routing, {'other-venue-settled':8});
    assert.deepEqual(routeMinimums, source.routeMinimums);
    minima.push(...routeMinimums);
  }
  assert.equal(minima.length, 16);
  assert.ok(minima.every(row => BigInt(row.calldataMinimum) < BigInt(row.tradeModelMinimum)));
});

test('wallet proceeds at the encoded V3 floor pass and proceeds below it fail', () => {
  const file = readFileSync(new URL('selected-fluence.json.gz', evidence));
  const launch = JSON.parse(gunzipSync(file)).arms.stock.launches[0];
  const {minimum, ...archived} = launch.selectedRoute.trials[0];
  const trial = {...archived,tradeModelMinimum:minimum,calldataMinimum:'199679951643663'};
  const context = {...launch.selectedRoute,poolId:launch.poolId};
  assert.equal(minimum,'199684943767257');
  const creditLogs = trial.receipt.logs.filter(log => log.address === context.quote &&
    log.topics[0] === erc20.getEvent('Transfer').topicHash &&
    erc20.parseLog(log).args.to.toLowerCase() === context.wallet.toLowerCase());
  assert.equal(creditLogs.length,1);

  trial.credit = trial.calldataMinimum;
  creditLogs[0].data = toBeHex(BigInt(trial.credit),32);
  assert.equal(verifySelectedSettlement(trial,context).calldataMinimum,trial.calldataMinimum);
  assert.throws(() => verifySelectedSettlement({...trial,calldataMinimum:'0'},context));

  trial.credit = (BigInt(trial.calldataMinimum) - 1n).toString();
  creditLogs[0].data = toBeHex(BigInt(trial.credit),32);
  assert.throws(() => verifySelectedSettlement(trial,context), /below the minimum encoded/);
});

test('reads the SDK direct V4 floor from its nested exact-input action', () => {
  const asset = '0x0000000000000000000000000000000000000001';
  const quote = '0x0000000000000000000000000000000000000002';
  const wallet = '0x0000000000000000000000000000000000000003';
  const hook = '0x0000000000000000000000000000000000002ac0';
  const amount = 1000n;
  const swap = coder.encode([
    'tuple(address currencyIn,tuple(address intermediateCurrency,uint256 fee,int24 tickSpacing,address hooks,bytes hookData)[] path,uint128 amountIn,uint128 amountOutMinimum)',
  ], [[asset,[[quote,0x800000,60,hook,'0x']],amount,900n]]);
  const settle = coder.encode(['address','uint256','bool'],[asset,0,true]);
  const take = coder.encode(['address','address','uint256'],[quote,wallet,0]);
  const actions = coder.encode(['bytes','bytes[]'],['0x070b0e',[swap,settle,take]]);
  const router = new Interface(['function execute(bytes commands,bytes[] inputs,uint256 deadline)']);
  const calldata = router.encodeFunctionData('execute',['0x10',[actions],1800000000]);
  assert.equal(decodeSelectedMinimum(calldata,{wallet,asset,quote,amount}),900n);
});
