<script>
  import ArrowDownUp from '@lucide/svelte/icons/arrow-down-up';
  import { demoRequest, amounts, display, short } from './client.js';
  let { market, env, actor, onPrepare } = $props();
  let side = $state('sell'),
    amount = $state('1'),
    quote = $state(null),
    comparison = $state(null);
  let busy = $state(false),
    comparing = $state(false),
    error = $state(''),
    refError = $state('');
  let serial = 0;
  let input = $derived(side === 'sell' ? market.symbol : market.quoteSymbol);
  let output = $derived(side === 'sell' ? market.quoteSymbol : market.symbol);
  const invalidate = () => {
    serial++;
    quote = null;
    comparison = null;
    error = '';
    refError = '';
    busy = false;
    comparing = false;
  };
  async function price() {
    invalidate();
    const run = serial;
    busy = true;
    try {
      const units = amounts(amount, side === 'sell' ? market.assetDecimals : market.quoteDecimals);
      const result = await demoRequest('quote', {
        env,
        market: market.id,
        wallet: actor,
        direction: side,
        amount: units,
      });
      if (run === serial) quote = result.quote;
    } catch (e) {
      if (run === serial) error = e.message;
    } finally {
      if (run === serial) busy = false;
    }
  }
  async function compare() {
    const run = serial;
    comparing = true;
    refError = '';
    try {
      const result = await demoRequest('reference', { env, market: market.id, side, amount });
      if (run === serial) comparison = result;
    } catch (e) {
      if (run === serial) refError = e.message;
    } finally {
      if (run === serial) comparing = false;
    }
  }
  function review(q) {
    onPrepare('trade', {
      direction: side,
      amount: q.amountIn,
      minOutput: q.minOutput,
      ...(q.requestedAmount ? { requestedAmount: q.requestedAmount } : {}),
      ...(q.originalMinimumOut ? { originalMinimumOut: q.originalMinimumOut } : {}),
    });
  }
</script>

<section class="panel" data-tour="demo-trader-panel">
  <div class="panel-title">
    <div>
      <small>Trader</small>
      <h2>Price an order</h2>
    </div>
    <ArrowDownUp size={24} />
  </div>
  <div class="tabs">
    {#each ['sell', 'buy'] as dir}<button
        class:chosen={dir === side}
        aria-pressed={side === dir}
        onclick={() => {
          side = dir;
          invalidate();
        }}>{dir === 'sell' ? 'Sell' : 'Buy'} {market.symbol}</button
      >{/each}
  </div>
  <form
    onsubmit={(e) => {
      e.preventDefault();
      price();
    }}
  >
    <label
      >You pay in {input}<input
        type="text"
        inputmode="decimal"
        bind:value={amount}
        oninput={invalidate}
        required
      /></label
    >
    <p class="muted">
      Wallet balance · {display(
        side === 'sell' ? market.balances.actor.asset : market.balances.actor.quote,
        side === 'sell' ? market.assetDecimals : market.quoteDecimals,
        8,
      )}
      {input}
    </p>
    <button class="primary" data-tour="demo-quote" disabled={busy}
      >{busy ? 'Reading pool…' : 'Get quote'}</button
    >
  </form>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if quote}
    <div class="quote-result" data-tour="demo-quote-result" aria-live="polite">
      {#if quote.status === 'cap-limited'}
        <h3>The issuer’s cap limits this sale</h3>
        <p>
          Available quote outflow is {display(quote.remainingOutflow, market.quoteDecimals)}
          {market.quoteSymbol}.
        </p>
        {#if quote.capOffer}{@const q = quote.capOffer}
          <p>
            Sell {display(q.amountIn, q.inputDecimals, 10)}
            {input} for an estimated <strong>{display(q.amountOut, q.outputDecimals, 10)} {output}</strong>.
            You keep {display(q.unfilledAmount, q.inputDecimals, 10)}
            {input}.
          </p>
          <button class="primary" onclick={() => review(q)}>Review smaller sale</button>{:else}<p>
            No eligible smaller fill was found.
          </p>{/if}
      {:else}
        <small>Estimated proceeds</small><strong class="large-number"
          >{display(quote.amountOut, quote.outputDecimals, 10)} {output}</strong
        >
        <dl class="facts">
          <div>
            <dt>Minimum received</dt>
            <dd>{display(quote.minOutput, quote.outputDecimals, 10)} {output}</dd>
          </div>
          <div>
            <dt>Recipient</dt>
            <dd>{short(actor)}</dd>
          </div>
          <div>
            <dt>Expires</dt>
            <dd>{new Date(quote.deadline * 1000).toLocaleTimeString()}</dd>
          </div>
          <div>
            <dt>Source</dt>
            <dd>Daiboon v4 · block {quote.blockNumber}</dd>
          </div>
        </dl>
        <button class="primary" onclick={() => review(quote)}>Review order</button>
      {/if}
    </div>
    {#if env !== 'sepolia'}<button class="quiet" disabled={comparing} onclick={compare}
        >{comparing ? 'Reading venue…' : 'Compare with fork reference'}</button
      >
      {#if comparison}<p>
          {comparison.venue} quoted <strong>{comparison.outputAmount} {output}</strong> for {comparison.inputAmount}
          {input} at the fork pin.
        </p>{/if}{#if refError}<p role="status">{refError}</p>{/if}{/if}
  {/if}
</section>
