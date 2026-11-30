<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Clock3 from '@lucide/svelte/icons/clock-3';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import {
    bucketCoverage, count, coverageLabel, coverageStatus, displayNumber, kinds, rangeLabel, stamp, tickLabel,
    type BucketSelection, type Kind, type Market, type Window,
  } from './model';

  let { markets, bins, window, kind, selection, focusedMarket, relationship, onSelect, onMarket }: {
    markets: Market[];
    bins: Window[];
    window: Window | null;
    kind: Kind | '';
    selection: BucketSelection | null;
    focusedMarket: string;
    relationship: string;
    onSelect: (selection: BucketSelection) => void;
    onMarket: (id: string) => void;
  } = $props();

  let tabMarkers = $state<Record<string, number>>({});

  const axis = $derived.by(() => {
    if (!window || !bins.length) return [];
    const steps = Math.min(4, Math.max(1, bins.length - 1));
    return Array.from({ length: steps + 1 }, (_, i) => ({
      offset: i / steps,
      label: tickLabel(Math.round(window.from + (window.to - window.from) * i / steps), window),
    })).filter((point, i, all) => i === 0 || all[i - 1].label !== point.label);
  });
  const unit = $derived(window && window.to - window.from < 86_400_000 ? 'Time (UTC)' : 'Date (UTC)');

  function move(event: KeyboardEvent, market: string, position: number) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const current = event.currentTarget as HTMLButtonElement;
    const markers = Array.from(current.closest('.mh-lane-track')?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    const index = markers.findIndex((marker) => Number(marker.dataset.position) === position);
    if (index < 0) return;
    event.preventDefault();
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? markers.length - 1 :
      Math.max(0, Math.min(markers.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)));
    const next = markers[target];
    if (next) {
      tabMarkers[market] = Number(next.dataset.position);
      next.focus();
    }
  }
</script>

{#if markets.length && bins.length}
  <div class="mh-plot" style:--bins={bins.length}>
    <div class="mh-axis">
      <div class="mh-axis-label">Market</div>
      <div class="mh-time-axis" aria-hidden="true">
        {#each axis as point (point.offset)}
          <span style:left={`${point.offset * 100}%`} data-edge={point.offset === 0 ? 'first' : point.offset === 1 ? 'last' : undefined}>{point.label}</span>
        {/each}
      </div>
      <span class="mh-sr" aria-hidden="true">{unit}</span>
    </div>
    <div class="mh-lanes">
      {#each markets as market (market.id)}
        {@const coverage = coverageStatus(market.coverage)}
        {@const marketRelationship = market.relationships?.filter((item) => item.id === relationship).map((item) => item.role).filter(Boolean).join(', ')}
        {@const recordCount = count(market.totals, kind)}
        {@const firstMarker = market.series?.findIndex((bucket) => count(bucket?.counts, kind)) ?? -1}
        {@const selectedMarker = selection?.market === market.id ? bins.findIndex((bin) => selection.from === bin.from && selection.to === bin.to) : -1}
        {@const tabMarker = bins[tabMarkers[market.id]] ? tabMarkers[market.id] : selectedMarker >= 0 ? selectedMarker : firstMarker}
        <div class="mh-lane" data-focused={Boolean(focusedMarket === market.id || selection?.market === market.id)}>
          <button class="mh-lane-label" type="button" aria-label={`Browse records for ${market.label}`} onclick={() => onMarket(market.id)}>
            <span><strong>{market.label}</strong><small>{marketRelationship || `${displayNumber(recordCount)} ${recordCount === 1 ? 'record' : 'records'}`}</small></span>
            <ChevronRight size={13} aria-hidden="true" />
          </button>
          <div class="mh-lane-track" role="group" aria-label={`${market.label} timeline, ${coverageLabel(market.coverage)}`}>
            {#each axis as point (point.offset)}
              <i class="mh-grid-line" style:left={`${point.offset * 100}%`} aria-hidden="true"></i>
            {/each}
            {#each bins as bin, i (bin.from)}
              {@const bucket = market.series?.[i]}
              {@const activity = count(bucket?.counts, kind)}
              {@const gap = bucketCoverage(bucket, market.coverage)}
              {@const isSelected = selection?.market === market.id && selection.from === bin.from && selection.to === bin.to}
              {@const bucketLabel = activity ? `${displayNumber(activity)} ${activity === 1 ? 'record' : 'records'}${gap ? ' · ' + gap : ''}` : gap || 'Quiet period'}
              <div class="mh-plot-slot" data-gap={Boolean(gap)}>
                <button class="mh-marker" data-position={i} data-active={isSelected}
                  aria-pressed={isSelected} tabindex={(tabMarker === -1 ? i === 0 : tabMarker === i) ? 0 : -1}
                  aria-label={`${market.label}, ${bucketLabel}, ${stamp(bin.from, true)} to ${stamp(bin.to, true)} UTC`}
                  title={`${rangeLabel(bin)} · ${bucketLabel}`}
                  type="button" onclick={() => onSelect({ market: market.id, ...bin })} onkeydown={(event) => move(event, market.id, i)}>
                  {#if activity > 0}
                    <span class="mh-mark-stack" style:--mark-height={`${Math.min(34, 11 + Math.log2(activity) * 4.3)}px`} aria-hidden="true">
                      {#each kinds as item (item.id)}
                        {@const amount = bucket?.counts?.[item.id] ?? 0}
                        {#if amount && (!kind || kind === item.id)}<i data-kind={item.id} style:flex-grow={Math.sqrt(amount)}></i>{/if}
                      {/each}
                    </span>
                  {:else}<i class="mh-quiet" aria-hidden="true"></i>{/if}
                </button>
              </div>
            {/each}
          </div>
          <span class="mh-coverage-icon" title={coverageLabel(market.coverage)}>
            {#if coverage !== 'complete'}<TriangleAlert size={13} /><span class="mh-sr">{coverageLabel(market.coverage)}</span>{/if}
          </span>
        </div>
      {/each}
    </div>
  </div>
{:else}
  <div class="mh-plot-empty"><Clock3 size={25} strokeWidth={1.4} /><p>{markets.length ? 'No dated records in this range.' : 'No markets in this scope.'}</p></div>
{/if}
