import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fetchData } from '../indexer/sources.mjs';
import { writeArtifact } from './edition-capture.mjs';

const readJson = path => readFile(path, 'utf8').then(JSON.parse);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const base = 'https://sourcify.dev/server/v2/contract/';
const fields = 'compilation.fullyQualifiedName,compilation.compilerVersion,sources';

export async function retainFamilySources(root, request = fetchData) {
  const pack = await readJson(new URL('./family-mechanisms-references.json', import.meta.url));
  const byCompilation = {}, missing = {};
  const revisions = Object.entries(pack.compilations);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, revisions.length) }, async () => {
    while (cursor < revisions.length) {
      const [compilationId, entry] = revisions[cursor++];
      const [chain, address] = entry.representative.split(':');
      const url = base + chain + '/' + address + '?fields=' + fields;
      try {
        const read = filename => join(root, 'source-library', 'blobs', filename.slice(0, 2), filename + '.txt');
        const sources = Object.entries(entry.files).map(([file, value]) => ({ file, ...value }));
        const files = await Promise.all(sources.map(async item => {
          const previous = await readFile(read(item.sha256)).catch(() => null);
          return previous && digest(previous) === item.sha256 ? previous : null;
        }));
        const result = files.includes(null) ? await request(url, { timeout: 18000 }) : null;
        if (result && (String(result.chainId) !== chain || result.address?.toLowerCase() !== address
          || !['match', 'exact_match'].includes(result.runtimeMatch)
          || result.compilation?.fullyQualifiedName !== entry.qualifiedName
          || result.compilation?.compilerVersion !== entry.compiler)) throw Error('Sourcify returned a different verified compilation.');
        for (const [index, item] of sources.entries()) {
          const retained = files[index];
          const content = result?.sources?.[item.file]?.content;
          const bytes = retained ?? (typeof content === 'string' ? Buffer.from(content, 'utf8') : null);
          if (!bytes || bytes.length !== item.bytes || digest(bytes) !== item.sha256) throw Error('Source hash differs for ' + item.file);
          const lastLine = bytes.toString('utf8').split(/\r?\n/).length;
          if (Object.values(entry.locations).some(ref => ref.file === item.file && ref.end > lastLine)) throw Error('Source span exceeds ' + item.file);
          if (!retained) {
            const path = read(item.sha256);
            await mkdir(dirname(path), { recursive: true });
            await writeFile(path, bytes);
          }
        }
        byCompilation[compilationId] = { sources, expectedFiles: entry.expectedFiles };
      } catch (error) {
        missing[compilationId] = { representative: entry.representative, url, error: String(error.message).slice(0, 240) };
      }
    }
  }));
  const output = { byCompilation, missing };
  await writeArtifact(join(root, 'research-family-mechanism-index.json'), output);
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = await retainFamilySources(process.argv[2] ?? '.daiboon/dashboard/atlas');
  console.log(Object.keys(index.byCompilation).length + ' analyzed compilations have hash-checked source files.');
  if (Object.keys(index.missing).length) console.log(JSON.stringify(index.missing, null, 2));
}
