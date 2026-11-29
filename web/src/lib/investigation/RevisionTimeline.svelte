<script>
  import { tick } from 'svelte';
  import ArrowDownRight from '@lucide/svelte/icons/arrow-down-right';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import { actionLabel, isHandover } from './graph.js';

  let { steps, revision, latest, compare, pinned, onRevision, onCompare } = $props();
  let track = $state();
  const current = $derived(steps.findIndex((step) => step.revision === revision));
  let previousRevision;

  $effect(() => {
    if (previousRevision === revision || !track) return;
    previousRevision = revision;
    void tick().then(() => {
      if (track) reveal(track.querySelector('[aria-current="step"]'));
    });
  });

  function reveal(button) {
    if (!button || !track) return;
    const item = button.getBoundingClientRect();
    const bounds = track.getBoundingClientRect();
    if (item.left < bounds.left || item.right > bounds.right)
      track.scrollLeft += item.left - bounds.left - (bounds.width - item.width) / 2;
  }

  function stepKey(event, index) {
    const key = event.key;
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    const target = key === 'Home' ? 0 : key === 'End' ? steps.length - 1 :
      Math.min(steps.length - 1, Math.max(0, index + (key === 'ArrowRight' ? 1 : -1)));
    const button = track?.querySelectorAll('button')[target];
    button?.focus({ preventScroll: true });
    reveal(button);
  }
</script>

<section class="revisions" aria-labelledby="market-timeline-title">
  <header>
    <div>
      <h2 id="market-timeline-title">Revision timeline</h2>
      <p>{steps.length} {steps.length === 1 ? 'revision' : 'revisions'} · {pinned ? 'Historical view' : 'Viewing latest'}</p>
    </div>
    <div class="actions">
      {#if pinned}
        <button type="button" class="latest" onclick={() => onRevision(null)}>Latest <ArrowDownRight size={14} /></button>
      {/if}
      {#if steps.length > 1 || compare}
        <label class="compare">
          <span class="sr-only">Compare revision</span>
          <select value={compare ?? ''} onchange={(event) => onCompare(event.currentTarget.value)}>
            <option value="">Compare revision</option>
            {#each [...steps].reverse() as step (step.revision)}
              {#if step.revision !== revision}
                <option value={step.revision}>r{step.revision} · {actionLabel(step.action)}</option>
              {/if}
            {/each}
          </select>
        </label>
      {/if}
      <div class="arrow-controls" aria-label="Step through revisions">
        <button type="button" aria-label="Previous revision" title="Previous revision"
          disabled={current < 1} onclick={() => onRevision(steps[current - 1]?.revision)}><ChevronLeft size={17} /></button>
        <button type="button" aria-label="Next revision" title="Next revision"
          disabled={current < 0 || current >= steps.length - 1}
          onclick={() => onRevision(steps[current + 1]?.revision)}><ChevronRight size={17} /></button>
      </div>
    </div>
  </header>

  {#if steps.length}
    <ol class="track" aria-label="Market revisions" bind:this={track}>
      {#each steps as step, i (step.revision)}
        <li class:handover={isHandover(step)} class:comparison={step.revision === compare}>
          <button
            type="button"
            aria-current={step.revision === revision ? 'step' : undefined}
            aria-label={`Revision ${step.revision}, ${actionLabel(step.action)}${step.revision === latest ? ', latest' : ''}`}
            tabindex={step.revision === revision || (i === 0 && current < 0) ? 0 : -1}
            onclick={() => onRevision(step.revision)}
            onkeydown={(event) => stepKey(event, i)}
          >
            <span class="rev">r{step.revision}</span>
            <span class="dot" aria-hidden="true"></span>
            <strong>{actionLabel(step.action)}</strong>
            <span class="context">
              {step.block != null ? `Block ${step.block.toLocaleString('en-US')}` : step.role ? actionLabel(step.role) : 'Journal'}
            </span>
          </button>
        </li>
      {/each}
    </ol>
  {:else}
    <p class="empty">Revision history is unavailable.</p>
  {/if}
</section>

<style>
  .revisions {
    border-top: 1px solid var(--mi-line);
    min-width: 0;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
    padding: 11px 0 8px;
  }
  h2 {
    margin: 0;
    font: 28px/1.03 var(--serif);
  }
  p {
    margin: 3px 0 0;
    color: var(--mi-muted);
    font-size: 12px;
  }
  .actions, .arrow-controls {
    display: flex;
    align-items: center;
    gap: 7px;
  }
  select, .latest, .arrow-controls button {
    background: var(--mi-white);
    color: var(--mi-ink);
    border: 1px solid var(--mi-line);
    border-radius: 6px;
    min-height: 34px;
    font-size: 12px;
    font-weight: 600;
  }
  select {
    max-width: 190px;
    padding: 0 24px 0 9px;
  }
  .latest {
    padding: 0 9px;
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .arrow-controls {
    gap: 0;
  }
  .arrow-controls button {
    width: 34px;
    display: grid;
    place-items: center;
  }
  .arrow-controls button:first-child {
    border-radius: 6px 0 0 6px;
    border-right: 0;
  }
  .arrow-controls button:last-child {
    border-radius: 0 6px 6px 0;
  }
  .latest:hover, .arrow-controls button:enabled:hover, select:hover {
    background: var(--mi-tint);
  }
  .track {
    padding: 0 2px 8px;
    display: flex;
    list-style: none;
    margin: 0 -2px;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-color: #d8c6b8 transparent;
    scrollbar-width: thin;
  }
  li {
    display: block;
    flex: 0 0 117px;
    position: relative;
    min-width: 0;
  }
  li::after {
    content: '';
    height: 1px;
    background: #d3bfb0;
    position: absolute;
    top: 36px;
    z-index: 0;
    left: 0;
    right: 0;
    pointer-events: none;
  }
  .track button {
    display: grid;
    grid-template-rows: 17px 20px 1fr auto;
    gap: 2px;
    width: 100%;
    text-align: left;
    border: 0;
    border-radius: 5px;
    color: var(--mi-ink);
    background: transparent;
    padding: 8px 9px 8px 12px;
    min-height: 102px;
    position: relative;
    z-index: 1;
  }
  .track button:focus-visible {
    outline-offset: -2px;
  }
  .track button:hover {
    background: #f0e2d47a;
  }
  .track button[aria-current='step'] {
    background: #f7e2d3;
  }
  li.comparison button {
    background: #f3e2eb;
  }
  .rev, .context {
    font: 10px/1.5 var(--mono);
    color: var(--mi-muted);
  }
  .rev {
    color: var(--mi-orange);
  }
  .dot {
    align-self: center;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    border: 1px solid #a5816d;
    background: var(--mi-paper);
    margin-left: 1px;
  }
  .handover .dot, .comparison .dot {
    border-color: var(--mi-pink);
    background: var(--mi-pink);
  }
  [aria-current='step'] .dot {
    border-color: var(--mi-orange);
    background: var(--mi-orange);
    box-shadow: 0 0 0 3px #ebc5aa;
  }
  .track strong {
    font-size: 11.5px;
    line-height: 1.2;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    line-clamp: 2;
    -webkit-line-clamp: 2;
    overflow: hidden;
  }
  .context {
    font-size: 9px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .empty {
    margin: 1rem 0;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    clip-path: inset(50%);
    overflow: hidden;
    white-space: nowrap;
  }
  @media (max-width: 840px) {
    header {
      align-items: start;
      flex-wrap: wrap;
    }
  }
</style>
