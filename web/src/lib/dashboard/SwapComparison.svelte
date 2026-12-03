<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import { onDestroy } from 'svelte';
  import { apiFor, evidenceLink, number, type DashboardData, type Location } from './model';

  let { initial, location }: { initial?: DashboardData['comparison']; location: Location } = $props();
  let loaded = $state<DashboardData['comparison']>();
  let comparison = $derived(loaded ?? (initial?.criteria ? initial : undefined));
  let pending = $state(false);
  let error = $state('');
  let controller: AbortController | undefined;
  onDestroy(() => controller?.abort());

  async function compare() {
    if (pending) return;
    const request = new AbortController();
    controller = request;
    error = '';
    pending = true;
    try {
      const endpoint = new URL(apiFor(location), window.location.origin);
      endpoint.searchParams.set('view', 'comparison');
      endpoint.searchParams.delete('comparison');
      const response = await fetch(endpoint, {signal: request.signal, headers: {accept: 'application/json'}});
      const payload = await response.json();
      if (!response.ok || !payload.comparison?.criteria) throw Error(payload.error || payload.comparison?.reason || 'The index could not compare this selection.');
      loaded = payload.comparison;
    } catch (failure) {
      if (!request.signal.aborted) error = failure instanceof Error ? failure.message : 'Comparison unavailable.';
    } finally {
      if (!request.signal.aborted) pending = false;
    }
  }

  function basisPoints(value: string | number | null) {
    if (value == null || !Number.isFinite(Number(value))) return '—';
    const rate = Number(value);
    return `${rate > 0 ? '+' : ''}${number(rate)} bps`;
  }
</script>

<section class="dash-panel swap-evidence" aria-label="Matched core swap comparison">
  <div class="dash-panel-head"><div><p class="dash-kicker">MATCHED SWAP SAMPLES</p><h2>Core swap rate comparison</h2></div></div>
  {#if comparison}
  <p class="comparison-method">Compares currency1 per currency0 from PoolManager logs. Matches use the same pair and direction within {comparison.criteria.minutes} minutes, with currency0 amounts within {comparison.criteria.sizeTolerancePercent}% and active liquidity within {comparison.criteria.maxLiquidityMultiple}×.</p>
  {#if comparison.limited}<p class="comparison-method">This period exceeds the comparison sample limit. Choose a shorter period to examine more of its swaps.</p>{/if}
  <dl class="fee-totals">
    <div><dt>Hook swap samples</dt><dd>{number(comparison.hookSamples)}</dd></div>
    <div><dt>No-hook swap samples</dt><dd>{number(comparison.controlSamples)}</dd></div>
    <div><dt>Matched sample pairs</dt><dd>{number(comparison.matched)}</dd></div>
    {#if comparison.matched > 0}<div><dt>Median relative rate difference · hook vs no-hook</dt><dd>{basisPoints(comparison.medianDifferenceBps)}</dd></div>{/if}
  </dl>
  {#if comparison.examples.length}
    <ul class="fee-group-list">
      {#each comparison.examples as example (example.hookEvent)}
        <li>
          <span><strong>{basisPoints(example.rateDifferenceBps)}</strong><small>{number(example.timeApartSeconds)} seconds apart</small></span>
          <span><strong>{number(example.hookFeePpm)} / {number(example.controlFeePpm)} ppm</strong><small>Core fee · hook / no-hook</small></span>
          <span class="comparison-links">
            <a class="dash-text-button" href={evidenceLink(location, example.hookEvent)}>Hook swap <ArrowUpRight size={14} /></a>
            <a class="dash-text-button" href={evidenceLink(location, example.controlEvent)}>No-hook swap <ArrowUpRight size={14} /></a>
          </span>
        </li>
      {/each}
    </ul>
  {:else}<p class="dash-empty">No comparable sampled pairs in this period.</p>{/if}
  {:else}
    <p class="comparison-method">Compare observed swap rates with hookless pools trading the same pair in this period.</p>
    <button class="dash-small-button" type="button" disabled={pending} onclick={compare}>{pending ? 'Matching swap records…' : 'Compare swap rates'}</button>
    {#if error}<p role="alert" class="dash-muted">{error}</p>{/if}
  {/if}
</section>
