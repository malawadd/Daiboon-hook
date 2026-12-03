<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import { aggregateSeries, compact, date, number, type Bucket, type DashboardData } from './model';

  let { series = [], range, onDate, scoped = false }: {
    series?: Bucket[]; range?: DashboardData['range']; onDate?: (bucket: Bucket) => void; scoped?: boolean;
  } = $props();

  const metrics = [
    { key: 'newHooks', label: 'New hooks' },
    { key: 'pools', label: 'Pool initializations' },
    { key: 'hookedSwaps', label: 'Hooked swaps' },
  ] as const;
  type Metric = (typeof metrics)[number]['key'];
  let chosen = $state<Metric | null>(null);
  let selected = $state<number | null>(null);
  let bars = $state<HTMLDivElement>();

  let displayed = $derived(scoped ? [metrics[2]] : metrics);
  let activeMetric = $derived(displayed.find((item) => item.key === chosen) || displayed[0]);
  let metric = $derived(activeMetric.key);
  let buckets = $derived(aggregateSeries(series.map(bucket => ({
    ...bucket,
    hookedSwaps: scoped ? bucket.swaps : bucket.hookedSwaps,
    coverage: (metric === 'hookedSwaps' ? bucket.attributionCoverage ?? bucket.activityCoverage : bucket.discoveryCoverage) ?? bucket.coverage ?? 'partial',
  })), range));
  const valueFor = (bucket: Bucket, key: Metric) => bucket[key] === 0 && bucket.coverage !== 'complete' ? null : bucket[key];
  let scale = $derived.by(() => {
    const max = Math.max(1, ...buckets.map((bin) => valueFor(bin, metric) ?? 0));
    const unit = 10 ** Math.floor(Math.log10(max));
    return Math.ceil(max / unit) * unit;
  });
  let current = $derived(selected !== null && buckets[selected] ? selected : Math.max(0, buckets.findLastIndex((bucket) => valueFor(bucket, metric) != null)));
  let reading = $derived(buckets[current]);
  let labelIndices = $derived.by(() => {
    const length = buckets.length;
    return Array.from(new Set([0, Math.floor((length - 1) / 3), Math.floor((length - 1) * 2 / 3), length - 1])).filter((index) => index >= 0);
  });

  function move(event: KeyboardEvent) {
    const index = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: buckets.length - 1 }[event.key];
    if (index === undefined) return;
    event.preventDefault();
    selected = Math.min(buckets.length - 1, Math.max(0, index));
    bars?.querySelector<HTMLButtonElement>(`[data-index="${selected}"]`)?.focus();
  }

  function bucketLabel(bucket: Bucket) {
    const value = valueFor(bucket, metric);
    const period = date(bucket.from) + (bucket.to && date(bucket.to) !== date(bucket.from) ? ` to ${date(bucket.to)}` : '');
    return `${period} UTC, ${value == null ? 'time coverage incomplete' : `${number(value)} ${activeMetric.label.toLowerCase()}${bucket.coverage === 'partial' ? ' observed, partial coverage' : ''}`}`;
  }
</script>

<section class="dash-panel trend" aria-label="Activity over time">
  <div class="dash-panel-head">
    <div>
      <p class="dash-kicker">ACTIVITY OVER TIME</p>
      <h2>Hook activity</h2>
    </div>
    <div class="trend-metrics" role="group" aria-label="Timeline metric">
      {#each displayed as item (item.key)}
        <button type="button" aria-pressed={item.key === metric} onclick={() => { chosen = item.key; selected = null; }}>{item.label}</button>
      {/each}
    </div>
  </div>
  {#if buckets.length}
    <div class="trend-scroll">
      <div class="trend-plot" style:--plot-min={`${Math.min(buckets.length * 7, 840)}px`}>
        <div class="trend-axis" aria-hidden="true">
          <span>{compact(scale)}</span>
          <span>{compact(scale / 2)}</span>
          <span>0</span>
        </div>
        <div class="trend-field">
          <div class="trend-bars" aria-label={`${activeMetric.label} by UTC interval. Use arrow keys to explore.`} role="group" style:--bars={buckets.length} bind:this={bars}>
            {#each buckets as bucket, index (bucket.from)}
              {@const value = valueFor(bucket, metric)}
              <button
                type="button"
                class="trend-bar"
                data-index={index}
                data-gap={value == null}
                data-partial={bucket.coverage === 'partial'}
                data-zero={value === 0}
                tabindex={index === current ? 0 : -1}
                aria-pressed={index === current}
                aria-label={bucketLabel(bucket)}
                title={bucketLabel(bucket)}
                style:--rise={`${Math.max(0, (value ?? 0) / scale) * 100}%`}
                onclick={() => selected = index}
                onkeydown={move}
              ><span></span></button>
            {/each}
          </div>
          <div class="trend-dates" aria-hidden="true">
            {#each labelIndices as index}
              <span>{date(buckets[index]?.from, true)}</span>
            {/each}
          </div>
        </div>
      </div>
    </div>
    <div class="trend-readout">
      <span aria-live="polite">{reading ? bucketLabel(reading) : ''}</span>
      {#if buckets.some((bucket) => valueFor(bucket, metric) == null)}<span class="dash-gap-key">Time coverage incomplete</span>{/if}
      {#if onDate && selected !== null && reading}
        <button type="button" class="dash-text-button" onclick={() => onDate?.(reading)}>Filter by interval <ArrowUpRight size={13} /></button>
      {/if}
    </div>
    <details class="dash-data-values">
      <summary>View {activeMetric.label.toLowerCase()} values</summary>
      <ul>
        {#each buckets as bucket (bucket.from)}<li>{bucketLabel(bucket)}</li>{/each}
      </ul>
    </details>
  {:else}
    <div class="trend-empty">
      <p>Activity history is unavailable for this selection.</p>
    </div>
  {/if}
</section>
