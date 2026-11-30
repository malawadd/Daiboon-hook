<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import ChartNoAxesCombined from '@lucide/svelte/icons/chart-no-axes-combined';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import { checkpointGap, pointLayout, stamp, tickLabel, tokenDelta, type Checkpoint, type Market, type Window } from './model';

  let { markets, window, initialMarket, marketParam, metricParam, pointParam, onChange, revisionHref }: {
    markets: Market[];
    window: Window | null;
    initialMarket: string;
    marketParam: string;
    metricParam: string;
    pointParam: string;
    onChange: (changes: Record<string, string | null>) => void;
    revisionHref: (market: Market, point: Checkpoint) => string;
  } = $props();

  const outcomes = [
    { metric: 'inventory.quote', line: 'inventory' },
    { metric: 'service.due', line: 'due' },
    { metric: 'service.paid', line: 'paid' },
    { metric: 'inventory.returned.quote', line: 'returned' },
  ];
  const chosen = $derived(markets.find((market) => market.id === marketParam || (!marketParam && market.id === initialMarket)) ?? markets[0]);
  const metricKey = (point: Checkpoint) => `${point.metric}:${point.unit}`;
  const pointKey = (point: Checkpoint) => `${point.at}:${point.revision ?? ''}`;
  const metrics = $derived([...new Map((chosen?.checkpoints ?? []).map((point) => [metricKey(point), point])).values()]);
  const metric = $derived(metrics.find((point) => metricKey(point) === metricParam) ?? metrics[0]);
  const outcomeUnit = $derived(metrics.find((point) => point.metric === 'inventory.quote')?.unit ?? '');
  const outcomeTracks = $derived(outcomes.flatMap((goal) => {
    const points = (chosen?.checkpoints ?? []).filter((point) => point.metric === goal.metric && point.unit === outcomeUnit);
    return points.length ? [{ ...goal, points }] : [];
  }));
  const canCompareOutcomes = $derived(outcomeTracks.length > 1 && outcomeTracks.some((item) => item.metric === 'service.paid' || item.line === 'returned'));
  const aligned = $derived(canCompareOutcomes && (!metricParam || metricParam === 'outcomes'));
  const showMetric = $derived(aligned ? 'outcomes' : metric ? metricKey(metric) : '');
  const relevant = $derived(aligned ? outcomeTracks.flatMap((track) => track.points) :
    (chosen?.checkpoints ?? []).filter((point) => metric && metricKey(point) === metricKey(metric)));
  const timelineWindow = $derived(relevant.length > 1 ? {
    from: Math.min(...relevant.map((point) => point.at)), to: Math.max(...relevant.map((point) => point.at)),
  } : window);
  const positions = $derived(pointLayout(relevant, timelineWindow));
  const current = $derived(positions.find((point) => pointKey(point) === pointParam) ?? positions.at(-1));
  const focusedPoints = $derived(current ? relevant.filter((point) => pointKey(point) === pointKey(current)) : []);
  const series = $derived(aligned ? outcomeTracks.map((track) => ({ ...track, values: pointLayout(track.points, timelineWindow) })) : []);

  function range(points: Checkpoint[]) {
    if (!points.length) return '';
    const min = points.reduce((a, b) => tokenDelta(a.value, b.value)?.startsWith('−') ? b : a);
    const max = points.reduce((a, b) => tokenDelta(a.value, b.value)?.startsWith('+') ? b : a);
    return min.value === max.value ? `${min.value} ${min.unit}` : `${min.value}–${max.value} ${min.unit}`;
  }
</script>

