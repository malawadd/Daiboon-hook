# Treasury onboarding and liquidity terms on Ethereum forks

## Refreshed launch and holder execution

The normal lifecycle runner now reads the canonical V3 pool after fixture purchases. Stock V14 initializes at the refreshed price in the Safe transaction. The optional banded vault reads the same registered V3 pair and fee tier again inside the Safe transaction. It accepts an issuer-authorized anchor, a 50-basis-point price-drift tolerance and an explicit deadline. Both profiles completed the refreshed commissioning, holder trades, standby handover and issuer recovery through the normal lifecycle runner. [Guarded launch source](../../../contracts/src/BandedIssuerVault.sol) · [Trial registration](launch-pricing-registration.md)

The fresh routing experiment runs one FLT/WETH market and both VitaDAO markets. For each pair the original-funding cohort compares stock at the old pinned price, stock at the refreshed price, and guarded banded launches at 1%, 0.85% and 0.30%. Each opening sells and buys at the original 1%-of-funded-principal order size and at a spot notional equal to 95% of the issuer’s sale allowance. The higher order’s wallet floor is 87% of the spot output. Allowance percentages are a size benchmark for buys. The hook enforces the allowance against quote outflow from sales and credits quote inflows from buys. Every comparison holds the funded asset and quote amounts, retainer and sale allowance constant within the pair. Fluence funds 656.391712 FLT and 0.02 WETH with a 0.01 WETH sale allowance. The VitaDAO markets fund 1.921008 FAST or 2.724020 RNA and 5 VITA with a 2.5 VITA sale allowance each. The initial range extends 2,400 ticks either side of the opening tick rounded to the 60-tick spacing. The banded positions must preserve 75% of initial position liquidity through the central 2,400 ticks.

The separate historical-size cohort uses the actual sale amount in each sampled public pool event and a synthetic buy spending the quote amount that event paid. The VitaDAO events are gross V3 legs of their public transactions. Additional test balances came from real V3 trades using wrapped fork ETH before the comparison checkpoint. Fluence used 3.35 WETH to acquire enough FLT. VitaDAO acquired extra VITA using 0.08 wrapped ETH and spent 140% of each sampled quote amount to acquire the two assets. The evidence carries those funding receipts, the pre-funding public pin and the changed reference. The stock 1% and guarded 0.85% arms share the new checkpoint and retain the original issuer commitments and sale allowances.

For each order the runner approves the exact input through Permit2, then snapshots the same allowance, token balances and market state. It separately submits the known V3 path, the known V4 path and the route selected by Smart Order Router `4.31.10` with explicit V2, V3, V4 and mixed eligibility. Its bounded index has one historical V3 pool, one fork-initialized V4 pool and no V2 rows. The records include settlements, reverts and gas on submitted transactions. SDK quotes go through an independent signed-minimum check. The first-party chooser takes its V3 and V4 quotes and full router gas estimates at the same checkpoint before submitting any trade and matches the chosen route to its separate settlement branch. The experiment covers fork routing and the supplied candidate index. The historical public receipts identify the entrypoints observed in those transactions.

The same gas price applies to each attempted order and its approvals. It comes from the pinned Ethereum block’s base fee plus gas-weighted median priority fee from `eth_feeHistory`. FLT gas is valued in WETH at par. VitaDAO gas is valued in VITA at the canonical WETH/VITA V3 spot from the same public pin. Sell results subtract actual measured swap gas from the wallet’s quote-token credit. Buy results carry actual asset credit, its quote mark at the live pair reference and the quote input plus swap gas. The evidence also records the separate approval cost so a user with existing approvals can compare the swap alone.

### Opening price and fee results

