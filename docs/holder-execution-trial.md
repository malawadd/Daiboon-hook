# Does Daiboon deliver the market an issuer paid for?

## Adoption decision 006 · 1 December 2026

**Keep the signed net quote-outflow cap. Offer a holder execution check wherever an issuer, supplier or trader reviews the market. Keep the signed liquidity-band guard experimental.** The strongest fit we measured is an issuer that wants a replaceable operator, retains its own inventory and accepts that legitimate sales may be refused once its quote budget is spent. A treasury whose priority is serving every cash-out has a reason to choose a different design. The evidence is from synthetic private markets, including three fresh wallet rehearsals. Independent integration, normal router selection, payment and renewal remain open.

### What changed in the app

An issuer selects a funded market in **Operations → Holder execution**. A supplier can run the same check through its market invitation, and a trader can use the market screen. Enter the order size and the least the holder will accept. The result identifies the holder and block, shows what the full order would debit and pay, and explains a refusal or missing evidence. Pin one block to compare with another, or download the observation. In **Buyer trials**, a registered direct-pool case can be checked against its original size, direction and minimum. An observation leaves the trial's settlement evidence separate. [HTTP interface](http-api.md#check-a-holders-direct-order) · [Block-bound simulation](../commissioning-runtime/service_check.mjs)

In a fresh private market, a holder authorized two sales of **25 tokens** for at least **24.800000 dUSD** each. The first credited **24.953033 dUSD**. Another wallet bought inventory, the issuer activated the standby, and the second sale credited **25.009141 dUSD**. At each stage, the existing quote, new check and actual signed wallet credit agreed to the last base unit. Rechecking the old block reproduced the old proceeds. A stale signed order left both balances and the wallet nonce intact. Three independent local launches reproduced those amounts. The feature makes a decision easier to verify. A client already inspecting the right quote and comparing its floor reached the same decision. [Frozen order](../tests/adoption/holder-service/execution-registration.md) · [Wallet and receipt verifier](../tests/adoption/holder-service/execution-verify.mjs)

### Where the hook earns its place

The closest independently implemented hook we tested was Leash. We loaded pinned Leash and Daiboon contract sources into one v4 PoolManager fixture. Both pools opened at the same price, with the same tokens, reserves, active ranges, anchor, router, 1% LP fee and holder. Three sales of five launch tokens each had a 4.75 quote minimum. The issuer's spending ceiling for the comparison was 10 quote. Daiboon enforces it in the hook. Leash measures inventory composition and time in compliance. [Matched Foundry case](../tests/adoption/leash/LeashMatchedService.t.sol) · [Pinned Leash mandate](https://github.com/minrawsjar/Leash/blob/c1a5c58d2bd96c0f5d35042f71e6aa2cee26a7af/src/Leash.sol)

