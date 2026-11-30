# Contract boundaries and production integration gates

Version 0.1.0. Written against the supplied source and local verification on 22 November 2026. This document describes implemented behavior. It does not certify that all attacks have been excluded.

## Intended invariants

For every registered pool, a successful external swap leaves cumulative net quote outflow at or below the issuer's current budget. This includes the quote component of actual v4 settlement and excludes protocol-owned incoming fees from available credit. Failed swaps roll back the pool state, token settlement and hook ledger together.

No operator can withdraw issuer tokens, approve a spender, call an arbitrary target, increase the mandate budget or expand immutable tick and liquidity bounds. Operator approval, exact term acceptance and a current accepted funded service agreement are checked at each managed action. Issuer authority is broader because the issuer owns the funds and can recover them.

An accepted standby does not act until explicitly activated by the issuer. It uses a different service agreement and a different operator from the current or proposed primary. Activation preserves the market ledger and ends outgoing primary service accrual. A service reconfiguration revokes old active authority and cancels superseded primary and standby retainers. Revocation of only the primary leaves an accepted standby available.

Prepaid escrow commitments cannot exceed available escrow funding. Claims reduce both balance and reservation. Cancellation keeps earned but unpaid amounts reserved and releases the rest. Repeated cancellation is idempotent. Repeated claims pay only newly earned amounts. LP inventory never pays these claims.

Only the registered vault initializes a market and changes its positions. This prevents an external user from front-running the initial pool price through the same key. Initial launch requires two funded token balances, operator approval and acceptance, an accepted currently covering service agreement, and an unpaused unexpired registered policy. It initializes the pool; placing liquidity is a subsequent authorized operation. Readiness is therefore not a guarantee of continuous quoted depth.

## Trust and permissions

The issuer is trusted to choose economic policy for its own funds. It can withdraw idle assets at any time, directly manage positions within immutable limits, pause the market, revise budget and expiry, cancel service and remove all liquidity. Participants should not interpret the vault as locking capital for their benefit.

The curator is trusted for market admission and operator vetting. A malicious curator can register inappropriate vault code or approve an unsuitable operator. Registration checks basic manager, pool and issuer identity; it does not prove a vault's runtime code equals this implementation. A production deployment should use a verified vault factory or an explicit approved-code policy. Curator emergency pause may interrupt trading, but curator cannot resume an issuer's pause or transfer issuer balances through this code.

An approved operator can still make economically poor decisions within the mandate. For example, it can choose an unhelpful range, collect then redeploy liquidity at bad times, or set an allowed fee that reduces useful flow. Tick bounds, slippage limits and a quote-flow budget do not measure quality. A malicious operator can use extreme per-call slippage allowances against its own authorized management call unless the issuer or a separate policy sets stronger constraints. No oracle, quality attestation, profitability check or sandwich protection is implemented.

Traders are untrusted. They may trade through any correctly settling router and need no operator role. MEV actors may cause adverse selection within the budget. The hook is not a fair-launch mechanism or a valuation oracle. Pool price changes do not translate into a claim of realized issuer profit or loss.

The canonical `PoolManager` is an upstream dependency and a settlement trust boundary. Protocol fees are read immediately before and after a core swap. Our hook makes no untrusted mutable external calls during that interval. The fee counter is global by currency, but the snapshot difference is attributed to one synchronous swap. If future callbacks, composability or external call paths change that assumption, this accounting must be reviewed again.

## Accounting semantics and numeric limits

Quote outflow is measured in raw quote-token units, not dollars. A production quote asset with a $1 target can depeg or freeze. The local asset named Demo USDC is mintable test code and does not represent USDC issued by Circle.

The ledger covers swaps. It does not count issuer withdrawals, direct donations, inventory deposits or liquidity movement as trading. LP fee retention is included in actual swap settlement; quote protocol fees are excluded from incoming credit. Donations can benefit LP inventory without creating flow credit. The accounting is per registered pool, not a global issuer aggregate across markets.

The maximum configured budget is `2^128 - 1`. Net outflow is signed so net incoming flow can be negative. The remaining allowance getter computes negative-net-flow credit using unsigned arithmetic and handles the signed minimum without negating it directly. Per-swap deltas are bounded by v4's signed delta representation. Extreme lifetime accumulation outside signed arithmetic bounds would revert; it is not silently wrapped.

The vault's aggregate liquidity limit must be no greater than `int128.max`. Individual positive changes have the same bound. This makes complete single-change removal of an admitted position representable by core's signed delta conversion. Canonical per-tick and pool constraints still apply. At most 16 active positions exist; closed range slots are reusable. Recovery can therefore enumerate a bounded set.

Minimum funding applies to token balances at the moment of initial launch. It is not an ongoing balance requirement. Fee bounds, tick limits, aggregate liquidity and minimum funding are bound into accepted terms. Budget and expiry changes alter the hook terms hash and require fresh operator acceptance. Pause and live flow changes do not alter the agreed economic terms.

