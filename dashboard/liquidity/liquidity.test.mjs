import assert from 'node:assert/strict';
import test from 'node:test';
import { AbiCoder, Interface, keccak256 } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { poolReserveLoader } from './index.mjs';
import { lensAddress, reserveDeployment } from './deployments.mjs';

const coder = AbiCoder.defaultAbiCoder();
const poolKey = '(address,address,uint24,int24,address)';
const result = '(uint256,uint256,uint256,uint256,uint256,uint256,uint160,int24,uint128,uint256,address,uint16,bool,uint8)';
const lens = new Interface([
  `function getPoolTVL(address,${poolKey}) view returns (${result})`,
  `function getPoolTVLPaged(address,${poolKey},address,bytes,uint32) view returns (${result},bytes,bool)`,
]);
const manager = '0x498581ff718922c3f8e6a244956af099b2652b2b';
const zero = `0x${'0'.repeat(40)}`;
const token = `0x${'1'.repeat(40)}`;
const hook = `0x${'2'.repeat(38)}44`;
const blockHash = `0x${'a'.repeat(64)}`;
const initializeHash = `0x${'b'.repeat(64)}`;
const blockNumber = 240;
const initialized = 220;
const principal = '989999999999999999999999962';
const runtime = '0x600160005260206000f3';
const key = [zero, token, 8388608, 200, hook];
const poolId = keccak256(coder.encode([poolKey], [key]));
const evidence = {
  type: 'Initialize', chainId: 8453, manager, currency0: zero, currency1: token,
  fee: 8388608, tickSpacing: 200, hook, poolId, blockNumber: initialized, blockHash: initializeHash,
};
const verified = {
  manager, managerCodeHash: keccak256(runtime), lensAddress, lensCodeHash: keccak256(runtime), lensStart: 210, nativeSymbol: 'ETH',
};
const snapshot = [0n, BigInt(principal), 0n, 0n, 0n, 0n, 2n ** 96n, -10, 0n, blockNumber, hook, 0x2244, true, 1];

function fixture(overrides = {}, urls = ['https://reserves.example.test']) {
  const calls = [];
  const load = poolReserveLoader(null, {
    deploymentFor: (id) => id === 8453 ? verified : undefined,
    rpcUrlsFor: () => urls,
    async fetcher(url, request) {
      const { id, method, params } = JSON.parse(request.body);
      const call = { url: new URL(url).hostname, method, params };
      calls.push(call);
      const error = overrides.error?.(call);
      if (error) {
        return Response.json({ jsonrpc: '2.0', id, error: { code: -32000, message: error } });
      }
      let result;
      switch (method) {
        case 'eth_chainId': result = overrides.chain?.(call) ?? '0x2105'; break;
        case 'eth_getBlockByNumber': {
          const number = params[0] === 'finalized' ? blockNumber : Number(params[0]);
          const hash = overrides.hash?.(call) ?? (number === initialized ? initializeHash : blockHash);
          result = { number: '0x' + number.toString(16), hash, timestamp: '0x679a0bc0' };
          break;
        }
        case 'eth_getCode': result = overrides.code?.(call) ?? runtime; break;
        case 'eth_call': {
          const [{ to, data }] = params;
          assert.ok(to === lensAddress || to === token, `Unexpected call to ${to}`);
          if (to === lensAddress) {
            const tx = lens.parseTransaction({ data });
            assert.equal(tx.args[0].toLowerCase(), manager);
            assert.deepEqual(tx.args[1].map(String), key.map(String));
            const values = overrides.result?.(call, tx) ?? (tx.name === 'getPoolTVL' ? [snapshot] : [snapshot, '0x', true]);
            result = lens.encodeFunctionResult(tx.name, values);
          } else {
            result = data === '0x313ce567' ? coder.encode(['uint8'], [18]) : coder.encode(['string'], ['NEAR']);
          }
          break;
        }
        default: assert.fail(`Unexpected RPC method ${method}`);
      }
      return Response.json({ jsonrpc: '2.0', id, result });
    },
  });
  return { load, calls };
}

test('reads funded out-of-range principal and zero active liquidity at a canonical block hash', async () => {
  const { load, calls } = fixture();
  const [first, second] = await Promise.all([load(evidence), load(evidence)]);
  assert.deepEqual(first, second);
  assert.equal(first.state, 'verified');
  assert.deepEqual(first.asOf, { blockNumber, blockHash, timestamp: 1738148800, finality: 'finalized', binding: 'block-hash' });
  assert.equal(first.poolId, poolId);
  assert.deepEqual(first.currency0, { address: zero, amountRaw: '0', decimals: 18, symbol: 'ETH', metadataSource: 'native-currency' });
  assert.deepEqual(first.currency1, { address: token, amountRaw: principal, decimals: 18, symbol: 'NEAR', metadataSource: 'token-contract' });
  assert.equal(first.activeLiquidity, '0');
  assert.equal(first.hasCustomAccounting, true);
  assert.deepEqual(first.hookReserves, { state: 'unknown', status: 'NOT_SUPPORTED' });
  assert.equal(calls.filter(({ method }) => method === 'eth_chainId').length, 1);
  for (const call of calls.filter(({ method }) => method === 'eth_getCode' || method === 'eth_call')) {
    assert.deepEqual(call.params[1], { blockHash, requireCanonical: true });
  }
  const count = calls.length;
  assert.deepEqual(await load(evidence), first);
  assert.equal(calls.length, count);
});

