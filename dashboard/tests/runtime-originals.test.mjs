import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { collectRuntimeOriginals } from '../atlas/runtime-originals-collect.mjs';
import { freezeRuntimeLedger, runtimeOriginalFor } from '../atlas/runtime-originals.mjs';

test('later runtime requires the independent historical digest and preserves shared deployment attribution', async () => {
  const temp = await realpath(tmpdir());
  const root = await mkdtemp(join(temp, 'runtime-originals-test-'));
  const identities = ['1:0x' + '1'.repeat(40), '1:0x' + '2'.repeat(40), '1:0x' + '3'.repeat(40), '1:0x' + '4'.repeat(40)];
  const code = '0x6001600055', other = '0x6002600055';
  const hash = code => createHash('sha256').update(Buffer.from(code.slice(2), 'hex')).digest('hex');
  const pin = { status: 'observed', blockNumber: 18, blockHash: '0x' + 'a'.repeat(64),
    url: 'https://example.com', codeSize: 5, bytecodeSha256: hash(code) };
  const newer = { blockNumber: 22, blockHash: '0x' + 'b'.repeat(64) };
  const observations = new Map([
    [identities[0], pin],
    [identities[1], pin],
    [identities[2], { ...pin, bytecodeSha256: hash(other) }],
    [identities[3], { status: 'no-code-at-block' }],
  ]);
  const request = async (_url, { body }) => {
    const reply = ({ id, method, params }) => {
      const block = params[0] === '0x12' ? pin : newer;
      const result = method === 'eth_chainId' ? '0x1'
        : method === 'eth_getBlockByNumber' ? { number: '0x' + block.blockNumber.toString(16), hash: block.blockHash }
        : params[1] === '0x16' ? code : null;
      return { id, result };
    };
    return Array.isArray(body) ? body.map(reply).reverse() : reply(body);
  };
  try {
    const first = await collectRuntimeOriginals(root, observations, { request, log() {} });
    assert.deepEqual(first, { observed: 3, available: 2, uniqueDigests: 2, uniqueOriginals: 1 });
    const { ledger, digest } = await freezeRuntimeLedger(root, root, observations);
    const next = await freezeRuntimeLedger(root, root, observations);
    assert.equal(next.digest, digest);
    const recovered = runtimeOriginalFor(ledger, identities[1], pin);
    assert.equal(recovered.recoveredFrom.method, 'later-block-digest-match');
    assert.equal(recovered.recoveredFrom.retrievedBlockHash, newer.blockHash);
    assert.equal(recovered.blockHash, pin.blockHash);
    assert.equal(recovered.reused, true);
    assert.match(runtimeOriginalFor(ledger, identities[2], observations.get(identities[2])).reason, /unavailable/);
    assert.match(runtimeOriginalFor(ledger, identities[3], observations.get(identities[3])).reason, /empty code/);
  } finally {
    const checked = await realpath(root);
    if (dirname(checked) === temp && basename(checked).startsWith('runtime-originals-test-')) await rm(checked, { recursive: true, force: true });
  }
});
