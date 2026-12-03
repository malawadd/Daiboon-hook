import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildDossier } from '../atlas/research.mjs';
import { combineCodeIndexes } from '../atlas/family-mechanisms.mjs';
import { mechanismContent } from '../atlas/family-mechanisms-content.mjs';
import { decodeStateWord } from '../atlas/family-mechanisms-state.mjs';

const references = JSON.parse(readFileSync(new URL('../atlas/family-mechanisms-references.json', import.meta.url), 'utf8'));
const familyMechanisms = { references, content: mechanismContent };
const stamp = 1796230400;
const cut = '2026-12-02';
const poolManager = '0x' + '1'.repeat(40);
const stone = '0x' + '2'.repeat(40);
const code = '3'.repeat(64);
const block = '0x' + '4'.repeat(64);

function witness(prefix) {
  const [compilationId, entry] = Object.entries(references.compilations).find(([id]) => id.startsWith(prefix));
  const [chain, address] = entry.representative.split(':');
  const id = chain + ':' + address;
  const state = { status: 'observed', blockNumber: 200, blockHash: block, timestamp: stamp, bytecodeSha256: code };
  const match = { status: 'runtime-match', compilationId, verificationId: 5,
    qualifiedName: entry.qualifiedName, compiler: entry.compiler, contractName: entry.qualifiedName.split(':').at(-1) };
  const reads = ['poolManager()', 'phiEth()'].map((name, i) => ({
    name, value: i ? stone : poolManager, status: 'observed', url: 'https://example.org/test',
  }));
  const compile = { sources: Object.entries(entry.files).map(([file, value]) => ({ file, ...value })) };
  const options = {
    cutoff: cut, familyMechanisms,
    observations: { deployments: { [id]: { runtime: state } } },
    sourceExport: { positiveMatches: { [id]: match } },
    codeIndex: { byDeployment: { [id]: compilationId }, byCompilation: { [compilationId]: compile } },
    familyMechanismState: { deployments: {
      [id]: { compilationId, blockNumber: state.blockNumber, blockHash: state.blockHash, timestamp: state.timestamp,
        codeSha256: code, results: reads },
    } },
  };
  return { dossier: () => buildDossier({ address, chainId: +chain, name: match.contractName }, undefined, options), match, id, entry, options };
}

test('verified family finds exact file spans and independently pinned actor addresses', () => {
  const { dossier, id, match, entry } = witness('5c806');
  const result = dossier();
  assert.equal(result.id, id);
  assert.equal(result.dimensions.mechanismVariant, 'phi');
  assert.match(result.engineering.summary, /1:1 native ETH/);
  assert.ok(result.relationships.some(edge => edge.type === 'depends-on' && edge.to === '8453:' + stone));
  assert.equal(result.economics.rewardFlows.length, 0);
  assert.equal(result.economics.routes.length, 2);
  const proof = result.provenance.find(p => p.id === 'mechanism-location-swap');
  assert.equal(proof.compilationId, match.compilationId);
  assert.equal(proof.sourceSha256, entry.files['src/hooks/PhiEthHooks.sol'].sha256);
  assert.equal(proof.startLine, 89);
  assert.equal(proof.endLine, 124);
  assert.equal(result.provenance.find(p => p.id === 'read-phiEth()').url, 'https://example.org/test');
});

test('matching names do not confer family or runtime configuration', () => {
  const { dossier, id, match, options } = witness('5c806');
  options.familyMechanismState.deployments[id].blockHash = '0x' + 'f'.repeat(64);
  assert.equal(dossier().dimensions.mechanismVariant, 'phi');
  assert.equal(dossier().state.reads.length, 0);
  assert.equal(dossier().relationships.some(edge => edge.address === stone), false);
  match.compilationId = 'another-compilation';
  assert.equal(dossier().dimensions.mechanismVariant, undefined);
  assert.equal(dossier().economics.routes, undefined);
});

test('Glue admission copy follows each root and stock allocation remains a conditional pull', () => {
  const finding = variant => mechanismContent[variant].findings.find(([id]) => id === 'initialization')[2];
  assert.match(finding('glue-shield'), /without testing its fee flag/);
  assert.equal(mechanismContent['glue-shield'].fees[0], 'Core pool LP fee');
  assert.match(finding('glue-shield-wrapper'), /rejects the dynamic-fee flag/);
  assert.match(finding('glue-reference'), /rejects the dynamic-fee flag/);
  assert.match(mechanismContent['launch-stock'].economics, /authorized distributor can pull/);
});

test('same-name Saturn roots separate fee-bearing direct initializer config from bootstrapper behavior', () => {
  const direct = witness('91875').dossier();
  const delegated = witness('65686').dossier();
  assert.match(direct.economics.summary, /3,000-pip static LP fee/);
  assert.match(delegated.economics.summary, /bootstrapper/);
  assert.doesNotMatch(delegated.economics.summary, /3,000/);
  assert.deepEqual(direct.engineering.permissions, ['afterInitialize']);
  assert.deepEqual(delegated.engineering.permissions, ['afterInitialize']);
  assert.equal(delegated.economics.rewardFlows.length, 0);
});

test('targeted source merge preserves retained evidence on conflicting hashes', () => {
  const { id, entry, match, options } = witness('5c806');
  const targeted = { byCompilation: { [match.compilationId]: { sources: Object.entries(entry.files).map(([file, data]) => ({ file, ...data })) } } };
  const key = Object.keys(entry.files)[0];
  options.codeIndex.byCompilation[match.compilationId].sources = [{ file: key, sha256: 'f'.repeat(64) }];
  const result = combineCodeIndexes(options.codeIndex, targeted, { [id]: match });
  assert.deepEqual(result.byCompilation, options.codeIndex.byCompilation);
  const recovered = combineCodeIndexes(null, targeted, { [id]: match });
  assert.equal(recovered.byDeployment[id], match.compilationId);
  assert.equal(recovered.byCompilation[match.compilationId].sources.length, Object.keys(entry.files).length);
});

test('historical getter decoding checks exact word shape and signed sign extension', () => {
  assert.equal(decodeStateWord('0x' + 'f'.repeat(64), 'int24'), '-1');
  assert.equal(decodeStateWord('0x' + '0'.repeat(58) + 'ffffff', 'int24'), null);
  assert.equal(decodeStateWord('0x' + 'f'.repeat(64), 'address'), null);
  assert.equal(decodeStateWord('0x' + '0'.repeat(63) + '2', 'bool'), null);
  assert.equal(decodeStateWord('0x' + '0'.repeat(63) + '0', 'bool'), false);
});
