# V14 private runtime

The desktop uses the V14 issuer, supplier and trader services and their native private-chain integrations. `source.bundle` is a ZIP-format source-and-evidence bundle selected from the V14 release inventory. It includes the actual Python and JavaScript services, contract artifacts and pinned sources, supplier and customer wallet kits, public observations, Base captures and downloadable resources. `source-manifest.json` records the bundle and individual file digests. The desktop works with the tracked bundle even when the optional historical archive is absent.

## Start the runtime

The desktop launcher starts the runtime. To run the underlying listeners directly against an already configured Convex deployment, set `DAIBOON_CONVEX_URL` and `DAIBOON_JOURNAL_KEY`, then use `node runtime-v14/bridge.mjs` from the project root. The process prints the issuer, supplier and trader loopback origins and the private commissioning RPC origin as JSON. Open the issuer origin for the bundled workspace. The default data directory is `~/.daiboon/v14`.

- `DAIBOON_V14_DATA_DIR` sets the data directory. Point it to an existing V14 or V13 platform directory to import its original journal and reopen that portfolio. Use the same Convex deployment and journal namespace on subsequent starts.
- `DAIBOON_JOURNAL_NAMESPACE` sets the journal identity on the configured Convex deployment. It defaults to `desk`.
- `DAIBOON_V14_CACHE_DIR` sets the verified source cache, which defaults to `sources` under the data directory.
- `DAIBOON_V14_PORT` sets the issuer listener port. Omit it to select a free port. Supplier and trader ports persist with the workspace for issued links.
- `DAIBOON_V14_PYTHON` sets a Python 3.10 or later executable. Node.js 22 or later is required.
- `DAIBOON_V14_ANVIL` sets an Anvil executable. The launcher can use the repository's installed native Foundry package, Anvil on `PATH` or the release's pinned Anvil installer.

The bridge exports `getV14Runtime()` for a process-wide instance and `startV14Runtime()` for a separate workspace. `runtime.request(role, path, options)` returns the native response. The `issuer`, `supplier` and `trader` roles have distinct origins. The issuer launches `safe` or `base` through `POST /api/integration-launch` with `{"workspace":"safe"}` or `{"workspace":"base"}`. Once `/api/integrations` reports that a companion is ready, the same bridge accepts that role. The Base jobs endpoint requires the workbench's `X-OMO-CSRF` token from its status response.

The commissioning node and the funded two-of-three Safe are local and synthetic. Preparing a fresh Flaunch or Doppler fork requires a historical Base RPC that serves the pinned block. The 57 stored fork jobs and 74 retained transactions remain inspectable offline. A separate Windows reproduction completed both profiles through recovered inventory, service claims and refunds in 57 jobs with 72 retained receipts. [Windows Base run](evidence/base-private-smoke.json)

Maple and Curve were read at the same Ethereum block. Arc was read independently through both configured providers. These observations are separate from the dated evidence in the bundle. Hosted routing requires `HOOK_RPC_URL`, a verified public Ethereum `HOOK_CHAIN_PROFILE`, and `UNISWAP_API_KEY` on the server. This run had no hosted routing profile or key. [Public read observations](evidence/read-connectors.json)

## Verify and rebuild

The managed service applies the tracked replacements listed in `overlay.json` when materializing the verified release. Each combination of bundle and replacement digests has its own cache directory. The execution volume stores a journal identity alongside the wallets and chain checkpoint. Backup and restore the paired Convex deployment and volume together.

Run `node runtime-v14/check.mjs` to exercise the tracked runtime in a disposable workspace. It checks role isolation, downloadable evidence, companion listeners, Safe order settlement, statement restoration, threshold-approved sponsor recovery and issuer persistence. It runs with an available Anvil and does not use a public RPC.

To inspect the exact bundled source tree, run `python runtime-v14/launch.py --cache-dir PATH --extract-only`. From the printed directory, run `python -m unittest discover -s operator-desk/tests`, `python commissioning-runtime/tests/provider.py` or `python operator-desk/tests/check_customer_wallet.py --out PATH`. The last two need Anvil and use spending authorities held by separate local signers.

To rebuild the tracked bundle from a verified V14 historical checkout, run `python runtime-v14/build_bundle.py PATH`. The builder checks all selected source against the V14 release manifest and normalizes ZIP metadata. The original license, third-party notices and licenses are included in the bundle.
