import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkRuntimeOriginal, runtimeBlobPath, runtimeCoordinates } from './runtime-originals.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const verified = new Set(['exact-runtime-match', 'runtime-match']);
const hex = /^0x(?:[a-f\d]{2})+$/i;
const compilations = [
  '5c80641c-4e6f-439e-a7bd-eb9aedbfdc3c',
  '65686e0c-a102-4a80-9275-0f24369c1098',
  '91875ae5-349d-484f-a3ed-33feaefe811c',
  'fc6ba19f-471d-4b88-8e8c-dc0fc24ba888',
  '18d4817d-02a1-4311-8a76-4c22a217d206',
  '6e0ce43b-72dd-467d-88fe-823042199fd9',
  '17beaa93-d3e6-4257-8349-03552894b85f',
];
const additionalRuntimePeers = [
  ['56:0x8e1bf182a2a1fedf9850379127d4535f18ea68cc','99901:0x8e1bf182a2a1fedf9850379127d4535f18ea68cc'],
];

export function compareCompilerImmutableRuntime(anchor, candidate, references, compilerValues) {
  if (!hex.test(anchor) || !hex.test(candidate) || anchor.length !== candidate.length || anchor === candidate) return null;
  const referenceWords = Object.entries(references ?? {});
  if (!referenceWords.length) return null;
  const left = Buffer.from(anchor.slice(2), 'hex'), right = Buffer.from(candidate.slice(2), 'hex');
  const occupied = new Set(), values = {};
  for (const [key, positions] of referenceWords) {
    if (!positions.length || typeof compilerValues?.[key] !== 'string') return null;
    const deployedValues = new Set();
    for (const { start, length } of positions) {
      const end = start + length;
      if (!Number.isInteger(start) || !Number.isInteger(length) || start < 0 || length !== 32 || end > left.length) return null;
      if ('0x' + left.subarray(start, end).toString('hex') !== compilerValues[key].toLowerCase()) return null;
      deployedValues.add('0x' + right.subarray(start, end).toString('hex'));
      for (let index = start; index < end; index++) {
        if (occupied.has(index)) return null;
        occupied.add(index);
      }
      left.fill(0, start, end);
      right.fill(0, start, end);
    }
    if (deployedValues.size !== 1) return null;
    values[key] = [...deployedValues][0];
  }
  if (!left.equals(right)) return null;
  return { normalizedRuntimeSha256: sha256(left), compilerImmutableValues: values, unmaskedBytes: left.length - occupied.size };
}

export async function buildCompilerPeers(root, observations, sourceExport, targeted, index) {
  const retained = await readFile(join(root,'independent-review','economics-loop-runtime.ndjson'),'utf8')
    .catch(error=>{ if (error.code!=='ENOENT') throw error; return ''; });
  const bytecode = new Map();
  for (const line of retained.split(/\r?\n/).filter(Boolean)) {
    const row = JSON.parse(line);
    const rt = observations.deployments[row.id]?.runtime;
    if (rt?.status !== 'observed' || !hex.test(row.code) || rt.blockHash !== row.blockHash || rt.blockNumber !== row.blockNumber
      || rt.timestamp !== row.timestamp || rt.bytecodeSha256 !== row.rawSha256 || sha256(Buffer.from(row.code.slice(2),'hex')) !== row.rawSha256) continue;
    bytecode.set(row.id,row);
  }
  for (const id of additionalRuntimePeers.flat()) {
    if (bytecode.has(id)) continue;
    const runtime = observations.deployments[id]?.runtime;
    const pin = runtimeCoordinates(runtime);
    if (!pin || !await checkRuntimeOriginal(root,pin)) continue;
    const bytes = await readFile(runtimeBlobPath(root,pin.sha));
    bytecode.set(id,{id,code:'0x'+bytes.toString('hex'),rawSha256:pin.sha,blockHash:pin.blockHash,blockNumber:pin.blockNumber,
      timestamp:runtime.timestamp,url:runtime.url});
  }
  if (!bytecode.size) return {};
  const result = {};
  for (const compilationId of compilations) {
    const raw = await readFile(join(root,'mechanism-research',compilationId+'.json'),'utf8')
      .catch(error=>{ if (error.code!=='ENOENT') throw error; return null; });
    if (!raw) continue;
    const document = JSON.parse(raw);
    const peerDeployment = document.chainId + ':' + document.address.toLowerCase();
    const anchor = bytecode.get(peerDeployment);
    const match = sourceExport.positiveMatches[peerDeployment] ?? observations.deployments[peerDeployment]?.source;
    if (!anchor || !verified.has(match?.status) || match.compilationId !== compilationId || !document.matchId
      || !['match','exact_match'].includes(document.runtimeMatch) || document.compilation?.fullyQualifiedName !== match.qualifiedName
      || document.compilation?.compilerVersion !== match.compiler) continue;
    const rootFile = match.qualifiedName.slice(0,match.qualifiedName.lastIndexOf(':'));
    const publishedSource = document.sources?.[rootFile]?.content;
    const files=targeted?.byCompilation?.[compilationId]?.sources??index?.byCompilation?.[compilationId]?.sources;
    const sid=files?.find(source=>source.file===rootFile)?.sha256;
    if (typeof publishedSource!=='string' || sha256(publishedSource)!==sid) continue;
    const references = document.runtimeBytecode?.immutableReferences, values = document.runtimeBytecode?.transformationValues?.immutables;
    const peerDocuments = await readFile(join(root,'mechanism-research',compilationId+'-comparison.json'),'utf8')
      .then(JSON.parse).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
    for (const [id, witness] of bytecode) {
      const own = sourceExport.positiveMatches[id] ?? observations.deployments[id]?.source;
      if (id === peerDeployment || verified.has(own?.status)) continue;
      const proof = compareCompilerImmutableRuntime(anchor.code,witness.code,references,values);
      if (!proof) continue;
      const comparison = peerDocuments?.[id];
      const publisherDocument = comparison?.text && sha256(comparison.text)===comparison.sha256
        && Number.isFinite(Date.parse(comparison.retrievedAt)) ? comparison : null;
      if (publisherDocument) {
        const original=JSON.parse(publisherDocument.text);
        if (original.runtimeBytecode?.onchainBytecode!==anchor.code || original.matchId!==document.matchId
          ||JSON.stringify(original.runtimeBytecode?.immutableReferences)!==JSON.stringify(references)
          ||JSON.stringify(original.runtimeBytecode?.transformationValues?.immutables)!==JSON.stringify(values)) continue;
      }
      const { status, deployment: _, proxy: __, ...rest } = match;
      result[id] = { ...rest, status:'compiler-immutable-runtime-peer', peerDeployment, peerVerificationStatus:status,
        peerBlockHash:anchor.blockHash, peerBlockNumber:anchor.blockNumber, peerTimestamp:anchor.timestamp,
        blockHash:witness.blockHash, blockNumber:witness.blockNumber, timestamp:witness.timestamp, runtimeSha256:witness.rawSha256,
        peerRuntimeSha256:anchor.rawSha256, runtimeProvider:witness.url, runtimeProviderSample:witness.rpcSample ?? null,
        compilerEvidenceSha256:sha256(raw), compilerMetadataMatchId:document.matchId, compilerImmutableReferences:references,
        ...(publisherDocument?{publisherDocument}:{}), ...proof };
    }
  }
  return result;
}
