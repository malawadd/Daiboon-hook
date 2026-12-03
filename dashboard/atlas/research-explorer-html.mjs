import { createHash } from 'node:crypto';
import { analyzeRoot } from './contract-paths.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const editorString = /\bvar\s+editor_contractJsonData\s*=\s*'((?:[^'\\]|\\[\s\S])*)'/;
const exactMarker = /<strong>\s*Source Code Verified\s*<\/strong>/i;
const similarMarker = /\bSimilar Match:/i;
const fields = {
  name: /Contract Name\s*<\/h6>\s*<h4\b[^>]*>\s*([a-z_$][\w$]*)\s*<\/h4>/i,
  compiler: /Compiler Version\s*<\/h6>\s*<div\b[^>]*>\s*<span\b[^>]*>\s*(v[\w.+-]+)\s*<\/span>/i,
};

function decodeEditorString(raw) {
  const escapes = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '"': '"', "'": "'", '\\': '\\', '/': '/', '`': '`' };
  return raw.replace(/\\(?:u[0-9a-f]{4}|x[0-9a-f]{2}|[\s\S])/gi, token => {
    if (token.length > 2) return String.fromCharCode(parseInt(token.slice(2), 16));
    const character = escapes[token[1]];
    if (character === undefined) throw Error('Unsupported editor string escape.');
    return character;
  });
}

export function readExplorerHtml(html, runtime) {
  const publication = similarMarker.test(html) ? 'similar' : exactMarker.test(html) ? 'exact' : 'unknown';
  if (publication !== 'exact') return { status: 'html-' + publication + '-source-report' };
  const deployed = /<div>(0x)?([a-f0-9]{200,})<\/div>/gi;
  const validRuntime = [...html.matchAll(deployed)].some(([, prefix, hex]) => hex.length === runtime.codeSize * 2
    && sha256(Buffer.from(hex, 'hex')) === runtime.bytecodeSha256);
  if (!validRuntime) return { status: 'html-verified-runtime-unconfirmed' };

  const raw = editorString.exec(html)?.[1];
  const name = fields.name.exec(html)?.[1];
  const compiler = fields.compiler.exec(html)?.[1] ?? /\bv\d+\.\d+\.\d+\+commit\.[a-f\d]{8}\b/i.exec(html)?.[0];
  if (!raw || !name || !compiler) return { status: 'html-exact-source-shape-unsupported' };
  let input;
  try { input = JSON.parse(decodeEditorString(raw).replace(/\\`/g, '`')); }
  catch { return { status: 'html-exact-source-decode-failed' }; }
  if (input?.language !== 'Solidity') return { status: 'html-exact-source-shape-unsupported' };
  const files = Object.entries(input.sources ?? {}).flatMap(([file, source]) => typeof source?.content === 'string' ? [[file, source.content]] : []);
  const declared = Object.entries(input.settings?.compilationTarget ?? {}).find(([, contract]) => contract === name)?.[0];
  const eligible = files.filter(([file, content]) => (!declared || file === declared) && new RegExp('\\bcontract\\s+' + name.replaceAll('$', '\\$') + '\\b').test(content)
    && analyzeRoot(content, name));
  if (eligible.length !== 1) return { status: 'html-exact-source-root-unconfirmed', name, compiler };
  return { status: 'html-exact-source-matches-pinned-runtime', name, compiler, files, rootFile: eligible[0][0],
    sourceSha256: sha256(eligible[0][1]), verification: 'explorer directly reports source verified and page deployed bytes equal pinned runtime' };
}
