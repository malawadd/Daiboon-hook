<script>
  import { onMount } from 'svelte';
  import { api } from './integrations/http.js';
  let entries = $state(null),
    problem = $state(''),
    active = true,
    resuming = $state('');
  let deployments = $state([]),
    logs = $state(null),
    selected = $state('');
  async function chain(stream = '') {
    try {
      const r = await api('workspace/chain' + (stream ? '?stream=' + encodeURIComponent(stream) : ''));
      if (!active) return;
      if (stream) {
        if (stream === selected) logs = r.logs;
      } else deployments = r.deployments;
    } catch (e) {
      if (active) problem = e.message;
    }
  }
  async function load() {
    try {
      const r = await api('workspace/commands');
      if (active) {
        entries = r;
        problem = '';
      }
    } catch (e) {
      if (active) problem = e.message;
    }
  }
  async function resume(id) {
    resuming = id;
    try {
      await api('workspace/commands', { id });
      await load();
    } catch (e) {
      problem = e.message;
    } finally {
      resuming = '';
    }
  }
  onMount(() => {
    active = true;
    load();
    chain();
    const timer = setInterval(() => {
      chain();
      if (selected) chain(selected);
    }, 10000);
    window.addEventListener('daiboon:workspace', load);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('daiboon:workspace', load);
    };
  });
</script>

<div class="content">
  <header class="page-heading">
    <div>
      <h1>Command queue</h1>
      <p class="intro">Follow requests from acceptance through execution and reconciliation.</p>
    </div>
  </header>
  {#if problem}<p class="error" role="alert">{problem}</p>{/if}
  {#if entries?.length}{#each entries as cmd (cmd.id)}<article class="paper-panel">
        <div class="page-heading">
          <h2>{cmd.operation.replaceAll('-', ' ')}</h2>
          <strong>{cmd.state.replaceAll('_', ' ')}</strong>
        </div>
        <p class="subtle">
          {new Date(cmd.updatedAt).toLocaleString()}
          {#if cmd.attempts} · Attempt {cmd.attempts}{/if}
          {#if cmd.worker} · <span title={cmd.worker}>Worker {cmd.worker.replace(/^desk-/, '').slice(0, 8)}</span>{/if}
        </p>
        {#if cmd.detail}<p>{cmd.detail}</p>{/if}{#if cmd.marketId}<a
            href={'/desk/operations?id=' + encodeURIComponent(cmd.marketId)}
          >
            Open market
          </a>{/if}
        {#if cmd.state === 'needs_review'}<button
            disabled={resuming === cmd.id}
            onclick={() => resume(cmd.id)}
          >
            Reconcile original request
          </button>{/if}
      </article>{/each}
  {:else if entries}<section class="paper-panel">
      <h2>No commands yet</h2>
      <p>Requests appear here when an issuer submits work.</p>
      <a href="/desk/commission">Commission a market</a>
    </section>{:else}<p role="status">Loading command history…</p>{/if}
  {#if deployments.length}<section class="paper-panel">
      <h2>Canonical chain activity</h2>
      <label>
        Deployment<select
          bind:value={selected}
          onchange={() => {
            logs = null;
            if (selected) chain(selected);
          }}
        >
          <option value="">Choose a deployment</option>{#each deployments as d}<option value={d.stream}>
              {d.stream.split('/').at(-1)} · chain {d.chainId} · block {d.height}
            </option>{/each}
        </select>
      </label>
      {#if logs}{#each logs as l}<details class="result">
            <summary>Block {l.number} · log {l.index} · {l.address.slice(0, 10)}…</summary>
            <dl class="kv">
              <dt>Transaction</dt>
              <dd>{l.transaction}</dd>
              <dt>Block hash</dt>
              <dd>{l.hash}</dd>
              <dt>Topics</dt>
              <dd>{l.topics.join(' ')}</dd>
              <dt>Data</dt>
              <dd>{l.data}</dd>
            </dl>
          </details>{:else}<p>No contract logs through the indexed block.</p>{/each}{/if}
    </section>{/if}
</div>
