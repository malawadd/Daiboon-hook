import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeArtifact } from './archive.mjs';
import { createCompilationAnalyzer } from './contract-paths.mjs';
import { readExplorerHtml } from './research-explorer-html.mjs';
import { buildCompilerPeers } from './research-compiler-peers.mjs';
import { readEulerDelegates } from './research-euler-delegates.mjs';

const sha256 = data => createHash('sha256').update(data).digest('hex');
const json = path => readFile(path, 'utf8').then(JSON.parse);
const runtimeMatched = new Set(['exact-runtime-match', 'runtime-match']);

function verifiedSource(id, state, sourceExport) {
  const match = sourceExport.positiveMatches[id] ?? state.source;
  return runtimeMatched.has(match?.status) ? match : null;
}

function sourcesFromExplorer(response) {
  const root = { file_path: response.file_path || `${response.name}.sol`, source_code: response.source_code };
  return [...new Map([root, ...(response.additional_sources ?? [])].filter(item => item?.file_path && typeof item.source_code === 'string')
    .map(item => [item.file_path, item.source_code]))].sort(([left], [right]) => left.localeCompare(right));
}

export async function retainExplorerSource(root, report, runtime, captured) {
  const raw = captured ?? await readFile(join(root,'independent-review','explorer-source-witness',report.id.replace(':','-')+'.json'), 'utf8');
  if (sha256(raw) !== report.responseSha256) throw Error('Explorer response changed for ' + report.id);
  const response = JSON.parse(raw);
  if(typeof response.address==='string'&&response.address.toLowerCase()!==report.id.split(':')[1].toLowerCase())return null;
  if (!response.is_verified || !response.source_code || !/^0x(?:[a-f\d]{2})+$/i.test(response.deployed_bytecode ?? '')
    || sha256(Buffer.from(response.deployed_bytecode.slice(2), 'hex')) !== runtime.bytecodeSha256
    || sha256(response.source_code) !== report.sourceSha256) return null;
  const sources = await indexFiles(root, sourcesFromExplorer(response));
  const remappings=Array.isArray(response.compiler_settings?.remappings)?response.compiler_settings.remappings:[];
  const compilationId = 'explorer-' + sha256(JSON.stringify([response.compiler_version, sources, remappings]));
  return {
    match: { status: response.is_fully_verified ? 'explorer-full-verification' : 'explorer-partial-verification',
      url: report.source, compilationId, contractName: response.name,
      qualifiedName: `${response.file_path || `${response.name}.sol`}:${response.name}`, compiler: response.compiler_version, remappings,
      sourceSha256: report.sourceSha256, responseSha256: report.responseSha256,
      blockNumber: runtime.blockNumber, blockHash: runtime.blockHash, timestamp: runtime.timestamp,
      runtimeSha256: runtime.bytecodeSha256,
      proxy: response.proxy_type ? { isProxy: true, proxyType: response.proxy_type, implementations: response.implementations ?? [] } : null },
    compilation: { sources, callbacks: [], expectedFiles: sources.length },
  };
}

