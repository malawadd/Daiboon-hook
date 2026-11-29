<script>
  import ArrowRight from '@lucide/svelte/icons/arrow-right';

  const sources = {
    archived: 'Archived evidence',
    live: 'Live observation',
    planned: 'Prepared plan',
    recorded: 'Recorded private-fork state',
    rehearsed: 'Private rehearsal',
    settled: 'Private-chain settlement',
    unavailable: 'Unavailable',
  };
  let {
    title,
    source,
    steps,
    note = '',
  } = $props();
  const id = $props.id();
  let selected = $state('');
  const current = $derived(steps.find((step) => step.id === selected) ?? steps[0]);
</script>

<section class="evidence-map" aria-label={title}>
  <header>
    <h3>{title}</h3>
    <span class="map-source" data-source={source}>{sources[source]}</span>
  </header>
  {#if note}<p class="map-note">{note}</p>{/if}
  <ol class="map-route" class:compact={steps.length <= 4} aria-label={title + ' path'}>
    {#each steps as step (step.id)}
      <li>
        {#if step.via}
          <span class="map-connection">
            <span>{step.via}</span><ArrowRight size={16} aria-hidden="true" />
          </span>
        {/if}
        <button
          type="button"
          class="map-step"
          data-unavailable={step.unavailable || undefined}
          aria-controls={id}
          aria-pressed={current?.id === step.id}
          onclick={() => (selected = step.id)}
        >
          <strong>{step.label}</strong>
          {#if step.summary}<small>{step.summary}</small>{/if}
        </button>
      </li>
    {/each}
  </ol>
  {#if current}
    <div class="map-detail" {id} aria-live="polite">
      <h4>{current.label}</h4>
      {#if current.detail}<p>{current.detail}</p>{/if}
      {#if current.facts?.some(([, value]) => value != null && value !== '')}
        <dl>
          {#each current.facts as [label, value]}
            {#if value != null && value !== ''}
              <div><dt>{label}</dt><dd>{value}</dd></div>
            {/if}
          {/each}
        </dl>
      {/if}
    </div>
  {/if}
</section>

<style>
  .evidence-map {
    display: grid;
    gap: 10px;
    min-width: 0;
    margin-block: 8px 16px;
    container-type: inline-size;
  }
  header {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 6px 12px;
  }
  header h3,
  .map-detail h4,
  .map-detail p,
  .map-note {
    margin: 0;
  }
  .map-source {
    display: inline-flex;
    padding: 2px 8px;
    border-radius: 20px;
    background: #e4eee3;
    color: #2b5540;
    font-size: 11px;
    font-weight: 650;
    white-space: nowrap;
  }
  .map-source[data-source='archived'],
  .map-source[data-source='recorded'],
  .map-source[data-source='planned'] {
    background: #f1e9df;
    color: #5e5044;
  }
  .map-source[data-source='rehearsed'] {
    background: #eee9d4;
    color: #605128;
  }
  .map-source[data-source='unavailable'] {
    background: #faeae4;
    color: #812e23;
  }
  .map-note {
    color: var(--muted);
  }
  .map-route {
    display: flex;
    gap: 6px;
    padding: 4px;
    margin: 0 -4px;
    list-style: none;
    overflow-x: auto;
    scrollbar-width: thin;
  }
  li {
    display: flex;
    flex: 1 0 auto;
    align-items: stretch;
    gap: 6px;
  }
  .map-connection {
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 3px;
    max-width: 60px;
    color: var(--muted);
    font-size: 10px;
    text-align: center;
    line-height: 1.15;
  }
  .evidence-map button.map-step {
    display: grid;
    flex: 1;
    align-content: start;
    justify-items: start;
    gap: 4px;
    min-width: 90px;
    max-width: 210px;
    min-height: 58px;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
    color: var(--ink);
    text-align: left;
    line-height: 1.25;
    white-space: normal;
  }
  .map-step strong {
    font-size: 12px;
  }
  .map-step small {
    color: var(--muted);
    font-size: 11px;
  }
  @container (min-width: 440px) {
    .map-route.compact li {
      flex: 1 1 0;
      min-width: 0;
    }
    .evidence-map .map-route.compact button.map-step {
      width: 100%;
      min-width: 0;
      max-width: none;
      overflow-wrap: anywhere;
    }
    .map-route.compact .map-connection {
      flex: 0 0 36px;
    }
  }
  .evidence-map button.map-step:hover,
  .evidence-map button.map-step[aria-pressed='true'] {
    border-color: var(--accent);
    background: var(--accent-pale);
  }
  .evidence-map button.map-step[data-unavailable] {
    border-style: dashed;
  }
  .map-detail {
    display: grid;
    gap: 5px;
    min-width: 0;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: 5px;
    background: var(--paper);
    overflow-wrap: anywhere;
  }
  .map-detail dl,
  .map-detail dd {
    margin: 0;
  }
  .map-detail dl {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 135px), 1fr));
    gap: 6px 14px;
  }
  .map-detail dt {
    color: var(--muted);
    font-size: 11px;
  }
  .map-detail dd {
    font: 11px/1.5 var(--mono);
  }
</style>
