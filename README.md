# Daiboon

Daiboon is a desktop web app for commissioning and operating issuer-funded Uniswap v4 markets. The issuer funds inventory and provider compensation separately. Operators accept scoped authority, the hook limits net quote outflow, and the issuer can transfer the same pool to a standby operator and recover capital.

## Base Sepolia deployment

Base Sepolia testnet · Chain ID `84532`

- **Hook for the dBA/dUSD market** · [`0xaD5b0FeAD9B92d9Dd5752cd56061128f70782aC0`](https://base-sepolia.blockscout.com/address/0xaD5b0FeAD9B92d9Dd5752cd56061128f70782aC0)
- **Factory for new issuer markets** · [`0x0A773f0901BcA74d1CB59871658f1e701D063BDF`](https://base-sepolia.blockscout.com/address/0x0A773f0901BcA74d1CB59871658f1e701D063BDF)

The [contracts README](contracts/README.md#base-sepolia-deployment) lists the vault, service escrow, test tokens, Uniswap v4 PoolManager and pool ID. The [deployment manifest](demo-network/base-sepolia.json) contains the runtime bytecode hashes and transaction receipts.

## Run the desktop app

Use Node.js 24 LTS (minimum 22.17) and Python 3.12. The first installation downloads the locked npm dependencies and a checksummed native Convex binary. Linux and macOS need `unzip` for that binary.

```sh
npm ci
npm ci --ignore-scripts --prefix contracts
npm run dev
```

Open the issuer URL printed in the terminal. The issuer, supplier and trader each have a separate loopback origin, on ports 5173, 5174 and 5175 by default. On phones, the web app prompts the visitor to open it in a desktop browser. For the optimized build, run `npm run build` followed by `npm start`. Stop the launcher with Ctrl+C.

The issuer desk opens on **Market portfolio**. Choose **Testnet & forks** to use [Base Sepolia or a local fork of Base or Unichain](docs/network-workspaces.md).

## Explore mainnet hooks

Run `npm run dashboard` and open [Dashboard](http://127.0.0.1:5193/dashboard). The Hook Evidence Atlas serves dated editions from its own local Convex database. Use the discovery matrix to compare deployments and follow a fee or callback to its evidence. Operations lets you build, review and publish an edition manually. [Dashboard guide](docs/hook-dashboard.md)

The launcher starts local Convex, two transaction workers, the block indexer and the V14 execution service with synthetic funds. Commission a market through the guided or self-serve form, or select **Create two example markets** in the portfolio. Open **Integration workspaces** for the Safe lab and existing-pool Base fork. A fresh fork needs historical Base RPC access. **Market observations** includes recorded Maple and Curve evidence that works offline.

Open a market name in **Market coverage** to inspect authority, funds, and settlements at a saved revision. Select a provider column to see its roles across markets. When a handover is recorded, **Inspect handover** opens the two revisions around it. The timeline, relationship inspector and receipt logs let you follow the former operator through its eventual payment.

**By decision** groups the same portfolio records by the person who can act. In Activity, select a timeline row to read the event beside it and open its supporting logs. In the funds graph, move a node by dragging it or using the move control. The operator directory links earned compensation, payouts and outstanding claims to the agreements behind each amount.

Choose **Explore market history** in Portfolio to compare markets on the same time axis. Select a period or switch to **By relationship** to follow an operator, agreement, position or order. Open a record to inspect its amounts and receipt logs in place. The supplier's **Service history** and the trader's **Order history** use the same views with their own scope. See the [reproducible local workload and browser evaluation](docs/market-history-evaluation.md) to load the two 10,000-receipt workloads in a separate study desk.

For a moderated comparison of the two portfolio views, set `DAIBOON_ISSUER_URL` to the populated issuer origin and run `node web/test/evaluate-decisions.mjs --homes --group=A`. Alternate groups A and B across participants. Use `--check` to validate the fixtures without opening a session. To compare participant journeys across builds, use `--role=issuer`, `supplier` or `trader` with `DAIBOON_STUDY_BASELINE_URL` set to the corresponding role origin of the baseline. Use the same seeded scenario on both builds. Set `DAIBOON_SUPPLIER_URL` and `DAIBOON_TRADER_URL` for their respective current origins. The facilitator records first action, factual answer, evidence, assistance, wrong turns, time and preference. Keep invitation fragments and signing material out of the notes.

For a timed comparison with a desktop evaluator, set `DAIBOON_ISSUER_URL` to the running populated issuer origin and run `node web/test/evaluate-investigation.mjs --group=A`. Alternate groups A and B across evaluators. The exercise uses two local funded markets and derives the answer key from their journal and finance statements. It records answer correctness, evidence correctness, uncertainty and elapsed time separately. Use `--check` to verify the available examples.

### Configuration

| Variable | Purpose |
| --- | --- |
| `DAIBOON_ISSUER_PORT`, `DAIBOON_SUPPLIER_PORT`, `DAIBOON_TRADER_PORT` | Three distinct desktop ports. Keep them stable for shared links. |
| `DAIBOON_CONVEX_DATA_DIR` | V14 journals, drafts, queue, chain index and local access credentials. Defaults to `.daiboon/convex` under the checkout. |
| `DAIBOON_V14_DATA_DIR` | Synthetic wallets, private-chain checkpoints and companion files. Existing V14 SQLite files supply the initial journal import. Defaults to `~/.daiboon/v14`. |
| `DAIBOON_V14_PYTHON`, `DAIBOON_V14_ANVIL`, `DAIBOON_CONVEX_BINARY` | Optional absolute executable paths. |
| `DAIBOON_WORKER_COUNT` | Number of independent desktop worker processes. Defaults to two. The command queue shows which worker handled each attempt. |
| `UNISWAP_API_KEY` | Server-side credential for hosted routing observations with a supported Ethereum profile. |

### Migrate or restore

Stop the existing service. To migrate an earlier SQLite and Anvil workspace into a new directory, run `npm run migrate -- OLD_DATA_DIR NEW_WORKSPACE_DIR`. Resolve any outstanding legacy command using its original token first. The migration copies the source to a new workspace, imports the business journals into Convex, resumes the same wallets and checks indexed receipts against the restored private chain. The output `migration.json` records the market identities and verified counts.

For the new two-store workspace, stop the desktop and run `npm run backup -- create BACKUP_DIR`. Restore with `npm run backup -- restore BACKUP_DIR NEW_WORKSPACE_DIR`. Set `DAIBOON_CONVEX_DATA_DIR` to `NEW_WORKSPACE_DIR/convex` and `DAIBOON_V14_DATA_DIR` to `NEW_WORKSPACE_DIR/v14` before launching a migrated or restored copy. Backups include private test keys and invitations and require private storage.

## Verification

The [treasury upgrade report](docs/treasury-upgrade-trials.md) compares the optional banded vault and issuer registration path with stock V14 on Ethereum forks of Fluence and VitaDAO. It includes the independent router choice, passive reserve comparison, compensation terms and buyer evidence requirements. In **Commission → Capital**, compare spending limits against a sequence of holder orders before funding. In **Operations → Holder execution**, use **Check this order across a period** to inspect changes in execution and operator identity.

In **Buyer trials → Compare launch pricing and holder proceeds**, compare the incumbent with each tested fee and funding level. Every row opens the exact order, gas and wallet evidence. The [launch and routing report](docs/launch-pricing-and-routing.md) covers issuer-approved V3 reference pricing, execution costs and the observed-size treasury experiment.

The [hook execution cost report](docs/hook-execution-cost.md) compares signed swaps through stock V14, the optional lower-cost hook, plain V4 and V3. The [follow-up research](docs/hook-optimization-research.md) tests fees against eleven existing Base pools, measures a smaller policy storage layout, and replays a large holder exit within the issuer's cap.

The [treasury and route comparison](docs/treasury-market-breadth.md) measures what holders actually received from governance-token, stablecoin and staking markets. It also tests Curve, Balancer, Sky conversion and Lido settlement. Run `npm run test:treasury-breadth` to verify the retained local-fork evidence.

The [cap-aware sales and issuer fee trials](docs/mandate-options-trials.md) follow both features from the commissioning and trader screens to wallet settlement. They cover Ethereum and Base forks, competing venues, and successive holders sharing one issuer allowance. Run `npm run test:mandate-options` to verify the saved experiments offline.

The [holder execution and competing hook trials](docs/holder-execution-trial.md) compare the same holder sales under Daiboon and Leash, replay a guarded vault alternative, and test a signed liquidity requirement for operator plans. In **Operations → Holder execution**, enter the holder's size and minimum proceeds to inspect the direct pool at a specific block. The same check is available on the invited supplier and trader screens. Run `npm run test:holder-service` for a fresh wallet settlement on a disposable private market.

The [adoption decision record](adoption/DECISIONS.md) links the frozen buyer comparison, its settlement evidence and the outstanding commercial questions. Run the [matched hook and vault experiment](adoption/runner/README.md) on private Anvil, or run `node adoption/rehearse-wallet.mjs` for an isolated customer-wallet rehearsal with native Convex. The wallet rehearsal downloads the signer from the local customer HTTP service.

The [treasury fork rehearsal](adoption/runner/README.md#rehearse-with-an-existing-treasury) uses Fluence's historical 2-of-4 Safe, original FLT and WETH contracts, and deployed Uniswap router. It compares an actual holder's minimum payout with two local issuer budgets and verifies operator handover and recovery.

The [native ETH incumbent comparison](adoption/DECISIONS.md#decision-004--30-november-2026) follows Fluence into its subsequent Arrakis-managed v4 market. It measures the owner's ability to recover funds and replace an operator, the manager's observed fees, and the cost and routing limits of switching the treasury to V14.

Protocols that control their trading interface can [find a market from its token pair](docs/http-api.md#find-an-open-market-from-a-token-pair). The [pair integration trial](adoption/trials/route-v1/integrator-review.md) follows that interface through two wallet-signed settlements and distinguishes it from discovery by a holder's normal router.

In **Buyer trials**, registering the trade stage freezes the usual access path and minimum output for each issuer before funding. A completed direct-pool fill can establish the wallet proceeds. A case requiring automatic route selection stays open until that route has evidence. The incumbent observer records proceeds in the same output token and base units. Historical trials retain their original workload and thresholds.

| Command | Exercises |
| --- | --- |
| `npm run check` and `npm run build` | Svelte diagnostics and optimized Node build |
| `npm test` and `npm run test:convex` | Original app regressions, durable drafts, permissions and retries |
| `npm run test:worker` | Issuance, lost response, mining, trading, backup, standby activation, recovery and provider payouts |
| `npm run test:concurrency` | Independent worker processes, overlapping market commands and isolation on one synthetic chain |
| `npm run test:chain` | Direct EVM events, block rewind, signed-byte replay and nonce conflicts |
| `npm run test:staging` | Two web replicas, OIDC, private TLS, a shared Convex subscription and funding a synthetic market. Build first. Requires OpenSSL. |
| `npm run test:v14` | Release bundle, wallet origins, companion launch, Safe recovery and byte-exact statement restore |
| `npm run test:desktop` | Real Chromium through the three desktop origins. Build first. Install Chromium with `npx playwright install chromium` or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. |
| `npm run test:investigation` | Point `DAIBOON_ISSUER_URL` at the populated local desk to verify timeline focus, 200% zoom, label hit targets, dragging, coverage and payment evidence. |
| `npm run test:role-journeys` | Build first. Exercises independent issuer, supplier and customer signatures, receipt navigation, incident handover and Safe plans across input changes. |
| `npm run test:contracts` | Pinned Solidity unit and fuzz suites |
| `npm run test:migration` | Legacy issuer and invitation, exact Safe and Base records, WAL import, conflicting writes and replay after restart |

The private-chain acceptance driver is `python commissioning-runtime/tests/lifecycle.py --anvil PATH_TO_ANVIL`. The supplier-wallet driver is `python commissioning-runtime/tests/provider.py`. The earlier Python-only desk is available with `npm run dev:legacy`.

## Technical documentation

- [Architecture and network promotion](docs/architecture.md)
- [Private cloud staging](docs/staging.md)
- [HTTP interfaces](docs/http-api.md)
- [V14 inventory and verification](runtime-v14/README.md)
- [Contract security and integration](contracts/docs/SECURITY_AND_INTEGRATION.md)
- [Dependency notices](THIRD-PARTY-NOTICES.md)
