import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Wallet, keccak256 } from '../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { startLocalConvex } from '../worker/start-local.mjs';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { rpcClient, verify, sync, simulate, relaySigned } from './standard.mjs';
import { journal } from './indexer.mjs';

test(
  'Index a direct transaction, rewind an orphan and reconcile signed bytes on private Anvil',
  { timeout: 180000 },
  async () => {
    const port = await new Promise((resolve) => {
      const sock = createServer().listen(0, '127.0.0.1', () => {
        const port = sock.address().port;
        sock.close(() => resolve(port));
      });
    });
    const url = 'http://127.0.0.1:' + port;
    const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
    const exe = resolve(
      'contracts/node_modules/@foundry-rs',
      'anvil-' + process.platform + '-' + arch,
      'bin',
      process.platform === 'win32' ? 'anvil.exe' : 'anvil',
    );
    const node = spawn(
      process.env.DAIBOON_V14_ANVIL || exe,
      ['--host', '127.0.0.1', '--port', String(port), '--silent'],
      { stdio: 'ignore', windowsHide: true },
    );
    const exited = new Promise((resolve) => node.once('exit', resolve));
    const path = await mkdtemp(join(tmpdir(), 'daiboon-evm-test-'));
    let backend;
    async function rpc(method, params = []) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const body = await res.json();
      if (body.error) throw Error(body.error.message);
      return body.result;
    }
    async function minedReceipt(hash) {
      for (let i = 0; i < 100; i++) {
        const receipt = await rpc('eth_getTransactionReceipt', [hash]);
        if (receipt) return receipt;
        await delay(75);
      }
      throw Error('Anvil did not mine the test transaction.');
    }
    try {
      for (let i = 0; i < 100; i++) {
        try {
          await rpc('eth_chainId');
          break;
        } catch {
          await delay(100);
        }
      }
      backend = await startLocalConvex({
        cwd: process.cwd(),
        env: { ...process.env, DAIBOON_CONVEX_DATA_DIR: path },
      });
      const store = journal(backend.url, backend.workerKey);
      const client = new ConvexHttpClient(backend.url, { logger: false });
      const observe = () =>
        client.query(makeFunctionReference('chainJournal:status'), {
          key: backend.deskKey,
          stream: 'test-emitter',
        });
      const from = (await rpc('eth_accounts'))[0];
      // The five-byte runtime emits a zero-topic log on each call.
      const runtime = '0x60006000a0';
      const deploy = await rpc('eth_sendTransaction', [
        { from, data: '0x6005600c60003960056000f3' + runtime.slice(2), gas: '0x20000' },
      ]);
      const mined = await minedReceipt(deploy);
      const contract = mined.contractAddress;
      const manifest = {
        stream: 'test-emitter',
        chainId: 31337,
        start: Number(mined.blockNumber),
        anchorBlock: Number(mined.blockNumber),
        anchorHash: mined.blockHash,
        contracts: [{ address: contract, codeHash: keccak256(runtime) }],
      };
      const read = rpcClient(url, 31337);
      const preflight = await simulate(read, manifest, { from, to: contract, data: '0x' });
      assert.ok(BigInt(preflight.estimatedGas) >= 21000n);
      assert.equal(preflight.block.hash, mined.blockHash);
      assert.equal(await read('eth_blockNumber'), mined.blockNumber);
      await assert.rejects(() => verify(read, { ...manifest, chainId: 84532 }), /Wrong RPC chain/);
      await assert.rejects(
        () =>
          verify(read, { ...manifest, contracts: [{ address: contract, codeHash: '0x' + '00'.repeat(32) }] }),
        /changed/,
      );
      await sync(read, store, manifest);
      const snapshot = await rpc('evm_snapshot');
      const direct = await rpc('eth_sendTransaction', [{ from, to: contract, gas: '0x10000' }]);
      await minedReceipt(direct);
      await sync(read, store, manifest);
      assert.deepEqual(
        (await observe()).logs.map((l) => l.transaction),
        [direct],
      );
      assert.equal(await rpc('evm_revert', [snapshot]), true);
      assert.ok((await sync(read, store, manifest)).rewound);
      assert.equal((await observe()).logs.length, 0);
      const signer = Wallet.createRandom();
      await rpc('anvil_setBalance', [signer.address, '0x100000000000000000']);
      const packet = await signer.signTransaction({
        chainId: 31337,
        nonce: 0,
        to: contract,
        type: 2,
        maxFeePerGas: 3000000000n,
        maxPriorityFeePerGas: 1000000000n,
        gasLimit: 50000n,
      });
      assert.equal((await relaySigned(read, store, manifest, packet, signer.address)).state, 'broadcast');
      await minedReceipt(keccak256(packet));
      assert.equal((await relaySigned(read, store, manifest, packet, signer.address)).state, 'confirmed');
      const duplicate = await signer.signTransaction({
        chainId: 31337,
        nonce: 0,
        to: contract,
        type: 2,
        maxFeePerGas: 3000000100n,
        maxPriorityFeePerGas: 1000000000n,
        gasLimit: 50000n,
      });
      await assert.rejects(() => relaySigned(read, store, manifest, duplicate, signer.address), /nonce/i);
      await assert.rejects(
        () => relaySigned(read, store, { ...manifest, chainId: 84532 }, packet, signer.address),
        /synthetic/,
      );
      await assert.rejects(() => sync(read, store, { ...manifest, confirmations: 4 }), /identity changed/i);
      await sync(read, store, manifest);
      assert.equal((await observe()).logs[0].transaction, keccak256(packet));
    } finally {
      await backend?.stop();
      node.kill();
      await exited;
      // mkdtemp created this dedicated directory for this test.
      await rm(path, { recursive: true, force: true, maxRetries: 4 });
    }
  },
);
