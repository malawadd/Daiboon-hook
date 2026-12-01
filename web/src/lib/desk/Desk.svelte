<script>
  import './desk.css';
  import Portfolio from './Portfolio.svelte';
  import Commission from './Commission.svelte';
  import Operations from './Operations.svelte';
  import Providers from './Providers.svelte';
  import Templates from './Templates.svelte';
  import Activity from './Activity.svelte';
  import Evidence from './Evidence.svelte';
  import Evaluation from './Evaluation.svelte';
  import Trials from './Trials.svelte';
  import RoutingTrials from './RoutingTrials.svelte';
  import Trade from './Trade.svelte';
  import Supplier from './Supplier.svelte';
  import IssuerWallet from './IssuerWallet.svelte';

  let { section = 'portfolio', params = new URLSearchParams(), routing = null } = $props();
</script>

<div class="desk-ui" class:desk-activity={section === 'activity'}>
{#if section === 'activity'}
  <Activity />
{:else}
  {#key `${section}?${params}`}
    {#if section === 'portfolio'}<Portfolio />
    {:else if section === 'commission'}<Commission {params} />
    {:else if section === 'operations'}<Operations {params} />
    {:else if section === 'providers'}<Providers {params} />
    {:else if section === 'templates'}<Templates {params} />
    {:else if section === 'finance'}<Evidence {params} />
    {:else if section === 'evaluation'}<Evaluation {params} />
    {:else if section === 'trials' && routing}<RoutingTrials overview={routing} {params} />
    {:else if section === 'trials'}<Trials {params} />
    {:else if section === 'trade' || section === 'wallet'}<Trade {params} walletMode={section === 'wallet'} />
    {:else if section === 'supplier'}<Supplier />
    {:else if section === 'issuer-wallet'}<IssuerWallet {params} />
    {:else}<Portfolio />{/if}
  {/key}
{/if}
</div>
