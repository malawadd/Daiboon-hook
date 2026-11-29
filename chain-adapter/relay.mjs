import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { journal } from './indexer.mjs';
import { rpcClient, relaySigned } from './standard.mjs';
import { loopbackOrigin } from '../worker/client.ts';

const [sender, file] = process.argv.slice(2);
if (!/^0x[\da-f]{40}$/i.test(sender || '') || !file || !process.env.DAIBOON_DEPLOYMENT_MANIFEST)
  throw Error('Supply the expected sender, signed-packet file, and deployment manifest.');
const manifest = JSON.parse(await readFile(process.env.DAIBOON_DEPLOYMENT_MANIFEST, 'utf8'));
if (manifest.chainId !== 31337) throw Error('Use a synthetic-chain manifest.');
const raw = (await readFile(file, 'utf8')).trim();
const rpc = rpcClient(process.env.DAIBOON_RPC_URL, 31337);
const store = journal(loopbackOrigin(process.env.DAIBOON_CONVEX_URL), process.env.DAIBOON_WORKER_KEY);
let result;
for (let i = 0; i < 30; i++) {
  result = await relaySigned(rpc, store, manifest, raw, sender);
  if (['confirmed', 'reverted', 'needs_review'].includes(result.state)) break;
  await delay(1000);
}
console.log(JSON.stringify(result));
if (result.state !== 'confirmed') process.exitCode = 1;
