import { readFile } from 'node:fs/promises';
import { rpcClient, simulate } from './standard.mjs';
const file = process.argv[2];
const { DAIBOON_RPC_URL, DAIBOON_DEPLOYMENT_MANIFEST } = process.env;
if (!file || !DAIBOON_RPC_URL || !DAIBOON_DEPLOYMENT_MANIFEST)
  throw Error('Supply a call JSON file, deployment manifest and RPC endpoint.');
const [manifest, request] = await Promise.all(
  [DAIBOON_DEPLOYMENT_MANIFEST, file].map(async (path) => JSON.parse(await readFile(path, 'utf8'))),
);
const result = await simulate(rpcClient(DAIBOON_RPC_URL, manifest.chainId), manifest, request);
console.log(JSON.stringify(result, null, 2));
