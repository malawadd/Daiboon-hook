<script>
  import { onMount } from 'svelte';
  import EvidencePath from './EvidencePath.svelte';
  import Record from './Record.svelte';
  import { api } from './http.js';
  import { rightsPath } from './integration-evidence.mjs';
  const views = {
    custody: 'Custody and recovery',
    protocol: 'Protocol dependencies',
    service: 'Provider compensation',
  };
  let catalog = $state(null),
    profile = $state('flaunch'),
    view = $state('custody'),
    rights = $state(['issuerRecovery', 'operatorOwnsLPFees']),
    result = $state(null),
    message = $state(''),
    pending = $state(false);
  let current = $derived(catalog?.profiles.find((p) => p.id === profile));
  function label(s) {
    return s.replaceAll(/([A-Z])([A-Z][a-z])/g, '$1 $2')
      .replaceAll(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/^./, (x) => x.toUpperCase());
  }
  onMount(() => {
    api('commission-adapters')
      .then((v) => (catalog = v))
      .catch((e) => (message = e.message));
  });
  async function evaluate() {
    const p = profile,
      chosen = [...rights];
    pending = true;
    message = '';
    try {
      const r = await api('commission-adapter-check', { profile: p, required_rights: chosen });
      if (p === profile && chosen.join() === rights.join()) result = r;
    } catch (e) {
      message = e.message;
    } finally {
      pending = false;
    }
  }
</script>

<div class="content">
  <header class="page-heading">
    <div>
      <h1>Market rights</h1>
      <p class="intro">Check what a provider can promise for this exact deployment.</p>
    </div>
  </header>
  {#if message}<p class="error" role="alert">{message}</p>{/if}
  {#if catalog}<div class="pair-grid">
      <form
        class="paper-panel"
        onsubmit={(e) => {
          e.preventDefault();
          evaluate();
        }}
        oninput={() => (result = null)}
      >
        <h2>Offer requirements</h2>
        <div class="form-grid">
          <label>
            Deployment<select bind:value={profile}>
              {#each catalog.profiles as p}<option value={p.id}>{p.name}</option>{/each}
            </select>
          </label>
        </div>
        <p class="subtle">Select the rights the issuer needs from the commissioned service.</p>
        {#each Object.keys(catalog.rights) as id}<label class="right">
            <input type="checkbox" bind:group={rights} value={id} />
            {label(id)}
          </label>{/each}
        <div class="actions-row">
          <button class="button-dark" disabled={pending || !rights.length}>Check selected rights</button>
        </div>
      </form>
      <div>
        <section class="paper-panel">
          <h2>Deployment relationships</h2>
          <nav class="tabbar" aria-label="Authority paths">
            {#each Object.entries(views) as [key, title]}
              <button type="button" aria-pressed={view === key} onclick={() => (view = key)}>{title}</button>
            {/each}
          </nav>
          {#key profile + view}
            <EvidencePath title={views[view]} source="archived" steps={rightsPath(current, view)} />
          {/key}
          <p class="subtle">{current.evidence.scope}</p>
          {#if current.fork_height}
            <a href={'/desk/integrations#fork-records'}>Open private Base fork records</a>
          {/if}
        </section>
        <section class="paper-panel" aria-live="polite">
          <h2>Authority assessment</h2>
          {#if result}
            <p class="feedback" class:error={!result.compatible}>
              {result.compatible ? 'This deployment supports the selected requirements.' : 'This deployment cannot meet every selected requirement.'}
            </p>
            {#each result.checks as check}
              <h3>{check.supported ? 'Supported' : 'Unavailable'} · {label(check.right)}</h3>
              <p>{check.explanation}</p>
            {/each}
            <Record value={result.evidence} title="Verify the underlying evidence" />
          {:else}<p class="subtle">Choose the rights in the offer, then run the check.</p>{/if}
        </section>
      </div>
    </div>{:else}<p role="status">Loading deployment profiles…</p>{/if}
</div>

<style>
  .right {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 8px 0;
  }
  .right input {
    accent-color: var(--accent);
  }
</style>
