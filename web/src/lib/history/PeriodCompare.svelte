<script lang="ts">
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import CalendarDays from '@lucide/svelte/icons/calendar-days';
  import GitCompareArrows from '@lucide/svelte/icons/git-compare-arrows';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import {
    checkpointChanges, countDelta, coverageStatus, datetimeValue, displayNumber, kinds, parseDatetime, rangeLabel,
    stamp, tokenDelta, totals, type Overview, type Window,
  } from './model';

  let { periods, before, after, loading, error, onApply, onReset, onRetry }: {
    periods: [Window, Window] | null;
    before: Overview | null;
    after: Overview | null;
    loading: boolean;
    error: string;
    onApply: (windows: [Window, Window]) => void;
    onReset: () => void;
    onRetry: () => void;
  } = $props();

  let validation = $state('');
  let aFrom = $state('');
  let aTo = $state('');
  let bFrom = $state('');
  let bTo = $state('');

  $effect(() => {
    aFrom = periods ? datetimeValue(periods[0].from) : '';
    aTo = periods ? datetimeValue(periods[0].to) : '';
    bFrom = periods ? datetimeValue(periods[1].from) : '';
    bTo = periods ? datetimeValue(periods[1].to) : '';
    validation = '';
  });

  const rows = $derived(kinds.map((kind) => ({ ...kind, before: totals(before?.markets ?? [], kind.id), after: totals(after?.markets ?? [], kind.id) }))
    .filter((kind) => kind.before || kind.after));
  const changes = $derived(checkpointChanges(before?.markets ?? [], after?.markets ?? []));
  const partial = $derived([...(before?.markets ?? []), ...(after?.markets ?? [])].some((market) => coverageStatus(market.coverage) !== 'complete'));

  function submit(event: SubmitEvent) {
    event.preventDefault();
    const first = parseDatetime(aFrom);
    const second = parseDatetime(aTo);
    const third = parseDatetime(bFrom);
    const fourth = parseDatetime(bTo);
    if (first == null || second == null || third == null || fourth == null || first > second || third > fourth || second >= third) {
      validation = 'Choose two ordered, non-overlapping periods.';
      return;
    }
    validation = '';
    onApply([{ from: first, to: second }, { from: third, to: fourth }]);
  }
</script>

<section class="mh-compare" id="history-periods" aria-labelledby="mh-compare-title" aria-busy={loading}>
  <header class="mh-compare-head">
    <span class="mh-section-glyph"><GitCompareArrows size={19} strokeWidth={1.65} /></span>
    <div><h2 id="mh-compare-title">Compare periods</h2><p>Compare recorded activity and the last saved balances in each window.</p></div>
  </header>
  {#if !periods}
    <p class="mh-compare-note">At least two dated moments are needed for a period comparison.</p>
  {:else}
    <form class="mh-period-form" onsubmit={submit}>
      <fieldset>
        <legend><CalendarDays size={14} /> Earlier period · UTC</legend>
        <div>
          <label>Start<input type="datetime-local" step="0.001" bind:value={aFrom} required /></label>
          <label>End<input type="datetime-local" step="0.001" bind:value={aTo} required /></label>
        </div>
      </fieldset>
      <span class="mh-period-arrow" aria-hidden="true"><ArrowRight size={18} /></span>
      <fieldset>
        <legend><CalendarDays size={14} /> Later period · UTC</legend>
        <div>
          <label>Start<input type="datetime-local" step="0.001" bind:value={bFrom} required /></label>
          <label>End<input type="datetime-local" step="0.001" bind:value={bTo} required /></label>
        </div>
      </fieldset>
      <div class="mh-period-actions">
        <button class="mh-primary" type="submit">Apply periods</button>
        <button class="mh-plain" type="button" onclick={onReset}>Reset</button>
      </div>
      {#if validation}<p class="mh-compare-note" role="alert">{validation}</p>{/if}
    </form>
  {/if}

  {#if error}<p class="mh-compare-note" role="alert">{error} <button type="button" class="mh-plain" onclick={onRetry}>Retry</button></p>
  {:else if loading}<p class="mh-compare-note" role="status">Reading both periods…</p>
  {:else if before && after}
    <div class="mh-compare-matrices">
      <div class="mh-compare-counts" aria-label="Recorded activity by period">
        <div class="mh-matrix-heading"><h3>Recorded activity</h3>{#if partial}<span><TriangleAlert size={13} /> Partial coverage</span>{/if}</div>
        <div class="mh-matrix-row mh-matrix-labels" aria-hidden="true"><span>Event type</span><span>Earlier</span><span>Later</span><span>Change</span></div>
        {#each rows as row (row.id)}
          <div class="mh-matrix-row"><span><i data-kind={row.id}></i>{row.label}</span><span>{displayNumber(row.before)}</span><strong>{displayNumber(row.after)}</strong><span>{countDelta(row.before, row.after)}</span></div>
        {:else}<p class="mh-compare-note">No matching records in either period.</p>{/each}
      </div>
      <div class="mh-compare-balances" aria-label="Recorded balance comparisons">
        <div class="mh-matrix-heading"><h3>Balance checkpoints</h3></div>
        {#each changes as change (`${change.market.id}:${change.metric}`)}
          {@const difference = tokenDelta(change.before.value, change.after.value)}
          <div class="mh-balance-row">
            <div><strong>{change.after.label}</strong><small>{change.market.label}</small></div>
            <div><span title={stamp(change.before.at, true)}>{change.before.value} {change.before.unit}</span>
              <ArrowRight size={13} />
              <strong title={stamp(change.after.at, true)}>{change.after.value} {change.after.unit}</strong></div>
            {#if difference != null}<span class="mh-balance-change">{difference} {change.after.unit}</span>{/if}
          </div>
        {:else}<p class="mh-compare-note">No matching balance checkpoints were recorded in both periods.</p>{/each}
      </div>
    </div>
    {#if periods}<p class="mh-compare-foot">{rangeLabel(periods[0])}<span aria-hidden="true">→</span>{rangeLabel(periods[1])}</p>{/if}
  {/if}
</section>