async function indexFiles(root, files) {
  return Promise.all(files.map(async ([file, content]) => {
    const sha = sha256(content);
    const directory = join(root, 'source-library', 'blobs', sha.slice(0, 2));
    await mkdir(directory, { recursive: true });
    const witness = join(directory, sha + '.txt');
    await writeFile(witness, content, { flag: 'wx' }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (sha256(await readFile(witness)) !== sha) throw Error('Source library bytes disagree with their hash for ' + file);
    return { file, sha256: sha, bytes: Buffer.byteLength(content) };
  }));
}

async function retainExplorerHtml(root, report, runtime) {
  const [chain, address] = report.id.split(':');
  if (chain !== '8453' || !/^0x[a-f0-9]{40}$/.test(address) || report.source !== `https://basescan.org/address/${address}`) return null;
  const raw = await readFile(join(root,'independent-review','explorer-html-witness',chain+'-'+address+'.html'), 'utf8');
  if (sha256(raw) !== report.responseSha256) throw Error('Explorer HTML changed for ' + report.id);
  const result = readExplorerHtml(raw, runtime);
  if (result.status !== 'html-exact-source-matches-pinned-runtime' || result.sourceSha256 !== report.sourceSha256) return null;
  const sources = await indexFiles(root, result.files.sort(([left], [right]) => left.localeCompare(right)));
  const compilationId = 'explorer-' + sha256(JSON.stringify([result.compiler, sources]));
  return {
    match: { status: 'explorer-full-verification', verification: result.verification,
      url: report.source, compilationId, contractName: result.name,
      qualifiedName: `${result.rootFile}:${result.name}`, compiler: result.compiler,
      sourceSha256: result.sourceSha256, responseSha256: report.responseSha256,
      blockNumber: runtime.blockNumber, blockHash: runtime.blockHash, timestamp: runtime.timestamp,
      runtimeSha256: runtime.bytecodeSha256 },
    compilation: { sources, callbacks: [], expectedFiles: sources.length },
  };
}

function peerFor(id, state, peers, index) {
  if (state.runtime?.status !== 'observed' || !state.runtime.bytecodeSha256) return null;
  const compatible = peers.get(state.runtime.bytecodeSha256) ?? [];
  const ordered = [...compatible].sort((left, right) => {
    const available = item => Number(Boolean(index.byCompilation?.[item.compilationId]?.sources?.some(file =>
      item.qualifiedName?.startsWith(file.file + ':'))));
    return available(right) - available(left) || (left.status === 'exact-runtime-match' ? -1 : 0)
      - (right.status === 'exact-runtime-match' ? -1 : 0);
  });
  const peer = ordered.find(item => item.id !== id);
  if (!peer) return null;
  const { id: peerDeployment, runtime: peerRuntime, ...verification } = peer;
  const { blockHash, blockNumber, timestamp, bytecodeSha256: runtimeSha256 } = state.runtime;
  return { ...verification, status: 'exact-runtime-source-peer', peerDeployment,
    peerVerificationStatus: peer.status, peerBlockHash: peerRuntime.blockHash, peerBlockNumber: peerRuntime.blockNumber,
    peerTimestamp: peerRuntime.timestamp,
    blockHash, blockNumber, timestamp, runtimeSha256, deployment: null, proxy: null };
}

export async function buildExplorerInput(root, reportsPath = join(root, 'independent-review', 'economics-second-verifications.ndjson')) {
  const [states, sourceExport, index, reportsRaw, targeted, peerIndexes, htmlRaw, compilerState] = await Promise.all([
    json(join(root, 'research-observations.json')), json(join(root, 'research-source-export.json')),
    json(join(root, 'research-code-index.json')), readFile(reportsPath, 'utf8'),
    json(join(root, 'research-family-mechanism-index.json')).catch(error=>{if(error.code!=='ENOENT')throw error;return null;}),
    json(join(root, 'research-explorer-peer-index.json')).catch(error=>{if(error.code!=='ENOENT')throw error;return null;}),
    readFile(join(root, 'independent-review', 'economics-html-confirmations.ndjson'), 'utf8').catch(error=>{if(error.code!=='ENOENT')throw error;return '';}),
    json(join(root,'independent-review','economics-compiler-peer-state.json')).catch(error=>{if(error.code!=='ENOENT')throw error;return null;}),
  ]);
  if (states.inventoryCapturedAt !== sourceExport.inventoryCapturedAt) throw Error('The verification input belongs to a different inventory capture.');
  const reports = new Map(reportsRaw.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)).map(report => [report.id, report]));
  const html = new Map(htmlRaw.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)).map(report => [report.id, report]));
  const [immutablePeers, delegates] = await Promise.all([buildCompilerPeers(root,states,sourceExport,targeted,index),readEulerDelegates(root,states)]);
  const peers = new Map(), candidates = [];
  for (const [id, state] of Object.entries(states.deployments)) {
    const match = verifiedSource(id, state, sourceExport);
    if (!match) candidates.push([id, state]);
    else if (state.runtime?.status === 'observed' && state.runtime.bytecodeSha256) {
      const variants = peers.get(state.runtime.bytecodeSha256) ?? [];
      variants.push({ ...match, id, runtime: state.runtime });
      peers.set(state.runtime.bytecodeSha256, variants);
    }
  }

  const observations = {}, exactMatches = {}, compilerPeers = {}, delegatePeers = {}, byDeployment = {}, byCompilation = {};
  for (const [id, state] of candidates) {
    const report = reports.get(id), secondary = html.get(id);
    const htmlReport = secondary?.status === 'html-exact-source-matches-pinned-runtime' && state.runtime?.status === 'observed';
    const apiReport = report?.status === 'explorer-source-matches-pinned-runtime' && report.file && state.runtime?.status === 'observed';
    const direct = apiReport ? await retainExplorerSource(root, report, state.runtime)
      : htmlReport ? await retainExplorerHtml(root, secondary, state.runtime) : null;
    const { file: _, capture: __, retryAfter: ___, ...evidence } = (apiReport ? report : secondary ?? report) ?? {};
    const peer = peerFor(id, state, peers, index) ?? immutablePeers[id];
    const match = direct?.match ?? peer;
    observations[id] = { ...evidence, id, status: direct ? evidence.status : peer?.status==='compiler-immutable-runtime-peer' ? peer.status
      : peer ? 'same-pinned-runtime-as-verified-peer'
      : evidence.status ?? 'secondary-verification-pending',
      ...(peer ? { peerDeployment: peer.peerDeployment, peerVerificationStatus: peer.peerVerificationStatus,
        peerBlockNumber: peer.peerBlockNumber, runtimeSha256: peer.runtimeSha256 } : {}),
      sourcify: { inventoryCapturedAt: sourceExport.inventoryCapturedAt, datasetUrl: sourceExport.source,
        apiStatus: state.source?.status ?? null } };
    if (!match) continue;
    (match.status==='compiler-immutable-runtime-peer' ? compilerPeers : exactMatches)[id] = match;
    const peerIndex = peerIndexes?.[peer?.peerDeployment];
    const checkedBundle = peerIndex?.runtimeSha256===match.runtimeSha256 && peerIndex?.sources?.length ? peerIndex : null;
    if (checkedBundle) {
      match.sourceBundleProvider = checkedBundle.url;
      match.sourceBundleDigest = checkedBundle.responseSha256;
    }
    const indexed = direct?.compilation ?? index.byCompilation?.[match.compilationId]
      ?? targeted?.byCompilation?.[match.compilationId] ?? checkedBundle;
    if (indexed?.sources?.length) {
      byDeployment[id] = match.compilationId;
      byCompilation[match.compilationId] = indexed;
    }
  }
  const delegateCompilations = new Map();
  for (const [id, delegate] of Object.entries(delegates)) {
    if (!observations[id] || exactMatches[id] || compilerPeers[id]) continue;
    const { files, ...match } = delegate;
    observations[id] = { ...observations[id], status:match.status, implementation:match.implementation,
      implementationRuntimeSha256:match.implementationRuntimeSha256, implementationSource:match.url,
      source:match.publisherUrl, implementationLatestEqualsVerifier:match.implementationLatestEqualsVerifier };
    if (!files?.length) continue;
    const identity=match.compiler+' '+match.sourcifySha256;
    if (!delegateCompilations.has(identity)) {
      const sources=await indexFiles(root,files.sort(([left],[right])=>left.localeCompare(right)));
      const compilationId='delegate-'+sha256(JSON.stringify([match.compiler,sources]));
      delegateCompilations.set(identity,compilationId);
      byCompilation[compilationId]={sources,callbacks:[],expectedFiles:sources.length};
    }
    const compilationId=delegateCompilations.get(identity);
    byDeployment[id]=compilationId;
    delegatePeers[id]={...match,compilationId};
  }
  const allMatches=[...Object.values(exactMatches),...Object.values(compilerPeers),...Object.values(delegatePeers)];
  const contractPaths=await explorerPaths(root,allMatches,byCompilation,states.inventoryCapturedAt);
  return { version: 1, inventoryCapturedAt: states.inventoryCapturedAt, observations, exactMatches, compilerPeers, delegatePeers,
    compilerState:compilerState?.inventoryCapturedAt===states.inventoryCapturedAt?compilerState.deployments:{},
    codeIndex: { byDeployment, byCompilation }, contractPaths };
}

