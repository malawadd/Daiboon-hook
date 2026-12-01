import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { budgetPreview } from '../../../scripts/budget-preview.mjs';

const results = {};
for (const scenario of ['selling','alternating','high-floor']) {
  const orders = Array.from({ length:5 }, (_,i) => ({ side:scenario==='alternating' && i%2===1 ? 'buy' : 'sell',
    amount:'5000000', minimum:scenario==='high-floor' ? '5500000' : '4750000' }));
  const observation = await budgetPreview({ asset:'100000000000',quote:'100000000000',deploy_bps:8000,
    caps:['5000000','10000000','20000000'],orders });
  results[scenario] = observation;
  const fills = observation.arms.map(a => a.orders.filter(o=>o.result==='filled').length);
  assert.deepEqual(fills, scenario==='selling' ? [1,2,4] : scenario==='alternating' ? [5,5,5] : [0,0,0]);
  if (scenario==='selling') {
    assert.ok(BigInt(observation.arms[0].quote)>BigInt(observation.arms[2].quote));
    assert.equal(observation.arms[0].orders[1].result,'budget');
  }
  if (scenario==='high-floor') assert.ok(observation.arms.every(a=>a.orders.every(o=>o.result==='minimum')));
  console.log(scenario, fills.join('/'), 'complete orders');
}
await assert.rejects(budgetPreview({}), {status:400});
if (process.argv[2]) await writeFile(process.argv[2],JSON.stringify(results,null,2)+'\n',{flag:'wx'});
