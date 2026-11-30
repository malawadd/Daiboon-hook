# Market history evaluation

The evaluation uses the native local Convex backend and synthetic funds. The long workload contains 10,000 different receipts for one market. The second contains 10,000 receipts across seven markets, distributed as 5,100, 2,710, 1,390, 611, 161, 23 and 5. The independent fixture key covers exact timestamps, amounts above JavaScript’s safe integer limit, tied timestamps, relationships, duplicate prevention, and transaction and log coordinates. Its SHA-256 is `e4f29a0b6bcaafb6ee1652864e652eea78b0516d97958c0c5fc8f157d5c2e196`.

## Reproduce

After the [desktop setup](../README.md), run the smoke and scale checks. Each command creates a new local store and records its directory on startup. Projection and source receipt measurements can run in separate sessions.

```sh
node worker/history-benchmark.mjs --smoke
node worker/history-benchmark.mjs --projection-only
node worker/history-benchmark.mjs --raw-only --batch-receipts
```

The projection run checks the exhaustive event pages, independent counts by period and relationship, sampled balances, exact record access, simultaneous reads and writes, idempotent replay, and recovery across a native Convex restart. The raw run exercises the same worker receipt validation used by individual writes and independently enumerates the stored hashes and block coordinates. Each run writes `answer-key.json` and `results.json` under its `.daiboon/history-benchmark-*` directory. Keep the answer key out of the participant session.

Combine the finished stores into a study copy. The merge preserves the source receipts and replaces only history tables in the new copy. It checks the shared fixture digest, totals and representative receipt joins.

```sh
node web/test/merge-history-study.mjs PROJECTION_DIRECTORY RECEIPT_DIRECTORY
python operator-desk/tests/history_study_fixture.py .daiboon/history-study-challenge
npm run build
node web/test/serve-history-study.mjs COMBINED_DIRECTORY .daiboon/history-study-challenge/challenge-projection.json --no-examples
```

The launcher serves the issuer at `http://127.0.0.1:5383/`, supplier at `http://127.0.0.1:5384/`, and trader at `http://127.0.0.1:5385/`. Omitting `--no-examples` commissions two real examples on the local private chain and writes a private supplier invitation file. The separate challenge fixture uses the production Python projector with generated source receipts and quiet periods. Its private answer key separates contract-scoped payment amounts from repeated corroborating logs and same-symbol tokens. The generated receipt proofs identify their origin and verification status.

Include `--roles` to seed a trader view and an invitation-scoped supplier view of the generated workload. The issuer can open while those projections are written. Wait for `COMBINED_DIRECTORY/browser/origins.json` before the role browser test. Set `DAIBOON_HISTORY_ROLE_STUDY` to `COMBINED_DIRECTORY` and run `node --test web/test/history-study-roles.test.mjs`. The scoped supplier invitation remains inside the private study directory.

Run `node web/test/history-http-profile.mjs http://127.0.0.1:5383/ COMBINED_DIRECTORY/answer-key.json OUTPUT.json` against the running combined study. It measures varying ranges, relationships and exact log-zero proofs through the issuer HTTP entry point, and checks the results against the fixture key.

For browser regressions, point `DAIBOON_HISTORY_ISSUER_URL` and optionally `DAIBOON_HISTORY_SUPPLIER_URL` at a local desk with the signed Aster example. Run `node --test --test-concurrency=1 web/test/history-browser.test.mjs`. The test saves screenshots at 1280×800, 1440×900 and Chromium’s actual 200% browser zoom. `DAIBOON_HISTORY_SCREENSHOTS` changes the default `.daiboon/history-browser` destination. The optional supplier case creates and revokes a short-lived invitation for the observed former supplier and independently checks the selected proof’s amount, wallet and log.

## Incremental commission writer

Run `node worker/commission-history-benchmark.mjs` to exercise the production Python journal against a fresh native Convex store. Add `--smoke` for a smaller fixture. It uses the same 20,000 transaction identities as the receipt and projection benchmarks, grouped up to 20 per revision. The first revision uses the journal's create path with a synthetic receipt-bearing entry. Later revisions use its completed command path and production compression codec.

Two independent market writers commit eight lanes. The reader compares every persisted receipt and log with the fixture, checks order across saved pages, and verifies that the original response to a replayed old token remains exact. It also records compact write envelopes, paged reads, and the assembled history returned to an existing API caller. Output is a new `.daiboon/commission-history-benchmark-*` directory.

