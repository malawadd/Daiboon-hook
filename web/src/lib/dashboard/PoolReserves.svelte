<script lang="ts">
  import { onDestroy } from 'svelte';
  import { amount, block, short, timestamp } from './model';

  type Currency = { address: string; amountRaw: string; decimals: number | null; symbol: string | null };
  type HookReserves =
    | { state: 'not-applicable' | 'unknown'; status: string }
    | { state: 'self-reported'; status: string; provider: string; amount0Raw: string; amount1Raw: string; effective0Raw: string; effective1Raw: string };
  type Snapshot = {
    state: 'verified';
    asOf: { blockNumber: number; blockHash: string; timestamp: number; binding: 'block-hash' | 'finalized-number' };
    source: { rpc: string; lens: string; url: string };
    currency0: Currency; currency1: Currency; activeLiquidity: string; sqrtPriceX96: string; tick: number;
    hasCustomAccounting: boolean; hookReserves: HookReserves;
  };
  type Result = Snapshot | { state: 'unavailable' | 'unsupported'; reason: string };

  let { id, snapshot, initializationBlock }: { id: string; snapshot?: string; initializationBlock?: number | string } = $props();
  let initializeAt = $derived(Number(initializationBlock));
  let canPinInitialization = $derived(Number.isSafeInteger(initializeAt) && initializeAt > 0);
  let snapshotBlock = $state<'latest' | 'initialization'>('latest');
  let result = $state<Result>();
  let pending = $state(false);
  let controller: AbortController | undefined;
  onDestroy(abortRead);

  const statusText: Record<string, string> = {
    NOT_SUPPORTED: 'The hook does not report URC-3 reserves.',
    INVALID_PROVIDER: 'The hook’s reserves provider could not be validated.',
    CALL_FAILED: 'The hook’s reserve read failed.',
    INVALID_RESPONSE: 'The hook’s reserves response could not be validated.',
    INSUFFICIENT_GAS: 'The hook’s reserves query exceeded the read budget.',
  };

  function abortRead() {
    controller?.abort();
    controller = undefined;
  }

  function selectSnapshot() {
    abortRead();
    pending = false;
    result = undefined;
  }

  async function load() {
    if (pending) return;
    const request = new AbortController();
    controller = request;
    pending = true;
    result = undefined;
    try {
      const query = new URLSearchParams({ view: 'evidence', id, reserves: '1' });
      if (snapshot) query.set('snapshot', snapshot);
      if (snapshotBlock === 'initialization' && canPinInitialization) query.set('block', String(initializeAt));
      const response = await fetch(`/api/dashboard?${query}`, { signal: request.signal, headers: { accept: 'application/json' } });
      const payload = await response.json().catch(() => null);
      if (controller !== request) return;
      if (!response.ok || !payload?.reserves) throw Error(typeof payload?.error === 'string' ? payload.error : 'Reserve evidence is unavailable.');
      result = payload.reserves.state ? payload.reserves : {
        state: 'unavailable', reason: payload.reserves.reason || 'No pool reserves snapshot is retained for this edition.',
      };
    } catch (error) {
      if (controller !== request) return;
      result = { state: 'unavailable', reason: error instanceof Error ? error.message : 'Reserve evidence is unavailable.' };
    } finally {
      if (controller === request) {
        controller = undefined;
        pending = false;
      }
    }
  }

  const isNative = (currency: Currency) => /^0x0{40}$/.test(currency.address);
  const currencyName = (currency: Currency) => currency.symbol ?? (isNative(currency) ? 'Native currency' : short(currency.address));
  const reservesAmount = (token: Currency, amountRaw = token.amountRaw) => amount({ amountRaw, decimals: token.decimals });
</script>

