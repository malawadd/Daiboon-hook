<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import { date, hookLink, number, observed, registryTime, short, urlFor, words, type Chain, type HookSummary, type Location } from './model';

  let { hooks, chains = [], location, empty = 'No hook records matched this selection.', discoveryComplete, activityComplete }: {
    hooks: HookSummary[]; chains?: Chain[]; location: Location; empty?: string; discoveryComplete: boolean; activityComplete: boolean;
  } = $props();

  let reported = $derived(location.params.scope === 'reported');
  const nameOf = (hook: HookSummary) => hook.chainName || chains.find((item) => item.chainId === hook.chainId)?.name || `Chain ${hook.chainId}`;
  const reportLink = (hook: HookSummary) => urlFor(location, { address: hook.address, chain: hook.chainId,
    cursor: null, q: null, back: urlFor(location, {}) });
</script>

{#if hooks.length}
  <ul class="hook-list">
    {#each hooks as hook (`${hook.chainId}:${hook.address}`)}
      <li>
        <a href={reported && !hook.inPrimaryCohort ? reportLink(hook) : hookLink(location, hook)} class="hook-row">
          <span class="hook-row-mark" aria-hidden="true"><i></i></span>
          <span class="hook-row-identity">
            <strong>{hook.name || short(hook.address)}</strong>
            <span class="dash-mono">{hook.name ? `${short(hook.address)} · ` : ''}{reported ? words(nameOf(hook)) : nameOf(hook)}{hook.sourceStatus ? ` · ${hook.sourceStatus}` : ''}</span>
          </span>
          {#if reported}
            <span class="hook-row-value"><strong>{number(hook.external?.reportedPools)}</strong><span>reported pools</span></span>
            <span class="hook-row-value"><strong>{registryTime(hook.external?.asOf)}</strong><span>registry observation</span></span>
            <span class="hook-row-value hook-row-date"><strong>{hook.inPrimaryCohort ? 'Open dossier' : 'Open registry report'}</strong></span>
          {:else}
            <span class="hook-row-value"><strong>{number(observed(hook.pools, discoveryComplete))}</strong><span>linked pools</span></span>
            <span class="hook-row-value"><strong>{number(observed(hook.swaps, activityComplete))}</strong><span>observed swaps</span></span>
            <span class="hook-row-value hook-row-date"><strong>{date(hook.firstSeen, true)}</strong><span>first observed</span></span>
          {/if}
          <ArrowUpRight size={17} aria-hidden="true" />
        </a>
        {#if reported && hook.inPrimaryCohort}
          <a class="dash-text-button registry-row-report" href={reportLink(hook)}>Saved registry report <ArrowUpRight size={13} aria-hidden="true" /></a>
        {/if}
      </li>
    {/each}
  </ul>
{:else}
  <p class="dash-empty">{empty}</p>
{/if}
