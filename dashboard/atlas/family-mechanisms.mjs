const verified = new Set(['exact-runtime-match', 'runtime-match']);
const contractAddress = /^0x[0-9a-f]{40}$/;
const addressBytes = /^0x[0-9a-f]{64}$/;
const digest = /^[a-f0-9]{64}$/;
const masks = {
  phi: 0x2888,
  'saturn-direct': 0x1000,
  'saturn-delegated': 0x1000,
  'orket-signature': 0x0dc8,
  'orket-deduct': 0x0dc8,
  'orket-floor': 0x0dc8,
  'glue-shield': 0x20c8,
  'glue-shield-wrapper': 0x20c8,
  'glue-reference': 0x2040,
  launcher: 0x0500,
  'launch-zero': 0x0044,
  'launch-escrow': 0x2acc,
  'launch-stock': 0x20cc,
  'launch-lp': 0x2880,
  'v3-aggregate': 0x2888,
  'bunni-manager': 0x1888,
  'bunni-curator': 0x1888,
  'angstrom-ethereum': 0x3ad4,
  'zora-two-assets': 0x1040,
  'zora-position-vesting': 0x1040,
  'zora-converted': 0x1040,
  'm0-tick-range': 0x0800,
  'ethgas-lookahead': 0x10c4,
};

export function matchFamilyCompilation(match, mask, pack) {
  const peer = match?.status === 'compiler-immutable-runtime-peer' && digest.test(match.normalizedRuntimeSha256)
    && digest.test(match.compilerEvidenceSha256) && match.peerDeployment && verified.has(match.peerVerificationStatus);
  if (!(verified.has(match?.status) || peer) || !match.verificationId) return null;
  const compilation = pack?.references?.compilations?.[match.compilationId];
  if (!compilation || masks[compilation.variant] !== mask || compilation.qualifiedName !== match.qualifiedName
    || compilation.compiler !== match.compiler) return null;
  const file = match.qualifiedName.slice(0, match.qualifiedName.lastIndexOf(':'));
  const sourceSha256 = compilation.files?.[file]?.sha256;
  const content = pack.content?.[compilation.variant];
  if (!digest.test(sourceSha256 ?? '') || !content) return null;
  return { compilation, content, file, sourceSha256 };
}

export function boundFamilyState(candidate, family, source, runtime) {
  if (!family || !candidate?.results?.length || runtime?.status !== 'observed'
    || candidate.compilationId !== source.compilationId || candidate.codeSha256 !== runtime.bytecodeSha256
    || candidate.blockNumber !== runtime.blockNumber || candidate.blockHash !== runtime.blockHash
    || candidate.timestamp !== runtime.timestamp) return null;
  return candidate;
}

export function combineCodeIndexes(generic, targeted, matches = {}) {
  if (!targeted) return generic;
  const byDeployment = { ...generic?.byDeployment }, byCompilation = { ...generic?.byCompilation };
  const checked = new Map();
  for (const [id, match] of Object.entries(matches)) {
    const { compilationId } = match;
    if (!verified.has(match.status) || !targeted.byCompilation?.[compilationId]
      || byDeployment[id] && byDeployment[id] !== compilationId) continue;
    if (!checked.has(compilationId)) {
      const view = targeted.byCompilation[compilationId];
      const previous = byCompilation[compilationId];
      const files = new Map(previous?.sources.map(file => [file.file, file]));
      const agree = view.sources.every(file => !files.has(file.file) || files.get(file.file).sha256 === file.sha256);
      checked.set(compilationId, agree);
      if (agree) {
        for (const file of view.sources) files.set(file.file, file);
        byCompilation[compilationId] = { ...view, ...previous, sources: [...files.values()] };
      }
    }
    if (checked.get(compilationId)) byDeployment[id] = compilationId;
  }
  return { ...generic, byDeployment, byCompilation, indexedDeployments: Object.keys(byDeployment).length };
}

