import assert from 'node:assert/strict';
import test from 'node:test';
import {chooseProtocolRoute} from './protocol-route-choice.mjs';
import {AbiCoder, Interface, solidityPacked} from './vendor/ethers-6.16.0.mjs';

const asset = '0x0000000000000000000000000000000000000011';
const quote = '0x0000000000000000000000000000000000000012';
const wallet = '0x0000000000000000000000000000000000000013';
const router = '0x0000000000000000000000000000000000000014';
const hook = '0x0000000000000000000000000000000000002ac0';
const chainId = 31337;
const blockHash = `0x${'ab'.repeat(32)}`;
const checkpoint = {chainId,hash:blockHash,timestamp:1800000000};
const terms = {chainId,asset,quote,wallet,router,amount:1000n,minimumOut:900n};
const gasMark = {chainId,blockHash,outputToken:quote,gasPriceWei:1n,outputRawNumerator:1n,weiDenominator:1000n};
const coder = AbiCoder.defaultAbiCoder();
const routerAbi = new Interface(['function execute(bytes commands,bytes[] inputs,uint256 deadline)']);
const keyType = 'tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)';

function quoteCandidate(id, {amountOut,estimatedGas,minOut = 900n,recipient = wallet,deadline = 1800000060}) {
  let command;
  let input;
  if (id === 'v3') {
    command = '0x00';
    const path = solidityPacked(['address','uint24','address'], [asset,3000,quote]);
    input = coder.encode(['address','uint256','uint256','bytes','bool'], [recipient,terms.amount,minOut,path,true]);
  } else {
    command = '0x10';
    const swap = coder.encode([`tuple(${keyType} poolKey,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,bytes hookData)`],
      [[[asset,quote,0x800000,60,hook],true,terms.amount,minOut,'0x']]);
    const settle = coder.encode(['address','uint256'],[asset,terms.amount]);
    const take = coder.encode(['address','uint256'],[quote,minOut]);
    input = coder.encode(['bytes','bytes[]'],['0x060c0f',[swap,settle,take]]);
  }
  return {id,chainId,blockHash,status:'quoted',outputToken:quote,amountOut,estimatedGas,
    transaction:{to:router,data:routerAbi.encodeFunctionData('execute',[command,[input],deadline]),value:'0'}};
}

const v3 = quoteCandidate('v3',{amountOut:1005n,estimatedGas:50000n});
const v4 = quoteCandidate('v4',{amountOut:1020n,estimatedGas:90001n});
const compare = (candidates, overrides = {}) => chooseProtocolRoute({terms,checkpoint,gasMark,candidates,...overrides});

test('a holder can decline all routes on estimated costs while retaining the on-chain output floor', () => {
  const run = minimumEstimatedNetOut => compare([v3,v4],{terms:{...terms,minimumEstimatedNetOut}});
  assert.equal(run(956n).outcome,'below-net-floor');
  assert.equal(run(956n).selected,null);
  assert.equal(run(955n).selected.review.minimumOut,'900');
});

test('chooses by estimated net output and keeps the holder guarantee separate', () => {
  const result = compare([v3,v4]);
  assert.equal(result.method,'first-party-direct');
  assert.equal(result.outcome,'selected');
  assert.equal(result.holderMinimum,'900');
  assert.deepEqual(result.candidates.map(({amountOut,gasInOutput,netOutput}) => [amountOut,gasInOutput,netOutput]),
    [['1005','50','955'],['1020','91','929']]);
  assert.equal(result.selected.id,'v3');
  assert.equal(result.selected.review.minimumOut,'900');
  assert.equal(result.selected.transaction.chainId,'31337');
  assert.equal(result.selected.transaction.from,wallet);
});

test('separates unreviewable calldata or deterministic refusals from missing observations', () => {
  for (const candidate of [
    quoteCandidate('v3',{amountOut:1005n,estimatedGas:50000n,minOut:899n}),
    quoteCandidate('v3',{amountOut:1005n,estimatedGas:50000n,minOut:1006n}),
    quoteCandidate('v3',{amountOut:1005n,estimatedGas:50000n,deadline:1799999999}),
    quoteCandidate('v3',{amountOut:1005n,estimatedGas:50000n,recipient:hook}),
    {...v3,transaction:{...v3.transaction,chainId:1}},
  ]) {
    const result = compare([candidate,v4]);
    assert.equal(result.candidates[0].status,'declined');
    assert.equal(result.selected.id,'v4');
  }
  const refused = compare([v3,{id:'v4',chainId,blockHash,status:'refused',reason:'BudgetExceeded'}]);
  assert.equal(refused.selected.id,'v3');
  assert.equal(refused.candidates[1].status,'refused');
  assert.equal(refused.candidates[1].reason,'BudgetExceeded');

  for (const candidate of [
    {...v3,chainId:1},
    {...v3,blockHash:`0x${'bc'.repeat(32)}`},
    {...v3,outputToken:asset},
    {id:'v3',chainId,blockHash,status:'unknown',reason:'Quoter unavailable'},
  ]) {
    const result = compare([candidate,v4]);
    assert.equal(result.candidates[0].status,'unknown');
    assert.equal(result.candidates[1].status,'eligible');
    assert.equal(result.outcome,'incomplete');
    assert.equal(result.selected,null);
  }
});

test('does not claim a winner for a tie or unavailable gas mark', () => {
  const tied = compare([v3,{...v4,amountOut:1046n}]);
  assert.equal(tied.outcome,'tied');
  assert.equal(tied.selected,null);
  const wrongGas = compare([v3,v4],{gasMark:{...gasMark,outputToken:asset}});
  assert.equal(wrongGas.outcome,'incomplete');
  assert.ok(wrongGas.candidates.every(candidate => candidate.status === 'unknown'));
  assert.equal(compare([v3,v4],{gasMark:null}).selected,null);
  assert.throws(() => compare([v3,v4],{checkpoint:{...checkpoint,chainId:1}}), /differs from the holder order/);
});
