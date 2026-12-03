import test from 'node:test';
import assert from 'node:assert/strict';
import {censusGaps} from '../atlas/coverage-gaps.mjs';

test('coverage reports the complement of clipped, overlapping scan intervals separately for activity and discovery', () => {
  const manager={address:'manager',chainId:1,startBlock:10,discovery:{intervals:[{fromBlock:16,toBlock:19},{fromBlock:9,toBlock:13},
    {fromBlock:12,toBlock:15},{fromBlock:30,toBlock:90}]},activity:{intervals:[]}};
  const head={chainId:1,status:'finalized',number:35};
  const gaps=censusGaps([manager],[head]);
  assert.deepEqual(gaps.map(g=>[g.kind,g.fromBlock,g.toBlock]),[['initialize',20,29],['activity',10,35]]);
  assert.deepEqual(censusGaps([manager],[]).map(g=>g.kind),['boundary']);
});
