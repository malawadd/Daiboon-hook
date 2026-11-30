# Architecture

SvelteKit serves the issuer, supplier and customer workspaces. Convex owns V14 business journals, drafts, memberships, command leases and projections. Workers claim eligible commands by market and send them to the V14 execution service. Contract state controls issuer inventory, operator authority, fee rights and recovery.

```mermaid
flowchart LR
  Issuer[Issuer] --> Web[SvelteKit]
  Supplier[Invited supplier] --> Web
  Customer[Customer wallet] --> Web
  Web --> DB[(Convex)]
  DB --> Worker[Worker pool]
  Worker --> Service[V14 execution service]
  Web -->|Wallet and lab protocols| Service
  Service -->|Reserve token and commit revision| DB
  Service --> Checkpoint[(Private-chain checkpoint and signing volume)]
  Service --> EVM[Private EVM]
  EVM --> Index[Standard RPC indexer]
  Index --> DB
  DB -->|Workspace updates| Web
```

## Release scope

V12 established the issuer commissioning lifecycle, continuity, service payments and matched policy evaluation. V13 added independently signed supplier operations and a registered two-issuer buyer trial. Those decisions carry through the rebuild. The provider can act through its own signer, standby activation preserves the pool and its budget ledger, and finance separates provider earnings from issuer inventory. The V14 existing-pool integrations preserve the deployed Flaunch or Doppler hook and report the authority an issuer actually holds over its position.

The tracked baseline contains the commissioning contracts, Python desk and separate wallet protocols. The V14 archive adds standalone Flaunch and Doppler operations, Safe conversion, deployment-specific rights, public observations and downloadable evidence. The application runs a tracked, checksummed selection of 322 V14 files. Its original Base capture records 57 jobs and 74 retained transactions. The fresh private fork run is recorded separately. [Runtime and inventory](../runtime-v14/README.md) · [Fresh fork evidence](../runtime-v14/evidence/base-private-smoke.json)

| Workspace | Capabilities |
| --- | --- |
| Issuer | Guided and self-serve requests, durable drafts, named owners, qualification and selection, signature, funding, acceptance, launch, outage, handover, renewal, claims and recovery |
| Operations and evidence | Coverage, incidents, provider registry, templates, policy comparisons, finance, receipt-backed activity, matched buyer trials and exports |
| Supplier and trader | Scoped invitation, signed provider offer and operations, customer quotes and orders, offline signing kits, signed transaction relay and receipt verification on separate origins |
| Existing Base pools | Adopt an issuer-owned position in an exact Flaunch or Doppler pool, fund service, sign and rehearse plans, operate positions, hand over authority, recover both assets and settle escrow |
| Safe conversion | Customer orders, market quotes, transaction building, settlement comparison, mandates, statements, economics and observations under two-of-three synthetic sponsor authority |
| External observations | Maple redemption, Curve direct and adjacent routes, Arc dual-provider v4 quote, Uniswap hosted Standard/Guidestar, rights checks and original evidence downloads |

## Persistence and consistency

The issuer's market investigation reads the command response recorded at the selected revision. It can compare two decisions made in the same block. Canonical receipt checks use the recorded transaction, block hash and log index. The independent worker cursor reports how far indexing has progressed. A token transfer matched to an escrow claim is one economic payment with two evidence references. For a customer swap the transfer endpoints are actual accounts or contracts, while the decoded swap event identifies the pool.

The portfolio links provider roles by deployment and wallet address. The Svelte graph keeps fixed positions for core market entities and uses a layout worker for expanded neighbors. Selecting a relationship, a revision or a receipt can be replayed from the URL. Role switches carry the permitted market identifier and keep the detailed return path on its original browser origin.

An issuer command carries a revision and stable token. Convex commits the command and draft transition atomically. The worker records each attempt under an expiring lease. A lost response reuses the original execution identity. The browser can observe the queue, inspect failures and reconcile an uncertain request. Convex reactivity reaches the desk through a same-origin event stream. The browser receives workspace summaries and keeps service keys on the server.

The execution service stores each commission, original command token, prepared action and response in Convex. The journal reserves a market revision before dispatch and commits its result atomically. New writes store one history entry per revision and compact current state and command responses. The first new write to an imported or older Convex market preserves its existing history prefix and command bytes. Commissioning jobs in the durable queue point to their original journal result. A command detail read reassembles the bounded history pages up to that saved revision. A retry can reconcile the private-chain receipt using the original request. Other V14 products keep their records in Convex as individually keyed rows. The local execution volume holds the synthetic wallets and Anvil checkpoints needed to resume the same chain. The worker resumes from its indexed revision and checks the saved receipts for each batch against the chain. Wallet and lab endpoints keep their own signature and job identities. Safe statement downloads and restores preserve original JSON bytes because their hashes include integers beyond JavaScript's safe numeric range.