test('uses only the final Lens page and keeps self-reported reserves separate', async () => {
  const { load, calls } = fixture({
    error: ({ method, params }) => method === 'eth_call' && String(params[0].data).startsWith(lens.getFunction('getPoolTVL').selector) ? 'out of gas' : null,
    result: (_, tx) => tx.args[3] === '0x'
      ? [[...snapshot.slice(0, 1), 123n, ...snapshot.slice(2)], '0xcd', false]
      : [[0n, BigInt(principal), 1n, 2n, 0n, 1n, ...snapshot.slice(6, 13), 2], '0x', true],
  });
  const resolved = await load(evidence);
  assert.equal(resolved.state, 'verified');
  assert.equal(resolved.currency1.amountRaw, principal);
  assert.deepEqual(resolved.hookReserves, { state: 'self-reported', status: 'DIRECT', provider: hook, amount0Raw: '1', amount1Raw: '2', effective0Raw: '0', effective1Raw: '1' });
  const pages = calls.filter(({ method, params }) => method === 'eth_call' && String(params[0].data).startsWith(lens.getFunction('getPoolTVLPaged').selector));
  assert.equal(pages.length, 2);
  assert.deepEqual(pages.map(({ params }) => params[1]), Array(2).fill({ blockHash, requireCanonical: true }));
});

test('allows a numbered fallback and blocks a changed canonical hash', async () => {
  const error = ({ method, params }) => method === 'eth_getCode' && typeof params[1] === 'object' ? 'cannot unmarshal object into Go value of type string' : null;
  const first = fixture({ error });
  assert.equal((await first.load(evidence)).asOf.binding, 'finalized-number');
  assert.equal(first.calls.at(-1).method, 'eth_getBlockByNumber');
  assert.equal(first.calls.at(-1).params[0], '0xf0');

  const changedHash = `0x${'c'.repeat(64)}`;
  let checks = 0;
  const second = fixture({ error, hash: ({ params }) => params[0] === '0xf0' && ++checks === 2 ? changedHash : undefined });
  assert.equal((await second.load(evidence)).state, 'unavailable');
});

test('never publishes incomplete pages after the Lens scan budget is exhausted', async () => {
  let pages = 0;
  const { load } = fixture({
    error: ({ method, params }) => method === 'eth_call' && String(params[0].data).startsWith(lens.getFunction('getPoolTVL').selector) ? 'out of gas' : null,
    result: () => [snapshot, '0x' + (++pages).toString(16).padStart(2, '0'), false],
  });
  assert.equal((await load(evidence)).state, 'unavailable');
  assert.equal(pages, 12);
});

test('fails over providers on invalid runtime and preserves amounts with missing metadata', async () => {
  const { load, calls } = fixture({
    code: ({ url, params }) => url === 'unverified.example.test' && params[0] === lensAddress ? '0x00' : undefined,
    error: ({ method, params }) => method === 'eth_call' && params[0].to === token ? 'execution reverted' : null,
  }, ['https://unverified.example.test', 'https://verified.example.test']);
  const resolved = await load(evidence);
  assert.equal(resolved.state, 'verified');
  assert.equal(resolved.source.rpc, 'verified.example.test');
  assert.equal(resolved.currency1.amountRaw, principal);
  assert.equal(resolved.currency1.symbol, null);
  assert.equal(resolved.currency1.decimals, null);
  assert.ok(calls.every(({ url, method }) => url !== 'unverified.example.test' || method !== 'eth_call'));
});

test('reports archived state and unavailable initialization without guessing amounts', async () => {
  const missing = fixture({ error: ({ method }) => method === 'eth_getCode' ? 'missing trie node' : null });
  assert.deepEqual(await missing.load(evidence, { blockNumber: 222 }), {
    state: 'unavailable', reason: 'The public providers could not read the required finalized state. An archive RPC may be needed.',
  });
  const invalid = fixture();
  assert.equal((await invalid.load(evidence, { blockNumber: 100 })).state, 'unavailable');
  assert.equal((await invalid.load({ ...evidence, blockNumber: 100 }, { blockNumber: 200 })).state, 'unsupported');
  assert.equal((await invalid.load({ ...evidence, type: 'Swap' })).state, 'unavailable');
  assert.equal((await invalid.load({ ...evidence, poolId: initializeHash })).state, 'unavailable');
  assert.equal((await invalid.load({ ...evidence, manager: zero })).state, 'unsupported');
  assert.equal((await invalid.load({ ...evidence, chainId: 81457 })).state, 'unsupported');
  assert.equal(invalid.calls.length, 0);
  assert.equal(reserveDeployment(81457), undefined);
});

test('rejects a Lens result from a different block and ignores noncanonical initialization', async () => {
  const wrong = fixture({ result: () => [[...snapshot.slice(0, 9), blockNumber - 1, ...snapshot.slice(10)]] });
  assert.equal((await wrong.load(evidence)).state, 'unavailable');
  const changed = fixture({ hash: ({ params }) => params[0] === '0xdc' ? blockHash : undefined });
  assert.match((await changed.load(evidence)).reason, /canonical chain/);
  assert.ok(changed.calls.every(({ method }) => method !== 'eth_call'));
});