## Token scope

The prototype is intended for ordinary non-rebasing ERC20 assets. It excludes native currency pairs and checks exact received amounts when funding the vault or escrow, so fee-on-transfer funding is rejected. It is not hardened against all malicious ERC20 implementations. Tokens may call back, return invalid data, alter balances unexpectedly, blacklist holders or make transfers revert. Reentrancy guards protect the vault, router and escrow entry surfaces, but choosing a safe supported token remains an admission requirement.

All demo tokens use six decimals and initialize at equal raw-unit price. A real token pair may use different decimals. The initial square-root price, tick configuration, displayed amounts and service budget must be derived using the actual decimals and market plan. Copying the demo's initial price to another pair would be an integration error.

### Existing pools and launch platforms

The hook address is part of the v4 pool key. A treasury moving an existing hookless pool to Daiboon needs a new pool, funding and a way for its ordinary callers to select the new key. A router can accept or deliver native ETH by wrapping or unwrapping WETH while the issuer holds WETH in the vault. That changes the custody denomination. The Fluence fork exercised both directions and measured the wallet gas and treasury capital needed. [Incumbent comparison](../../adoption/DECISIONS.md#decision-004--30-november-2026)

The registered issuer vault must initialize the Daiboon pool and supply its positions. A launcher that initializes through its own strategy or mints through a different position manager needs to reconcile those authorities. For example, Uniswap Liquidity Launcher's v3.3.0 stock LBP strategy requires a hook exposing `IInitializerHook` through ERC-165 and naming the strategy as its authorized initializer. Current V14 permits the registered vault and lacks those interface methods. [Launch strategy check](https://github.com/Uniswap/liquidity-launcher/blob/e428c3f8fc7b76a2c75abf6e4a7b5a193a89319b/src/libraries/MigratorParams.sol#L142-L157)

## Explicit lifecycle boundaries

Operator revocation removes management authority and cancels the current retainer. It does not pause public swaps. Service expiry removes service-backed operator authority, but an unexpired active pool policy can keep trading on its remaining positions. Registry revocation similarly blocks management without claiming to halt trading.

Pausing the hook stops swaps, new liquidity and fee changes. The issuer can remove liquidity, withdraw idle assets and settle service claims. Fixed-time retainers continue accruing while a market is paused unless they are cancelled. A standby retainer also accrues before activation because the agreement buys availability. This is deliberate economic scope and should appear plainly in issuer onboarding.

The issuer can use `closeAllPositions` with minimum total proceeds and then withdraw idle balances. A failed proceeds check reverts the entire removal. A market whose ERC20 has frozen transfers may still be unable to recover; the contract cannot override the token's rules.

## Local deployment boundaries

The deployment script creates a fresh canonical manager and its owner account locally. It is not a deployment script for an existing production manager. The local manager owner can set protocol fee controls in tests. A real integration must bind the intended chain's manager, verify its code and governance, choose the hook's permission-bearing CREATE2 address, validate constructor immutables and verify all deployed source.

`DemoSwapRouter` demonstrates unlock, input settlement, output taking and caller bounds. It does not constitute Universal Router integration or prove that an external routing service includes this pool. Initial bootstrap uses direct ERC20 funding, not a CCA launcher. Public routing, CCA ownership and settlement compatibility each need their own integration test and adoption evidence.

No contract upgrade mechanism exists. A replacement implementation requires a separately reviewed deployment and explicit recovery or migration plan. Do not reset or relabel the old cumulative mandate ledger during a migration. Issuer approval must bind any new exposure terms and migration accounting.

## Before a public pilot

1. Freeze the specification and commission independent human review of core source, fee accounting, service lifecycle, permission bits, recovery and token assumptions. Add stateful invariant testing and targeted economic attack analysis.
2. Select a chain, canonical manager, supported tokens, verified vault factory and curator controls. Test the exact addresses and permissions on a fork. Choose multisig ownership, emergency runbooks and monitoring.
3. If the selected launch uses CCA, verify the exact launcher and CCA integration. Prove who owns the position and who can initialize the market across the launch boundary.
4. Prove routing through the intended public client or router. Review realistic slippage, inventory, pricing, oracle requirements and MEV exposure. Reproduce failure and recovery on a fork.
5. Review dependency license conditions and deployment rights for the precise chosen versions and use. Preserve notices. This package does not make a legal conclusion about a future production configuration.
6. Use a clearly bounded, opt-in pilot with explicit issuer economics. Establish measured operator usefulness, operational cost, incident response and actual willingness to pay before investment claims.

Primary implementation sources are the supplied files and the pinned upstream [v4 core package](https://www.npmjs.com/package/@uniswap/v4-core/v/1.0.2). The source repository is [Uniswap/v4-core](https://github.com/Uniswap/v4-core). Capture exact deployment versions again at the pilot gate.
