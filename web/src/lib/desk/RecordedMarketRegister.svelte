<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import {
    bucketCoverage, coverageLabel, coverageStatus, displayNumber, rangeLabel, tickLabel,
    type Bucket, type Market, type Relationship, type Window,
  } from '../history/model';
  import { url } from './client.js';

  let { markets, bins, standalone = false }: {
    markets: (Market & { receipts?: number })[]; bins: Window[]; standalone?: boolean;
  } = $props();
  const titleId = $props.id();
  const metrics = [
    { id: 'authority', label: 'Authority' },
    { id: 'compensation', label: 'Compensation' },
    { id: 'failure', label: 'Failure' },
  ] as const;
  const operatorRoles = new Map([
    ['active operator', 'Active'],
    ['standby operator', 'Standby'],
    ['former operator', 'Former'],
    ['incoming operator', 'Incoming'],
    ['outgoing operator', 'Outgoing'],
  ]);
  const operatorsPerPage = 3;
  const address = $derived(page.shallow?.url || page.url);
  const operatorPage = $derived(Number(address.searchParams.get('operatorPage') ?? '1'));
  const operators = $derived.by(() => {
    const people = new Map<string, { id: string; label: string; observations: Map<string, Relationship[]> }>();
    for (const market of markets) {
      for (const relation of market.relationships ?? []) {
        if (!relation.role || !operatorRoles.has(relation.role)) continue;
        const operator = people.get(relation.id) ?? { id: relation.id, label: relation.label, observations: new Map<string, Relationship[]>() };
        const observations = operator.observations.get(market.id) ?? [];
        if (!observations.some((item) => item.role === relation.role))
          operator.observations.set(market.id, [...observations, relation]);
        people.set(relation.id, operator);
      }
    }
    return [...people.values()].sort((left, right) =>
      right.observations.size - left.observations.size || left.label.localeCompare(right.label, 'en', { numeric: true }) ||
      left.id.localeCompare(right.id));
  });
  const showingOperators = $derived(address.searchParams.get('recorded') === 'operators' && operators.length > 0);
  const lastOperatorPage = $derived(Math.max(0, Math.ceil(operators.length / operatorsPerPage) - 1));
  const currentOperatorPage = $derived(Number.isSafeInteger(operatorPage)
    ? Math.min(Math.max(operatorPage - 1, 0), lastOperatorPage) : 0);
  const operatorStart = $derived(currentOperatorPage * operatorsPerPage);
  const visibleOperators = $derived(operators.slice(operatorStart, operatorStart + operatorsPerPage));

  function selectView(view: 'activity' | 'operators', nextPage = currentOperatorPage) {
    const next = new URL(address.href);
    if (view === 'operators') next.searchParams.set('recorded', view);
    else next.searchParams.delete('recorded');
    if (view === 'operators' && nextPage > 0) next.searchParams.set('operatorPage', String(nextPage + 1));
    else next.searchParams.delete('operatorPage');
    if (next.href !== address.href) void goto(next, { shallow: true, reset: false });
  }

  function classify(bucket?: Bucket) {
    if (bucket?.receipts == null || bucket.status === 'unavailable') return 'gap';
    if (bucket.status === 'partial') return 'partial';
    return bucket.receipts ? 'active' : 'quiet';
  }

  function receiptLabel(receipts: number) {
    return `${displayNumber(receipts)} ${receipts === 1 ? 'receipt' : 'receipts'}`;
  }

  const rows = $derived(
    [...markets].sort((left, right) =>
      (right.coverage?.lastObserved ?? -1) - (left.coverage?.lastObserved ?? -1) ||
      left.label.localeCompare(right.label)
    ).map((market) => ({
      market,
      slots: bins.map((bin, i) => {
        const bucket = market.series?.[i];
        const state = classify(bucket);
        const receipts = state === 'gap' ? null : bucket?.receipts ?? null;
        const coverage = state === 'gap' ? bucketCoverage(bucket, market.coverage) || 'Coverage unavailable' :
          state === 'partial' ? 'Partial coverage' : '';
        return {
          bin, state, receipts,
          label: [rangeLabel(bin), receipts == null ? '' : receiptLabel(receipts), coverage].filter(Boolean).join(' · '),
        };
      }),
    })),
  );
  const source = $derived(markets[0]?.coverage?.source);
  const sharedSource = $derived(source && markets.every((market) => market.coverage?.source === source) ? source : '');
  const peak = $derived(rows.reduce((max, { slots }) =>
    slots.reduce((highest, slot) => Math.max(highest, slot.receipts ?? 0), max), 1));
  const hasPartial = $derived(rows.some(({ slots }) => slots.some((slot) => slot.state === 'partial')));
  const ticks = $derived.by(() => {
    if (!bins.length) return [];
    const window = { from: bins[0].from, to: bins[bins.length - 1].to };
    const start = tickLabel(window.from, window);
    const middle = tickLabel(Math.round((window.from + window.to) / 2), window);
    const end = tickLabel(window.to, window);
    return start === end ? [start] : [start, middle, end];
  });

  function activitySummary(slots: (typeof rows)[number]['slots']) {
    let quiet = 0;
    let gaps = 0;
    let partial = 0;
    let busiest;
    for (const slot of slots) {
      if (slot.state === 'quiet') quiet++;
      if (slot.state === 'gap') gaps++;
      if (slot.state === 'partial') partial++;
      if (slot.receipts && (!busiest || slot.receipts > (busiest.receipts ?? 0))) busiest = slot;
    }
    return [
      busiest?.receipts ? `Peak ${receiptLabel(busiest.receipts)} in ${rangeLabel(busiest.bin)}` : '',
      quiet ? `${quiet} with zero receipts` : '',
      gaps ? `${gaps} with coverage unavailable` : '',
      partial ? `${partial} with partial coverage` : '',
    ].filter(Boolean).join(', ');
  }
