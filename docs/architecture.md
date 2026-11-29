# Architecture

The browser workspace reads and writes commissioning records through the Python service in `operator-desk`. SQLite stores request revisions, provider offers, invitations, operations cases and the committed workflow journal. The local Node runtime submits EVM operations and records receipts from the isolated Anvil chain. Contract state controls liquidity positions, operator authority and balances. Receipt-backed finance and activity views use the committed commission journal.

## Market and authority

Each commission binds a pool, issuer vault and service escrow. The issuer separately funds inventory in the vault and provider compensation in the escrow. The curator approves provider eligibility. The primary and standby providers accept their agreements and scoped mandates. The active operator can change allowed positions and fees. Its wallet cannot exercise the issuer-only withdrawal and recovery methods.

`MandateHook` restricts the pool’s liquidity operations to the issuer vault and accounts for cumulative net quote outflow on swaps. Activating an accepted standby changes the operator and increments the vault’s operator epoch. The same pool and outflow ledger remain in effect. Service escrow reserves earned amounts for the payee of each agreement. Closure removes the issuer’s liquidity and refunds unreserved service funds.

## Execution and persistence

A client submits an action against a specific commission revision and supplies a retry token. Resubmitting the same command retrieves its stored result. The private chain runtime serializes writes and checkpoints chain state. Local strategy comparisons use snapshots and restore the original chain. The stored report includes the workload, strategy decisions, settlements and restoration checks.

The owner interface, supplier gateway and trader gateway use separate loopback listeners. Supplier invitations scope access to a commission and a wallet. The signer clients inspect and sign prepared transactions locally. The gateway broadcasts the signed bytes. Chain authority comes from the wallet address and the contract state.

See [contract security and integration boundaries](../contracts/docs/SECURITY_AND_INTEGRATION.md) for the token assumptions, recovery controls and trust model.