Each worker renews its command lease and presents its attempt number when it reports progress or settles. Receipt reconciliation takes a separate lease on the same market. The private-chain acceptance test holds a provision immediately after the first signed broadcast while another worker reviews and selects a provider on a second market. It then funds both pools, compares their receipts with Anvil, and reopens both markets after restart. Run it with `npm run test:concurrency`.

Product workflows that rely on the original SQL joins rebuild temporary in-memory views from Convex records. Conflicting changes recheck the observed results before a write can commit. Large collections touched by those joins can still increase read cost. Benchmark the busiest product queries against projected market and receipt counts before setting a public deployment's capacity targets.

The independent chain indexer reads block headers and address-filtered logs using standard RPC. Each stream pins its chain, deployment anchor and contract runtimes. A mutation commits a block and its logs together. A changed block hash rewinds the orphaned branch before replay. This includes transactions submitted outside the desk. The synthetic signed-packet adapter persists sender, nonce and signed bytes before relay, reconciles repeat deliveries and records nonce conflicts. Public-network profiles support reads. The existing V14 execution path still uses Anvil snapshots for rehearsals.

## Why local Convex

### How market history is built

Workers read bounded pages of immutable commission revisions. Each projection links one observed transaction or desk decision to its market and relevant objects. Each decoded movement identifies its token by network and contract. An escrow claim and its matching transfer share a movement identity, and the debit and credit of a customer swap share a settlement identity. The record retains the separate log indices behind those statements. A count of receipts and a count of desk events can therefore differ.

The history index maintains UTC-day counts per market and relationship, plus bounded slices of timestamps for a period that cuts across a day. Overview queries use up to 36 time bins. They read saved aggregates and boundary slices. Selecting a period queries indexed links in pages, and selecting proof reads the original receipt. Balance checkpoints attach to a block hash. A verification change adjusts the affected counts, removes unsupported economic facts and suppresses the affected balance points until the block can be verified again.

The issuer, trade, wallet and invited supplier have separate projections. Role filtering occurs before storage and the gateway authenticates the scope again at read time. Independent leases and versioned projection cursors support backfills while commands continue. Operational cases, evaluation reports, quote refusals and wallet instructions use per-collection change cursors. The historical Base, Safe and route adapters preserve the archive's provenance and supported evidence. See [market history reads](http-api.md#market-history) and [evaluation results](market-history-evaluation.md).

The common time axis and interval drilldown follow the EventFlow work on moving between patterns across histories and events within an individual history. Recording several object relationships on the same event follows the OCEL 2.0 model. Daiboon checks those design choices against its own receipts and role boundaries. [EventFlow study](https://www.cs.umd.edu/~ben/Monroe2013Temporal.pdf) · [OCEL 2.0 specification](https://arxiv.org/abs/2403.01975)

### Database choice

Daiboon needs revision checks, transactional jobs and subscriptions across open desktops. Convex supplies serializable optimistic mutations and reactive queries. The native local backend works without a separate SQL service. Its document and transaction limits matter for this workload, so receipts, chain events and larger command results have separate storage. [Transactions](https://docs.convex.dev/database/advanced/occ) · [Self-hosting](https://docs.convex.dev/self-hosting) · [Limits](https://docs.convex.dev/production/state/limits)

PostgreSQL also supports serializable transactions, and provides SQL joins, relational constraints and logical replication. Applications must handle serialization retries. A PostgreSQL implementation would need an application API and a subscription delivery mechanism for this desk. Both the workspace and its V14 execution journal use Convex. [PostgreSQL isolation](https://www.postgresql.org/docs/current/transaction-iso.html) · [Logical replication](https://www.postgresql.org/docs/current/logical-replication.html)

## Moving toward public networks

1. **Private rehearsal.** Verify issuance, receipt replay, stale revisions, out-of-band events, lost responses, restore, standby activation and issuer recovery with synthetic funds. Keep observation, settlement and realized economics distinct.
2. **Private cloud staging.** Scale stateless SvelteKit replicas behind an OIDC-aware ingress. Run Convex and the execution service independently. One service owns the signing volume. Different markets can hold worker leases simultaneously. Conflicting commands on one market wait or receive a stale-revision response. Composite private-chain writes and snapshot-based rehearsals still take exclusive access to the shared Anvil checkpoint. Measure reads, write backlog, execution latency and index lag separately. [Staging setup](staging.md)
3. **Base Sepolia, chain 84532.** Supply a verified deployment manifest to the standard reader. Public execution still requires an independently reviewed signer and nonce policy, transaction simulation, replacement rules, confirmation depth and verified contract addresses. Exercise the complete handover and recovery with test assets once public deployment is authorized.
4. **Base mainnet, chain 8453.** Use separate contracts, keys, data and incident authority. Verify permissions and token assumptions, review the contracts, rehearse backup and restore, measure load, and authorize a capped initial market. A successful historical fork run establishes behavior at that block. Public deployment and funded operations are separate release decisions.

See [contract security and integration](../contracts/docs/SECURITY_AND_INTEGRATION.md) for custody, token and authority assumptions.
