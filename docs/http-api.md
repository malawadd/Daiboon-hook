# HTTP interfaces

The issuer desk binds to loopback. It serves JSON and requires same-origin writes. The trader and invited supplier have separate listeners. All amounts in the commissioned test markets are decimal strings in six-decimal base units.

## Desktop workspace

The issuer listener exposes the following Convex-backed routes. The default development listener is `http://127.0.0.1:5173`. The private staging ingress also requires a verified portal identity. Credentials stay on the server.

- `GET /api/workspace/drafts` lists drafts. Save the mode, current step and form values with `POST /api/workspace/drafts`. Use the returned ID and revision for subsequent edits.
- `POST /api/workspace/drafts/submit` uses a stable token and expected revision to enqueue the final normalized terms. A completed draft retains a link to its market.
- `GET /api/workspace/commands` lists recent command attempts and outcomes. The optional `worker` field identifies the process that handled the latest attempt. `POST /api/workspace/commands` with the command ID requests reconciliation of an uncertain result.
- `GET /api/workspace/live` streams updates to draft revisions, market revisions and command status using server-sent events.
- `GET /api/workspace/chain` lists indexed deployments. Add `?stream=ID` for the latest 100 canonical events from that stream.
- `GET /api/market-graph?id=ID&revision=R&compare=C&lens=authority` reads an issuer's saved market observations. The other lenses are `capital` and `settlement`. Omit the revision for the latest committed observation. Use the returned relationships and evidence references to link a statement to its desk revision or receipt log. `coverage.indexedRevision` is the independent worker checkpoint and can lag behind the selected observation. A null checkpoint means its value is unavailable.

## V14 integrations

Read `GET /api/integrations` for the original Base capture, steps and live lab status. Launch with `POST /api/integration-launch` and `{"workspace":"base"}` or `{"workspace":"safe"}`. Use `/api/lab/base/` and `/api/lab/safe/` for the corresponding private API after readiness. Base mutations retain the workbench CSRF token and original job identity. For Safe statements, retain the exact original response bytes for export and restore. Converting large EVM integers through JavaScript numbers can invalidate the statement digest.

Use `/api/commission-adapters` and `/api/commission-adapter-check` for deployment-specific rights. `/api/primary`, `/api/incumbent`, `/api/arc-quote` and `/api/hosted` request public observations. Hosted Standard and Guidestar require server-side `HOOK_RPC_URL`, `HOOK_CHAIN_PROFILE` and `UNISWAP_API_KEY`. The profile must identify the supported public Ethereum deployment. Recorded Maple and Curve results are available through `/api/primary-sample`, `/api/incumbent-sample` and `/api/incumbent-adjacent`.

## Issuer desk

- `GET /api/commission-portfolio` lists commissioned markets, coverage and provider obligations.
- `POST /api/commissions` creates a request. `GET /api/commission?id=ID` returns its revision, terms, offers and allowed actions.
- Commission requests can include `"lp_fee_terms": {"minimum": 200, "opening": 300, "maximum": 500}`. Values are whole ppm, ordered from minimum through maximum, between 0 and 100,000 inclusive. Omitting these terms uses the existing 500/3,000/10,000 ppm policy. The pool launches at the opening fee. The hook enforces the registered range on fee changes.
- `POST /api/commission-action` submits the exact action and role with the current `id`, `revision`, a stable `token` and action fields. Reuse the token and body to retry after a lost response.
- `POST /api/issuer-challenge` and `POST /api/issuer-signature` bind a wallet consent to its specific issuer decision.
- `POST /api/supplier-invitations` issues an expiring invitation scoped to the commission and provider wallet.
- `GET /api/operations`, `GET /api/activity?id=ID` and `GET /api/finance-statement?id=ID` expose coverage, recorded actions and balances.
- `POST /api/buyer-trials` freezes an incumbent and two issuer requests before provisioning. For a trade comparison include `delivery` on both issuer entries with `normal_entry` set to `direct_pool` or `router_selected`, and `minimum_output_raw` as a positive decimal string in output-token base units. The request's trade size and direction identify the matched order. Leaving delivery off both entries preserves the original workflow-only protocol.
- `POST /api/buyer-trial-observation` freezes the source and digest of each observation. For an incumbent in a delivery comparison supply `delivered_network`, `delivered_output_token` and `delivered_output_raw` from the matching order. The Daiboon side uses its journaled swap and wallet transfers. `GET /api/buyer-trial?id=ID` returns comparable results and unresolved routes. Faster operation can still miss the registered requirements when the trader receives less.
- Activity supports `lane`, `role`, `action`, `kind` and `status` filters and `cursor` pagination. `GET /api/activity-event?id=ID&event=KEY` opens a single record from any page. Add `log=INDEX` to select a receipt log by its onchain index, including zero.
- `GET /api/market-handoff?id=ID` exports the market terms, settlements and a receipt verifier.

