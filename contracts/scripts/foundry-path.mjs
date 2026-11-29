import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export function foundryBinary(tool) {
  if(!['forge','anvil'].includes(tool)) throw new Error('Unsupported Foundry tool');
  const arch={x64:'amd64',arm64:'arm64'}[process.arch];
  if(!arch) throw new Error(`Unsupported architecture: ${process.arch}`);
  const binary=tool+(process.platform==='win32'?'.exe':'');
  const candidates=[path.join(root,'node_modules','@foundry-rs',`${tool}-${process.platform}-${arch}`,'bin',binary),path.join(root,'node_modules','@foundry-rs','dist',binary)];
  const found=candidates.find(p=>fs.existsSync(p));
  if(!found) throw new Error(`Missing ${tool} binary. Run npm ci with optional dependencies enabled on a supported OS.`);
  return found;
}