function boundDependencies(id, content, reads) {
  const [chain] = id.split(':');
  return reads.flatMap(read => {
    const label = content.dependencies[read.name] ?? (read.name.startsWith('Underlying venue for ') ? 'External v3 pool' : null);
    if (!label || typeof read.value !== 'string' || !contractAddress.test(read.value)
      || BigInt(read.value) === 0n) return [];
    const to = chain + ':' + read.value;
    const poolId = read.name.startsWith('Underlying venue for ') ? read.name.slice('Underlying venue for '.length) : null;
    if (poolId !== null && !addressBytes.test(poolId)) return [];
    return [{
      id: 'mechanism:' + read.name, type: 'depends-on', from: id, to, targetLabel: label, label, address: read.value,
      chainId: Number(chain), scope: poolId ? 'Pool ' + poolId + ' at block ' + read.blockNumber
        : 'Getter at block ' + read.blockNumber, provenanceIds: [read.provenanceId],
    }];
  });
}

export function buildFamilyMechanism({ id, match, family, state, codeIndex }) {
  if (!family) return null;
  const { compilation, content, file, sourceSha256 } = family;
  const [chain, address] = id.split(':');
  const chainId = Number(chain);
  const compilationId = match.compilationId;
  const indexed = codeIndex?.byDeployment?.[id] === compilationId ? codeIndex?.byCompilation?.[compilationId] : null;
  const membership = {
    id: 'mechanism-source', kind: 'verified-source', status: match.status, label: 'Deployment mechanism source',
    details: match.status === 'compiler-immutable-runtime-peer'
      ? 'The deployment and its Sourcify verification anchor ' + match.peerDeployment + ' match outside documented compiler immutable words.'
      : 'This chain and address has Sourcify verification record ' + match.verificationId + ' for compilation ' + compilationId + '.',
    url: match.url, compilationId, verificationId: match.verificationId, qualifiedName: match.qualifiedName,
    sourceSha256, file, chainId, address, peerDeployment:match.peerDeployment,
  };
  const provenance = [membership];
  const locations = new Map();
  for (const [key, location] of Object.entries(compilation.locations)) {
    const sha = compilation.files[location.file]?.sha256;
    const available = indexed?.sources?.some(ref => ref.file === location.file && ref.sha256 === sha);
    if (!digest.test(sha ?? '')) continue;
    const reference = 'mechanism-location-' + key;
    locations.set(key, reference);
    provenance.push({
      id: reference, kind: 'verified-source', status: 'source-derived', label: location.function ?? location.file.split('/').at(-1),
      details: location.file + ' lines ' + location.start + '–' + location.end,
      url: match.url, compilationId, chainId, address, file: location.file, sourceSha256: sha,
      ...(available ? { startLine: location.start, endLine: location.end } : { firstLine: location.start, lastLine: location.end }),
    });
  }
  if (!content.findings.every(([, , , keys]) => keys.every(key => locations.has(key)))) return null;
  const claims = content.findings.map(([key, title, statement, keys]) => ({
    id: 'mechanism-' + key, title, statement, status: 'source-derived',
    scope: 'Verified compilation and enabled callbacks for this deployment',
    provenanceIds: [...keys.map(key => locations.get(key)), membership.id, 'permissions'], caseIds: [],
  }));
  const routes = (content.routes ?? []).map(([from, to, description, proof]) => ({
    from, to, description, claimId: 'mechanism-' + proof,
  }));
  const reads = state.reads.filter(read => read.mechanismState);
  const relationships = boundDependencies(id, content, reads);
  const namedReads = reads.filter(read => content.dependencies[read.name] || /^(initialTick|poolInitialized|initialized|feePips|lambda)\(\)$/.test(read.name));
  return { id, variant: compilation.variant, compilationId, sourceSha256, family: content.family, summary: content.summary,
    architecture: claims.map(claim => claim.statement), liquidityModel: content.liquidityModel, fees: content.fees, economics: content.economics,
    roles: content.roles, gaps: content.gaps, routes, provenance, claims, relationships, stateReads: reads.length,
    findings: namedReads.map(read => read.name + ' at block ' + read.blockNumber + ' returned ' + read.value + '.'),
  };
}