Fluence’s original funding purchase moved the V3 reference from tick −103,994 to −103,859. For the ordinary 6.563917 FLT sale, stock V4 paid 0.000197752778 WETH at the stale price and 0.000200431886 WETH after refresh. At the same refreshed price, stock and banded launches at 1% paid identical gross proceeds. At 0.85%, banded V4 paid 0.000200735188 WETH against 0.000200683368 WETH on V3. V4 used 194,229 swap gas and V3 used 117,730. After gas, the V4 route was worse by 0.000133353 WETH. At 0.30%, the V4 gross payment rose to 0.000201847283 WETH and the gas-adjusted gap still favored V3 by 0.000132240 WETH. The ordinary buys showed the same gross-to-net reversal for both lower fees. At the pinned gas price, the V3 gas charge alone exceeded the ordinary sale’s gross credit. [Plain Fluence receipts](evidence/launch-price-fluence.json)

VitaDAO’s original funding moved FAST from tick 9,566 to 9,596 and RNA from 6,073 to 6,077. For the ordinary FAST sale at 0.85%, V4 paid 0.049662778 VITA and V3 paid 0.049649456 VITA. After swap gas, V3 led by 0.178853 VITA. Both lower fee tiers also improved gross V4 output on the ordinary buys and sells of RNA. Their net proceeds remained lower than V3’s. [Plain VitaDAO receipts](evidence/launch-price-vitadao.json)

The SDK and pre-sign chooser selected V3 for all 72 orders, including purchases and sales in both cohorts. All 60 original-size V4 attempts settled, and V4 delivered higher raw output 14 times. V3 delivered more after swap gas in every matched settlement. Direct V4 refused all 12 historical-size orders on the original issuer commitments. The six sales hit the issuer’s quote allowance. The six mirrored buys missed the holder floor and reverted with `V4TooLittleReceived`. Each refusal returned zero tokens and incurred receipt gas on the fork. The report retains the allowance, range, wallet transfers and costs for each branch. [Plain Fluence receipts](evidence/launch-price-fluence.json) · [Plain VitaDAO receipts](evidence/launch-price-vitadao.json)

### More depth for the historical VITA-FAST sale

The depth sensitivity kept the 0.85% fee, range-width policy, 0.5 VITA retainer and 40.827342312663212957 FAST seller input. A separate synthetic treasury purchase spent 310 VITA through the same V3 pool and acquired 115.772352706668552529 FAST. This moved the reference from tick 9,672 to 9,826 before both runs took the same fresh reference. The expanded vault funded 93.582046848662835950 FAST and 250 VITA with a 125 VITA sale allowance. The baseline funded about 1.921 FAST and 5 VITA with a 2.5 VITA allowance.

V3 paid 107.686027557761882380 VITA in both depth branches with 120,412 swap gas. At baseline depth, V4 rejected the sale with `BudgetExceeded` and used 487,967 gas. At expanded depth, V4 paid 102.539528358520421145 VITA with 186,717 gas. That left roughly 102.064 VITA after swap gas, compared with 107.379 VITA on V3. Both the SDK and the pre-sign chooser selected V3 at each depth. The extra capital and allowance made the sale executable within its requested floor. V3 still paid about 5.315 VITA more after gas. [Plain depth sensitivity receipts](evidence/launch-price-vitadao-depth.json)

### Reproduce fresh records

```powershell
npm ci --ignore-scripts --prefix contracts
npm ci --ignore-scripts --prefix tests/adoption/treasury-upgrade/route-sdk
Push-Location contracts
node scripts/run-tool.mjs forge build src/BandedIssuerMarketFactory.sol
Pop-Location
node tests/adoption/treasury-upgrade/launch-price.mjs fluence .daiboon/treasury-upgrade/launch-price-fluence.json
node tests/adoption/treasury-upgrade/launch-price.mjs vitadao .daiboon/treasury-upgrade/launch-price-vitadao.json
node tests/adoption/treasury-upgrade/launch-price.mjs vitadao .daiboon/treasury-upgrade/launch-price-vitadao-depth.json --depth
node tests/adoption/treasury-upgrade/verify-launch-price.mjs tests/adoption/treasury-upgrade/evidence/launch-price-fluence.json tests/adoption/treasury-upgrade/evidence/launch-price-vitadao.json tests/adoption/treasury-upgrade/evidence/launch-price-vitadao-depth.json
```

