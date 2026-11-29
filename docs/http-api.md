# HTTP interfaces

The issuer desk binds to loopback. It serves JSON and requires same-origin writes. The trader and invited supplier have separate listeners. All amounts in the commissioned test markets are decimal strings in six-decimal base units.

## Issuer desk

- `GET /api/commission-portfolio` lists commissioned markets, coverage and provider obligations.
- `POST /api/commissions` creates a request. `GET /api/commission?id=ID` returns its revision, terms, offers and allowed actions.
- `POST /api/commission-action` submits the exact action and role with the current `id`, `revision`, a stable `token` and action fields. Reuse the token and body to retry after a lost response.
- `POST /api/issuer-challenge` and `POST /api/issuer-signature` bind a wallet consent to its specific issuer decision.
- `POST /api/supplier-invitations` issues an expiring invitation scoped to the commission and provider wallet.
- `GET /api/operations`, `GET /api/activity?id=ID` and `GET /api/finance-statement?id=ID` expose coverage, recorded actions and balances.
- `GET /api/market-handoff?id=ID` exports the market terms, settlements and a receipt verifier.

## Supplier and trader

The supplier invitation lets the provider read the request, submit a signed offer, prepare acceptance and management transactions, and verify receipts. The provider signs prepared transactions with its own wallet and submits the signed envelope. The trader listener serves market state, executable quotes, orders and a separate wallet flow.

The [issuer API client](../operator-desk/product-review/issuer_client.py) and the [supplier protocol client](../commissioning-acceptance/supplier-kit/protocol.mjs) show the structured requests and responses. The [customer wallet client](../commissioning-acceptance/customer-wallet/customer.mjs) implements the quote and settlement flow.
