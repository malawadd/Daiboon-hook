# Opt-in liquidity band and service bonuses

An issuer can commission a banded market using the banded factory profile. Its vault includes the band’s lower tick, upper tick and minimum liquidity in the terms accepted by both the primary and standby. The standard factory and existing V14 markets use the original vault. [Register a market](issuer-market-registration.md) · [Banded vault](../contracts/src/BandedIssuerVault.sol)

## Choose the band

Choose tick-spacing-aligned bounds inside the vault’s permitted range and a liquidity floor within its total liquidity limit. The upper tick is excluded. The check adds the vault’s positions across the whole band, so an in-range position at the current price cannot cover an internal gap elsewhere. A rebalance can remove and replace positions in one plan as long as the final positions meet the floor. The check also applies to direct position changes and fee-only actions. The standby inherits the same check at activation. [Operator and standby coverage](../contracts/test/BindingMandate.t.sol)

Seed enough liquidity for the agreed band after launch. The issuer can move or recall inventory below the floor and close the positions while paused. A provider can restore a depleted band with a valid rebalance when the pool is operating. The hook continues to apply the issuer’s net quote-outflow cap, and a holder still needs an acceptable price and available liquidity. [Pool policy](../contracts/src/MandateHook.sol) · [Issuer and holder tests](../contracts/test/BindingMandate.t.sol)

## Offer a service bonus

Deploy `ServicePerformanceEscrow` with the banded vault address. The issuer approves and funds this escrow in the pool’s quote token. The regular service agreement and standby compensation use the existing time-based escrow. A bonus offer selects the active operator’s epoch, address and accepted vault terms hash, and reserves `windowCount × bonusPerWindow` in the performance escrow. [Performance escrow](../contracts/src/ServicePerformanceEscrow.sol) · [Time-based escrow](../contracts/src/ServiceEscrow.sol)

Before opening the first window, agree to the following terms.

- Freeze the service criteria and store their digest in `evidenceCriteria`. Record the orders, size and minimum proceeds, the entry point, when to check delivery, and how to handle issuer instructions, pauses or cap exhaustion.
- Set `firstWindow`, `windowDuration`, `windowCount` and `reportingDeadline` in Unix seconds, except the count. Consecutive windows have the same duration. The deadline is after the final window ends.
- Set `bonusPerWindow` in quote-token base units. Set `verifier` to a separately trusted address, or use the zero address to require the issuer and provider to agree on both the outcome and evidence digest.
- Have the named active provider review the offer and call `acceptOffer` with its `termsHash`. One performance schedule can be accepted per epoch in this escrow. The issuer can withdraw an unaccepted offer, and anyone can clear it after its first window starts.

After the window ends, use `attest` to record the evidence digest and one of four outcomes. Identical dual attestations or the agreed verifier’s attestation finalize the outcome. Retain the evidence preimage alongside the export so that a reviewer can reproduce its digest. [Settlement and attestation tests](../contracts/test/ServicePerformanceEscrow.t.sol)

- **Met** earns the agreed bonus. The entire window must fit within the named provider’s active epoch and underlying time agreement. Attestors verify actual delivery against the signed criteria.
- **Missed** records an applicable service requirement the provider failed to meet. The unused bonus becomes refundable.
- **Excused** records an agreed exception such as an issuer-directed pause, exhausted issuer cap, or a handover that cut the service window short. The unused bonus becomes refundable.
- **Unknown** records insufficient or disputed evidence. It earns no bonus. After the reporting deadline, anyone can close reporting to mark unresolved windows unknown and release their reservations.

Authority and payment follow the epoch. A former provider can collect a met bonus for a full window that ended before handover or cancellation. A window cut short by handover or cancellation cannot be marked met. The provider can claim settled bonuses and vested time-based pay separately. The issuer can refund unreserved funds without affecting those claims. The contract checks who attested and whether the window fits the recorded span. Attestors are responsible for classifying price, liquidity, pause, cap and registry or terms changes from the evidence. [Handover and cancellation assertions](../contracts/test/ServicePerformanceEscrow.t.sol)

