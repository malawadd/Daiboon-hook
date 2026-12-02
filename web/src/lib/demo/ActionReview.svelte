<script>
  import { onMount } from 'svelte';
  import { short, display } from './client.js';
  let { ticket, context, market, onClose, onConfirm, onNext, onEvidence, busy, error } = $props();
  let dialog;
  onMount(() => {
    dialog.showModal();
  });
  let p = $derived(ticket.prepared ?? {}),
    outcome = $derived(ticket.outcome);
  let settlement = $derived(outcome?.result?.settlement);
  let terms = $derived(p.issueRequest);
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="review-heading"
  oncancel={(e) => {
    e.preventDefault();
    if (!busy) onClose();
  }}
>
  <small>{context}</small>
  <h2 id="review-heading">
    {outcome?.stage === 'confirmed'
      ? 'Transaction confirmed'
      : outcome?.stage === 'submitted'
        ? 'Waiting for confirmation'
        : outcome?.stage === 'reverted'
          ? 'Transaction reverted'
          : p.complete
            ? 'Step complete'
            : 'Review transaction'}
  </h2>
  <p>
    {p.label ??
      (p.complete
        ? 'The current chain state satisfies this step.'
        : 'Reconcile the signed transaction with the selected network.')}
  </p>
  {#if p.transaction}<dl class="facts">
      <div>
        <dt>Signing wallet</dt>
        <dd>{short(p.transaction.from)}</dd>
      </div>
      <div>
        <dt>Destination</dt>
        <dd>{p.transaction.to ? short(p.transaction.to) : 'Contract deployment'}</dd>
      </div>
    </dl>{/if}
  {#if p.quote}<p>
      You pay <b>{display(p.quote.amountIn, p.quote.inputDecimals, 12)} {p.quote.inputSymbol}</b>. Minimum
      received <b>{display(p.quote.minOutput, p.quote.outputDecimals, 12)} {p.quote.outputSymbol}</b>.
    </p>{/if}
  {#if p.steps}<p>Issuance step {p.step + 1} of {p.steps}</p>{/if}
  {#if terms && market}<dl class="facts">
      <div>
        <dt>Trading inventory</dt>
        <dd>
          {display(terms.assetInventory, 6)}
          {terms.symbol} + {display(terms.quoteInventory, market.quoteDecimals)}
          {market.quoteSymbol}
        </dd>
      </div>
      <div>
        <dt>Service compensation</dt>
        <dd>{display(terms.serviceBudget, market.quoteDecimals)} {market.quoteSymbol}</dd>
      </div>
      <div>
        <dt>Net quote outflow cap</dt>
        <dd>{display(terms.flowBudget, market.quoteDecimals)} {market.quoteSymbol}</dd>
      </div>
      <div>
        <dt>Primary supplier</dt>
        <dd>{short(p.draft?.mandate?.operator ?? terms.operator)}</dd>
      </div>
      <div>
        <dt>Standby supplier</dt>
        <dd>{short(p.draft?.mandate?.standby ?? terms.standby)}</dd>
      </div>
    </dl>{/if}
  {#if !outcome && p.action === 'handover' && p.standby}<p>
      From {short(market?.vault.operator)} to {short(p.standby)} on pool {short(market?.poolId)}.
    </p>{/if}
  {#if p.action === 'fee' && ticket.req?.fee != null}<p>Requested LP fee · {ticket.req.fee / 10000}%</p>{/if}
  {#if p.action === 'claim' && p.amount}<p>
      Vested at preview · {display(p.amount, market?.quoteDecimals)}
      {market?.quoteSymbol}
    </p>{/if}
  {#if settlement && p.quote}<p>
      Wallet settlement · {display(settlement.amountIn, p.quote.inputDecimals, 12)}
      {p.quote.inputSymbol} paid · {display(settlement.amountOut, p.quote.outputDecimals, 12)}
      {p.quote.outputSymbol} received.
    </p>{/if}
  {#if outcome?.hash}<p class="hash">{outcome.hash}</p>{/if}
  {#if error}<p role="alert">{error}</p>{/if}
  <div class="action-row">
    {#if !outcome && !p.complete}<button class="primary" disabled={busy} onclick={onConfirm}
        >{busy ? 'Submitting…' : 'Confirm transaction'}</button
      >
    {:else if outcome?.stage === 'submitted'}<button class="primary" disabled={busy} onclick={onConfirm}
        >Check confirmation</button
      >
    {:else if outcome?.stage === 'confirmed'}
      {#if ticket.more}<button class="primary" disabled={busy} onclick={onNext}>Review next step</button>{/if}
      <button onclick={onEvidence}>View receipt</button>
    {/if}
    <button disabled={busy} onclick={onClose}>{outcome || p.complete ? 'Close' : 'Cancel'}</button>
  </div>
  {#if p.transaction}<details>
      <summary>Transaction data</summary>
      <pre>{JSON.stringify(p.transaction, null, 2)}</pre>
    </details>{/if}
</dialog>

<style>
  dialog {
    position: fixed;
    inset: 0;
    margin: auto;
    width: min(530px, calc(100vw - 2rem));
    max-height: 85dvh;
    overflow: auto;
    border: 1px solid #bfae9b;
    border-radius: 12px;
    padding: 1.8rem;
    background: #fffaf1;
    color: #30271f;
    box-shadow: 0 22px 70px #20150f36;
  }
  dialog::backdrop {
    background: #291e185f;
  }
  h2 {
    font: 2.25rem var(--serif);
    margin: 0.4rem 0;
  }
  .hash,
  pre {
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    font: 0.8rem var(--mono);
  }
  details {
    margin-top: 1rem;
  }
</style>
