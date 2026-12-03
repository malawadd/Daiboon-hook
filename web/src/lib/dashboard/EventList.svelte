<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import { block, evidenceLink, safeLink, short, timestamp, words, type Chain, type ChainEvent, type Location } from './model';

  let { events, chains = [], location }: { events: ChainEvent[]; chains?: Chain[]; location: Location } = $props();
</script>

{#if events.length}
  <ul class="event-list">
    {#each events as event (`${event.chainId}:${event.txHash}:${event.logIndex ?? ''}:${event.type}`)}
      {@const chain = chains.find((item) => item.chainId === event.chainId)?.name || `Chain ${event.chainId}`}
      {@const managerLink = safeLink(chains.find((item) => item.chainId === event.chainId)?.explorerUrl)}
      {@const receipt = event.id ? evidenceLink(location, event.id) : safeLink(event.explorerUrl) || (managerLink?.includes('/address/') && /^0x[0-9a-f]{64}$/i.test(event.txHash) ? managerLink.replace(/\/address\/[^/]+$/, `/tx/${event.txHash}`) : null)}
      <li class="event-row">
        <div class="event-type"><i aria-hidden="true"></i><span><strong>{words(event.type)}</strong><small>{chain}</small></span></div>
        <span class="dash-mono">{timestamp(event.time ?? event.timestamp)}</span>
        <span class="dash-mono">Block {block(event.blockNumber)}</span>
        {#if receipt}
          <a href={receipt} class="dash-text-button" aria-label={`View receipt ${event.txHash}${event.logIndex != null ? ` log ${event.logIndex}` : ''}`}>{short(event.txHash)} <ArrowUpRight size={15} aria-hidden="true" /></a>
        {:else}<span class="dash-mono" title={event.txHash}>{short(event.txHash)}</span>{/if}
      </li>
    {/each}
  </ul>
{:else}
  <p class="dash-empty">No event records are available for this selection.</p>
{/if}
