# Hook Observatory

Start the third workspace with `npm run dashboard`. Open [Dashboard](http://127.0.0.1:5193/dashboard) directly or choose **Dashboard** in Desk or Demo. A fresh installation needs the root npm dependencies. The first startup downloads the checksummed Convex binary when it is absent. The workspace runs without wallets or transaction signing.

## What the numbers mean

- A **pool-linked hook** is a unique chain and nonzero address attached to a pool by an observed PoolManager `Initialize` log. Each pool is identified by chain, manager and pool ID. Unknown names stay in the count. A registry entry is a separate kind of evidence.
- A complete pool census requires an uninterrupted scan from every manager's deployment through the displayed cutoff. A contract deployed for future use can enter the directory through a published registry before its first pool exists. An unpublished, unused hook has no identification event in the PoolManager.
- **Hooked swaps** counts observed PoolManager swap legs whose pool has a proven nonzero hook. A multi-pool order can produce several legs. **Unresolved** counts swaps with a missing pool declaration. A single trading day establishes observed use. Returning use requires swaps in both the selected period and the equally long preceding period.
- **New** uses the earliest observed pool declaration. Backfill can move that date earlier. A chart interval with missing data shows a gap. Counts in partially scanned intervals are lower bounds. The external registry shows the saved UniHooks row versions through the edition cutoff, their reported fields and timestamps, and the overlap with the Atlas cohort. Registry-only deployments open the saved source report. [UniHooks API](https://unihooks.com/api)
- Fee adapters distinguish credits, distributions and payments. A beneficiary can collect a single payment covering several pools. The receipt inspector gives the corresponding token units, role, scope and log positions. Historical USD estimates carry their price round. Unpriced assets retain their native amounts.
- A verified reserve snapshot gives the currencies, balances, in-range liquidity and the block at which the lens returned them. The inspector identifies missing archive state and records gaps for unsupported managers. [Uniswap reserve accounting](https://developers.uniswap.org/docs/protocols/v4/guides/reading-pool-reserves)

## Editions

`npm run build` creates the optimized reader. Dashboard uses it on subsequent starts. Use `npm run dashboard -- --dev` while editing the interface.

The dashboard reads the published edition from its dedicated local Convex instance. Opening a page, inspecting a receipt and restarting Dashboard leave the edition unchanged. Before the first publication the landing page offers a labeled draft. Select an edition to pin the URL, open a deployment from the discovery matrix, then select a relationship, amount or log to inspect its evidence.

After publication, the reader can reopen its saved dossiers, matrix and evidence while native Convex starts. Build and publish controls become available when Convex is ready. In a dossier, expand the relationship neighborhood to follow more deployments or choose **Compare periods** on a dated observation to inspect the records before and after it.

Use **Build snapshot** in Operations to start collection and materialization. Each edition has a frozen chain/address inventory, UTC cutoff, block coverage, and a checksum for its research inputs. A snapshot taken during the UTC day displays the capture time. Use **Publish edition** when engineering, economics and independent review cover every deployment. Publication changes the default pointer. Links to earlier editions continue to work.

With the reader running, the equivalent local commands are:

```sh
npm run atlas -- build
npm run atlas -- resume EDITION_ID
npm run atlas -- review EDITION_ID
npm run atlas -- build --from EDITION_ID
npm run atlas -- publish EDITION_ID
```

**Apply reviews** (the `review` command) creates a new draft from the exact dossiers assessed by the reviewers. It preserves every original claim and evidence digest. A revision made with `build --from` keeps the inventory and cutoff and can incorporate newly recovered source or receipts. Changed claims need fresh review. The external directory has its own reconciliation counts. Registering an address, observing deployed bytecode, identifying a pool and verifying a payment establish different facts.

## Research and review

In a dossier, read what the implementation permits, what this deployment configured, and what an observed transaction settled. Select a callback or transfer to follow its proof. Exact fee amounts carry the asset and accounting stage. A zero fee event can describe a configured rule without any payment.

`npm run atlas:review -- queue EDITION_ID` reports the review cohort. `npm run atlas:review -- packet EDITION_ID CHAIN:ADDRESS` returns the frozen dossier, evidence and review fingerprint. Each Sol 6.2 high-reasoning participant records its role, agent identity, model, effort, deployment ID, fingerprint and evidence-backed finding. The independent reviewer records a challenge, rationale and verdict for every claim, its proof IDs, and the remaining uncertainty. Import each participant's file with `npm run atlas:review -- assess EDITION_ID assessment.json`. A rejected or narrowed claim goes back for revision. A changed claim or proof requires a matching new review.

Every publication also needs an independent verdict on the dossier as a whole. Reviewers can return an accurate but incomplete dossier when available source or receipts support a materially stronger conclusion. Operations shows archive coverage gaps by chain and block range.

Run `npm run atlas:review -- readiness EDITION_ID` to check the sealed dossier batches, all three assessments and the individual claim citations against the current review files. This reports accepted findings with bounded gaps, sufficient evidence, pending work and returned dossiers. In Operations, **Browse recovered ranges** and **Browse original receipts** open the edition’s checksummed local records. A later successful retry appears in a new edition.

Working inputs and immutable evidence live under `.daiboon/dashboard/atlas`. The dedicated local Convex file store also retains the source files, original receipts and event pages used by newly built dossiers. Each file is verified by SHA-256 and read locally. The optional bulk-source importer uses the Python dependencies in `dashboard/atlas/requirements.txt`. It joins this edition's chain/address records to Sourcify's public Parquet export. An address with verified source and an address with an observed fee recipient are counted separately. [Sourcify bulk dataset](https://docs.sourcify.dev/docs/repository/download-dataset/)

New editions store dossier and evidence packets by content hash in local Convex file storage. The database indexes each deployment and evidence identifier. The reader verifies the selected packet against its saved checksum and can recover it from native storage if the working copy is missing or damaged. Editions with the same proof share the stored bytes. Earlier inline dossiers remain readable at their original URLs.

Small originals share Convex storage files. Each keeps its own SHA-256, byte offset and length so an individual receipt can be retrieved and verified. On BNB Chain, a manual build can recover missing PoolManager log ranges through block receipts. It checks the headers against the saved end hash, rebuilds the candidate blocks’ receipt tries and reconciles the logs against the saved event count. Operations records a gap if those checks fail.

Open **Captured code and configuration** in a dossier to inspect or download its edition-pinned runtime bytes. The runtime ledger keeps each deployment's independently observed block and digest, and records where the saved bytes came from. A later public RPC read is accepted only when the complete byte sequence matches the historical SHA-256. The download contains the raw bytes with the digest computed over the binary data.

Run `node dashboard/atlas/runtime-originals-collect.mjs EDITION --report` to manually collect missing runtime originals against a completed edition's pinned observations. Use `--chain=N` to focus retries and `--offline --artifact=PATH` to recover matching bytes already in a local text artifact. Collected bytes resume by digest. A subsequent manual build or review revision includes the then-available originals in its own checksummed ledger and the dedicated local Convex file store.

Run `node dashboard/atlas/recover-elysium-receipts.mjs EDITION [MAX_BLOCKS] [kinetiq|elyscan]` to recover missing Elysium transaction receipts from a sealed edition’s coverage report. Set `MAX_BLOCKS` to `0` to check the complete plan locally or use `Infinity` to resume through all pending blocks. The command resumes from matching receipt files, paces read-only RPC batches, and validates every retained event against its receipt and canonical block. Run `node dashboard/atlas/collect-elysium-claims.mjs EDITION` to prepare the available pool-linked claim totals for a separate manual build. The claim archive opens original receipt logs with the exact currency ID, pool key and raw amount. Coverage gaps remain scoped to the new edition’s cutoff.

An ordinary manual build reads the dedicated local Convex registry and checkpoints each page. `node dashboard/atlas/reported-queue-collect.mjs EDITION LOCAL_CONVEX_PORT` can prepare that input in advance for a build using the same cutoff and inventory. The edition manifest records its SHA-256 and the dedicated Convex file store keeps the queue. A review revision copies the frozen queue from its seed. The saved rows, the collector checkpoint, and the source's own total each have separate timestamps. The collector keeps the latest saved version per deployment. A later row version can leave its earlier version unavailable for recovery.

## Interfaces and checks

`GET /api/dashboard` accepts `snapshot` with overview, directory, hook, relationships, comparison, coverage and evidence views. Use `chain` and `address` for a deployment, and the returned evidence ID for a receipt or source record. The local Operations endpoint accepts build, resume and publish commands. UTC filters and history links carry the selected edition.

Use `DAIBOON_DASHBOARD_PORT`, `DAIBOON_DASHBOARD_CONVEX_PORT` and `DAIBOON_DASHBOARD_DATA_DIR` to select the local services and data directory. Run `npm run test:dashboard` for storage, review, evidence and native restart checks. With Dashboard running, `npm run test:dashboard-ui` exercises the atlas in a desktop browser. Stop the dedicated reader with `npm run dashboard -- --stop`.

Run `node dashboard/atlas/benchmark-browser.mjs EDITION_ID 24` against the running reader to measure 24 cold dossier opens and repeat selections from exact-address search results. Add `browse` after the sample count to measure the same deployments from ordinary 30-row matrix pages. The benchmark blocks public browser traffic and records when the deployment name and its explanation appear. Each run saves its measurements under the local atlas's `benchmarks/` directory.
