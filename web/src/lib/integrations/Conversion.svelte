<script>
  import { onMount } from 'svelte';
  import '#lib/desk/desk.css';
  import SafeCustomer from './SafeCustomer.svelte';
  import SafeMarket from './SafeMarket.svelte';
  import SafeActions from './SafeActions.svelte';
  import SafeRecords from './SafeRecords.svelte';
  import SafeMandates from './SafeMandates.svelte';
  import SafeStatements from './SafeStatements.svelte';
  import SafeEconomics from './SafeEconomics.svelte';
  import { conversionUrl, runState, safeRead } from './safe.mjs';

  const tabs = {
    customer: 'Customer orders',
    market: 'Market and quotes',
    actions: 'Transaction builder',
    archive: 'Settlement comparison',
    mandates: 'Sponsor mandates',
    statements: 'Operating statements',
    economics: 'Operating economics',
    observations: 'Observation log',
  };
  let { params = new URLSearchParams() } = $props();
  let tab = $derived(Object.hasOwn(tabs, params.get('tab')) ? params.get('tab') : 'customer');
  let status = $state(null);
  let state = $state({ busy: true, error: '' });

  function load() {
    return runState(state, async () => {
      status = await safeRead('status');
    });
  }

  onMount(() => {
    state.busy = false;
    void load();
  });
</script>

<section class="desk-ui conversion-workspace">
  <header class="d-head">
    <div>
      <h1 data-tour="desk-conversion-title">Safe conversion</h1>
      <p>Operate a separate synthetic market with sponsor control held by a two-of-three Safe.</p>
    </div>
    <a class="d-btn d-secondary" href="/desk/history?source=safe">Explore rehearsal history</a>
    <a class="d-btn d-secondary" href="/desk/integrations">Integrations</a>
  </header>
  {#if status}
    <nav class="d-row conversion-tabs" aria-label="Safe conversion workspaces">
      {#each Object.entries(tabs) as [key, label]}
        <a
          class="d-btn d-secondary"
          aria-current={key === tab ? 'page' : undefined}
          href={conversionUrl(key)}
        >
          {label}
        </a>
      {/each}
    </nav>
    {#key `${tab}?${params}`}
      {#if tab === 'customer'}<SafeCustomer {status} {params} />
      {:else if tab === 'market'}<SafeMarket />
      {:else if tab === 'actions'}<SafeActions {status} {params} />
      {:else if tab === 'archive' || tab === 'observations'}<SafeRecords mode={tab} {params} />
      {:else if tab === 'mandates'}<SafeMandates {params} />
      {:else if tab === 'statements'}<SafeStatements {params} />
      {:else}<SafeEconomics />{/if}
    {/key}
  {:else if state.error}
    <div class="d-panel">
      <h2>Safe workspace unavailable</h2>
      <p class="d-notice" data-error="true" role="alert">{state.error}</p>
      <div class="d-row">
        <a class="d-btn" href="/desk/integrations">Open Safe in Integrations</a><button
          class="d-secondary"
          onclick={load}
        >
          Check again
        </button>
      </div>
    </div>
  {:else}
    <p class="d-notice" role="status">Checking the Safe workspace…</p>
  {/if}
</section>

<style>
  .conversion-tabs a[aria-current='page'] {
    color: var(--desk-green);
    background: var(--desk-tint);
    border-color: var(--desk-green);
  }
</style>
