<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import { compact, number, observed, statusOf, urlFor, type Chain, type Location } from './model';

  let { chains, location }: { chains: Chain[]; location: Location } = $props();
  const metrics = [
    { key: 'documentedHooks', label: 'Documented contracts' },
    { key: 'hooks', label: 'Pool-linked hooks' },
    { key: 'swaps', label: 'Hooked swaps' },
  ] as const;
  let metric = $state<(typeof metrics)[number]['key']>('documentedHooks');
  let displayed = $derived([...chains].sort((left, right) => left.name.localeCompare(right.name)));
  let max = $derived(Math.max(1, ...chains.map((chain) => chain[metric] ?? 0)));
  let current = $derived(metrics.find((item) => item.key === metric) || metrics[0]);
</script>

<section class="dash-panel atlas" aria-label="Chain atlas">
  <div class="dash-panel-head">
    <div>
      <p class="dash-kicker">ACROSS NETWORKS</p>
      <h2>Chain atlas</h2>
    </div>
    <div class="trend-metrics" role="group" aria-label="Atlas metric">
      {#each metrics as item (item.key)}
        <button type="button" aria-pressed={item.key === metric} onclick={() => metric = item.key}>{item.label}</button>
      {/each}
    </div>
  </div>
  {#if displayed.length}
    <div class="atlas-field">
      {#each displayed as chain (chain.chainId)}
        {@const status = statusOf(metric === 'swaps' ? chain.activity || {} : chain.discovery || chain)}
        {@const value = observed(chain[metric], metric === 'documentedHooks' || status.tone === 'complete')}
        <a
          class="atlas-network"
          data-tone={status.tone}
          data-current={String(chain.chainId) === location.params.chain}
          aria-label={`${chain.name}, ${value == null ? 'count unavailable' : `${number(value)} ${current.label.toLowerCase()}`}, ${status.label}`}
          href={urlFor(location, { view: 'directory', chain: chain.chainId, address: null, cursor: null, q: null, scope: metric === 'documentedHooks' ? null : metric === 'swaps' ? 'active' : 'attached' })}
        >
          <span class="atlas-network-id" aria-hidden="true">{chain.chainId}</span>
          <ArrowUpRight class="atlas-arrow" size={15} aria-hidden="true" />
          <span class="atlas-bubble" aria-hidden="true">
            <span class="atlas-bubble-core" style:--size={value == null || value === 0 ? 0 : Math.min(100, Math.sqrt(value / max) * 100)}></span>
            <strong>{compact(value)}</strong>
          </span>
          <span class="atlas-network-label">{chain.name}</span>
          <span class="atlas-status">{status.tone === 'complete' ? 'Indexed' : status.label}</span>
        </a>
      {/each}
    </div>
    <div class="atlas-legend"><span><i></i>{current.label}, scaled by area</span><span class="dash-gap-key">Coverage awaiting data or partial</span></div>
  {:else}
    <p class="dash-empty">Chain observations are unavailable.</p>
  {/if}
</section>