### Report outside buyer evidence

From the issuer desk, post to `/api/buyer-trial-observation` with the trial `id`, current `revision`, stable `token`, `scope: "external_operation"` and a `milestone` of `independent_integration`, `first_purchase` or `second_purchase`. Include an issuer `request_id` from the frozen trial, the external `chain_id` and v4 `pool_id`, the named `actor`, and `observed_at` as an ISO 8601 timestamp with a time zone. The report needs an `evidence_reference` and the artifact's lowercase `evidence_sha256`. Give each report its own proof.

For an integration, send positive integer `minutes` for active effort and a `route_reference` identifying the normal caller or route. The evidence should document actual execution by the independent integrator. For either purchase, send positive integer `paid_minor` in the trial currency, plus the buyer's `decision_reference` and agreed `terms_reference`. The evidence should identify an attributable payment. A second purchase must follow the first for the same registered buyer and cover the other registered request and its distinct external market, with its own budget decision and payment evidence.

`GET /api/buyer-trial?id=ID` includes these reports in `adoption_evidence` with `verification: "unverified"`. The service records the issuer desk's report and a checksum. Independent verification of the underlying material is a separate step. The matched comparison continues to use its own reported observations and its private-chain receipt checks.

## Supplier and trader

### Find an open market from a token pair

Use the **trader origin** printed by the desktop launcher. `GET /api/trader-markets` publishes the local deployment identity in each market's `network` field, alongside the `asset` and `quote_token` contract addresses. Independent local deployments can share chain ID 31337. Use the deployment identity to distinguish them.

Pair discovery checks the policy at the recorded block. An expired pool drops out in both directions. A pool with zero remaining quote outflow drops out for sales of the launch token and remains eligible for trades that bring quote into the pool. A positive allowance still requires a live quote for the requested size.

An integrator with that identity and the token addresses can request a quote without first choosing a commission. For example, the following JavaScript runs on the trader origin. Supply the two addresses in spending order and the exact input in base units.

```js
async function quotePair(network, tokenIn, tokenOut, rawAmount) {
  const response = await fetch('/api/trader-quote', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ network, token_in: tokenIn, token_out: tokenOut, amount: rawAmount })
  })
  if (!response.ok) throw new Error((await response.json()).error)
  return response.json()
}
```

- A single open market is asked for an executable quote. Check `status`, output, pool, block and expiry. A hook refusal such as an outflow limit is an order result.
- A `choose_market` response returns the matching markets in alphabetical order. Compare their identities and send the chosen `quote_request` to the same endpoint. It pins the deployment, both token addresses, market and pool so a changed listing cannot redirect the order. A `NO_MATCHING_MARKET` refusal means no open listing matches the supplied selection.
- To list matching market identities without issuing a ticket, use `GET /api/trader-markets?network=NETWORK&token_in=TOKEN_IN&token_out=TOKEN_OUT`. A browser can use the same query on `/desk/trade` or `/desk/wallet`. Selecting a market carries the pair and buying or selling direction into that workspace.
- `POST /api/trader-order` settles the quoted ticket from the desk-funded test trader. For an independently controlled wallet, use `commission_id` from the quote and `customer_direction` when preparing the customer's own transaction. Inspect the wallet's fresh output and minimum before signing. The downloaded wallet kit includes the signing instructions.

### Execute a reduced sale within the issuer's allowance

