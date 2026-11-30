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
- `POST /api/commission-action` submits the exact action and role with the current `id`, `revision`, a stable `token` and action fields. Reuse the token and body to retry after a lost response.
- `POST /api/issuer-challenge` and `POST /api/issuer-signature` bind a wallet consent to its specific issuer decision.
- `POST /api/supplier-invitations` issues an expiring invitation scoped to the commission and provider wallet.
- `GET /api/operations`, `GET /api/activity?id=ID` and `GET /api/finance-statement?id=ID` expose coverage, recorded actions and balances.
- Activity supports `lane`, `role`, `action`, `kind` and `status` filters and `cursor` pagination. `GET /api/activity-event?id=ID&event=KEY` opens a single record from any page. Add `log=INDEX` to select a receipt log by its onchain index, including zero.
- `GET /api/market-handoff?id=ID` exports the market terms, settlements and a receipt verifier.

## Supplier and trader

### Market history

All three origins serve `GET /api/market-history`. The issuer can compare its commissioned markets. The supplier sends the invitation bearer from its own origin and sees that commission and wallet. The trading origin exposes customer order history. A selected public wallet scopes its history further. The server resolves each scope before querying Convex.

- The default overview returns aligned UTC bins, market counts, coverage, available relationships and sampled balance checkpoints. Supply `id`, `from` and `to` (inclusive Unix milliseconds), or an exact `entity` identity to narrow the view.
- `view=records&market=ID` returns one page of events. Use `from`, `to`, `entity`, `kind` and the returned `nextCursor` to follow the contributing records.
- `view=relationships&market=ID` accepts `search` and a cursor. `view=event&market=ID&event=KEY` opens the saved event directly.
- `view=proof&market=ID&event=KEY&log=0` opens the visible receipt and selects its original log index. Omitting `log` opens the receipt. The response includes the verification state and block hash. A replaced receipt cannot substantiate a movement or an outstanding balance.
- On the issuer origin, `source=base`, `source=safe` and `source=routes` select the archived integration records. The source label and dates travel with the overview. An external price observation has no settlement receipt.

### Role workspaces

The supplier invitation lets the provider read the request, submit a signed offer, prepare acceptance and management transactions, and verify receipts. The provider signs prepared transactions with its own wallet and submits the signed envelope. The invitation-scoped request includes its wallet’s signed action hashes, revision and block in `signed_receipts`. Looking up one of those hashes on `/api/supplier-receipt` returns the canonical transaction, its block and the decoded contract events. The trader listener serves market state, executable quotes, orders and a separate wallet flow.

The [issuer API client](../operator-desk/product-review/issuer_client.py) and the [supplier protocol client](../commissioning-acceptance/supplier-kit/protocol.mjs) show the structured requests and responses. The [customer wallet client](../commissioning-acceptance/customer-wallet/customer.mjs) implements the quote and settlement flow.