## Historical commissioning control

Eight freshly commissioned pools ran on two pinned Ethereum forks. Each treasury profile had two launches under stock V14 and the banded issuer-factory design. All 24 exact-input holder trades settled through Ethereum's deployed Universal Router and Permit2 at the locally supplied v4 pool key. The arms matched in outputs, opening liquidity, fixed service payments, standby continuity and issuer recovery for all four launch pairs.

## Public context and authorization

- **Fluence DAO.** Ethereum block **22,020,616**, hash `0x9f79f6927a50427a6205a7893893284b8ce50acbf633badf11ed251329530fc6`. The treasury was a 2-of-4 Safe. The source vault funding paid 6,000,000 FLT and 106.893 WETH from that treasury. The sampled public holder transaction later traded through the same Universal Router deployment into the historical FLT/WETH V3 pool. The fork commissioned the same pair twice, with a different hook and pool each time. [DAO report](https://gov.fluence.network/t/q1-2025-fluence-dao-report/601) · [Funding receipt](https://etherscan.io/tx/0x9c8c37d83804ea34c67ea6566fea88484ef4e00607adb3ab7a362b61dbda3312) · [Holder receipt](https://etherscan.io/tx/0xb66f3d3e72865ea2a42ff1c29d84e2ae188df02d6d6ff7d1aab4d111de9cc82c)
- **VitaDAO.** Ethereum block **26,530,214**, hash `0x75fa577362d7165e757d33188408b864dc0e66a76d0cf28e145a9904155d1554`. A 3-of-4 Safe at the pin had funded both markets and held the position NFTs 855492 and 895241. The sampled public trades used wrappers `0xe2536231fc1512babc8c856ad7499830a936bdd9` and `0xd5adabc8f98a485c8efa50599afbe926b3e6dd49`. Receipts place both V3 pools in those trades. The new fork markets used the published Universal Router with manually supplied V4 keys. [VITA-FAST governance](https://gov.vitadao.com/t/vdp-100-fractionalization-of-newcastle-korolchuk-ip-nft/1285) · [VITARNA governance](https://gov.vitadao.com/t/vdp-140-tokenization-of-the-artanbio-ip-nft/1573) · [FAST funding](https://etherscan.io/tx/0x50a19835bd2f63d7744d7977bdbeee692280ba5ee15048ccb7217a8c74a2f37c) · [RNA funding](https://etherscan.io/tx/0xddedebb60f8a455edae90fc24e1c36ac176a3173211e5de0d9752adf2f59c8ef) · [Holder receipts](../../../adoption/trials/launch-screen-v1/buyer.md#distribution-terms-and-competing-buyer-models)

The public treasuries supplied read-only context. Each rehearsal deployed a new Safe on the fork through the pinned Safe proxy factory, configured the observed threshold and produced real EIP-712 signatures from fresh synthetic owners. Seeded local ETH bought real token types through the ordinary V3 pools at the archived state. All state changes stayed on loopback Anvil chain ID 31337. This avoids using balances, signers or consent from the public treasuries. The earlier Fluence rehearsal used modeled approvals on the historical Safe and remains a separate archived result. [Safe deployment manifests](https://github.com/safe-global/safe-deployments/tree/main/src/assets/v1.3.0) · [Prior Fluence verification](../../../adoption/trials/fluence-v1/verification.md)

## Commissioning effort and capital

Both variants used the same starting V3 price, active V4 liquidity, funded principal, accepted primary and standby, compensation and expiry. The trial uses fresh V4 liquidity with a 1% initial LP fee and zero V4 protocol fee. The synthetic principal and trades are small fixtures. They do not replay the public funding amounts, compare V3 versus V4 execution quality or imply a buyer mandate.

Each launch took **23 → 21** onchain transactions, including deployment of its separate escrow, both providers' acceptances, funding, launch, the initial position and directory publication. The reusable factory removes three curator-specific actions for hook creation, vault creation and mandate registration and adds one issuer Safe execution. Issuer Safe executions rose **13 → 14**. The signatures rose **26 → 28** per launch in Fluence and **39 → 42** in VitaDAO. The existing curator still deploys fixed-service escrow and publishes the V14 directory entry in this workload. The count does not measure a reviewer's time or a Safe interface that batches approvals.

The measured deployment and onboarding took about **147,000** more gas per Fluence launch and **153,500** more per VitaDAO launch. The one-time platform prerequisites used about **1.399 million → 8.055 million** gas. The experiment includes the larger reusable factory and banded deployer in the one-time count and excludes fixture setup and subsequent operations from it. The repeat launches show no reduction in issuer sign-offs, gas or committed service principal.

The matched service reserve was **0.001 WETH** per Fluence launch and **0.5 VITA** per VitaDAO launch. At a quarter-term handover the primary earned 0.0002 WETH or 0.1 VITA. When the term ended the standby earned the same amount. The funding split therefore returned 0.0006 WETH or 0.3 VITA to the issuer on each launch. The fixed-reserve comparison uses V14's ServiceEscrow in both arms. The performance-bonus escrow is a separate optional contract with different terms.

## Holder trades and band enforcement

- **FLT/WETH.** On each launch the holder sold 6.563917124402799014 FLT for 0.000197752777572133 WETH, bought 6.506391678132728938 FLT for 0.0002 WETH and sold that same initial FLT order size for 0.000197952895793093 WETH after standby activation. The issuer recovered 663.013155010952770518 FLT and 0.019804294326634771 WETH.
- **VITA-FAST/VITA.** The holder sold 0.019210075367078415 VITA-FAST for 0.049437873111742943 VITA, bought 0.019041843819875273 VITA-FAST for 0.05 VITA and received 0.049487903627302622 VITA on the post-handover repeat sale. The issuer recovered 1.940385843622123097 VITA-FAST and 4.951074223260954432 VITA.
- **VITARNA/VITA.** The holder sold 0.027240202726497481 VITARNA for 0.049438180245540078 VITA, bought 0.027001480299516185 VITARNA for 0.05 VITA and received 0.049488209842891889 VITA on the post-handover repeat sale. The issuer recovered 2.751499197803226912 VITARNA and 4.951073609911568030 VITA.

Each launch also executed a separate provider plan to move its position completely above the specified band. Stock V14 accepted the plan and its current-tick active liquidity reached zero. The banded vault rejected it with `BelowBandFloor` and retained its prior position, active liquidity and plan nonce. The runner restored each probe branch before matched trades. The tested band is fixed and applies to the vault's own position liquidity. The issuer can remove inventory for recovery and the synthetic trades establish execution only through the supplied key. Route discovery and public distribution require their own evidence.

## Route selection with the published SDK

The separate route-selection branch uses Smart Order Router `4.31.10`, Router SDK `2.8.0`, and Universal Router v2.0. It takes a fresh snapshot at each opening, sells 1% of the issuer's baseline asset allocation, then rewinds before the next mode and before the lifecycle trades. The bounded candidate index supplies the historical V3 pool from each profile and finds fork-initialized V4 pools from PoolManager logs. It keeps the V4 key's encoded dynamic-fee flag and records the effective LP fee separately. Fluence's explicit V4 mode uses the historical V4 Quoter deployed at the pin.

The default SDK options and explicit V2, V3, V4 and mixed eligibility each selected the pinned V3 pool in both arms of every launch. All 16 SDK-generated trades settled through the deployed Universal Router. In each pair, both modes and both arms produced the same wallet proceeds. FLT/WETH delivered 0.000200683368486094 WETH, VITA-FAST/VITA delivered 0.049649455658963243 VITA, and VITARNA/VITA delivered 0.049520079540204612 VITA. The verifier matches the transaction calldata to the quote and checks the pool IDs, swap sender and wallet transfers against each receipt. Hosted route discovery and the customer frontends remain unverified.

The SDK trade model and the encoded router call returned different minimums in all 16 cases. For FLT, the model gave `199684943767257` raw WETH and the call enforced `199679951643663`. The verifier decodes the transaction input independently and compares the receipt's wallet credit with the encoded floor. New runs store `tradeModelMinimum` and `calldataMinimum`. The historical `minimum` field represents the SDK trade model. Both values for every historical transaction are in the derived record, which is tied to the unchanged source archives by SHA-256. [Derived route minimums](evidence/selected-route-minimums.json)

A quote-only control restricted the same SDK to V4. It returned the specific new pool in all eight launches. The raw V4 quotes were 0.000197752777572133 WETH for FLT, 0.049437873111742943 VITA for VITA-FAST, and 0.049438180245540078 VITA for VITARNA. Each quote matched the later known-key settlement from the opening state. The incumbent yielded more output for these orders, and the SDK chose it even with V4 eligible.

The first attempt stopped before quoting because it read the incumbent V3 address from the new market's config. The runner now gets it from the pinned profile. The next attempt exposed the Router SDK's package manifest export restriction. The runner now verifies the installed manifest beside the resolved module.

## Verify the archived controls and rerun the lifecycle

The retained [Fluence receipts](evidence/fluence.json.gz) and [VitaDAO receipts](evidence/vitadao.json.gz) record local calldata, status, gas, transfer logs, minted pool IDs, Safe approval digests, matched and failed operations and public provenance. The report includes reverted branch receipts before rewind. These local receipts cannot be looked up on Ethereum mainnet. The offline verifier checks signatures, transaction counts, exact-input decoding, transfer balances, band-probe outcome and matched economics. Run from the checkout root with Node.js 24 and pinned contract dependencies.

```powershell
npm ci --ignore-scripts --prefix contracts
Push-Location contracts
node scripts/run-tool.mjs forge build src/BandedIssuerMarketFactory.sol
Pop-Location
node tests/adoption/treasury-upgrade/run.mjs fluence .daiboon/treasury-upgrade/refreshed-fluence.json
node tests/adoption/treasury-upgrade/run.mjs vitadao .daiboon/treasury-upgrade/refreshed-vitadao.json
node tests/adoption/treasury-upgrade/verify.mjs tests/adoption/treasury-upgrade/evidence/fluence.json.gz tests/adoption/treasury-upgrade/evidence/vitadao.json.gz
```

Set `DAIBOON_FORK_RPC` to an HTTPS Ethereum archive endpoint if necessary. The default is Tenderly's public archive. Anvil uses Cancun execution rules in these rehearsals. Addresses, transaction hashes, gas from calldata encoding and elapsed block fees vary with the synthetic wallets and local forks.

To reproduce the SDK search and settlement branches, install the [locked SDK dependencies](route-sdk/package-lock.json) and rerun both arms of each profile. The [selected Fluence](evidence/selected-fluence.json.gz) and [selected VitaDAO](evidence/selected-vitadao.json.gz) evidence include the catalogues, route selections, calldata, and local receipts.

```powershell
npm ci --ignore-scripts --prefix tests/adoption/treasury-upgrade/route-sdk
$env:DAIBOON_ROUTE_SDK_DIR = (Resolve-Path 'tests/adoption/treasury-upgrade/route-sdk').Path
node tests/adoption/treasury-upgrade/run.mjs fluence .daiboon/treasury-upgrade/refreshed-selected-fluence.json
node tests/adoption/treasury-upgrade/run.mjs vitadao .daiboon/treasury-upgrade/refreshed-selected-vitadao.json
node tests/adoption/treasury-upgrade/verify.mjs tests/adoption/treasury-upgrade/evidence/selected-fluence.json.gz tests/adoption/treasury-upgrade/evidence/selected-vitadao.json.gz
node tests/adoption/treasury-upgrade/verify.mjs --route-minimums tests/adoption/treasury-upgrade/evidence/selected-fluence.json.gz tests/adoption/treasury-upgrade/evidence/selected-vitadao.json.gz
node --test tests/adoption/treasury-upgrade/selected-route.test.mjs
```
