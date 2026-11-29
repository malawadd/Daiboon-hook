<script>
  import { BaseEdge, EdgeLabel } from '@xyflow/svelte';
  import { getContext } from 'svelte';
  import { mapInteractions } from './graph.js';

  let { id, markerEnd, data } = $props();
  const { select, measure } = getContext(mapInteractions);
  const line = $derived(`stroke:${data.color};stroke-width:${data.active ? 2.6 : data.related || data.tone === 'historical' ? 1.95 : 1.35}px;` +
    `opacity:${data.active || data.related ? 1 : 0.82};` +
    (data.tone === 'historical' ? 'stroke-dasharray:7 4;' : data.tone === 'policy' ? 'stroke-dasharray:4 3;' : ''));
</script>

<BaseEdge {id} path={data.route.path} {markerEnd} style={line} interactionWidth={10} />
<EdgeLabel x={data.route.label.x} y={data.route.label.y} class="relationship-label" transparent>
  <button
    type="button"
    class="edge nopan"
    data-relationship={id}
    use:measure={{ id, content: data.caption.content }}
    style:--edge-color={data.color}
    aria-pressed={data.active}
    aria-describedby={'endpoints-' + id}
    title={`${data.sourceName} → ${data.targetName} · ${data.record.verb}`}
    onclick={(event) => {
      event.stopPropagation();
      select(id);
    }}
  >
    {data.caption.label}
    {#if data.caption.context}<small>{data.caption.context}</small>{/if}
  </button>
  <span class="endpoints" id={'endpoints-' + id}>{data.sourceName} → {data.targetName}</span>
</EdgeLabel>

<style>
  :global(.svelte-flow__edge-label.relationship-label) {
    width: max-content;
    padding: 0;
    pointer-events: none !important;
  }
  .edge {
    display: block;
    width: max-content;
    max-width: 146px;
    min-height: 25px;
    box-sizing: border-box;
    border: 1px solid transparent;
    color: var(--edge-color);
    background: #f8f3ec;
    border-radius: 5px;
    padding: 3px 6px;
    font-size: 14px;
    font-weight: 650;
    line-height: 1.12;
    text-wrap: balance;
    overflow-wrap: anywhere;
    pointer-events: auto;
  }
  .edge:hover, .edge[aria-pressed='true'] {
    border-color: var(--edge-color);
  }
  .edge[aria-pressed='true'] {
    background: var(--edge-color);
    color: #fffdf9;
  }
  small { display: block; margin-top: 2px; font: 10px/1.15 var(--mono); }
  .endpoints { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; }
</style>
