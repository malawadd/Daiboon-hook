# Daiboon

Daiboon implements `MandateHook`, a Uniswap v4 hook that enforces a per-pool limit on cumulative net outflow of the configured quote token. `beforeSwap` checks that the pool policy is active and records the protocol-fee counter. `afterSwap` reads the executed quote delta, accounts for the protocol fee, and reverts the swap if the updated net outflow exceeds the issuer’s budget.

## Hook mechanics

In `afterSwap`, `q` is the quote leg of the `BalanceDelta` returned by Uniswap’s `PoolManager`. A positive value means the swap caller receives quote. A negative value means the caller pays quote into the pool. `fee` is the increase in the manager’s accrued **quote-token protocol fees** during this swap. Adding it back credits the pool only for the incoming quote it retains. The delta, fee, ledger, and budget all use the quote token’s base units. [MandateHook.sol](contracts/src/MandateHook.sol#L173-L185)

```solidity
int256 next = p.netOutflow + q + int256(fee);
if (next > int256(p.budget)) revert BudgetExceeded(next, p.budget);
p.netOutflow = next;
```

The remaining allowance is `budget − netOutflow`. Net outflow can be negative, so earlier purchases can give a later seller more headroom than the initial budget. Executable output still depends on pool liquidity, price, and the trader’s own order limits. [Allowance calculation](contracts/src/MandateHook.sol#L125-L131)

**Boundary test.** Two exact-output swaps start from the same checkpoint, with a 20,000 dUSDC budget and 12,000 dUSDC already spent. An 8,000 dUSDC output settles at the cap and emits `FlowAccounted`. An 8,000.000001 dUSDC output exceeds the cap by one raw unit. It reverts with `BudgetExceeded`, leaving net outflow at 12,000 and allowance at 8,000. The rollback tests also check pool state and token balances. [Market lifecycle tests](contracts/test/MarketLifecycle.t.sol) · [One-unit-over regression](contracts/test/TwoPoolLifecycle.t.sol#L184-L190)

![Local Solidity test replay. A swap at the cap settles. A swap one raw unit over reverts to the same starting ledger.](docs/media/hook-budget-boundary.gif)

### Uniswap v4 callbacks

Only the configured `PoolManager` can call these five entry points. For initialization and liquidity changes, the hook also checks the original caller passed by the manager. [Permissions](contracts/src/MandateHook.sol#L67-L76) · [Callback implementations](contracts/src/MandateHook.sol#L144-L185)

- `beforeInitialize` allows the registered vault to initialize the pool once, while its policy is unpaused and unexpired.
- `beforeAddLiquidity` requires the registered vault and a live, initialized policy.
- `beforeRemoveLiquidity` requires the registered vault. Removal stays available during a pause and after expiry so the issuer can close its positions and recover inventory.
- `beforeSwap` requires a live policy, rejects overlapping swaps on the same pool, and snapshots the manager’s quote-fee counter.
- `afterSwap` checks the executed amounts against the cap. On success it writes the ledger, clears the per-swap state, and emits `FlowAccounted(poolId, quoteDelta, protocolFee, netOutflow)`.

## Contracts and authority

- **MandateHook** stores the registered vault, issuer, budget, net outflow, expiry, pause state, and LP fee bounds for each pool. The curator registers pools. The issuer sets budget and expiry and can pause or resume swaps. The curator can also pause. The vault applies a dynamic LP fee within the registered bounds. [Source](contracts/src/MandateHook.sol)
- **IssuerVault** holds issuer inventory and owns the v4 liquidity positions. It records the active operator, accepted terms, authority epoch, and plan nonce. The issuer funds the vault, appoints providers, and withdraws inventory. An approved, covered operator can change fees and manage positions within its mandate. [Source](contracts/src/IssuerVault.sol)
- **IssuerMarketFactory** lets an issuer call `deployAndRegister` to create a dedicated hook and vault. It binds the caller as issuer, checks the hook address’s permission bits, constructs a dynamic-fee pool key, and registers the vault against that key. The factory holds references to the manager, registry, and vault deployer. [Source](contracts/src/IssuerMarketFactory.sol)
- **OperatorRegistry** stores a curator-managed approval flag per wallet. The vault checks that flag when proposing a provider and again when authorizing operator actions. [Source](contracts/src/OperatorRegistry.sol)
- **ServiceEscrow** holds prepaid service compensation separately from LP inventory. The issuer funds and creates agreements. The named provider accepts and claims vested pay. The issuer or configured controller can cancel an agreement, and the issuer can refund unreserved funds. [Source](contracts/src/ServiceEscrow.sol)

**Operator replacement.** The standby first accepts its own service agreement and mandate. When the issuer calls `activateFallback`, the vault rechecks registry approval, terms, and current coverage. In the same transaction it cancels the outgoing agreement, installs the standby, and advances the epoch. The pool ID, vault positions, and hook ledger persist. The former provider can claim compensation vested at cancellation. [Vault handover](contracts/src/IssuerVault.sol#L180-L202) · [Escrow cancellation and claim](contracts/src/ServiceEscrow.sol#L95-L114)

The shared Base Sepolia market uses stock V14. The optional banded vault adds a liquidity floor across an issuer-defined tick interval. Separate hook variants use transient storage for swap scratch state, sample protocol fees only on quote input, or combine both optimizations. [Banded vault](contracts/src/BandedIssuerVault.sol) · [Hook variants](contracts/src/MandateHookVariants.sol) · [Execution-cost measurements](docs/hook-execution-cost.md)

## Install and run

Use Node.js 24 LTS (minimum 22.17) and Python 3.12. From the repository root, install the locked dependencies with npm optional packages enabled so Forge and Anvil are available. The first launcher run downloads a checksummed native Convex binary. On Linux and macOS, install `unzip` for that download.

```sh
npm ci
npm ci --ignore-scripts --prefix contracts
```

### Desk — local issuer, supplier, and trader workspaces

```sh
npm run dev
```

Open the issuer desk at `http://127.0.0.1:5173/desk/portfolio`. The supplier portal uses `http://127.0.0.1:5174` and the trader portal uses `http://127.0.0.1:5175`. The launcher starts SvelteKit, local Convex, two transaction workers, the chain indexer, and the V14 execution service on a private Anvil chain. A fresh checkout can commission a market with synthetic funds. **Create two example markets** in Portfolio populates the local workflow. Suppliers use scoped invitations to accept terms and manage a market. Traders quote orders, sign in Wallet, and inspect settlement receipts. [Runtime architecture](docs/architecture.md)

![Desk authority graph at revision 14. The standby manages the issuer vault, and the previous operator retains an escrow claim.](docs/media/desk-handover.png)

*Issuer A at handover. The operator changes at revision 14 while the pool and its 30 dUSD service escrow carry forward.*

### Network demo — Base Sepolia and local forks

```sh
npm run demo
```

Open `http://127.0.0.1:5283/demo`. Select **Base Sepolia** for the public dBA/dUSD market. Reading its state requires a reachable RPC. Connect a browser wallet funded with Base Sepolia ETH to submit testnet transactions. Prepared testnet accounts require a role keystore configured on the host. **New fork** starts a local Base or Unichain instance with its own balances. The default pairs are AERO/USDC and UNI/USDC respectively. Creating or resuming a fork requires historical RPC access at its pinned block. [Network setup and account options](docs/network-workspaces.md)

![Base Sepolia trader reviewing a 0.001 dBA sale with a minimum receipt of 0.000992 dUSD before signing.](docs/media/demo-order-review.png)

*Trader order review. The wallet signs a minimum of 0.000992 dUSD. The mined result is reconciled below.*

### Hook Evidence Atlas — ecosystem dashboard

```sh
npm run dashboard
```

Open `http://127.0.0.1:5193/dashboard`. The Atlas uses a separate local Convex instance and serves dated editions of Uniswap v4 hook deployments. A fresh checkout has no published edition. Use **Operations → Build snapshot** to create a draft, review its evidence, then **Publish edition** to make it the default. In a published edition, open a deployment from the mechanism matrix to inspect its code, observed token movements, and supporting logs. [Dashboard guide](docs/hook-dashboard.md)

![Atlas transfer graph for an Ink hook. PoolManager swap log 110 branches into the hook transfer in log 111 and the net output transfer in log 113.](docs/media/atlas-output-fee.png)

*An independent Ink deployment in the December 2 edition. Two transfers of the same token reconcile to the gross swap output.*

## Deployment and verification

The shared **dBA/dUSD** pool runs on Base Sepolia, chain ID `84532`, with hook `0xaD5b0FeAD9B92d9Dd5752cd56061128f70782aC0`. The deployment manifest records the pool ID, manager, vault, escrow, token addresses, and deployment transactions. [Deployed hook](https://base-sepolia.blockscout.com/address/0xaD5b0FeAD9B92d9Dd5752cd56061128f70782aC0) · [Manifest](demo-network/base-sepolia.json) · [Contract deployments](contracts/README.md#base-sepolia-deployment)

At block **66,776,167**, the trader above sold **0.001 dBA** and received **0.000996 dUSD** against the signed **0.000992 dUSD** minimum. In the transaction receipt, log 19 is the PoolManager swap. Log 20 is the hook’s `FlowAccounted` event with `quoteDelta = +996`, `protocolFee = 0`, and `netOutflow = −34,903`, all in raw dUSD. Logs 21 and 22 show the wallet’s debit of 1,000 raw dBA and credit of 996 raw dUSD. Both tokens use six decimals. [Inspect the public transaction](https://base-sepolia.blockscout.com/tx/0xa78b31c46d3001866a8446352fcd361818023a5b2f21e7f63c992bc21666a2f1)

Run the Solidity unit, fuzz, and lifecycle suites locally:

```sh
npm run test:contracts
```

For integration details, see the [contract security and integration guide](contracts/docs/SECURITY_AND_INTEGRATION.md), [HTTP interfaces](docs/http-api.md), and [V14 runtime inventory](runtime-v14/README.md).