{#snippet plot(values: ReturnType<typeof pointLayout>, isFlow: boolean, group: string, line = '')}
  <div class="mh-balance-plot" role="group" aria-label={group} data-series={line}>
    {#each values as point, index (pointKey(point))}
      {@const previous = values[index - 1]}
      {#if isFlow}
        <i class="mh-step-vertical mh-flow-marker" style:top={`${point.y}%`} style:left={`${point.x}%`} style:height={`${100 - point.y}%`} aria-hidden="true"></i>
      {:else if previous && !checkpointGap(chosen?.coverage, previous, point)}
        <i class="mh-step-horizontal" style:top={`${previous.y}%`} style:left={`${previous.x}%`} style:width={`${point.x - previous.x}%`} aria-hidden="true"></i>
        <i class="mh-step-vertical" style:top={`${Math.min(previous.y, point.y)}%`} style:left={`${point.x}%`} style:height={`${Math.abs(previous.y - point.y)}%`} aria-hidden="true"></i>
      {/if}
      <button type="button" aria-pressed={current != null && pointKey(point) === pointKey(current)} style:left={`${point.x}%`} style:top={`${point.y}%`}
        aria-label={`${point.label}, ${point.value} ${point.unit}, ${stamp(point.at, true)} UTC${point.revision == null ? '' : `, revision ${point.revision}`}`}
        onclick={() => onChange({ point: pointKey(point) })}></button>
    {/each}
  </div>
{/snippet}

<section class="mh-balances" id="history-balances" aria-labelledby="mh-balance-title">
  <header class="mh-compare-head">
    <span class="mh-section-glyph"><ChartNoAxesCombined size={19} strokeWidth={1.65} /></span>
    <div><h2 id="mh-balance-title" tabindex="-1">Saved balances</h2><p>{aligned ? 'One time axis with a labeled scale for each measure.' : 'Follow a measure through its recorded checkpoints.'}</p></div>
  </header>
  {#if chosen && metric}
    {#if chosen.coverage?.checkpointGaps?.length}
      <p class="mh-compare-note">Some saved balances await block verification. The lines break at those observations.</p>
    {/if}
    <div class="mh-balance-tools">
      <label class="mh-picker"><span class="mh-sr">Balance market</span>
        <select aria-label="Balance market" value={chosen.id} onchange={(event) => onChange({ balanceMarket: event.currentTarget.value, metric: null, point: null })}>
          {#each markets as market (market.id)}<option value={market.id}>{market.label}</option>{/each}
        </select><ChevronDown size={13} class="mh-picker-icon" />
      </label>
      <label class="mh-picker"><span class="mh-sr">Balance measure</span>
        <select aria-label="Balance measure" value={showMetric} onchange={(event) => onChange({ metric: event.currentTarget.value, point: null })}>
          {#if canCompareOutcomes}<option value="outcomes">Inventory and service outcomes</option>{/if}
          {#each metrics as option (metricKey(option))}<option value={metricKey(option)}>{option.label} · {option.unit}</option>{/each}
        </select><ChevronDown size={13} class="mh-picker-icon" />
      </label>
    </div>
    {#if timelineWindow && current}
      <div class="mh-balance-layout" data-aligned={aligned}>
        <div>
          {#if aligned}
            <div class="mh-balance-aligned">
              {#each series as track (track.metric)}
                <div class="mh-balance-band">
                  <div><strong>{track.points[0].label}</strong><small>{track.line === 'returned' ? 'Transfer amount' : 'Scale'} · {range(track.points)}</small></div>
                  {@render plot(track.values, track.line === 'returned', track.points[0].label, track.line)}
                </div>
              {/each}
            </div>
          {:else}
            {@render plot(positions, metric.metric.startsWith('inventory.returned.'), `${metric.label} checkpoints for ${chosen.label}`)}
          {/if}
          <div class="mh-balance-axis" aria-hidden="true"><span>{tickLabel(timelineWindow.from, timelineWindow)}</span><span>{tickLabel(timelineWindow.to, timelineWindow)} UTC</span></div>
        </div>
        <div class="mh-balance-readout" aria-live="polite">
          {#if aligned}
            <dl>{#each focusedPoints as point (point.metric)}<div><dt>{point.label}</dt><dd>{point.value} {point.unit}</dd></div>{/each}</dl>
          {:else}<span>{current.label}</span><strong>{current.value} {current.unit}</strong>{/if}
          <small>{stamp(current.at, true)} UTC{current.revision == null ? '' : ` · r${current.revision}`}</small>
          {#if revisionHref(chosen,current)}<a href={revisionHref(chosen,current)}>Open checkpoint revision <ArrowUpRight size={14} /></a>
          {:else if !chosen.nativeDesk}<span>Indexed checkpoint</span>{/if}
        </div>
      </div>
    {/if}
  {:else}<p class="mh-compare-note">No balance checkpoints were saved in this window.</p>{/if}
</section>
