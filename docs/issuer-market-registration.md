# Independent issuer registration

An issuer wallet or Safe can create a Daiboon market through `IssuerMarketFactory`. The factory creates a dedicated permission-bearing `MandateHook` and its canonical `IssuerVault`, then registers the issuer's initial quote-outflow policy in the same transaction. The calling wallet or Safe becomes the issuer in both contracts. The opt-in `BandedIssuerMarketFactory` uses the same hook and creates a `BandedIssuerVault` with a signed operating band and liquidity floor.

The factories bind one PoolManager and operator registry at deployment. Each factory creates and binds its own vault deployer and supplies the vault implementation and all constructor inputs. `MarketRegistered` identifies the issuer, pool ID, vault and hook. The market can be verified against the factory code, the hook policy and the vault's immutables.

The issuer controls its budget, expiry, pause and capital recovery. Each hook names its factory as curator. That factory exposes market creation and registration, which makes emergency pause an issuer action. The bound operator registry still approves providers. Existing V14 markets use their curator and their original hook and directory. The independent registration flow is available through the contract and the wallet payload tool. V14 desktop market creation, portfolio indexing and hosted route discovery use their existing integrations.

## Prepare a wallet or Safe transaction

Build from the repository root.

```sh
npm ci --ignore-scripts --prefix contracts
npm --prefix contracts run build
```

Use a JSON profile with `variant` set to `standard`, `banded`, or `banded-transient`, an integer `chainId`, and the target `manager` and `registry` addresses. Add `factory` with the deployed factory address for registration. This command generates unsigned deployment data for the selected factory and includes its constructor arguments.

For a new banded market on a chain with EIP-1153 and the canonical v4 PoolManager, `"variant": "banded-transient"` selects the lower-cost swap hook. Use the address of the deployed `TransientBandedIssuerMarketFactory` in the profile. The issuer signs the same budget, expiry and liquidity band, and can use the same guarded launch, handover and recovery calls. Registration creates a new hook address and pool key. An existing pool keeps the hook in its original key. The [fork cost report](hook-execution-cost.md) compares holder savings and issuer setup costs.

To reproduce the Base fee trial, set `minFee` to `499` and `maxFee` to `500` when registering the test market. These fields use millionths of swap input. Launch at `500` (5 basis points). The authorized operator can then call `IssuerVault.setFee(499)` to charge 4.99 basis points. The hook checks the registered bounds on each fee change. A market registered with a floor of 500 rejects that call.

Use the PoolManager and approved operator registry from the deployment profile for your environment. The private test creates both locally. Replace the example addresses below with the addresses for that deployment.

```json
{
  "variant": "standard",
  "chainId": 31337,
  "manager": "0x0000000000000000000000000000000000000010",
  "registry": "0x0000000000000000000000000000000000000020",
  "factory": "0x0000000000000000000000000000000000000030"
}
```

```sh
node contracts/scripts/issuer-market.mjs deployment profile.json
```

The market JSON takes `issuer`, `asset` and `quote` addresses, plus `tickSpacing`, `minimumTick`, `maximumTick`, `liquidityLimit`, `minimumFunding0`, `minimumFunding1`, `budget`, `validUntil`, `minFee` and `maxFee`. Enter token amounts as base-unit integer strings and `validUntil` as Unix seconds. `minimumFunding0` and `minimumFunding1` follow ascending numerical token address order. The banded profile also takes `band` with `lower`, `upper` and `liquidityFloor`.

For the example pair, the asset sorts first, so `minimumFunding0` is the asset minimum. Set `validUntil` to a future time for your intended launch.

```json
{
  "issuer": "0x0000000000000000000000000000000000000100",
  "asset": "0x0000000000000000000000000000000000000200",
  "quote": "0x0000000000000000000000000000000000000300",
  "tickSpacing": 60,
  "minimumTick": -12000,
  "maximumTick": 12000,
  "liquidityLimit": "1000000000000",
  "minimumFunding0": "100000000000",
  "minimumFunding1": "200000000000",
  "budget": "20000000000",
  "validUntil": 1800000000,
  "minFee": 500,
  "maxFee": 20000
}
```

Set `DAIBOON_ISSUER_MARKET_RPC` to the profile's chain endpoint and prepare the registration call.

```sh
node contracts/scripts/issuer-market.mjs registration profile.json market.json
```

The command checks the chain ID, verifies the factory and its vault deployer, mines a hook salt for the specified issuer, and simulates the call from that issuer at a recorded block. Use the `transaction` object for the call fields `to`, `value`, `data` and Safe operation `0` (`CALL`). Review `chainId`, `issuer`, `buildVersion`, `config`, `band`, `salt`, `hook` and `simulation` before signing. The intended wallet sends this call directly or the Safe owners approve it and a relayer submits it through the Safe. The tool uses only read-only RPC requests and returns unsigned data.

The banded profile recognizes the original verified deployer as `banded-v1`. Registration through that factory continues to create vaults with explicit-price launch. The factory from the current build reports `banded-v2` and creates vaults with the guarded launch call. The CLI verifies the exact previously measured v1 runtime and its bound factory address before preparing a registration.