<section class="dash-panel evidence-panel" aria-label="Pool reserves">
  <div class="dash-panel-head">
    <div><h2>Pool reserves</h2></div>
    <div class="reserve-controls">
      {#if canPinInitialization}
        <label class="reserve-select">
          <span>Snapshot block</span>
          <select bind:value={snapshotBlock} onchange={selectSnapshot}>
            <option value="latest">Latest finalized</option>
            <option value="initialization">At initialization</option>
          </select>
        </label>
      {/if}
      <button class="dash-small-button" type="button" onclick={load} disabled={pending}>
        {pending ? 'Reading reserves…' : result?.state === 'unavailable' ? 'Retry reserves' : 'Read pool reserves'}
      </button>
    </div>
  </div>
  {#if pending}
    <p class="dash-muted raw-status" role="status">{snapshotBlock === 'initialization' ? 'Checking the initialization block.' : 'Checking the latest finalized state.'}</p>
  {:else if result?.state === 'verified'}
    <div class="dash-muted raw-status reserve-summary" role="status">
      <strong>{snapshotBlock === 'initialization' ? 'End of initialization block' : 'Latest finalized snapshot'}</strong>
      <span>Block {block(result.asOf.blockNumber)} · {timestamp(result.asOf.timestamp)}</span>
      <p>Core liquidity principal across all price ranges.</p>
    </div>
    <dl class="evidence-fields">
      {#each [result.currency0, result.currency1] as currency (currency.address)}
        <div><dt>{currencyName(currency)}</dt><dd>{reservesAmount(currency)}
          {#if currency.symbol && !isNative(currency)}<span class="dash-muted" title={currency.address}> · {short(currency.address)}</span>{/if}
        </dd></div>
      {/each}
      <div><dt>Active core liquidity</dt><dd>{result.activeLiquidity} <span class="dash-muted">liquidity units</span></dd></div>
      {#if result.hookReserves.state === 'unknown'}
        <div><dt>Hook reserves</dt><dd>Unknown. {statusText[result.hookReserves.status] ?? ''}</dd></div>
      {:else if result.hookReserves.state === 'self-reported'}
        <div><dt>Hook reserves</dt><dd>Self-reported by {result.hookReserves.status === 'DIRECT' ? 'the hook' : 'a designated provider'} ({short(result.hookReserves.provider)})</dd></div>
        <div><dt>Reported assets</dt><dd>{reservesAmount(result.currency0, result.hookReserves.amount0Raw)} {currencyName(result.currency0)} · {reservesAmount(result.currency1, result.hookReserves.amount1Raw)} {currencyName(result.currency1)}</dd></div>
        <div><dt>Reported swappable</dt><dd>{reservesAmount(result.currency0, result.hookReserves.effective0Raw)} {currencyName(result.currency0)} · {reservesAmount(result.currency1, result.hookReserves.effective1Raw)} {currencyName(result.currency1)}</dd></div>
      {/if}
    </dl>
    {#if result.activeLiquidity === '0' && (result.currency0.amountRaw !== '0' || result.currency1.amountRaw !== '0')}
      <p class="dash-muted raw-status reserve-note">The core has reserves outside its active price range.</p>
    {/if}
    {#if result.hasCustomAccounting}
      <p class="dash-muted raw-status reserve-note">This hook can account for assets outside the core curve. Core reserves give an approximate view of swap depth.</p>
    {/if}
    <details class="raw-receipt reserve-proof">
      <summary>Reserve source and raw units</summary>
      <dl class="evidence-fields">
        <div><dt>Snapshot timestamp</dt><dd>{timestamp(result.asOf.timestamp)}</dd></div>
        <div><dt>Snapshot block hash</dt><dd>{result.asOf.blockHash}</dd></div>
        <div><dt>Block binding</dt><dd>{result.asOf.binding === 'block-hash' ? 'Canonical block hash' : 'Finalized number with a block-hash check'}</dd></div>
        <div><dt>Source</dt><dd><a href={result.source.url} target="_blank" rel="noreferrer">Uniswap ReservesLens</a> via {result.source.rpc}</dd></div>
        <div><dt>ReservesLens</dt><dd>{result.source.lens}</dd></div>
        <div><dt>Currency 0</dt><dd>{result.currency0.address}<br />{result.currency0.amountRaw} raw units</dd></div>
        <div><dt>Currency 1</dt><dd>{result.currency1.address}<br />{result.currency1.amountRaw} raw units</dd></div>
        <div><dt>Square root price (Q64.96)</dt><dd>{result.sqrtPriceX96}</dd></div>
        <div><dt>Tick</dt><dd>{result.tick}</dd></div>
      </dl>
    </details>
  {:else if result}
    <p class="dash-muted raw-status" role="status">{result.reason}</p>
  {/if}
</section>

<style>
  .reserve-controls, .reserve-select { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .reserve-select { color: var(--muted); font-size: 13px; font-weight: 640; }
  .reserve-select select { min-height: 32px; padding: 5px 8px; border: 1px solid var(--line); border-radius: 4px; color: var(--ink); background: var(--panel); }
  .reserve-summary { display: flex; flex-wrap: wrap; column-gap: 8px; row-gap: 3px; }
  .reserve-summary strong { color: var(--ink); }
  .reserve-summary p { flex-basis: 100%; margin: 0; }
  .reserve-note { padding-top: 8px; padding-bottom: 4px; margin: 0; }
  .reserve-proof { border-top: 1px solid var(--line); }
</style>