</script>

{#if rows.length}
  <section class="recorded-register" class:standalone aria-labelledby={titleId}>
    <header class="register-intro">
      <div class:visually-hidden={standalone}>
        <h3 id={titleId}>Indexed market histories</h3>
        {#if !standalone && sharedSource}<p>{sharedSource}</p>{/if}
      </div>
      <div class="register-tools">
        {#if operators.length}
          <div class="view-switch" role="group" aria-label="Recorded market comparison views">
            <button type="button" aria-pressed={!showingOperators} onclick={() => selectView('activity')}>Activity</button>
            <button type="button" aria-pressed={showingOperators} onclick={() => selectView('operators')}>Recorded operators</button>
          </div>
        {/if}
        {#if showingOperators}
          <div class="operator-tools">
            <small>Roles at recorded events</small>
            {#if lastOperatorPage}
              <div class="pager" role="group" aria-label="Recorded operator pages">
                <button type="button" aria-label="Previous operators" disabled={currentOperatorPage === 0} onclick={() => selectView('operators', currentOperatorPage - 1)}><ChevronLeft size={15} /></button>
                <span aria-live="polite">{operatorStart + 1}–{operatorStart + visibleOperators.length} of {operators.length}</span>
                <button type="button" aria-label="Next operators" disabled={currentOperatorPage === lastOperatorPage} onclick={() => selectView('operators', currentOperatorPage + 1)}><ChevronRight size={15} /></button>
              </div>
            {/if}
          </div>
        {:else if bins.length}
          <ul class="legend" aria-label="Receipt activity legend">
            <li><i data-state="active"></i> Receipts</li>
            <li><i data-state="quiet"></i> Zero receipts</li>
            <li><i data-state="gap"></i> Coverage unavailable</li>
            {#if hasPartial}<li><i data-state="partial"></i> Partial coverage</li>{/if}
          </ul>
        {/if}
      </div>
    </header>
    <div class="matrix" class:operators={showingOperators} style:--operators={visibleOperators.length}
      role="table" aria-labelledby={titleId}>
      <div class="columns column-head" role="row">
        <span class="compact-hidden" role="columnheader">Market</span>
        {#if showingOperators}
          {#each visibleOperators as operator (operator.id)}
            <span class="operator-heading" role="columnheader" title={operator.id}>
              <span>{operator.label}</span>
              <small>{operator.observations.size} {operator.observations.size === 1 ? 'market' : 'markets'}</small>
            </span>
          {/each}
        {:else}
          {#each metrics as metric (metric.id)}
            <span class="compact-hidden metric-type" role="columnheader">{metric.label} <small>records</small></span>
          {/each}
          <div role="columnheader" class="axis">
            <span>Receipt activity {#if ticks.length}<small>UTC</small>{/if}</span>
            {#if ticks.length}
              <div class="ticks">{#each ticks as tick}<span>{tick}</span>{/each}</div>
            {/if}
          </div>
        {/if}
      </div>
      {#each rows as { market, slots } (market.id)}
        {@const complete = coverageStatus(market.coverage) === 'complete'}
        <div class="columns market-row" role="row">
          <div role="rowheader" class="market">
            <a href={url('history', { id: market.id })}>
              {market.label} <ArrowRight size={14} aria-hidden="true" />
            </a>
            <small>{market.receipts == null ? 'Receipt count unavailable' : receiptLabel(market.receipts)}
              {#if !complete}<span>· {coverageLabel(market.coverage)}</span>{/if}
              {#if !sharedSource && market.coverage?.source}<span>· {market.coverage.source}</span>{/if}
            </small>
          </div>
          {#if showingOperators}
            {#each visibleOperators as operator (operator.id)}
              {@const observations = operator.observations.get(market.id)}
              <div class="operator-cell" role="cell">
                {#if observations?.length}
                  <a href={url('history', { id: market.id, market: market.id, mode: 'relationships', entity: operator.id })}
                    aria-label={`${operator.label}, ${observations.map((item) => item.role).join(', ')} in recorded events`}>
                    {#each observations as observation (observation.role)}
                      <span class="observed-role" data-role={observation.role}><i></i>{operatorRoles.get(observation.role ?? '')}</span>
                    {/each}
                  </a>
                {:else}<span class="unknown">Unobserved</span>{/if}
              </div>
            {/each}
          {:else}
            {#each metrics as metric (metric.id)}
              {@const total = market.totals?.[metric.id]}
              <div class="metric" role="cell">
                <span class="compact-label" aria-hidden="true">{metric.label} records</span>
                {#if total}
                  <a href={url('history', { id: market.id, market: market.id, kind: metric.id })}
                    aria-label={`${displayNumber(total)} ${metric.label.toLowerCase()} ${total === 1 ? 'record' : 'records'}`}>
                    {displayNumber(total)}
                  </a>
                {:else if complete}
                  <span>0</span>
                {:else}<span class="unknown">Unknown</span>{/if}
              </div>
            {/each}
            <div class="activity" role="cell">
              {#if slots.length}
                <div class="track" role="img" aria-label={`Receipt activity across ${slots.length} periods. ${activitySummary(slots)}.`}
                  style:--slot-count={slots.length}>
                  {#each slots as slot (slot.bin.from)}
                    <span class="slot" data-state={slot.state} title={slot.label} aria-hidden="true">
                      {#if slot.receipts}
                        <i style:height={`calc(3px + ${Math.sqrt(slot.receipts / peak) * 85}%)`}></i>
                      {/if}
                    </span>
                  {/each}
                </div>
              {:else}<span class="unknown">Dated receipts unavailable</span>{/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  </section>
{/if}

<style>
  .recorded-register { container: recorded / inline-size; min-width: 0; margin-top: 16px; }
  .register-intro { display: grid; gap: 10px; padding: 0 12px 12px; }
  .standalone .register-intro:not(:has(.register-tools > *)) { padding-bottom: 0; }
  .register-intro h3 { margin: 0; font-size: 1.12rem; }
  .register-intro p { margin: 2px 0 0; color: var(--muted); font-size: .85rem; }
  .register-tools, .operator-tools, .view-switch, .pager { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .register-tools { justify-content: space-between; gap: 9px 12px; }
  .register-tools > :only-child { margin-left: auto; }
  .view-switch button, .pager button { border: 1px solid var(--line); border-radius: 5px; background: var(--surface); color: var(--muted); padding: 4px 9px; font-size: .83rem; }
  .view-switch button[aria-pressed="true"] { background: #f1e3d3; border-color: #c2a78e; color: var(--accent); font-weight: 650; }
  .view-switch button:hover, .pager button:enabled:hover { border-color: var(--accent); }
  .operator-tools { gap: 12px; font-size: .8rem; color: var(--muted); }
  .pager button { display: inline-flex; padding: 3px; }
  .legend { display: flex; flex-wrap: wrap; gap: 6px 14px; margin: 0; padding: 0; list-style: none; color: var(--muted); font-size: .78rem; }
  .legend li { display: flex; align-items: center; gap: 5px; }
  .legend i { display: block; width: 11px; height: 10px; }
  .legend [data-state="active"], .slot i { background: #a74b25; }
  .legend [data-state="quiet"] { height: 2px; background: #8f8072; }
  .legend [data-state="gap"], .slot[data-state="gap"] { background: repeating-linear-gradient(135deg, #d3c6b8 0 1px, #ede7df 1px 5px); }
  .legend [data-state="partial"], .slot[data-state="partial"] { background: repeating-linear-gradient(135deg, #c59176 0 1px, #f4e5d9 1px 5px); }
  .matrix { border: 1px solid var(--line); border-radius: 8px; background: var(--surface); }
  .columns { display: grid; grid-template-columns: minmax(145px, 1.15fr) repeat(3, minmax(85px, .46fr)) minmax(200px, 1.9fr); gap: 13px; align-items: center; padding-inline: 12px; }
  .operators .columns { grid-template-columns: minmax(145px, 1.15fr) repeat(var(--operators), minmax(100px, 1fr)); }
  .operator-heading { min-width: 0; }
  .operator-heading > span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .operator-heading small { display: block; font-size: inherit; font-weight: 500; }
  .operator-cell a { display: inline-flex; flex-wrap: wrap; column-gap: 8px; color: var(--ink); font-size: .84rem; text-decoration-color: #af9b8c; }
  .operator-cell a:hover { text-decoration-color: currentColor; }
  .observed-role { display: inline-flex; align-items: center; gap: 5px; }
  .observed-role i { width: 8px; height: 8px; border-radius: 50%; border: 1px solid #8c7060; }
  .observed-role[data-role="active operator"] i { background: #9c4b28; border-color: #9c4b28; }
  .observed-role[data-role="incoming operator"] i { background: #657442; border-color: #657442; }
  .observed-role[data-role="outgoing operator"] i, .observed-role[data-role="former operator"] i { background: #d8c7b5; }
  .column-head { border-radius: 7px 7px 0 0; padding-block: 9px; background: #f2ece3; color: var(--muted); font-size: .8rem; font-weight: 650; }
  .column-head .metric-type { text-align: right; }
  .metric-type small { display: block; font-size: inherit; font-weight: 500; }
  .axis { display: grid; gap: 3px; }
  .axis > span, .ticks { display: flex; justify-content: space-between; gap: 5px; }
  .axis small { font-family: var(--mono); font-size: .71rem; }
  .ticks { font: .71rem/1.2 var(--mono); }
  .ticks > :only-child { margin-inline: auto; }
  .market-row { min-height: 53px; padding-block: 9px; border-top: 1px solid var(--line); }
  .market-row:focus-within { background: #f9f0e4; }
  .market a { display: inline-flex; align-items: center; gap: 5px; font-weight: 660; text-decoration: none; }
  .market a:hover { text-decoration: underline; }
  .market a :global(svg) { flex-shrink: 0; }
  .market small { display: block; color: var(--muted); font-size: .78rem; }
  .metric { text-align: right; font: .91rem/1.2 var(--mono); }
  .metric a { text-decoration-color: #b9866e; }
  .metric a:hover { text-decoration-color: currentColor; }
  .unknown { color: var(--muted); font: .76rem/1.3 'Instrument Sans Variable', Arial, sans-serif; }
  .compact-label { display: none; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .track { display: grid; grid-template-columns: repeat(var(--slot-count), minmax(0, 1fr)); gap: 1px; height: 25px; }
  .slot { position: relative; min-width: 0; }
  .slot[data-state="quiet"] { border-bottom: 2px solid #8f8072; }
  .slot i { position: absolute; inset: auto 0 0; border-radius: 1px 1px 0 0; }

  @container recorded (max-width: 680px) {
    .columns { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px 12px; }
    .operators .columns { grid-template-columns: repeat(var(--operators), minmax(0, 1fr)); }
    .axis, .market, .activity { grid-column: 1 / -1; }
    .compact-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .compact-label { display: block; color: var(--muted); font: .75rem/1.25 'Instrument Sans Variable', Arial, sans-serif; margin-bottom: 2px; }
    .metric { text-align: left; }
    .track { height: 19px; }
  }
</style>
