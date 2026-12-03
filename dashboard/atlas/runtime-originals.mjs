import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { contentHash, writeArtifact } from './edition-capture.mjs';

export const digestPattern = /^[a-f0-9]{64}$/;
export const deploymentPattern = /^[1-9]\d*:0x[a-f0-9]{40}$/;
const blockPattern = /^0x[a-f0-9]{64}$/;
const digestOf = bytes => createHash('sha256').update(bytes).digest('hex');
const proofPath = (root, sha) => join(root, 'runtime-library', 'proofs', sha.slice(0, 2), sha + '.json');
export const runtimeBlobPath = (root, sha) => join(root, 'runtime-library', 'blobs', sha.slice(0, 2), sha + '.bin');
export const runtimeLedgerName = 'runtime-originals.json';

export function runtimeCoordinates(runtime) {
  if (runtime?.status !== 'observed' || !digestPattern.test(runtime.bytecodeSha256 ?? '')
    || !Number.isSafeInteger(runtime.codeSize) || runtime.codeSize <= 0
    || !Number.isSafeInteger(runtime.blockNumber) || runtime.blockNumber < 0
    || !blockPattern.test(runtime.blockHash ?? '')) return null;
  const { blockHash, blockNumber, bytecodeSha256: sha, codeSize } = runtime;
  return { blockHash, blockNumber, sha, codeSize };
}

export function decodeRuntime(code) {
  return typeof code === 'string' && /^0x(?:[a-f\d]{2})+$/i.test(code) ? Buffer.from(code.slice(2), 'hex') : null;
}

export function matchesRuntime(bytes, pin) {
  return Boolean(bytes && pin && bytes.length === pin.codeSize && digestOf(bytes) === pin.sha);
}

export async function readOptional(path) {
  return readFile(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
}

// Prefer the first verified packet for a digest. Every matching historical
// deployment still keeps its own address and block in the edition ledger.
export async function saveRuntimeOriginal(root, deployment, runtime, bytes, retrieval) {
  const pin = runtimeCoordinates(runtime);
  if (!deploymentPattern.test(deployment) || !matchesRuntime(bytes, pin)) throw Error('Runtime bytes do not match the recorded observation.');
  const { sha } = pin;
  const file = runtimeBlobPath(root, sha);
  const existing = await readOptional(file);
  if (!matchesRuntime(existing, pin)) {
    const temporary = file + '.' + randomUUID() + '.tmp';
    await mkdir(dirname(file), { recursive: true });
    await writeFile(temporary, bytes, { flag: 'wx' });
    await rename(temporary, file);
  }
  const provenance = { ...retrieval, deployment, ...pin, retrievedAt: new Date().toISOString() };
  const proof = proofPath(root, sha);
  await mkdir(dirname(proof), { recursive: true });
  const temporary = proof + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(provenance) + '\n', { flag: 'wx' });
  try { await link(temporary, proof); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  finally { await unlink(temporary); }
}

export async function checkRuntimeOriginal(root, pin) {
  const proof = await readOptional(proofPath(root, pin.sha));
  if (!proof) return null;
  const value = JSON.parse(proof);
  if (value.sha !== pin.sha || value.codeSize !== pin.codeSize || !deploymentPattern.test(value.deployment ?? '')
    || !blockPattern.test(value.blockHash ?? '') || !Number.isSafeInteger(value.blockNumber)
    || !['pinned-block', 'later-block-digest-match', 'retained-artifact-digest-match'].includes(value.method)) return null;
  return matchesRuntime(await readOptional(runtimeBlobPath(root, pin.sha)), pin) ? value : null;
}

function missingReason(runtime) {
  if (runtime?.status === 'no-code-at-block') return 'The pinned RPC read returned empty code.';
  if (!runtimeCoordinates(runtime)) return 'The edition has no independently recorded pinned runtime digest.';
  return 'Exact bytes were unavailable when this edition was frozen.';
}

export async function freezeRuntimeLedger(root, directory, observations, signal) {
  await mkdir(directory, { recursive: true });
  const records = {}, originals = {}, pins = new Map();
  for (const [deployment, runtime] of observations) {
    const pin = runtimeCoordinates(runtime);
    if (pin && !pins.has(pin.sha)) pins.set(pin.sha, pin);
    records[deployment] = { ...pin, status: 'unavailable', reason: missingReason(runtime) };
  }
  let found = 0;
  const candidates = [...pins.entries()];
  for (let first = 0; first < candidates.length; first += 48) {
    signal?.throwIfAborted();
    await Promise.all(candidates.slice(first, first + 48).map(async ([sha, pin]) => {
      const result = await checkRuntimeOriginal(root, pin);
      if (result) originals[sha] = result;
    }));
  }
  for (const record of Object.values(records)) {
    if (originals[record.sha]) {
      record.status = 'available';
      delete record.reason;
      found++;
    }
  }
  const ledger = {
    version: 1, coverage: { deployments: observations.size, observed: [...observations.values()].filter(runtimeCoordinates).length,
      available: found, uniqueOriginals: Object.keys(originals).length },
    records, originals: Object.fromEntries(Object.entries(originals).sort(([a], [b]) => a.localeCompare(b))),
  };
  await writeArtifact(join(directory, runtimeLedgerName), ledger);
  return { digest: contentHash(ledger), ledger };
}

export function runtimeOriginalFor(ledger, deployment, runtime) {
  const pin = runtimeCoordinates(runtime);
  if (!ledger || !pin) return { status: 'unavailable',
    reason: !ledger && pin ? 'This edition predates the original runtime archive.' : missingReason(runtime) };
  const saved = ledger.records[deployment];
  if (saved?.sha !== pin.sha || saved.codeSize !== pin.codeSize || saved.blockHash !== pin.blockHash || saved.blockNumber !== pin.blockNumber) {
    return { status: 'unavailable', reason: 'The retained runtime ledger has no matching deployment observation.' };
  }
  const recoveredFrom = ledger.originals[saved.sha];
  if (saved.status !== 'available') return saved;
  if (!recoveredFrom) return { status: 'unavailable', reason: 'The retained runtime ledger has no retrieval provenance.' };
  return { ...saved, recoveredFrom, reused: recoveredFrom.deployment !== deployment || recoveredFrom.blockHash !== pin.blockHash };
}
