# Dashboard decision record

## 2026-12-02 · Scope of the census

Uniswap’s deployment feed listed 22 active mainnet PoolManagers. Its historical subgraph manifest also identifies Blast. Track it as a 23rd network. Two Ethereum RPCs corroborated an L1-committed Blast checkpoint of 42,593,400. Public Blast endpoints tested during development did not return its raw log history. The checkpoint defines a known gap. The latest block ever sequenced on Blast is unresolved. [Uniswap deployment feed](https://developers.uniswap.org/deployments.json) · [Subgraph manifest](https://github.com/Uniswap/v4-subgraph/blob/main/networks.json) · [Blast L2 output oracle](https://etherscan.io/address/0x826D1B0D4111Ad9146Eb8941D7Ca2B6a44215c76)

## 2026-12-02 · Why the index samples activity before the full backfill finishes

In an early snapshot, the collector saw 1,361 swaps but could attribute just one to a known pool declaration. Added targeted searches for missing initializations and corroboration against the original transaction and block. A successful lookup proves an individual pool association. Contiguous range coverage advances independently. Small, deterministic samples across the prior and current period allow the reader to discover repeat use during backfill.

An independent reviewer recorded 16,835 swaps at 14:35 UTC. Of these, 12,705 still had unresolved pool links. The reviewer independently reproduced 2,833 PoolManager swaps within Elysium’s two disclosed activity windows. Counts, rankings and attribution change as more intervals are scanned. Current coverage is available in the application.

## 2026-12-02 · What agents could verify in the browser

A Sol 6.2 reviewer started at each entry point and traced a Robinhood Chain swap back to a pool declaration. The same reviewer identified a payment of 0.001996007984035712 WETH to the Clanker factory, confirmed its transfer and claim logs on two Base RPCs, and independently reproduced its historical USD estimate. [Robinhood swap](https://robinhoodchain.blockscout.com/tx/0xd0a1ad7eb78337a77cabe955a90875753d3a9f368b1e196ea1a910503c4538cc) · [Base payment](https://basescan.org/tx/0x0021987f472530c248404508dae667eeea8d3003f8b96ceaad6019695ef87f3c)

Eight scripted Chrome runs alternated starting views. The adoption task took a median of 1.21 seconds and three clicks from the timeline and 1.48 seconds and four clicks from the atlas. The payment was one click away in both, with median times of 1.13 and 1.18 seconds. Keep the timeline as the default and the atlas for comparisons across chains. These measurements cover browser navigation and rendering. Human search time and preference were not measured.

Chain rankings now open a directory filtered to the population counted. Category and receipt return paths restore the initiating row. Initialization receipts label the dynamic-fee sentinel as a flag. Fee coverage identifies the event stream, UTC day and sampled share. The reviewer exercised the corrected paths with a keyboard and at 200% browser zoom.

## 2026-12-02 · Capital and earnings evidence

On Base, an initialized pool held 989,999,999.999999999999999962 NEAR and zero WETH while reporting zero active core liquidity at block 65,138,992. Its hook did not report additional reserves. The receipt screen shows the two balances, active liquidity and finalized snapshot separately. [Pool initialization](https://basescan.org/tx/0xf3350cbcce0c5d3e0ccade0a5b2b3622493af887c78e3b593ace7ce7695bfd64) · [Uniswap reserve accounting](https://developers.uniswap.org/docs/protocols/v4/guides/reading-pool-reserves)

A Base Flaunch receipt at block 44,999,181 records 0.001361079543245847 flETH distributed to the BidWall, 0.005444318172983386 flETH to the creator and zero to the protocol in that distribution. A separate test of the November 1 historical collector sampled two Clanker claims from 358 matches in a 5,000-block window. The fee coverage view exposes that denominator. [Flaunch transaction](https://basescan.org/tx/0x76c432a89a5fb41849bf7170e268bf176b427356da06ea0b3a0c2ff4e8628f66)

## 2026-12-02 · Community directory pagination

The first UniHooks import stopped advancing at page 500, with 25,174 distinct listings saved. Base and Robinhood Chain both exceeded that paging limit. The collector now uses the API's chain and address-search filters, verifies that saved addresses match each prefix and resumes each group independently. The public request queue is shared across discovery and profile lookups. Coverage shows the source's dated total alongside the number saved locally. [UniHooks API](https://unihooks.com/api)

## 2026-12-02 · Rebuilding from collected mainnet evidence

An isolated copy of the local index contained 755 ranges across 23 networks. Rebuilding its derived tables matched an independent count over the original records for all 14,621 pool identities and 27,655 swaps. The swap total comprised 3,286 with an identified hook, 5,136 with a verified hookless pool, and 19,233 still awaiting a pool declaration. The copied dataset also returned 1,757 fee records. A cold overview took 1.45 seconds and a repeated read took 2 milliseconds on this machine. These are measurements of that snapshot.

A synthetic test on a separate SSD contained 100,000 pools, of which 75,000 used one of 180 distinct hooks. The original activity had 5,000 swaps, including 3,333 on hooked pools. The rebuilt database reproduced both counts and the coordinates of the inspected initialization. Opening its metadata took 87 ms. Replaying from an interrupted checkpoint took 9 minutes and 2 seconds, excluding the eight initial replay calls. Peak application RSS was 166 MiB and the native database occupied 582 MiB. The first full-history overview took 5.88 seconds, a cached overview took 1 ms, and a receipt lookup took 12 ms.

Profiling the same fixture showed that the hook profile spent most of its time searching for comparable swap pairs. The page now loads pool and fee evidence first and runs the comparison when requested. In a subsequent cold-process test, the 30-day hook profile opened in 0.21 seconds. The explicit comparison took 6.33 seconds, and the 30-day overview took 3.40 seconds after batching date reads. The equivalent overview had taken 10.01 seconds in the preceding run. The operating system's cache was uncontrolled in both runs.

On the running local instance, seven simultaneous reads completed while the number of saved canonical block ranges increased from 1,660 to 1,661. Three uncached custom-period overviews took 8.39–9.12 seconds including their time in the queue. The Ethereum directory took 265 ms, a Base hook took 148 ms, and the exact fee record took 10 ms. Both live browser journeys passed during collection, including keyboard navigation, snapshot recovery and raw receipt verification.

## 2026-12-02 · Frozen deployment atlas at 17:09:05 UTC

The frozen catalog contains 5,958 chain-and-address pairs. Of those, 756 had a captured pool declaration, 950 had a source-backed mechanism study and 287 had a positive amount tied to a local receipt log. The three reviewers accepted seven dossiers as sufficient across the research questions. They accepted findings with explicit limits for the other 5,951. The citation pass resolved 335,010 references across 179,393 claims.

The 1,970 scanned ranges contain 96,810 distinct transactions. Pool declarations linked 30,898 of those transactions to the catalog. The deployment records contributed another 99 receipt targets. All 30,997 targeted receipts were recovered. The archive also retained 1,940 original receipts outside that group. Of the remaining range transactions outside the linked cohort, 26,849 touched only hookless pools and 39,063 included a pool with unresolved hook attribution. Blast lacked a verified finalized boundary at the cutoff. These limits apply to interpretations of volume and fee coverage.

At the same Pangea address on BNB and Elysium, 9,226 runtime bytes match outside 16 compiler-identified immutable slots. The BNB registration and three swap receipts reconcile 839,073,039,938,320 raw native BNB units credited to the hook. Payment to the configured splitter remains unproven. On Elysium the receipts identify two HYPE claim credits. The compiler comparison supports shared logic. Each deployment's terms and settlement still require its own records.

Edition `2026-12-02-e0892d64` was published at 23:59:49 UTC. An independent Sol 6.2 reviewer completed 18 keyboard journeys with public network access blocked. Seven of the journeys were repeated with JavaScript disabled. A separate Chrome check set the browser's native zoom to 200%, followed the Ink fee branch and verified focus, visibility and the raw amount in transfer log 111. [Read the edition](http://127.0.0.1:5193/dashboard?snapshot=2026-12-02-e0892d64) · [Compare the Pangea deployments](http://127.0.0.1:5193/dashboard?view=compare&snapshot=2026-12-02-e0892d64&left=56%3A0x8e1bf182a2a1fedf9850379127d4535f18ea68cc&right=99901%3A0x8e1bf182a2a1fedf9850379127d4535f18ea68cc)

On the published local reader, 48 deployments sampled across four evidence groups were opened from ordinary 30-row matrix pages. Chromium measured when both the deployment name and its explanation were visible. With native Convex ready, p95 was 316 ms for a fresh browser context and 99 ms from a matrix selection. During database startup, the same benchmark returned 340 ms and 125 ms. Both editions and their original Ink receipt remained readable across that transition.
