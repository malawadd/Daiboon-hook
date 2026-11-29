<script>
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import Check from '@lucide/svelte/icons/check';

  let { title, stages, current, next, owner } = $props();
</script>

<section class="workflow" aria-label={title}>
  <div class="workflow-heading">
    <h2>{title}</h2>
    {#if owner}<span>{owner}</span>{/if}
  </div>
  <ol>
    {#each stages as entry, index (entry.label)}
      <li class:complete={entry.done ?? index < current} aria-current={index === current ? 'step' : undefined}>
        {#if index}
          <ArrowRight aria-hidden="true" size={14} />
        {/if}
        <span>
          {#if entry.done ?? index < current}<Check aria-label="Complete" size={13} />{/if}
          {entry.label}
          {#if entry.detail}<small>{entry.detail}</small>{/if}
        </span>
      </li>
    {/each}
  </ol>
  {#if next}<p>{next}</p>{/if}
</section>

<style>
  .workflow {
    display: grid;
    gap: 11px;
    padding: 15px 17px;
    background: var(--surface, white);
    border: 1px solid var(--line, #d9d4cb);
    border-radius: 7px;
  }
  .workflow-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 14px; }
  .workflow .workflow-heading h2 { margin: 0; font-size: 1rem; }
  .workflow-heading span { color: var(--muted, #57514a); font-size: 0.8rem; }
  ol { display: flex; gap: 5px; flex-wrap: wrap; padding: 0; margin: 0; list-style: none; }
  li { display: flex; align-items: center; gap: 5px; color: var(--muted, #57514a); }
  li > span {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px 5px;
    min-height: 27px;
    padding: 3px 8px;
    border: 1px solid var(--line, #d9d4cb);
    border-radius: 4px;
    font-size: 0.75rem;
  }
  li small { font-size: 0.7rem; }
  [aria-current='step'] > span { background: var(--accent-pale, #fbe7df); border-color: var(--accent, #b2472a); color: var(--ink, #25221c); font-weight: 700; }
  .complete > span { color: var(--ink, #25221c); }
  .workflow p { margin: 0; color: var(--ink, #25221c); font-size: 0.875rem; }
</style>
