# Private staging

The staging entry points isolate one organization's synthetic execution service. Web replicas share Convex and one V14 execution origin. A public blockchain deployment is a separate operation.

## Execution and storage

Install the functions in `convex/` on a persistent private Convex deployment using its self-hosting CLI environment. Set independent, random `DAIBOON_DESK_KEY`, `DAIBOON_WORKER_KEY` and `DAIBOON_JOURNAL_KEY` credentials of at least 32 characters in the function environment. Bootstrap the organization by invoking `workspace:bootstrap` once with the desk key and workspace `desk`. Keep the deploy/admin credential out of application processes. Configure backups, recovery drills and monitoring for the chosen host. [Convex self-hosting](https://docs.convex.dev/self-hosting)

Run `npm run start:execution` on the host that owns `DAIBOON_V14_DATA_DIR` and the synthetic signer. Supply `DAIBOON_CONVEX_URL` and `DAIBOON_JOURNAL_KEY` to this service. Keep `DAIBOON_JOURNAL_NAMESPACE` stable across restarts (default `desk`). It binds to loopback port 8760 by default, or `DAIBOON_EXECUTION_PORT`. Put a private TLS endpoint in the same network namespace and set a separate random `DAIBOON_EXECUTION_KEY` of at least 32 characters. Permit only the web and worker service identities. One active execution process owns the volume.

Run `npm run start:worker` with `DAIBOON_CONVEX_URL`, `DAIBOON_CONVEX_ALLOW_HTTPS=1`, `DAIBOON_WORKER_KEY`, `DAIBOON_LEGACY_URL` (private HTTPS execution origin), `DAIBOON_EXECUTION_ALLOW_HTTPS=1` and `DAIBOON_EXECUTION_KEY`. Run multiple replicas with the same configuration. Each creates a distinct worker identity. Leases fence attempts per command and coordinate commands targeting the same market. The command queue shows the identity of the latest worker.

## Web replicas

The repository Dockerfile supplies three image targets. Build each with `docker build --target web -t daiboon-web .`, `docker build --target worker -t daiboon-worker .`, and `docker build --target execution -t daiboon-execution .`. Keep the execution container and its private TLS proxy in a shared network namespace. Provide a persistent volume at `/state` for the execution container, configure Convex separately and supply credentials at runtime. The image build context allowlist excludes workspace state and the optional historical archive.

Run `npm ci`, `npm run build`, then `npm run start:staging`. Supply secrets using the hosting platform's secret manager.

| Configuration | Value |
| --- | --- |
| `DAIBOON_ISSUER_ORIGIN`, `DAIBOON_SUPPLIER_ORIGIN`, `DAIBOON_TRADER_ORIGIN` | Three distinct exact HTTPS origins |
| `DAIBOON_CONVEX_URL`, `DAIBOON_DESK_KEY` | Shared private Convex origin and desk credential |
| `DAIBOON_EXECUTION_ORIGIN`, `DAIBOON_EXECUTION_KEY` | Private V14 HTTPS origin and service credential |
| `DAIBOON_OIDC_ISSUER`, `DAIBOON_OIDC_AUDIENCE`, `DAIBOON_JWKS_URL` | Trusted ID-token issuer, expected audience and HTTPS verification key set |
| `DAIBOON_OIDC_SUBJECTS` | JSON object with `issuer`, `supplier` and `trader` arrays of permitted OIDC subjects. Issuer subjects have owner access in this single-organization deployment. |
| `HOST`, `PORT` | Private listening address and port, defaulting to loopback port 3000 |

Configure an OIDC-aware ingress to preserve the portal Host, discard incoming `X-Daiboon-Identity` headers and set this header to the authenticated browser user's signed ID token on the private hop. The web service verifies the signature, issuer, audience, expiry and permitted subject on every request. Supplier invitations and wallet signatures still apply. Disable proxy buffering for `/api/workspace/live`. Verify private TLS, OIDC, subject mapping, access from each role, and backup recovery in the actual hosting environment before admitting users.

## Observe a deployment

Use `npm run preflight:chain -- CALL.json` with the reviewed deployment manifest and RPC URL to simulate a proposed call to a pinned contract. The JSON takes `from`, `to`, hex `data` and an optional hex `value`. It reports the EVM return data, estimated gas and canonical simulation block. It performs no signing or broadcast.

For a private synthetic rehearsal, `npm run relay:private -- EXPECTED_SENDER SIGNED_PACKET_FILE` consumes a hex-encoded, already-signed transaction using the same manifest and environment, a loopback chain 31337 RPC and local Convex. Its target must be a pinned contract. Repeating the command reconciles the same signed transaction. The public reader and the local relay have independent entry points.

Use `npm run index:chain` with `DAIBOON_RPC_URL`, `DAIBOON_DEPLOYMENT_MANIFEST` (a JSON file), `DAIBOON_CONVEX_URL` and `DAIBOON_WORKER_KEY`. For private hosted Convex, set `DAIBOON_CONVEX_ALLOW_HTTPS=1`. Supply reviewed values for `stream`, numeric `chainId`, `start`, `anchorBlock`, `anchorHash`, `confirmations` and `contracts` containing each EVM `address` and runtime `codeHash`. Give each distinct address set its own stream. Indexed events appear in **Command queue → Canonical chain activity**. The reader verifies network and code identity, waits for the configured confirmation depth and rewinds orphaned blocks.
