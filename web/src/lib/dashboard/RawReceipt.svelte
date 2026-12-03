<script lang="ts">
  import { onDestroy } from 'svelte';
  import { block, number, short } from './model';

  type RawLog = { address: string; logIndex: number | string; topics: string[]; data: string };
  type RawReceipt = { status: 'verified'; source?: string; blockNumber?: number | string; blockHash?: string; txHash?: string; logs: RawLog[] };

  let { id, snapshot }: { id: string; snapshot?: string } = $props();
  let raw = $state<RawReceipt>();
  let pending = $state(false);
  let failure = $state('');
  let visible = $state(25);
  let controller: AbortController;
  onDestroy(() => controller?.abort());

  async function load() {
    if (raw || pending) return;
    const request = new AbortController();
    controller = request;
    pending = true;
    failure = '';
    try {
      const query = new URLSearchParams({ view: 'evidence', id, raw: '1' });
      if (snapshot) query.set('snapshot', snapshot);
      const response = await fetch(`/api/dashboard?${query}`, { signal: request.signal, headers: { accept: 'application/json' } });
      if (!response.ok) throw new Error(`Receipt data returned HTTP ${response.status}.`);
      const payload = await response.json();
      if (payload.raw?.status !== 'verified' || !Array.isArray(payload.raw.logs)) {
        failure = typeof payload.raw?.reason === 'string' ? payload.raw.reason : 'Raw receipt data is unavailable.';
        return;
      }
      raw = payload.raw;
    } catch (error) {
      if (request.signal.aborted) return;
      failure = error instanceof Error ? error.message : 'Raw receipt data is unavailable.';
    } finally {
      if (!request.signal.aborted) pending = false;
    }
  }

  function toggle(event: Event) {
    if (event.currentTarget instanceof HTMLDetailsElement && event.currentTarget.open && !failure) void load();
  }
</script>

<details class="dash-panel raw-receipt" ontoggle={toggle}>
  <summary>Raw transaction receipt</summary>
  {#if pending}<p class="dash-muted raw-status" role="status">Requesting receipt data…</p>
  {:else if failure}<div class="raw-status" role="alert"><p>{failure}</p><button class="dash-small-button" type="button" onclick={load}>Retry receipt</button></div>
  {:else if raw}
    <dl class="evidence-fields">
      <div><dt>Source</dt><dd>{raw.source || 'Verified receipt'}</dd></div>
      <div><dt>Block</dt><dd>{block(raw.blockNumber)}</dd></div>
      {#if raw.blockHash}<div><dt>Block hash</dt><dd>{raw.blockHash}</dd></div>{/if}
      {#if raw.txHash}<div><dt>Transaction</dt><dd>{raw.txHash}</dd></div>{/if}
      <div><dt>Total logs</dt><dd>{number(raw.logs.length)}</dd></div>
    </dl>
    <ol class="receipt-log-list" aria-label="Raw receipt logs">
      {#each raw.logs.slice(0, visible) as log (`${log.address}:${log.logIndex}`)}
        <li>
          <details>
            <summary><span>Log {log.logIndex}</span> <code>{short(log.address)}</code></summary>
            <dl class="evidence-fields">
              <div><dt>Emitter</dt><dd>{log.address}</dd></div>
              {#each log.topics || [] as topic, index (`${index}:${topic}`)}<div><dt>Topic {index}</dt><dd>{topic}</dd></div>{/each}
              <div><dt>Data</dt><dd>{log.data}</dd></div>
            </dl>
          </details>
        </li>
      {/each}
    </ol>
    {#if visible < raw.logs.length}<div class="dash-pages"><button class="dash-small-button" type="button" onclick={() => visible += 25}>Show {Math.min(25, raw.logs.length - visible)} more logs</button></div>{/if}
  {/if}
</details>
