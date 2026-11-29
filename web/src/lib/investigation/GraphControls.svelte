<script>
  import { useSvelteFlow, useViewport } from '@xyflow/svelte';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ArrowUp from '@lucide/svelte/icons/arrow-up';
  import Maximize from '@lucide/svelte/icons/maximize';
  import Minus from '@lucide/svelte/icons/minus';
  import Move from '@lucide/svelte/icons/move';
  import Plus from '@lucide/svelte/icons/plus';
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import { untrack } from 'svelte';

  let { minZoom, maxZoom, bounds, fitReady, fitRequest, selectedCard, onMove, onReset, moved } = $props();
  let nudging = $state(false);
  let applied;
  const viewport = useViewport();
  const zoom = $derived(viewport.current.zoom);
  const { fitBounds, zoomIn, zoomOut } = useSvelteFlow();
  const directions = [
    { label: 'left', icon: ArrowLeft, dx: -32, dy: 0 }, { label: 'up', icon: ArrowUp, dx: 0, dy: -32 },
    { label: 'down', icon: ArrowDown, dx: 0, dy: 32 }, { label: 'right', icon: ArrowRight, dx: 32, dy: 0 },
  ];

  $effect(() => {
    const request = fitRequest;
    if (!fitReady || applied === request) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        applied = request;
        void untrack(fit);
      });
    });
    return () => cancelAnimationFrame(frame);
  });

  function fit() {
    if (bounds) return fitBounds(bounds, { padding: { top: '34px', bottom: '43px', left: '14px', right: '14px' } });
  }
</script>

<div class="controls nodrag nopan" aria-label="Map controls" role="group">
  {#if nudging && selectedCard}
    <div class="nudges" aria-label={'Move ' + selectedCard.label} role="group">
      {#each directions as direction (direction.label)}
        <button type="button" aria-label={'Move ' + selectedCard.label + ' ' + direction.label}
          title={'Move ' + direction.label} onclick={() => onMove(direction.dx, direction.dy)}><direction.icon size={15} /></button>
      {/each}
    </div>
  {/if}
  <button type="button" aria-label="Move selected card" aria-expanded={Boolean(nudging && selectedCard)}
    title={selectedCard ? 'Move ' + selectedCard.label : 'Select a card to move it'} disabled={!selectedCard}
    onclick={() => nudging = !nudging}><Move size={15} /></button>
  <button type="button" class="reset" aria-label="Reset layout" title="Reset layout" disabled={!moved}
    onclick={onReset}><RotateCcw size={14} /></button>
  <button type="button" class="nopan" aria-label="Zoom out" title="Zoom out" disabled={zoom <= minZoom + 0.01}
    onclick={() => zoomOut()}><Minus size={15} /></button>
  <output aria-label="Map zoom">{Math.round(zoom * 100)}%</output>
  <button type="button" class="nopan" aria-label="Zoom in" title="Zoom in" disabled={zoom >= maxZoom - 0.01}
    onclick={() => zoomIn()}><Plus size={15} /></button>
  <button type="button" class="nopan fit" aria-label="Fit map" title="Fit map"
    onclick={fit}><Maximize size={14} /></button>
</div>

<style>
  .controls, .nudges {
    gap: 0;
    display: flex;
    align-items: center;
    padding: 2px;
    background: #fffbf5;
    border: 1px solid #dfd1c5;
    border-radius: 6px;
    box-shadow: 0 2px 4px #33210b0d;
  }
  .controls { z-index: 3; position: absolute; right: 13px; bottom: 13px; }
  .nudges { position: absolute; right: 0; bottom: calc(100% + 5px); }
  button {
    border: 0;
    background: transparent;
    color: #45362c;
    height: 27px;
    width: 26px;
    display: grid;
    place-items: center;
    border-radius: 3px;
  }
  button:hover:enabled, button[aria-expanded='true'] {
    background: #f1e6d9;
  }
  button:disabled { opacity: .39; }
  output {
    min-width: 35px;
    color: #5f5046;
    text-align: center;
    font: 10px var(--mono);
  }
  .fit {
    margin-left: 2px;
    border-left: 1px solid #eadfd5;
    border-radius: 0 3px 3px 0;
  }
  .reset { margin-right: 2px; border-right: 1px solid #eadfd5; }
</style>