export async function explorerPaths(root,matches,byCompilation,inventoryCapturedAt){
  const paths = {}, sourceGaps = {};
  const analyze=createCompilationAnalyzer(async(file,parse)=>{
    const bytes=await readFile(join(root,'source-library','blobs',file.sha256.slice(0,2),file.sha256+'.txt'));
    if(sha256(bytes)!==file.sha256)throw Error('Original source file failed its SHA-256 check.');
    return parse(bytes.toString('utf8'));
  });
  for (const match of new Map(matches.map(row=>[row.compilationId,row])).values()) {
    const { compilationId, qualifiedName, contractName } = match;
    const compilation = byCompilation[compilationId];
    const rootFile = qualifiedName?.slice(0,qualifiedName.lastIndexOf(':'));
    const source = compilation?.sources.find(file=>file.file===rootFile);
    if (!source) {
      sourceGaps[compilationId] = 'Matched compilation has no original root file at its expected path.';
      continue;
    }
    try {
      const parsed=await analyze({file:rootFile,contract:contractName,sources:compilation.sources,remappings:match.remappings??[]});
      if (!parsed) {
        sourceGaps[compilationId] = 'No matching primary Solidity implementation declaration.';
        continue;
      }
      paths[compilationId] = { ...parsed, qualifiedName, file:rootFile, sha256:source.sha256 };
      const callbacks = parsed.localCallbacks.map(callback=>({ function:callback.method, start:callback.first, end:callback.last,
        file:rootFile, sha256:source.sha256 }));
      byCompilation[compilationId] = { ...compilation,
        callbacks: [...new Map([...callbacks,...(compilation.callbacks??[])].map(callback=>[callback.file+':'+callback.start,callback])).values()] };
    } catch(error) {
      sourceGaps[compilationId] = error.message.slice(0,180);
    }
  }
  return {inventoryCapturedAt,byCompilation:paths,gaps:sourceGaps};
}