## Prepare an unsigned attestation

For the desk’s holder check, create a `CRITERIA.json` with schema `daiboon.holder-bonus-criteria.v1`. Use the registered `network`, `pool_id`, `router`, `wallet`, `direction`, `token_in`, `token_out`, `requested_in` and `minimum_out`. Specify `sample_count` as an integer from 2 to 12. Amounts are decimal strings in token base units. Include the other service and exception rules in this same document so their wording is covered by the digest. Run `criteria` to obtain the digest for the offer’s `evidenceCriteria`, and retain the exact criteria object with the offer.

Once the provider has accepted, save `OFFER.json` with `chainId`, `escrow`, `offerId`, `windowIndex`, `termsHash` and the original `criteria` object. `termsHash` is the performance escrow’s offer hash. A window index starts at zero. In the desk, use **Sample holder coverage** and **Download period evidence** for blocks within that window. Set `DAIBOON_PERFORMANCE_RPC` to the RPC for the offer, and run the commands from the repository root. [Unsigned encoder and decoder](../contracts/scripts/bonus-attestation.mjs)

```sh
node contracts/scripts/bonus-attestation.mjs criteria CRITERIA.json
node contracts/scripts/bonus-attestation.mjs encode holder-coverage-window.json OFFER.json met > ATTESTATION.json
node contracts/scripts/bonus-attestation.mjs decode ATTESTATION.json
```

The encoder checks the export’s original preimage and digest, the accepted offer’s scope and deadline, the sample block hashes and timestamps, and the provider span and sampled execution amounts for `met`. It returns the unsigned calldata and named attestors. The desk export samples payer-specific simulations at the selected blocks. Those samples give attestors evidence about the selected order and blocks. Coverage between samples and actual wallet settlement call for corresponding evidence if the agreed criteria require them. [CLI validation tests](../contracts/scripts/bonus-attestation.test.mjs)

## Local comparison

The Foundry fixture matched the initial balances, liquidity, fee and hook allowance. Gas figures are measured around the named calls inside Forge. They exclude transaction overhead and reflect the fixture’s storage access pattern. [Matched Solidity fixture](../contracts/test/BindingMandate.t.sol)

- A compliant two-range rebalance took **607,902 gas** in the standard vault and **613,988 gas** in the banded vault, an increase of **6,086**. Both subsequent holder calls used **168,552 gas** and paid **34.846927 quote** for **35 asset**.
- After an operator proposed a band gap, the standard vault accepted the move and paid **1,484.400396 quote** on the first sale of **1,500 asset**. It refused the follow-up within the price boundary, leaving the holder’s balances unchanged. The banded vault rejected the gap, retained its prior depth and paid **1,488.081911** and **1,473.392191 quote** on the two sales against a **1,400 quote** minimum.
- A passive reserve with the same deployed balances protected the same holder after handover and paid **1,488.081911 quote** in both designs. The reserve kept its range under issuer control and spent **58,394 gas** on standby activation. The banded vault spent **149,052 gas**, including the operator epoch record used for bonus attribution. The banded approach allows the provider to reallocate the protected depth within the signed constraints.
- After a matched sale of **1,500 asset**, a pause cost **3,031 gas** on either arm and stopped the next order without debiting the holder. Closing all positions cost **98,503 gas** in the standard vault and **98,591 gas** in the banded vault. The issuer withdrew **101,499.999998 asset** and **98,511.918088 quote** in both cases.
- The bonus test funds **500 quote**, pays **50 quote** for a window supported by a settled order and matching attestations, and refunds **450 quote** after missed, excused and unknown outcomes. A repeat claim pays zero. A separate verifier test pays the old and new providers for their own full windows and preserves the former provider’s time-based claim. [Bonus and refund assertions](../contracts/test/ServicePerformanceEscrow.t.sol)

```sh
npm --prefix contracts test -- --match-contract 'BindingMandateTest|ServicePerformanceEscrowTest' -vv
```