Both paid **4.926093955802722084** and **4.878741465111929823** quote on the first two sales. For the third, Daiboon refused to spend the remaining **0.195164579085348093** on an order that would exceed the cap. Leash filled the order for **4.832068478201161978**. Its cumulative payout reached **14.636903899115813885** and its epoch was clean under its own terms. Daiboon met the issuer's ceiling and cost the third holder a fill. Leash served that holder. This experiment isolates the effect of the spending rule. A second fixture exercised Leash's actual bond, fee sharing and continuing liquidity when a manager leaves. [Replay both designs](../tests/adoption/leash/replay.ps1) · [Leash operating terms](https://github.com/minrawsjar/Leash/blob/c1a5c58d2bd96c0f5d35042f71e6aa2cee26a7af/README.md)

A second alternative was a hookless vault that put issuer liquidity into the pool only for a protected order and removed it in the same transaction. On an archived matched tape of **24 exact-input orders per design**, both V14 and this vault had 15 full fills meeting the floor, six refusals, two expiries and one partial fill. Four refusals on each arm came from the budget. Their expenditure on that tape was **3,863,708 gas for V14** and **8,436,347 for the staged vault**, including failed transactions. The hook's observed advantage here was making funded liquidity available through the pool under a common rule, at lower gas on this workload. An issuer can still obtain comparable spending protection from a guarded vault. [Receipt evaluation and methodology in the local evidence bundle](../adoption/trials/service-v1/evaluator.md)

Other mandates answer different customer questions. PactKeeper records the period when a curator can be held responsible for inactivity. EulerSwap can source a holder's output from the LP's Euler account, including configured borrowing subject to solvency and available vault liquidity. Those mechanisms raise concrete alternatives when the buyer prioritizes enforceable provider duties or additional depth. We reviewed their designs. The priced, matched contract trial in this decision covers Leash and the separate vault replay. [PactKeeper responsibility rules](https://github.com/Anuoluwapo25/pact-keeper/blob/1197ee7bab43aba82c69f065a0dc60ff5a707cd4/src/PactManager.sol#L434-L465) · [EulerSwap design](https://docs.euler.finance/curate/euler-swap/)

### What a provider can promise about depth

An operator could leave enough liquidity at today's price while opening a gap inside the issuer's desired trading range. We built an experimental operator contract that binds the issuer's signature to a particular plan and requires the vault's own positions to meet a minimum across the entire agreed range after the plan executes.

An ordinary operator accepted a plan with a gap from tick −240 up to −180. The guarded operator rejected it and restored the prior positions, balances, fee and plan nonce. A valid plan paid the same holder **34.846927 quote for 35 asset** with either operator. The signed plan call used **607,797 gas** without the range check and **623,723 gas** with it, an extra **15,926 gas** in this fixture. Eight focused cases covered equality, one unit below the floor, an internal gap, overlapping ranges, removal, tampering or stale approvals, handover and issuer recovery. [Operator and assertions](../contracts/test/OperatorBandTrial.t.sol)

The successor could still move below the former operator's floor. An issuer can recover its inventory while paused. Promoting this into an ongoing paid obligation would require explicit acceptance by each successor, evidence that the band enables the holder orders the buyer cares about, and agreement about who bears the cost when the hook refuses an order. The prototype applies on its appointed operator path. V14 service compensation still accrues under the existing time-based agreement. A different venue or tokens already transferred to a market maker sit outside the registered pool's authority.

### Reproduce or challenge the decision

On the populated desk, the Aster Research Note market returned a simulated **24.924824 dUSD** for 25 tokens against a **24.8 dUSD** minimum at block 189. The issuer screen displayed the full debit and both amounts. This is a separate market from the freshly signed trials. [Open Aster on the local desk](http://127.0.0.1:5183/desk/operations?id=a3c9df756fe24b27843d88b02937fc4d&view=execution)

From the repository root with the documented project dependencies installed, run `npm run test:holder-service`. To retain a fresh capture and independently check the envelopes, wallet transfers, provider claims and historical block, use a new output filename. The verifier's self-test also alters six pieces of evidence and requires each alteration to fail.

```sh
npm run test:holder-service -- --out holder-replay.json
node tests/adoption/holder-service/execution-verify.mjs holder-replay.json --self-test
npm run test:contracts
pwsh -File tests/adoption/leash/replay.ps1 -Matched
```

The last command needs Git, Foundry and network access for the pinned Leash checkout and its dependencies. It reads the pinned Daiboon contracts from Git history or verifies their exact source in the downloadable package. The evidence bundle also preserves the matched protocols, raw results and archived inputs for the independent vault evaluation.

**The next adoption decision belongs to a buyer with a real order flow.** Register their normal entry point, order sizes and minimums, acceptable refusals and maximum issuer spend before the comparison. A direct sale here establishes what happened on that pool. Use by their normal router needs a trace from that router. A second paid market or renewal would establish recurring demand. An issuer that repeatedly needs fills beyond its chosen cap has supplied evidence to change the mandate.
