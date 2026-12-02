# Treasury markets beyond FLT/WETH

We ran the same holder orders against governance tokens, stablecoins, liquid staking and wrapped Bitcoin. Each issuer funded a fresh Daiboon pool in the canonical Ethereum Uniswap v4 PoolManager on a private fork. Existing venues kept their historical liquidity. Every swap used synthetic local funds. The treasury identities and their balances come from Ethereum block **23,000,000**, July 26, 2025 at 01:22 UTC. The named organizations did not authorize these facilities. [Ethereum block](https://etherscan.io/block/23000000) · [Seven-case registration](../tests/adoption/treasury-breadth/registration.md) · [Yearn holdout registration](../tests/adoption/treasury-breadth/bitcoin-registration.md)

## Which route delivered the most after gas

Daiboon filled **32 of 32** ordinary orders, delivered the most net value on **11**, and refused all **eight** $12,500 sales with a decoded `BudgetExceeded` error. A competing path filled seven of those large sales. Under the stated constraints BAL had no qualifying large exit. The table shows the best immediate realized outcome at the pinned gas price and opening balances. A buy starts with the quote currency. A sale starts with the treasury asset.

| Treasury and pair | $250 sell | $250 buy | $2,500 sell | $2,500 buy | $12,500 sell |
|---|---|---|---|---|---|
| ENS · ENS/USDC | Daiboon | Daiboon | V3 via WETH | V3 via WETH | V3 via WETH |
| Aave · AAVE/USDC | Daiboon | Daiboon | V3 via WETH | Direct V3 | V3 via WETH |
| Uniswap · UNI/USDC | Daiboon | Daiboon | V3 via WETH | V3 via WETH | V3 via WETH |
| Sky · USDS/DAI | Sky converter | Sky converter | Sky converter | Sky converter | Sky converter |
| Lido · wstETH/WETH | Daiboon | Direct V3 | Direct V3 | Direct V3 | Direct V3 |
| Curve · crvUSD/USDC | Direct Curve | Direct Curve | Direct Curve | Direct Curve | Direct Curve |
| Balancer · BAL/WETH | Daiboon only | Daiboon | Daiboon only | Daiboon | No fill |
| Yearn · WBTC/USDC | Hookless V4 | Direct V3 | Hookless V4 | Direct V3 | Hookless V4 |

We executed **400** signed Uniswap attempts across 17 V2, 49 V3, six existing hookless V4 and eight Daiboon market paths. Exactly 200 filled and 200 reverted. Curve and Balancer contributed 15 additional signed swap attempts, of which 12 filled. Sky and Lido added ten matched conversion, staking or withdrawal workflows. Counting only the signed-minimum AMM paths would have credited Daiboon with 13 wins and missed the Sky converter's advantage on both $250 orders. Repricing identical fills at 5 gwei reduced Daiboon's economic wins to five and at 20 gwei to four. Those figures are conditional on choosing the winning path upfront and having approvals in place. A failed attempt still consumes gas. [Signed market evidence](../tests/adoption/treasury-breadth/evidence/) · [External venues](../tests/adoption/treasury-breadth/diverse-routes.json) · [Native routes](../tests/adoption/treasury-breadth/native-evidence.json)

The WBTC holdout had **22** eligible Uniswap paths, including paths through USDT. On the $250 sale the incumbent hookless V4 pool beat Daiboon by $0.0507. At $2,500 the gap reached $9.1879. Direct V3 delivered about $10.5042 more on the $2,500 purchase. Both winning incumbent pools charged 5 bp against Daiboon's 2 bp. Cutting the LP fee below the incumbent's fee did not overcome the difference in holder proceeds. [Signed WBTC orders](../tests/adoption/treasury-breadth/evidence/bitcoin.json)

## What the optimized hook added over stock V14

We replayed all 40 Daiboon orders on stock V14 with the same price, liquidity, fee, range, issuer budget and holder minimum. Across all eight pairs the stock and optimized contracts produced identical debits and credits on the 32 fills. Each of the eight refusals reported the same attempted outflow and cap. The signed payloads in these comparisons had identical intrinsic calldata gas. [Matched receipts](../tests/adoption/treasury-breadth/controls/) · [Stock verifier](../tests/adoption/treasury-breadth/stock-verify.mjs)

| Receipt outcome | Matched comparisons | Gas saved by optimized hook per transaction | Holder saving at the pin |
|---|---:|---:|---:|
| Asset sale filled | 16 | 8,471 | $0.0110 |
| Asset purchase filled | 16 | 2,919 | $0.0038 |
| Issuer cap refused sale | 8 | 28,261 | $0.0368 |

The gas reduction repeated on every tested pair. Its dollar value at this pin was small compared with the several-dollar differences in $2,500 execution. The BAL result also reflects the issuer supplying fresh liquidity and choosing its fee and range. The stock comparison isolates the code optimization. A claim about the incremental economic value of issuer protection would additionally need a fresh hookless pool with identical funding and a comparison over a sequence of orders.

## What the comparison measures

The issuer offered $20,000 equivalent on each side, with a $10,000 cap on net quote outflow, a $25 service retainer and a 2 bp LP fee. The operator supplied liquidity across 600 ticks on either side of the opening price, rounded to 60-tick spacing. Each independent holder bought and sold $250 and $2,500 equivalent. A further $12,500 sale tested the issuer's cap. All AMM orders required at least 99% of marked output. Buys and sells use the token's actual decimals. The experiments represent five separate demands from the same opening. They do not measure successive depletion, future price tracking or annual revenue. [Position and funding arithmetic](../tests/adoption/treasury-breadth/capital.mjs) · [Fork execution](../tests/adoption/treasury-breadth/run.mjs)

The search included V2 and V3 direct and two-hop paths, active hookless V4 pools at six fee/spacing keys, and the optimized Daiboon hook. For V3 intermediates we chose the two pools with the largest active liquidity on each leg. WETH, USDC and DAI were eligible bridges. The separately registered WBTC case also allowed USDT. V4 used direct pools. The benchmark measures execution on the explicitly supplied paths. Splits, mixed-version paths, RFQs, hosted router selection and bridge settlement are outside its scope. A quote-only check found that the fee tier omitted by the two-pool limit could improve a different ENS or UNI order. [Discovery rules and price sources](../tests/adoption/treasury-breadth/paths.mjs) · [Independent governance-token probes](../tests/adoption/treasury-breadth/governance-notes.md)

For each Uniswap branch we restored the market, holder balances, approvals, timestamp and wallet nonce, executed signed calldata, then reconciled the receipt to actual wallet debits and credits. We rank full fills by the value of output after holder gas in a common quote unit. On buys, this values the received asset at the same opening mark used to size the order. The primary comparison assumes standing approvals. Swap gas is priced at **0.35 gwei**, the pinned base fee plus the block's median priority fee. The experiment also reprices the same fills at 5 and 20 gwei. Differences between those scenarios reflect gas prices alone. [Independent verifier](../tests/adoption/treasury-breadth/verify.mjs) · [Scoring](../tests/adoption/treasury-breadth/scores.mjs)

## Treasury funding and what a holder can receive

The historical asset balances were sufficient to fund each simulated issuer and its separate test holder. The fixture drew available quote inventory first. Any USDC shortfall came from a separately identified fork-only donor. A WETH shortfall used synthetic ETH. Sky could create the missing DAI by exchanging its own additional USDS at parity. Each evidence file identifies the actual treasury balance, issuer contribution, retainer, holder endowment and source of supplemental funds. Impersonating the treasury in a sandbox tests the inventory and execution mechanics. Governance approvals, an integration decision and repeat purchases require separate evidence. [Funding records](../tests/adoption/treasury-breadth/evidence/) · [Treasury identities and mandates](../tests/adoption/treasury-breadth/cases.mjs)

ENS and Balancer held enough of both ERC-20s for the entire test. Sky financed both sides by exercising its own converter. Aave's named reserve and Curve's treasury each held zero USDC, the Uniswap timelock held 135.383008 USDC and the Yearn Safe held 261.225926 USDC. All four needed a separate USDC source under these terms. The Lido Agent held zero WETH, so that fixture wrapped synthetic ETH. These are balances of the named accounts at the pin. Other accounts controlled by the same organizations can hold additional assets. [Governance custody](../tests/adoption/treasury-breadth/governance-notes.md) · [Yearn custody](../tests/adoption/treasury-breadth/bitcoin-registration.md)

Sky's direct DAI/USDS converter offers a fixed 1:1 exchange. Lido can create wstETH from ETH, while a holder exiting through the withdrawal queue receives an NFT and waits for finalization. We separately measured the WETH unwrap and staking transactions and report immediate WETH credited on exits. Minting lacks the same signed minimum as an AMM swap. The economic comparison uses the realized amount and checks it against the common floor. For Curve and Balancer we signed the exact same inputs and minimums on their own venues and checked first-trade as well as preapproved execution costs. [Sky and Lido](../tests/adoption/treasury-breadth/native.md) · [Curve and Balancer](../tests/adoption/treasury-breadth/diverse.md)

## What this means for an issuer

ENS, Aave and Uniswap all had the same crossover. Daiboon led both $250 orders. At $2,500 the best tested existing route delivered roughly $1.96 to $3.15 more net value. For ENS and UNI that route used WETH as an intermediate and still paid USDC to the seller. WETH as a routing leg and WETH as a treasury's required settlement currency are different design choices. Aave's historical buyback budget and ENS's treasury conversions also had their own approval and execution arrangements. The observed crossover supports targeting repeated smaller conversions where execution access matters. It gives little support for pricing a large DAO treasury trade from the small-order results. [Governance evidence](../tests/adoption/treasury-breadth/governance-notes.md)

The Balancer case is a plausible use of a bounded facility. The treasury held both sides, including 59.42 WETH. At the registered minimum Daiboon supplied the only complete BAL sales at $250 and $2,500. On purchases it beat the next eligible fill by **$1.7842** and **$9.8794** after gas at the pin. Including first approvals reduced those edges to $1.7222 and $9.8175. At 5 gwei the $250 buy still favored Daiboon for a holder with approvals, while a first-time holder would have received more net value from the Balancer venue. On the $12,500 sale, the existing weighted pool quoted 3.316631 WETH against a signed floor of 3.326264 WETH. The issuer's own pool refused the order at its cap. The treasury can protect its inventory and still leave a holder without a qualifying exit. [Signed BAL routes](../tests/adoption/treasury-breadth/evidence/balancer.json) · [Weighted pool comparison](../tests/adoption/treasury-breadth/diverse-routes.json)

At 2 bp, $125,000 of fee-paying volume would generate $25 of gross LP fees, assuming the issuer receives all of them. That covers one registered day's retainer before capital costs, management or inventory P&L. The fork establishes a price and an enforceable outflow cap. A treasury deciding whether to renew would still need observed order frequency or a willingness to pay specifically for liquidity at the sizes its holders need.

## Reproduce

Run `npm run test:treasury-breadth` to check the retained signatures, token movements, prices, issuer cap and route rankings offline. To create fresh evidence, build the contracts with `npm --prefix contracts run build`, then run `node tests/adoption/treasury-breadth/run.mjs ens` from the repository root. Substitute `aave`, `uniswap`, `sky`, `lido`, `curve`, `balancer` or `bitcoin` for the other treasuries. Rebuild the outside-venue evidence with `native-run.mjs` and `diverse-routes.mjs` in the same directory. A historical Ethereum archive RPC feeds the loopback Anvil forks. All signed transactions target local chain 31337.

To replay the stock V14 comparison, first record the primary case, then run `node tests/adoption/treasury-breadth/run.mjs ens --stock-control` for that case. The control uses the saved primary mark, a new matched pool and the original V14 hook artifact. `node tests/adoption/treasury-breadth/stock-verify.mjs` checks the two receipts for each order. [Stock control evidence](../tests/adoption/treasury-breadth/controls/)
