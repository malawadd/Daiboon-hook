<script>
  import { Handle, Position } from '@xyflow/svelte';
  import { getContext } from 'svelte';
  import { mapInteractions, nodeType, shortAddress } from './graph.js';

  let { data } = $props();
  const ports = [Position.Top, Position.Right, Position.Bottom, Position.Left];
  const type = $derived(nodeType(data.record));
  const { select, measure, move } = getContext(mapInteractions);
  const person = $derived(['issuer', 'provider', 'customer'].includes(data.record.kind));
  const directions = { ArrowUp: [0, -1], ArrowRight: [1, 0], ArrowDown: [0, 1], ArrowLeft: [-1, 0] };

  function onKeyDown(event) {
    const direction = directions[event.key];
    if (!direction || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 64 : 20;
    move(data.record.id, direction[0] * step, direction[1] * step);
  }
</script>

{#each ports as port (port)}
  <Handle id={'out-' + port} type="source" position={port} isConnectable={false} />
  <Handle id={'in-' + port} type="target" position={port} isConnectable={false} />
{/each}

<button
  type="button"
  class="node nopan"
  class:related={data.related}
  class:person
  class:pool={data.record.kind === 'pool'}
  data-tone={type.tone}
  use:measure={{ id: data.record.id, card: true }}
  aria-pressed={data.active}
  aria-label={data.record.label + ', ' + type.label}
  aria-keyshortcuts="ArrowUp ArrowRight ArrowDown ArrowLeft"
  title={data.record.label}
  onkeydown={onKeyDown}
  onclick={(event) => {
    event.stopPropagation();
    select(data.record.id);
  }}
>
  <span class="glyph"><type.icon size={17} strokeWidth={1.75} /></span>
  <span class="text">
    <strong>{data.record.label}</strong>
    <small>{data.record.graphRole || type.label}</small>
    {#if person && data.record.address}<code>{shortAddress(data.record.address)}</code>{/if}
  </span>
</button>

<style>
  :global(.svelte-flow__node-market) :global(.svelte-flow__handle) {
    opacity: 0;
    pointer-events: none;
    border: 0;
    min-width: 0;
    min-height: 0;
    width: 3px;
    height: 3px;
  }
  .node {
    --node-color: #9a4828;
    --node-fill: #f9e6d8;
    --node-line: #e2cdc0;
    border: 1px solid var(--node-line);
    background: #fffdf9;
    color: #29201b;
    border-radius: 7px;
    width: 100%;
    height: 100%;
    padding: 8px 9px;
    display: flex;
    align-items: center;
    gap: 8px;
    text-align: left;
    box-shadow: 0 2px 5px #44250f10;
    cursor: grab;
    box-sizing: border-box;
  }
  :global(.svelte-flow__node.dragging) .node { cursor: grabbing; }
  .node.person {
    border-radius: 32px;
    padding: 5px 11px 5px 9px;
  }
  .node.pool {
    border-radius: 13px 13px 9px 9px;
    border-bottom: 4px double #b76889;
  }
  .node[data-tone='capital'] {
    --node-color: #825623;
    --node-fill: #f7edda;
    --node-line: #e0d3bc;
  }
  .node[data-tone='settlement'] {
    --node-color: #96385f;
    --node-fill: #f5dce8;
    --node-line: #e2c2d1;
  }
  .node[data-tone='policy'] {
    --node-color: #61544d;
    --node-fill: #eee8e2;
    --node-line: #d9cfc6;
  }
  .node:hover, .node.related {
    border-color: var(--node-color);
  }
  .node[aria-pressed='true'] {
    background: var(--node-fill);
    border-color: var(--node-color);
    box-shadow: 0 0 0 3px #fff8ef, 0 0 0 4px var(--node-color);
  }
  .node .glyph {
    width: 31px;
    height: 31px;
    display: grid;
    place-items: center;
    border-radius: 6px;
    flex: none;
    color: var(--node-color);
    background: var(--node-fill);
  }
  .node[aria-pressed='true'] .glyph {
    background: var(--node-color);
    color: #fffdf9;
  }
  .person .glyph {
    width: 36px;
    height: 36px;
    border-radius: 50%;
  }
  .text {
    min-width: 0;
  }
  strong {
    font-size: 15.5px;
    font-weight: 680;
    line-height: 1.07;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    line-clamp: 2;
    -webkit-line-clamp: 2;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  small {
    display: block;
    margin-top: 3px;
    color: #6d5b50;
    font-size: 11.5px;
    font-weight: 560;
    line-height: 1.15;
    letter-spacing: 0.025em;
  }
  .person strong { font-size: 15px; }
  .person code { color: #71594a; display: block; margin-top: 2px; white-space: nowrap; font: 9.5px/1.1 var(--mono); }
</style>
