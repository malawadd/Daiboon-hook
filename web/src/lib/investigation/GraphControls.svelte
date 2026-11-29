<script>
  import { useSvelteFlow, useViewport } from '@xyflow/svelte';
  import Maximize from '@lucide/svelte/icons/maximize';
  import Minus from '@lucide/svelte/icons/minus';
  import Plus from '@lucide/svelte/icons/plus';

  let { minZoom, maxZoom } = $props();
  const viewport = useViewport();
  const zoom = $derived(viewport.current.zoom);
  const { fitView, zoomIn, zoomOut } = useSvelteFlow();
</script>

<div class="controls" aria-label="Map controls">
  <button type="button" class="nopan" aria-label="Zoom out" title="Zoom out" disabled={zoom <= minZoom + 0.01}
    onclick={() => zoomOut()}><Minus size={15} /></button>
  <output aria-label="Map zoom">{Math.round(zoom * 100)}%</output>
  <button type="button" class="nopan" aria-label="Zoom in" title="Zoom in" disabled={zoom >= maxZoom - 0.01}
    onclick={() => zoomIn()}><Plus size={15} /></button>
  <button type="button" class="nopan fit" aria-label="Fit all nodes" title="Fit all nodes"
    onclick={() => fitView({ padding: '6%', maxZoom: 1.4 })}><Maximize size={14} /></button>
</div>

<style>
  .controls {
    z-index: 3;
    position: absolute;
    right: 13px;
    bottom: 13px;
    gap: 0;
    display: flex;
    align-items: center;
    padding: 2px;
    background: #fffbf5;
    border: 1px solid #dfd1c5;
    border-radius: 6px;
    box-shadow: 0 2px 4px #33210b0d;
  }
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
  button:hover:enabled {
    background: #f1e6d9;
  }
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
</style>