export function mergeExplorerCodeIndex(index, explorerEvidence) {
  const extra = explorerEvidence?.codeIndex;
  if (!extra) return index;
  const byDeployment = { ...extra.byDeployment, ...index?.byDeployment };
  const byCompilation = { ...extra.byCompilation, ...index?.byCompilation };
  for (const [id, supplement] of Object.entries(extra.byCompilation)) {
    const baseline = index?.byCompilation?.[id];
    if (!baseline) continue;
    const sources = [...new Map([...supplement.sources,...baseline.sources].map(file=>[file.file,file])).values()];
    const accepted = new Map(sources.map(file=>[file.file,file.sha256]));
    const callbacks = [...new Map([...(supplement.callbacks??[]),...(baseline.callbacks??[])]
      .filter(callback=>accepted.get(callback.file)===callback.sha256)
      .map(callback=>[callback.file+':'+callback.start,callback])).values()];
    byCompilation[id]={...baseline,sources,callbacks,expectedFiles:Math.max(baseline.expectedFiles??0,supplement.expectedFiles??0)};
  }
  return { ...index, byDeployment, byCompilation, indexedDeployments: Object.keys(byDeployment).length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = process.argv[2] ?? '.daiboon/dashboard/atlas';
  const data = await buildExplorerInput(root, process.argv[3]);
  await writeArtifact(join(root, 'research-explorer-input.json'), data);
  console.log({ residuals: Object.keys(data.observations).length, sourceMatches: Object.keys(data.exactMatches).length,
    compilerImmutablePeers: Object.keys(data.compilerPeers).length,
    delegateImplementationPeers: Object.keys(data.delegatePeers).length,
    offlineSourceIndexes: Object.keys(data.codeIndex.byDeployment).length,
    parsedSourceRoots: Object.keys(data.contractPaths.byCompilation).length,
    scopes: Object.fromEntries([...Map.groupBy(Object.values(data.observations), item => item.status)].map(([key, items]) => [key, items.length])) });
}