A live asset sale can return `status: "refused"` and `code: "OUTFLOW_LIMIT"`. When a smaller sale fits, `cap_option` shows the largest executable input `amount` found at that block, its simulated `amount_out`, the `unfilled_amount` the holder keeps, and the `remaining_outflow`. The preview names the pool, router, network, wallet, `block` and `block_hash`. A refusal without a smaller executable sale has no usable option.

Optionally supply `original_minimum_out` on the full-sale quote. If the cap refuses the order, the search looks for a smaller executable input at the original minimum rate. For a candidate input it rounds up `original_minimum_out × candidate input ÷ original input` to the nearest output base unit. The response reports that floor as `cap_option.minimum_out`. The holder can enter a higher minimum for the reduced sale. Include the same `original_minimum_out` when requesting the reduced ticket or wallet preparation. Its `cap_authorization` retains the original minimum and the separately authorized reduced minimum.

To accept a smaller sale, send a new `POST /api/trader-quote` with the same market and sale direction or chosen pair, `amount` set to the exact amount to sell, `requested_amount` set to the original full input, and `source_block_hash` set to the option's `block_hash`. Supply `minimum_out` as the positive quote-token proceeds you require for this smaller sale. All amounts are integer strings in token base units. The desk verifies the original refusal and the reduced sale at the current block. A `quoted` response records the exact terms in `cap_authorization`. Submit its `quote_id` and the same `minimum_out` to `/api/trader-order`. Each ticket settles one exact sale, leaving the remainder in the holder's wallet.

For an independent wallet, add `wallet` to the original sale quote request. A full sale produces an observation with `status: "preview"`. A cap refusal can return the smaller option for that address and `requires_approval` shows whether it needs an exact allowance. Send the reduced terms, `id`, `direction: "asset_to_quote"` and `wallet` to `/api/customer-wallet/prepare`. An approval advances the source block, so request a fresh wallet preview before preparing the swap. Review and sign the exact reduced input and minimum on the wallet. A changed source block requires a fresh preview. Verified receipts retain `cap_authorization`, actual debit and actual credit.

### Compose an atomic split through Universal Router

Integrators with two quoted routes for the same ERC-20 pair can import `composeAtomicSplit(terms)` and `reviewAtomicSplit(transaction, terms, timestamp)` from [split-order.mjs](../commissioning-runtime/split-order.mjs). Supply `profile`, `chainId`, `router`, `wallet`, `asset`, `quote`, the capped V4 `poolKey`, original `amount` and `minimumOut`, `cappedAmount` and `deadline`. Pass `fallback: { protocol: "v3", tokens, fees }` for a V3 path or `fallback: { protocol: "v4", poolKey }` for a separate V4 pool. Input and minimums are decimal integer strings or `bigint` in base units. `deadline` is Unix seconds as a string or `bigint`. The output is an unsigned, zero-value transaction for the holder wallet. Use the wallet's existing token and Permit2 permissions for the selected router.

