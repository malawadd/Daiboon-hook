import { resolve } from 'node:path';
import { journal, monitor } from './indexer.mjs';
import { serviceOrigin } from '../worker/client.ts';
const { DAIBOON_RPC_URL, DAIBOON_DEPLOYMENT_MANIFEST, DAIBOON_CONVEX_URL, DAIBOON_WORKER_KEY } = process.env;
if (!DAIBOON_RPC_URL || !DAIBOON_DEPLOYMENT_MANIFEST || !DAIBOON_CONVEX_URL || !DAIBOON_WORKER_KEY)
  throw Error('Supply a reviewed deployment manifest, RPC URL and workspace connection.');
const stop = new AbortController();
process.once('SIGINT', () => stop.abort());
process.once('SIGTERM', () => stop.abort());
await monitor({
  rpcUrl: DAIBOON_RPC_URL,
  manifestPath: resolve(DAIBOON_DEPLOYMENT_MANIFEST),
  store: journal(
    serviceOrigin(DAIBOON_CONVEX_URL, process.env.DAIBOON_CONVEX_ALLOW_HTTPS === '1'),
    DAIBOON_WORKER_KEY,
  ),
  signal: stop.signal,
});