The hook salt is scoped to the issuer and checked against the selected quote token and factory. Keep the original calldata and salt when retrying the same registration. To commission a second market, run preparation again after the first registration is confirmed. Each new salt gets a separate v4 pool key and exposure ledger. Read the vault address from the confirmed `MarketRegistered` event. Deployments of other vaults through the factory can change the next vault address while a prepared transaction waits.

After registration, fund the approved vault and service escrow, configure the provider agreements, and have the primary and standby accept their terms. The issuer launches through the vault, which checks the funding and active service. The issuer can activate the standby, pause swaps, close positions and withdraw the resulting inventory using the normal vault entry points. The private acceptance driver shows the exact calls and signing wallets in sequence. Route compatibility for the new pool key is a separate integration step. [Worked lifecycle](../tests/adoption/issuer-market/registration.mjs)

## Launch against an incumbent V3 pool

Both banded profiles support the guarded launch call. Add `v3Factory` to the profile using the trusted Uniswap V3 factory address for that chain. Prepare the launch after the primary agreement starts. Use the vault from the confirmed `MarketRegistered` event and the incumbent pool address and fee for the same token pair, on the same chain.

```json
{
  "issuer": "0x0000000000000000000000000000000000000100",
  "vault": "0x0000000000000000000000000000000000000400",
  "referencePool": "0x0000000000000000000000000000000000000500",
  "referenceFee": 3000,
  "fee": 3000,
  "maxDriftBps": 25,
  "deadline": 1900000000
}
```

Replace the example deadline with Unix seconds shortly after the target chain's current block timestamp. `referenceFee` selects the V3 pool. `fee` is the opening V4 LP fee. Both use Uniswap fee units, so `3000` is 0.30%. The example tolerates 25 basis points of relative price movement in either direction from the preview. A zero tolerance requires the same price at execution.

```sh
node contracts/scripts/issuer-market.mjs guarded-launch profile.json launch.json
```

The CLI reads the V3 anchor and simulates the complete vault launch at one block. Review the reported chain, issuer, vault, ascending `token0` and `token1`, selected V3 pool, opening fee, anchor, permitted drift and deadline. When both tokens expose decimals, `previewPrice.token1PerToken0` displays the price in whole-token units. The signed anchor is the Q64.96 square root of the ratio of base units of `token1` per base unit of `token0`. The vault uses that same order, including for tokens with different decimal counts. The drift applies to the price ratio itself.

Use the generated `transaction` for a direct issuer wallet call or a Safe transaction with operation `0` (`CALL`). The wallet or Safe signs the selected reference and drift limits in the call data. During execution, the vault verifies the exact pool against the selected V3 factory for the vault's tokens and fee tier. It then reads the active V3 pool and initializes V4 at the spot observed in that transaction. The receipt's `V3LaunchPrice` event records the signed anchor and the actual opening price. The reference is the selected venue's spot at execution, and its price can move with trades.

On `LaunchPriceDrift`, prepare a fresh preview and have the issuer review and sign the new anchor. On `LaunchPriceExpired`, set a new deadline and prepare and sign again. Both failures leave the V4 pool uninitialized. Check the new opening price against the planned position ranges and inventory before placing the opening liquidity. An isolated synthetic market with no matching incumbent pool uses the existing issuer-specified `launch(sqrtPriceX96, fee)` call.

## Reproduce the private-chain run

```sh
node tests/adoption/issuer-market/registration.mjs
npm --prefix contracts test -- --match-contract IssuerMarketFactoryTest
npm --prefix contracts test -- --match-contract GuardedLaunchTest
```

The receipt comparison starts disposable private Anvil and uses the archived V14 Safe and Safe proxy factory with two real local signatures for each Safe transaction. It deploys the frozen V14 hook and vault twice for the same pair and Safe, repeats the standard opt-in flow twice per issuer with both a Safe and a separate wallet, and registers the banded variant with the Safe. It then opens one opt-in Safe market, activates its standby, removes the position while paused, withdraws inventory, and settles provider claims and the unearned fee refund. Use `--out` with a new filename to retain the receipt summary. The guarded launch tests cover execution-price drift, exact tolerance boundaries, expiry, pair identity and explicit-price launch for an isolated synthetic pair.

## Measured registration cost

The figures below are from the original private registration receipts.

- V14 with a dedicated hook used three curator transactions and 5,302,703 gas per run. Where an existing V14 hook has a vacant key, the vault deployment and registration used two curator transactions and 3,846,787 gas. Repeating the exact same pair and spacing needs a new hook address once the previous key is registered.
- Standard issuer registration used one transaction per market. The separate wallet used 4,908,397 gas in each run. The two Safe executions used 4,963,959 and 4,946,859 gas. The Safe owners signed off-chain, then one relayer paid for execution. The banded Safe execution used 5,374,061 gas.
- Factory deployment used 118,715 gas for V14's generic CREATE2 helper, 6,189,785 for the standard issuer factory, and 6,774,128 for the banded issuer factory. The per-market figures exclude these one-time shared deployments, registry setup, escrow setup, funding and launch.

The Safe recovered 99,999.999999 of each token from 100,000 funded for inventory, with a one-base-unit rounding difference per token. The 3,000 quote units funded separately for service settled as 40 to the primary provider, 20 to the standby, and 2,940 refunded to the Safe. This measured the authorization and custody workflow with synthetic funds. [Private-chain receipts](../tests/adoption/issuer-market/private-receipts.json)