The `ethereum-v2` profile uses a positive `cappedMinimum` and places the rest of the original minimum on the fallback leg. The `base-v2.1.2` profile collects both legs' proceeds at the router and applies the original minimum at the final sweep to the holder. The sweep uses the router's total balance of that token. Review the exact call against independent terms, confirm the router version and simulate both legs at one block. The two encoded input amounts sum to the authorized input. Confirm the actual full debit and minimum credit from a simulation and the receipt because pool execution can consume less than its specified input. The direct-sale desk uses its private single-pool router. [Uniswap command dispatcher](https://github.com/Uniswap/universal-router/blob/main/contracts/base/Dispatcher.sol) · [V4 input and settlement implementation](https://github.com/Uniswap/v4-periphery/blob/main/src/V4Router.sol)

Run `node --test commissioning-runtime/split-order.test.mjs` to compare the encoded calls with signed Ethereum and Base fork receipts. The composer uses supplied routes and specifies the holder as recipient. Quote discovery and transaction signing remain with the caller.

### Check a holder's direct order

On the issuer or trader origin send `POST /api/service-check`. On the supplier origin send `POST /api/supplier-service-check` with the invitation bearer and its commission ID. The read evaluates the named wallet on the registered V14 private market. Size and minimum are positive decimal integer strings in the respective token's base units. Both demo tokens have six decimals.

```js
const response = await fetch('/api/service-check', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    id: commissionId, direction: 'asset_to_quote',
    amount: '25000000', minimum_out: '24800000',
    wallet: holderAddress, block_hash: observedBlockHash
  })
})
if (!response.ok) throw new Error((await response.json()).error)
const observation = await response.json()
```

Use `quote_to_asset` to test a purchase. Omit `block_hash` for the committed head and `wallet` for the funded demo trader. The response identifies the actual wallet, tokens, deployment, router and block. A `met` result requires the requested debit in full and at least the required credit. A `missed` includes a cause such as a partial fill, an insufficient payout or the outflow limit. `unknown` preserves unavailable block or simulation evidence. A conflicting or offline workspace can return an HTTP error. The call creates a point-in-time observation. Settlement requires a fresh order and wallet signature. Automatic routing requires evidence from that router. [Verification and examples](holder-execution-trial.md)

For a period, send `"window":{"first":40,"last":50,"count":4}` in place of `block_hash`. The same role and market permissions apply. The service samples both endpoints and up to ten intervening blocks. The exported `preimage` is UTF-8 JSON, and `digest` is its Keccak-256 hash. Each sample carries its own block, operator, remaining allowance and order result. Unobserved intervals and missing historical state remain open.

Issuers can call `POST /api/budget-preview` on the desktop or staging web host. Supply `asset` and `quote` as positive inventory strings in six-decimal base units, integer `deploy_bps`, two to four distinct `caps` in quote base units, and up to 32 ordered `{side,amount,minimum}` entries. Valid sides are `buy` and `sell`. The host needs the contract dependencies and Foundry. Each arm returns realized proceeds or the refusal for each order, remaining allowance and both token amounts recovered by the simulated issuer. The opening price, fee and range appear in the response.

### Market history

All three origins serve `GET /api/market-history`. The issuer can compare its commissioned markets. The supplier sends the invitation bearer from its own origin and sees that commission and wallet. The trading origin exposes customer order history. A selected public wallet scopes its history further. The server resolves each scope before querying Convex.

- The default overview returns aligned UTC bins, market counts, coverage, available relationships and sampled balance checkpoints. Supply `id`, `from` and `to` (inclusive Unix milliseconds), or an exact `entity` identity to narrow the view.
- `view=records&market=ID` returns one page of events. Use `from`, `to`, `entity`, `kind` and the returned `nextCursor` to follow the contributing records.
- `view=relationships&market=ID` accepts `search` and a cursor. `view=event&market=ID&event=KEY` opens the saved event directly.
- `view=proof&market=ID&event=KEY&log=0` opens the visible receipt and selects its original log index. Omitting `log` opens the receipt. The response includes the verification state and block hash. A replaced receipt cannot substantiate a movement or an outstanding balance.
- On the issuer origin, `source=base`, `source=safe` and `source=routes` select the archived integration records. The source label and dates travel with the overview. An external price observation has no settlement receipt.

### Role workspaces

The issuer can open `/desk/trials?view=routing` to compare historical Ethereum fork orders by market, launch terms, size and direction. `GET /api/launch-routing` returns compact comparisons and identifies missing captures. The evidence link supplies `profile`, `pair`, `arm`, `cohort` and `order` to the same endpoint for one exact order, its signed transactions, balances, gas valuation, review and settlement logs. These records use local synthetic wallets at the displayed historical block.

The supplier invitation lets the provider read the request, submit a signed offer, prepare acceptance and management transactions, and verify receipts. The provider signs prepared transactions with its own wallet and submits the signed envelope. The invitation-scoped request includes its wallet’s signed action hashes, revision and block in `signed_receipts`. Looking up one of those hashes on `/api/supplier-receipt` returns the canonical transaction, its block and the decoded contract events. The trader listener serves market state, executable quotes, orders and a separate wallet flow.

The [issuer API client](../operator-desk/product-review/issuer_client.py) and the [supplier protocol client](../commissioning-acceptance/supplier-kit/protocol.mjs) show the structured requests and responses. The [customer wallet client](../commissioning-acceptance/customer-wallet/customer.mjs) implements the quote and settlement flow.
