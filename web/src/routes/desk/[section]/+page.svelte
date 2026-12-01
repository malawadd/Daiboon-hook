<script>
  import { page } from '$app/state';
  import Desk from '#lib/desk/Desk.svelte';
  import Hub from '#lib/integrations/Hub.svelte';
  import Base from '#lib/integrations/Base.svelte';
  import Conversion from '#lib/integrations/Conversion.svelte';
  import Rights from '#lib/integrations/Rights.svelte';
  import Resources from '#lib/integrations/Resources.svelte';
  import Connections from '#lib/integrations/Connections.svelte';
  import Queue from '#lib/Queue.svelte';
  import RoleGuide from '#lib/integrations/RoleGuide.svelte';
  import ApiGuide from '#lib/integrations/ApiGuide.svelte';

  let { data } = $props();
  let params = $derived(page.url.searchParams);
</script>

<svelte:head><title>{data.title} · Daiboon</title></svelte:head>
{#key data.section}
  {#if data.section === 'market'}
    {#await import('#lib/investigation/MarketInvestigation.svelte')}
      <p class="market-loading" role="status">Opening market investigation…</p>
    {:then module}
      <module.default />
    {/await}
  {:else if data.section === 'integrations'}<Hub />
  {:else if data.section === 'base'}<Base />
  {:else if data.section === 'conversion'}<Conversion {params} />
  {:else if data.section === 'rights'}<Rights />
  {:else if data.section === 'resources'}<Resources />
  {:else if data.section === 'connections'}<Connections />
  {:else if data.section === 'queue'}<Queue />
  {:else if data.section === 'guide'}<RoleGuide />
  {:else if data.section === 'api-guide'}<ApiGuide />
  {:else}<Desk section={data.section} {params} routing={data.routing} />{/if}
{/key}

<style>
  .market-loading { margin: 2rem; color: var(--muted); }
</style>