The full run committed 1,004 revisions with 20,000 receipts in 112.746 seconds. It observed two simultaneous write requests, and exhaustive verification and historical replay took another 2.406 seconds. Alder held 500 revisions. Its first append used a 4,824-byte request and its last used 4,832 bytes. Its packed current snapshot stayed at 304 bytes, and the largest write across all eight markets was 4,893 bytes. Alder history returned in eight pages of at most 64 revisions. Its largest packed page was 244,324 JSON bytes, and explicitly assembling the full saved response produced 6,450,092 JSON bytes. The native SQLite file grew from 831,488 to 14,606,336 bytes.

Old-token replay returned the original revision and retained its receipt sequence. The journal rejected the same token with a different digest. The SHA-256 of receipt hashes in fixture order, delimited by newlines, is `f1a79f7249e105dba4e2422be0164d6d555b664254fce62ac33cbfbd3176da48`. It independently matches the ordered hashes from the 20,000-row projection answer key. These sizes cover the generated one-log receipts and compact snapshots used in this local test.

## Observed comparisons

The discovery exercise uses a second, disposable copy of the joined store. Run the study launcher on this copy with `--no-examples --roles --incident`. Set `DAIBOON_HISTORY_STUDY_PORT=5583` to keep the original study running at the same time. The discovery scenario uses eight existing receipt slots in the long-lived market. It preserves all 10,000 transaction identities and their time and revision coordinates. The retained synthetic logs carry their own provenance. The remaining volume and the two timing benchmarks are unchanged in their original stores.

Give a fresh evaluator only the issuer landing URL. Ask what deserves attention, what changed, and what evidence they would show a colleague. Let them choose the market, period, relationship and proof. To reconcile the findings after the session, run `node web/test/history-scale-proof.mjs http://127.0.0.1:5583 DERIVATIVE_DIRECTORY/browser/scale-incident.json DERIVATIVE_DIRECTORY/browser/scale-incident-proof.json`.

The previous desktop, built from `2fec22b`, provided a direct, two-action path to canonical evidence for its prominently featured handover and first former-provider payment. Its trader role reached a verified order through Market orders in three actions. The supplier landing correctly required an invitation.

On the candidate, a browser evaluator entered through the issuer portfolio, opened the unfamiliar Aster handover in By time, and verified the exact authority log. By relationship took the evaluator from the outgoing operator to their separate subsequent service payment and its canonical claim log. The trader entered through Order history and reached the latest recorded payment and verified transfer. Independently queried finance statements matched the wallets, amounts and receipt details. The two builds used separate local commissioning datasets. The browser timings measure one automated observer's task paths, including interaction tool latency. Human task times remain unmeasured.

In the same real private-chain Aster interval, from its customer settlement through the former-provider claim, the issuer could read both events. The invited supplier could read its signed claim and its exact log, while the trader could read the wallet settlement and its pool-swap proof. The supplier’s claim matched the independently recorded payee and 27,777 raw quote units. The unauthenticated call was denied and a different market was unavailable with that invitation. The external wallet’s legacy Trader receipt page showed a saved fill, while the indexed view supplied the exact swap log. Returning from that receipt restored the selected History URL.

The keyboard browser suite passed at 1280×800, 1440×900, and true 200% Chromium zoom. Screenshots under `.daiboon/history-browser` show both desktop sizes, both modes at 200%, and both scoped role receipts. A previous supplier browser attempt hit missing static assets when the running desktop still referred to an older build manifest. Restarting the desktop against the new build resolved that test setup failure.

The 20,000-row source receipt test completed 836 starting batches with two concurrent clients and zero timed-out attempts. Writes took 717.8 seconds and independent enumeration took 28.6 seconds during overlapping local development activity. These are ingestion timings for the local benchmark machine. Generated receipt status is controlled fixture input and establishes coverage of storage and proof behavior. Private-chain transaction verification is exercised separately by the real browser examples.

An initial concurrent attempt with 50-record batches and eight clients hit the native Convex operation timeout. The completed workload used 24-record starting batches and two clients per store. It measures the native local installation's throughput under this workload and software environment.

The 20,000-row projection completed 836 batches with zero retries. Ingest took 1,729.7 seconds and the independent full event enumeration took 43.8 seconds. Shutdown, restart, replay and a second exhaustive 10,000-record enumeration took 88.8 seconds. The exact time-bin, range, relationship, concurrent verification update and local key-boundary checks passed.

