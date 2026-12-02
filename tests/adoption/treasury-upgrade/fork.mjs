import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import net from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {HDNodeWallet, JsonRpcProvider, Wallet, keccak256} from '../../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {foundryBinary} from '../../../contracts/scripts/foundry-path.mjs';

const archive = process.env.DAIBOON_FORK_RPC || 'https://mainnet.gateway.tenderly.co';

async function publicProvider(profile) {
  assert.equal(new URL(archive).protocol, 'https:');
  const provider = new JsonRpcProvider(archive, 1, {staticNetwork:true, batchMaxCount:1});
  assert.equal(await provider.send('eth_chainId', []), '0x1');
  assert.equal((await provider.getBlock(profile.block)).hash, profile.hash);
  return provider;
}

async function unusedPort() {
  const server = net.createServer();
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const port = server.address().port;
  await new Promise((ok, fail) => server.close(error => error ? fail(error) : ok()));
  return port;
}

export async function withFork(profile, run) {
  const upstream = await publicProvider(profile);
  const phrase = HDNodeWallet.createRandom().mnemonic.phrase;
  const port = await unusedPort();
  const url = 'http://127.0.0.1:' + port;
  const child = spawn(foundryBinary('anvil'), [
    '--host', '127.0.0.1', '--port', String(port), '--chain-id', '31337', '--hardfork', profile.hardfork ?? 'cancun',
    '--fork-url', archive, '--fork-block-number', String(profile.block),
    '--mnemonic', phrase, '--silent',
  ], {stdio:['ignore','ignore','pipe'], windowsHide:true});
  let failure = '';
  child.stderr.on('data', data => { failure = (failure + data).slice(-4000); });
  child.once('error', error => { failure = error.message; });
  const provider = new JsonRpcProvider(url, 31337, {
    staticNetwork:true, cacheTimeout:-1, pollingInterval:100, batchMaxCount:1,
  });
  try {
    let ready = false;
    for (let n = 0; n < 210; n++) {
      assert.equal(child.exitCode, null, 'Loopback Anvil exited: ' + failure.replaceAll(archive, '[archive]'));
      try {
        const result = await fetch(url, {
          method:'POST', headers:{'content-type':'application/json'},
          body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_chainId',params:[]}),
          signal:AbortSignal.timeout(1000),
        });
        ready = (await result.json()).result === '0x7a69';
      } catch { /* Anvil is initialising. */ }
      if (ready) break;
      await delay(200);
    }
    assert.ok(ready, 'Loopback Anvil readiness timeout: ' + failure.replaceAll(archive, '[archive]'));
    assert.match(await provider.send('web3_clientVersion', []), /anvil/i);
    const pin = await provider.getBlock(profile.block);
    assert.equal(pin.hash, profile.hash);
    assert.equal(await provider.getBlockNumber(), profile.block);
    const signers = await Promise.all([0, 1, 2, 3].map(index => provider.getSigner(index)));
    const owners = [4, 5, 6, 7].map(index => {
      const wallet = HDNodeWallet.fromPhrase(phrase, undefined, "m/44'/60'/0'/0/" + index);
      return new Wallet(wallet.privateKey);
    }).sort((left, right) => left.address.toLowerCase().localeCompare(right.address.toLowerCase()));
    const accounts = (await provider.send('eth_accounts', [])).map(address => address.toLowerCase());
    assert.ok(owners.every(wallet => accounts.includes(wallet.address.toLowerCase())));
    const holder = HDNodeWallet.fromPhrase(phrase, undefined, "m/44'/60'/0'/0/3").connect(provider);
    return await run({upstream, provider, pin, signers, owners, holder});
  } finally {
    provider.destroy();
    upstream.destroy();
    child.kill();
  }
}

export async function capture(provider, transaction, label, group, expected = 1) {
  const sent = await transaction;
  try { await sent.wait(); } catch (error) { if (!error.receipt) throw error; }
  const [receipt, envelope] = await Promise.all([
    provider.send('eth_getTransactionReceipt', [sent.hash]),
    provider.send('eth_getTransactionByHash', [sent.hash]),
  ]);
  assert.ok(receipt && envelope, 'Missing local receipt for ' + label);
  assert.equal(Number(receipt.status), expected, label + ' unexpected transaction status for ' + sent.hash);
  assert.equal(Number(envelope.chainId), 31337);
  return {label, group, receipt, transaction:{
    hash:envelope.hash, from:envelope.from, to:envelope.to, nonce:envelope.nonce, data:envelope.input,
    value:envelope.value, chainId:Number(envelope.chainId),
  }};
}

export async function codeHash(provider, address, block) {
  const code = await provider.getCode(address, block);
  assert.notEqual(code, '0x', 'Missing pinned code at ' + address);
  return keccak256(code);
}
