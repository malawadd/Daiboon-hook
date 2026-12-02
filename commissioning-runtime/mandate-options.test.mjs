import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {largestQuotedInput, proportionalMinimum, selectCompetitiveFee} from './mandate-options.mjs';
import {reviewFeeStudy} from '../web/src/lib/desk/fee-study.mjs';
const studies = JSON.parse(readFileSync(new URL('../web/src/lib/desk/fee-examples.json',import.meta.url)));

test('the partial price floor rounds toward the holder and the capacity search propagates an unavailable quote',async () => {
  assert.equal(proportionalMinimum(10n,7n,4n),3n);
  assert.throws(() => proportionalMinimum(10n,7n,11n));
  for (const cap of [0n,1n,50n,98n,99n]) {
    assert.equal(await largestQuotedInput({maximum:99n,probe:async n => n <= cap}),cap);
  }
  await assert.rejects(largestQuotedInput({maximum:99n,probe:async () => null}));
});

test('a richer fee cannot sacrifice an order the baseline won, or change its incumbent benchmark',() => {
  const order = (id,net,fees) => ({id,eligible:true,netOut:net,incumbentNet:10n,issuerFee:fees});
  const spec = {minFee:100,maxFee:500,baselineFee:200,candidates:[
    {fee:200,orders:[order('sell',13n,2n),order('buy',14n,2n)]},
    {fee:500,orders:[order('sell',13n,8n),order('buy',10n,8n)]},
  ]};
  assert.equal(selectCompetitiveFee(spec).selectedFee,200);
  spec.candidates[1].orders[1].netOut = 11n;
  assert.equal(selectCompetitiveFee(spec).selectedFee,500);
  spec.candidates[1].orders[1].incumbentNet = null;
  assert.throws(() => selectCompetitiveFee(spec),/same incumbent/);
});

test('the UI checks unfamiliar orders separately and rejects observations with missing comparisons',() => {
  for (const study of studies) reviewFeeStudy(study);
  const bal = studies.find(s => s.name === 'BAL / WETH');
  assert.equal(reviewFeeStudy(bal).confirmed,true);
  const ens = structuredClone(studies.find(s => s.name === 'ENS / USDC'));
  assert.equal(reviewFeeStudy(ens).confirmed,false);
  ens.validationCandidates[0].orders.pop();
  assert.throws(() => reviewFeeStudy(ens),/observation/);
});

test('abstaining beats zero or negative holder proceeds even if every venue refuses', () => {
  for (const incumbentNet of [null, '-5']) {
    const candidate = (fee, netOut, issuerFee) => ({ fee, orders: [
      { id:'sell', eligible:true, netOut, incumbentNet, issuerFee },
    ] });
    const result = selectCompetitiveFee({ baselineFee:200, minFee:200, maxFee:500,
      candidates:[candidate(200, '-2', '1'), candidate(500, '0', '100')] });
    assert.equal(result.selectedFee, 200);
    assert.ok(result.rows.every(row => row.wins === 0 && row.grossFees === 0n));
  }
});
