<script>
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { textDate, url } from '#lib/desk/client.js';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import Layers3 from '@lucide/svelte/icons/layers-3';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import { api, companionHref } from './http.js';
  import EvidencePath from './EvidencePath.svelte';
  import Record from './Record.svelte';
  let data = $state(null),
    market = $state('flaunch'),
    stepId = $state(''),
    step = $state(null),
    err = $state(''),
    busy = $state(''),
    timer,
    active = true;
  let entries = $derived(data?.steps?.filter((x) => x.profile === market) || []);
  let sequence = 0;
  async function inspect(id) {
    const ticket = ++sequence;
    stepId = id;
    step = null;
    if (!id) return;
    try {
      const v = await api('integration-step?id=' + encodeURIComponent(id));
      if (ticket === sequence) step = v;
    } catch (e) {
      if (ticket === sequence) err = e.message;
    }
  }
  async function refresh() {
    try {
      const result = await api('integrations');
      if (!active) return;
      data = result;
      if (!stepId) {
        const requested = page.url.searchParams.get('job');
        const matching = result.steps.find((x) => x.profile === market && x.id === requested);
        await inspect(matching?.id || result.steps.find((x) => x.profile === market)?.id);
      }
      if (active && Object.values(result.companions).some((x) => x.state === 'starting'))
        timer = setTimeout(refresh, 1000);
    } catch (e) {
      err = e.message;
    }
  }
  onMount(() => {
    active = true;
    if (page.url.searchParams.get('profile') === 'doppler') market = 'doppler';
    refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  });
  async function launch(k) {
    err = '';
    busy = k;
    try {
      await api('integration-launch', { workspace: k });
      clearTimeout(timer);
      await refresh();
    } catch (e) {
      err = e.message;
    } finally {
      busy = '';
    }
  }
  const workspaces = [
    {
      key: 'base',
      title: 'Existing Base pools',
      description: 'Operate an issuer-owned position in the Flaunch or Doppler pool on a private Base fork.',
      icon: Layers3,
    },
    {
      key: 'safe',
      title: 'Safe conversion',
      description:
        'Compare a managed hook and a protected facility, settle a customer order, and recover sponsor inventory.',
      icon: ShieldCheck,
    },
  ];
</script>

<div class="content">
  <header class="page-heading">
    <div>
      <h1>Integration workspaces</h1>
      <p class="intro">Open a private execution workspace or inspect the retained evidence for an existing pool.</p>
    </div>
    <a data-tour="desk-integration-rights" class="button-quiet" href="/desk/rights">Check market rights <ArrowUpRight size={15} /></a>
  </header>
  {#if err}<p class="error" role="alert">{err}</p>{/if}
  <div class="pair-grid">
    {#each workspaces as w}{@const s = data?.companions?.[w.key]}
      <article class="paper-panel">
        <w.icon size={24} strokeWidth={1.6} />
        <h2>{w.title}</h2>
        <p class="subtle">{w.description}</p>
        {#if s?.state === 'ready'}<a class="button-dark" href={companionHref(w.key, s)}>
            Open workspace <ArrowUpRight size={15} />
          </a>
        {:else}<button
            class="button-dark"
            disabled={!data || !!busy || s?.state === 'starting'}
            onclick={() => launch(w.key)}
          >
            {s?.state === 'starting' || busy === w.key ? 'Starting workspace…' : 'Start workspace'}
          </button>{/if}
        {#if s?.state === 'failed'}<p class="error">{s.detail}</p>{/if}
      </article>{/each}
  </div>
  <section class="paper-panel" id="fork-records">
    <h2>Recorded fork operations</h2>
    <a class="button-quiet" href="/desk/history?source=base">Explore fork history <ArrowUpRight size={15}/></a>
    {#if !data}<p role="status">Reading the verified capture…</p>{:else}<p class="subtle">
        Base block {data.capture.fresh_fork_height.toLocaleString()} · {data.steps.length} jobs · {data
          .capture.retained_transactions} retained transactions
      </p>
      {#if data.capture.ended}<p class="subtle">Capture completed {textDate(data.capture.ended)} · Private Base fork</p>{/if}
      <div class="form-grid">
        <label>
          Pool<select
            aria-label="Pool"
            bind:value={market}
            onchange={(e) => inspect(data.steps.find((x) => x.profile === e.currentTarget.value)?.id)}
          >
            <option value="flaunch">Flaunch</option><option value="doppler">Doppler</option>
          </select>
        </label>
        <label>
          Recorded operation<select value={stepId} onchange={(e) => inspect(e.currentTarget.value)}>
            {#each entries as item, i}<option value={item.id}>{i + 1}. {item.action}</option>{/each}
          </select>
        </label>
      </div>
      <div class="actions-row">
        <a href={url('rights', { profile: market })}>Check {market === 'flaunch' ? 'Flaunch' : 'Doppler'} position rights</a>
        <a href={url('base', { profile: market, action: 'adopt' })}>Open this deployment in the fork workbench</a>
      </div>
      {#if step}
        <EvidencePath
          title={step.action}
          source={step.receipts.some((receipt) => receipt.ephemeral) ? 'rehearsed' : 'archived'}
          steps={[
            { id: 'pool', label: market === 'flaunch' ? 'Flaunch' : 'Doppler', summary: 'Pinned Base pool',
              facts: [['Fork block', data.capture.fresh_fork_height]] },
            { id: 'job', via: 'records', label: 'Fork job', summary: entries.find((entry) => entry.id === step.id)?.status?.replaceAll('_', ' ') || step.action,
              facts: [['Job ID', step.id], ['Action', step.action], ['Finished', step.finished ? textDate(step.finished) : null],
                ['Retained receipts', step.receipts.length]] },
            ...step.receipts.map((receipt, index) => ({
              id: receipt.hash, via: index ? 'then' : 'produces', label: receipt.description, summary: receipt.ephemeral ? 'Rehearsal' : 'Private-fork receipt',
              facts: [['Transaction hash', receipt.hash], ['Block', receipt.block], ['Gas used', receipt.gas_used]],
            })),
          ]}
        />
        <a href={url('integrations', { profile: market, job: step.id }) + '#fork-records'}>Open this fork job directly</a>
        {#if step.receipts.length}<table class="data-table">
            <thead><tr><th>Receipt</th><th>Block</th><th>Gas</th></tr></thead><tbody>
              {#each step.receipts as r}<tr>
                  <td>
                    {r.description}<br /><span class="mono">{r.hash}</span>{r.ephemeral ? ' · Rehearsal' : ''}
                  </td><td>{r.block}</td><td>{r.gas_used.toLocaleString()}</td>
                </tr>{/each}
            </tbody>
          </table>{:else}<p>This operation recorded offchain inputs and a result.</p>{/if}<Record
          value={step}
          title="Inspect job inputs and result"
        />{/if}
      <a href="/downloads/fork-receipts.zip" download>Download original fork receipts</a>{/if}
  </section>
</div>
