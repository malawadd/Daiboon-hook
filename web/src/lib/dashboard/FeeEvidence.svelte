<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import { amount, evidenceLink, number, short, urlFor, words, type Chain, type DashboardData, type Location } from './model';

  let { summary, chains, location }: { summary?: DashboardData['feeSummary']; chains: Chain[]; location: Location } = $props();
  const windows = ['Paid', 'Distributed', 'Accrued'];
  let groups = $derived(summary?.amounts || []);
  let available = $derived(windows.filter((stage) => groups.some((item) => item.stage === stage.toLowerCase())));
  let chosen = $state('');
  let current = $derived(available.includes(chosen) ? chosen : available[0] || '');
  let visibleGroups = $derived(groups.filter((item) => words(item.stage) === current).sort((left, right) => right.count - left.count));
  let expanded = $state(false);
</script>

{#if summary}
  <section class="dash-panel fee-evidence" aria-label="Verified fee observations">
    <div class="dash-panel-head">
      <div><p class="dash-kicker">ECONOMIC EVIDENCE</p><h2>Observed fee and earnings records</h2></div>
      <a class="dash-text-button" href={urlFor(location, { view: 'coverage', id: null, address: null, q: null, cursor: null, scope: null, chain: null, category: null, back: null }) + '#fee-coverage'}>Fee coverage <ArrowUpRight size={15} /></a>
    </div>
    {#if summary.facts}
      <dl class="fee-totals">
        <div><dt>Hooks with evidence</dt><dd>{number(summary.hooks)}</dd></div>
        <div><dt>Transactions</dt><dd>{number(summary.transactions)}</dd></div>
        <div><dt>Decoded records</dt><dd>{number(summary.facts)}</dd></div>
        <div><dt>Records with USD valuation</dt><dd>{number(summary.pricedFacts)}</dd></div>
      </dl>
      {#if available.length}
        <div class="fee-filter">
          <p class="dash-muted">Observed amounts grouped by hook, asset, and recipient role.</p>
          <div class="trend-metrics" role="group" aria-label="Fee stage">
            {#each available as option (option)}
              <button type="button" aria-pressed={option === current} onclick={() => { chosen = option; expanded = false; }}>{option}</button>
            {/each}
          </div>
        </div>
        <ul class="fee-group-list">
          {#each (expanded ? visibleGroups : visibleGroups.slice(0, 3)) as item (item.id)}
            {@const chain = chains.find((entry) => entry.chainId === item.chainId)?.name || `Chain ${item.chainId}`}
            <li>
              <span><strong>{amount(item)}</strong><small>{words(item.beneficiaryRole)} · {chain}</small></span>
              <span><strong>{number(item.count)} {item.count === 1 ? 'record' : 'records'}</strong><small class="dash-mono" title={item.hook}>{short(item.hook)}</small></span>
              <a class="dash-text-button" href={evidenceLink(location, item.id, { chainId: item.chainId, address: item.hook })}>Example receipt <ArrowUpRight size={14} /></a>
            </li>
          {/each}
        </ul>
        {#if visibleGroups.length > 3}
          <div class="dash-pages"><button type="button" class="dash-small-button" aria-expanded={expanded} onclick={() => expanded = !expanded}>{expanded ? 'Show fewer groups' : `Show all ${number(visibleGroups.length)} groups`}</button></div>
        {/if}
      {/if}
    {:else}
      <p class="dash-empty">Fee and earnings evidence is unavailable for this selection.</p>
    {/if}
  </section>
{/if}
