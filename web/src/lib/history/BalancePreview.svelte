<script lang="ts">
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import { checkpointGap, pointLayout, rangeLabel, tokenDelta, type Checkpoint, type Market } from './model';

  let { market, onOpen }: { market: Market; onOpen: () => void } = $props();

  const priority = ['service.due', 'service.paid', 'inventory.quote', 'inventory.asset', 'hook.remaining'];
  const rank = (metric: string) => priority.includes(metric) ? priority.indexOf(metric) : priority.length;

  const measures = $derived.by(() => {
    const groups = new Map<string, Checkpoint[]>();
    for (const point of market.checkpoints) {
      if (point.metric.startsWith('inventory.returned.') || !/^-?\d+(?:\.\d{1,36})?$/.test(point.value)) continue;
      const key = `${point.metric}:${point.unit}`;
      const group = groups.get(key) ?? [];
      group.push(point);
      groups.set(key, group);
    }
    return [...groups.values()].flatMap((group) => {
      const low = group.reduce((a, b) => tokenDelta(a.value, b.value)?.startsWith('−') ? b : a);
      const high = group.reduce((a, b) => tokenDelta(a.value, b.value)?.startsWith('+') ? b : a);
      if (low.value === high.value) return [];
      return [{ group, low, high }];
    }).sort((a, b) => rank(a.low.metric) - rank(b.low.metric) || a.low.label.localeCompare(b.low.label)).slice(0, 2);
  });
  const window = $derived.by(() => {
    const times = measures.flatMap(({ group, low }) => [
      ...group.map(({ at }) => at),
      ...(market.coverage?.checkpointGaps?.filter((gap) => gap.metric === low.metric).map(({ at }) => at) ?? []),
    ]);
    return times.length ? { from: Math.min(...times), to: Math.max(...times) } : null;
  });
</script>

{#if window}
  <section class="mh-balance-preview" aria-labelledby="mh-balance-preview-title">
    <header>
      <div><h2 id="mh-balance-preview-title">Balance trends</h2><p>Shown checkpoints · {rangeLabel(window)}</p></div>
      <button type="button" class="mh-plain" onclick={onOpen}>Open saved balances <ArrowRight size={14} /></button>
    </header>
    <div class="mh-balance-preview-measures">
      {#each measures as { group, low, high } (`${low.metric}:${low.unit}`)}
        {@const points = pointLayout(group, window)}
        {@const first = points[0]}
        {@const last = points.at(-1)!}
        {@const gaps = market.coverage?.checkpointGaps?.some((gap) => gap.metric === low.metric)}
        <article class="mh-balance-preview-measure">
          <h3>{first.label}</h3>
          <div class="mh-balance-preview-plot" aria-hidden="true">
            {#each points as point, index (`${point.at}:${point.revision ?? ''}`)}
              {@const previous = points[index - 1]}
              {#if previous && !checkpointGap(market.coverage, previous, point)}
                <i class="mh-preview-horizontal" style:left={`${previous.x}%`} style:top={`${previous.y}%`} style:width={`${point.x - previous.x}%`}></i>
                <i class="mh-preview-vertical" style:left={`${point.x}%`} style:top={`${Math.min(previous.y, point.y)}%`} style:height={`${Math.abs(previous.y - point.y)}%`}></i>
              {/if}
              <i class="mh-preview-point" style:left={`${point.x}%`} style:top={`${point.y}%`}></i>
            {/each}
          </div>
          <div class="mh-balance-preview-values">
            <span><strong>{first.value}</strong> <span aria-label="to">→</span> <strong>{last.value} {first.unit}</strong></span>
            <small>Shown scale {low.value}–{high.value} {first.unit}{gaps ? ' · gaps in verification' : ''}</small>
          </div>
        </article>
      {/each}
    </div>
  </section>
{/if}
