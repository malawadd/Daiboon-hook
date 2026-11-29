import { readFileSync } from 'node:fs';
import { verifyMessage } from '../commissioning-runtime/vendor/ethers-6.16.0.mjs';

try {
  const {message, signature} = JSON.parse(readFileSync(0, 'utf8'));
  process.stdout.write(verifyMessage(message, signature).toLowerCase());
} catch {
  process.exitCode = 1;
}
