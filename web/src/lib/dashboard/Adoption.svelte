<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import { hookLink, number, observed, short, type DashboardData, type Location, type Totals } from './model';

  let { totals, discoveryComplete, activityComplete, concentration, repeat, location }: {
    totals: Totals; discoveryComplete: boolean; activityComplete: boolean;
    concentration?: DashboardData['concentration']; repeat?: DashboardData['repeat']; location: Location;
  } = $props();

  let usage = $derived([
    { label: 'Newly observed', value: observed(totals.newHooks, discoveryComplete), note: 'First pool observed in this period' },
    { label: 'Swapped', value: observed(totals.activeHooks, activityComplete), note: 'At least one observed swap in this period' },
    ...(repeat ? [{ label: 'Active on multiple days', value: observed(repeat.activeOnMultipleDays, activityComplete), note: 'Observed swapping on at least two days in this period' }] : []),
    { label: 'Returned', value: observed(totals.returningHooks, activityComplete), note: 'Swapped in this period and the prior equal-length period' },
  ]);
  let maximum = $derived(Math.max(1, ...usage.map((item) => item.value ?? 0)));
  let swaps = $derived([
    { label: 'Pool linked to a hook', value: totals.hookedSwaps, tone: 'hooked' },
    { label: 'Pool initialized without a hook', value: totals.hooklessSwaps, tone: 'hookless' },
    { label: 'Pool link unresolved', value: totals.unresolvedSwaps, tone: 'unresolved' },
  ]);
  let families = $derived((concentration?.families || []).filter((family) => family.swaps > 0));
</script>

<section class="dash-editorial dash-adoption" aria-label="Adoption and activity">
  <div class="dash-editorial-head">
    <div><p class="dash-kicker">ADOPTION</p><h2>Launches &amp; continued use</h2></div>
    {#if !discoveryComplete || !activityComplete}<span class="adoption-status">Observed counts · partial coverage</span>{/if}
  </div>
  <div class="adoption-grid">
    <section class="dash-panel adoption-panel" aria-label="New, active, and returning hooks">
      <h3>Hook participation</h3>
      <ul class="usage-bars">
        {#each usage as item (item.label)}
          <li>
            <span><strong>{item.label}</strong><span class="dash-mono" aria-label={item.value == null ? 'Count unavailable' : undefined}>{number(item.value)}</span></span>
            <span class="adoption-track" data-gap={item.value == null} aria-hidden="true"><i style:width={`${(item.value ?? 0) / maximum * 100}%`}></i></span>
            <small>{item.note}</small>
          </li>
        {/each}
      </ul>
      {#if repeat?.leaders?.length}
        <details class="dash-data-values adoption-leaders">
          <summary>Hooks active on multiple days</summary>
          <ul>{#each repeat.leaders as hook (`${hook.chainId}:${hook.address}`)}<li><a class="dash-text-button" href={hookLink(location, hook)}>{hook.name || short(hook.address)} · {number(hook.activeDays)} days <ArrowUpRight size={13} /></a></li>{/each}</ul>
        </details>
      {/if}
    </section>
    <section class="dash-panel adoption-panel" aria-label="Observed swap attribution">
      <h3>Swap attribution</h3>
      {#if totals.allSwaps != null && totals.allSwaps > 0}
        <p class="adoption-total"><strong>{number(totals.allSwaps)}</strong> <span>observed v4 swaps</span></p>
        <div class="swap-composition" aria-hidden="true">
          {#each swaps as item (item.tone)}
            {#if item.value}<i data-tone={item.tone} style:flex-grow={item.value}></i>{/if}
          {/each}
        </div>
        <ul class="swap-legend">
          {#each swaps as item (item.tone)}<li><span><i data-tone={item.tone} aria-hidden="true"></i>{item.label}</span><strong class="dash-mono">{number(item.value)}</strong></li>{/each}
        </ul>
      {:else}<p class="adoption-no-data">{activityComplete ? 'Zero swaps in this selection.' : 'Swap attribution is unavailable for this selection.'}</p>{/if}
    </section>
    {#if families.length && concentration?.denominator}
      <section class="dash-panel adoption-panel" aria-label="Named hook families by identified swaps">
        <h3>Activity by hook family</h3>
        <p class="adoption-no-data">Leading named families among {number(concentration.denominator)} attributed hooked swaps.</p>
        <ul class="usage-bars">
          {#each families as family (family.family)}
            <li><span><strong>{family.family}</strong><span class="dash-mono">{number(family.swaps)}</span></span><span class="adoption-track" aria-hidden="true"><i style:width={`${family.swaps / (concentration.denominator ?? 1) * 100}%`}></i></span></li>
          {/each}
        </ul>
      </section>
    {/if}
  </div>
</section>