Each repeated Convex query had 30 samples on fixed arguments. The all-market overview took 452.35 ms on its first measured call and 5.77 ms at warm p95. It returned 117,263 JSON bytes. The single long-market overview measured 232.06 ms first and 2.27 ms warm p95. Range and relationship record queries measured 33.41 ms and 8.75 ms first, and 2.44 ms and 1.82 ms warm p95. The oldest exact record measured 7.31 ms first and 1.92 ms warm p95. Repeated calls can benefit from query caching. These timings measure local Convex client calls over loopback.

The joined store reopened the 20,000 load receipts alongside the two separate nine-record challenge markets. From the issuer landing page, Chrome showed 10,000 Alder records and 20,018 total records. The evaluator opened a historical Alder bucket with 279 records by keyboard, opened an exact compensation log with index zero, and reloaded to the same selected record and raw log. The transaction hash, raw amount, and indexed recipient matched the independent fixture key. Its screenshot and recorded steps are in the combined directory under `browser/alder-10000-log-zero.png` and `browser/alder-10000-observation.json`.

The joined issuer HTTP profile checked actual response bytes and 30 distinct exact log-zero proofs. During overlapping role setup, the 15-sample overview had median 17.33 ms and p95 1,870.32 ms, with a 140,146-byte decoded JSON payload. Across 30 varying timeline ranges, median was 49.73 ms and p95 1,052.89 ms, with a 12,108-byte median payload. Across 30 varying relationship ranges, median was 33.78 ms and p95 67.08 ms, with a 9,040-byte median payload. Exact log-zero proofs measured median 15.19 ms and p95 17.74 ms, with 1,172-byte payloads. The result file is `browser/http-profile.json` inside the combined directory. The overview p95 is the largest of its 15 observed values.

The generated role study passed on the same 10,000-record Alder store. The selected UTC interval returned 54 issuer records, two records for the invited supplier, and six trader records. Across the full range, the supplier scope contained 197 records and the trader scope 1,250. Browser journeys used the normal invitation, confirmed the scope-specific transactions and raw amounts, and checked that an unauthorized receipt or unavailable log could not be opened. The role screenshots are in `browser/role-screenshots` inside the combined directory.

### Unprompted discovery in the 10,000-receipt market

A fresh Sol 6.2 reviewer started at Portfolio with a neutral takeover question and no transaction, date, answer key or source-code access. The reviewer estimated 15–25 seconds to the first useful cue and 45–60 seconds to an indexed receipt. By relationship exposed Agreement 38 and its former operator. The reviewer followed the funding, a fee change, the handover, the subsequent provider payment and the separate issuer refund. A copied link reopened the exact acceptance log in a fresh tab. Returning through the timeline restored the market and its place in Portfolio.

Independent decoding of eight retained study receipts found 87.131386 dUSD in service funding, 43.983165 dUSD paid to the former operator and 43.148221 dUSD refunded to the issuer. The paired Transfer and Claimed logs support one payment. The reviewer identified the correct parties and amounts, and explicitly qualified conclusions about present-day authority, inventory and uninterrupted execution. The sample uses generated local evidence with unavailable chain verification.

In the incident window, the issuer could open all eight incident receipts. The authenticated supplier saw eleven service events concerning its own wallet and the trader saw 68 order records. Exact lookups for the unrelated incident remained outside those roles’ scopes.

The walkthrough exposed friction. The initial volume chart appeared uniform, opening By relationship selected the alphabetically first wallet, and comparing from the final refund proposed a period only one instant long. The same participant’s subsequent walkthrough is a regression check for those changes. Remembered answers affect timing. These agent sessions provide no human preference score.

The revised market opens with balance trends and an unselected timeline. The relationship directory waits for a choice, and comparing from the last refund now offers two usable periods. The fee inspector decodes the two fee observations as 0.065% and 0.08%. A final visual check caught a sampling error: a frequently updated reserve caused the overview to omit intermediate obligations in the same time bucket. The query now preserves sparse measures separately. A regression covers sparse changes alongside 170 dense observations. The full-range Alder response contains all eight obligation checkpoints, including 16.278466, 31.304744, 43.983165 and the subsequent zero. The independent log replay reconciled that peak to the vested amount and payment.

At 1536×980, the final screenshot shows three rises in obligations, their clearance, the separate payment series and the unselected activity timeline. The exact intermediate amounts are available in the saved-balance detail. The screenshot is `browser/alder-balance-full-peak.png` inside the discovery study directory. The agent rechecked neutral entry, keyboard access to proof and selection on return. The recorded scale timings above describe the benchmark run before this final sampling correction.
