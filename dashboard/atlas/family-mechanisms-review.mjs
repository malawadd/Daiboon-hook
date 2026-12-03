import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { editionPackets } from './peer-review.mjs';

export function engineeringFinding(dossier) {
  const verified = dossier.provenance.find(item => item.id === 'mechanism-source');
  if (!verified) return null;
  const fileSpans = new Map(dossier.provenance.filter(item => item.id.startsWith('mechanism-location-')).map(item => [item.id, item]));
  const claims = dossier.claims.filter(item => item.id.startsWith('mechanism-'));
  if (verified.chainId + ':' + verified.address !== dossier.id || !verified.verificationId ||
    !/^[0-9a-f]{64}$/.test(verified.sourceSha256) || !claims.length || !fileSpans.size) {
    throw Error('Mechanism source membership is incomplete for ' + dossier.id);
  }
  const scoped = claims.filter(claim => claim.status === 'source-derived' && claim.provenanceIds.includes('permissions') &&
    claim.provenanceIds.includes(verified.id) && claim.provenanceIds.some(reference => fileSpans.has(reference)));
  if (scoped.length !== claims.length) throw Error('A mechanism claim lacks source or callback evidence for ' + dossier.id);
  const branch = claims[0];
  const anchor = fileSpans.get(branch.provenanceIds.find(reference => fileSpans.has(reference)));
  const pinned = dossier.state?.reads?.filter(item => item.mechanismState) ?? [];
  const runtime = dossier.state?.runtime;
  const sameBlock = pinned.every(read => read.blockHash === runtime?.blockHash && read.blockNumber === runtime?.blockNumber);
  if (!sameBlock || [...fileSpans.values()].some(ref => ref.chainId + ':' + ref.address !== dossier.id ||
    ref.compilationId !== verified.compilationId)) throw Error('A mechanism witness belongs to a different deployment or block.');
  const configuration = pinned.length
    ? ' Historical state at block ' + runtime.blockNumber + ' records ' + pinned.map(read => read.name + ' = ' + read.value).join(', ') + '.'
    : ' Deployment-specific getter configuration remains unresolved at the cutoff.';
  const poolCases = dossier.cases.filter(entry => entry.kind === 'pool').length;
  return 'Sourcify verification record ' + verified.verificationId + ' binds the exact deployment to compilation ' +
    verified.compilationId + ' and root source SHA-256 ' + verified.sourceSha256 + '. Enabled callbacks are ' +
    dossier.engineering.permissions.join(', ') + '. ' + branch.statement + ' ' + anchor.details + '.' +
    configuration + (poolCases ? ' ' + poolCases + ' retained pool initialization records establish exact attachments.' :
    ' This dossier has no retained exact pool initialization record.');
}

export async function writeFamilyEngineering(root, edition) {
  const summary = { edition, assessed: 0, existing: 0 };
  for await (const packet of editionPackets(root, edition)) {
    const finding = engineeringFinding(packet.dossier);
    if (!finding) continue;
    const folder = join(root, 'assessments', packet.fingerprint);
    const file = join(folder, 'engineering.json');
    await mkdir(folder, { recursive: true });
    try {
      await writeFile(file, JSON.stringify({ id: packet.id, fingerprint: packet.fingerprint, role: 'engineering',
        agent: 'family_mechanisms', model: 'gpt-6.2-sol', effort: 'high', finding }, null, 2), { flag: 'wx' });
      summary.assessed++;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = JSON.parse(await readFile(file, 'utf8'));
      if (existing.id !== packet.id || existing.fingerprint !== packet.fingerprint) throw error;
      summary.existing++;
    }
  }
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , edition, root = '.daiboon/dashboard/atlas'] = process.argv;
  console.log(JSON.stringify(await writeFamilyEngineering(root, edition)));
}
