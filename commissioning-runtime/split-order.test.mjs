import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Transaction } from './vendor/ethers-6.16.0.mjs';
import { composeAtomicSplit, reviewAtomicSplit } from './split-order.mjs';
import { cases } from '../tests/adoption/treasury-breadth/cases.mjs';
import { addresses } from '../tests/adoption/treasury-upgrade/profiles.mjs';
import { encodeRoute } from '../tests/adoption/mandate-options/base/routes.mjs';

const read = name => JSON.parse(readFileSync(new URL(`../tests/adoption/${name}`, import.meta.url)));

test('the composer reproduces the signed Ethereum fork split transactions', () => {
  const covered = new Set();
  let count = 0;
  for (const spec of cases.filter(({ id }) => ['ens','aave','uniswap','sky','lido','bitcoin'].includes(id))) {
    const trial = read(`mandate-options/ethereum/evidence/${spec.id}.json`);
    const previous = read(`treasury-breadth/evidence/${spec.id}.json`);
    for (const split of trial.cap.splits) {
      const [capped, remainder] = split.legs;
      const fallback = previous.routes.find(route => route.name === remainder.route);
      const tx = Transaction.from(split.raw);
      const terms = {
        profile: 'ethereum-v2', chainId: 31337, wallet: trial.holder, router: addresses.router,
        asset: spec.asset, quote: spec.quote, poolKey: trial.market.key,
        amount: split.order.amountIn, cappedAmount: capped.amount, cappedMinimum: capped.minimum,
        minimumOut: split.order.minimumOut, deadline: BigInt(trial.snapshot.timestamp + 1800),
        fallback: { protocol: fallback.kind, tokens: fallback.tokens, fees: fallback.fees, poolKey: fallback.key },
      };
      assert.equal(tx.hash, split.receipt.transactionHash);
      assert.equal(composeAtomicSplit(terms).data, tx.data);
      assert.equal(reviewAtomicSplit(tx, terms, trial.snapshot.timestamp).minimumOut, split.order.minimumOut);
      assert.equal(split.debit, terms.amount);
      assert.ok(BigInt(split.credit) >= BigInt(terms.minimumOut));
      covered.add(fallback.kind);
      count++;
    }
  }
  assert.deepEqual([...covered].sort(), ['v3','v4']);
  assert.ok(count >= 18);
});

test('the Base Router 2.1.2 calldata matches the fork driver and retains the original sweep floor', () => {
  const [asset, quote, wallet, hook] = [16,32,48,64].map(n => '0x' + n.toString(16).padStart(40,'0'));
  const terms = {
    profile: 'base-v2.1.2', chainId: 31337, wallet, router: '0xd6145b2d3f379919e8cdeda7b97e37c4b2ca9c40',
    asset, quote, poolKey: [asset,quote,8388608,60,hook], amount:'1000', cappedAmount:'100', minimumOut:'902',
    deadline: '19000', fallback: { protocol:'v3', tokens:[asset,quote], fees:[500] },
  };
  const emitted = composeAtomicSplit(terms);
  const expected = encodeRoute({ tokenIn:asset, tokenOut:quote, zeroForOne:true }, [
    {route:{protocol:'v4',key:terms.poolKey},amount:100n}, {route:{protocol:'v3',fee:500},amount:900n},
  ], wallet, 19000n, 902n);
  assert.equal(emitted.data, expected);
  assert.deepEqual(reviewAtomicSplit(emitted, terms, '18999'), { amountIn:'1000', minimumOut:'902', deadline:'19000' });
  const lowered = composeAtomicSplit({ ...terms, minimumOut:'901' });
  assert.throws(() => reviewAtomicSplit(lowered, terms, '18999'), /differs/);
  assert.throws(() => reviewAtomicSplit({ ...emitted, from:hook }, terms, '18999'), /differs/);
  assert.throws(() => reviewAtomicSplit(emitted, terms, '19001'), /deadline/);
  assert.throws(() => composeAtomicSplit({ ...terms, fallback:{protocol:'v3',tokens:[quote,asset],fees:[500]} }), /pair/);
  assert.throws(() => composeAtomicSplit({ ...terms, cappedAmount:'1000' }), /positive input/);
});

test('the composer reproduces the signed Base WETH/USDC fork split transactions', () => {
  const trial = read('mandate-options/base/evidence-WETH-USDC.json');
  let verified = 0;
  for (const { order, accepted, hybrids } of trial.challenges) {
    for (const hybrid of hybrids) {
      if (hybrid.status !== 'filled') continue;
      const route = trial.inventory.find(candidate => candidate.name === hybrid.legs[1].name);
      const fallback = route.protocol === 'v3'
        ? { protocol:'v3', tokens:[order.tokenIn,order.tokenOut], fees:[route.fee] }
        : { protocol:'v4', poolKey:route.key };
      const terms = {
        profile:'base-v2.1.2', chainId:31337, wallet:trial.roles.trader, router:trial.addresses.universalRouter,
        asset:order.tokenIn, quote:order.tokenOut, amount:order.amount, cappedAmount:accepted,
        minimumOut:order.floor, deadline:String(trial.deadline), poolKey:trial.ours.key, fallback,
      };
      const tx = Transaction.from(hybrid.tx.raw);
      assert.equal(tx.hash, hybrid.tx.receipt.transactionHash);
      assert.equal(composeAtomicSplit(terms).data,tx.data);
      assert.equal(reviewAtomicSplit(tx,terms,BigInt(hybrid.tx.blockHeader.timestamp)).minimumOut,order.floor);
      assert.equal(hybrid.debit,order.amount);
      assert.ok(BigInt(hybrid.credit) >= BigInt(order.floor));
      verified++;
    }
  }
  assert.equal(verified,10);
});
