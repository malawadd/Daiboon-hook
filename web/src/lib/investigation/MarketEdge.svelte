<script>
  import { BaseEdge, EdgeLabel, getBezierPath, Position } from '@xyflow/svelte';
  import { getContext } from 'svelte';
  import { displayAmount, graphSelection } from './graph.js';

  let { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, data } = $props();
  const select = getContext(graphSelection);
  const horizontal = $derived(sourcePosition === Position.Left || sourcePosition === Position.Right);
  const labelWidth = $derived(horizontal ? Math.max(68, Math.min(140, Math.abs(targetX - sourceX) - 8)) : 110);
  const edge = $derived.by(() => {
    if (data.outsideOwner) {
      const top = sourceY - 136;
      const right = targetX + 25;
      return [
        `M ${sourceX} ${sourceY} V ${top + 9} Q ${sourceX} ${top} ${sourceX + 9} ${top}
          H ${right - 9} Q ${right} ${top} ${right} ${top + 9} V ${targetY - 9}
          Q ${right} ${targetY} ${right - 9} ${targetY} H ${targetX}`,
        (sourceX + right) / 2, top,
      ];
    }
    if (!data.lane) {
      return getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, curvature: 0.26 });
    }
    const sourceSide = sourcePosition === Position.Left || sourcePosition === Position.Top ? -1 : 1;
    const targetSide = targetPosition === Position.Left || targetPosition === Position.Top ? -1 : 1;
    const span = horizontal ? Math.abs(targetX - sourceX) : Math.abs(targetY - sourceY);
    const bend = Math.max(21, span * 0.4);
    const offset = data.lane * 36;
    const [ax, ay, bx, by] = horizontal
      ? [sourceX + sourceSide * bend, sourceY + offset, targetX + targetSide * bend, targetY + offset]
      : [sourceX + offset, sourceY + sourceSide * bend, targetX + offset, targetY + targetSide * bend];
    return [
      `M ${sourceX},${sourceY} C ${ax},${ay} ${bx},${by} ${targetX},${targetY}`,
      (sourceX + 3 * ax + 3 * bx + targetX) / 8,
      (sourceY + 3 * ay + 3 * by + targetY) / 8,
    ];
  });
  const line = $derived(`stroke:${data.color};stroke-width:${data.active ? 2.6 : data.related || data.tone === 'historical' ? 1.95 : 1.35}px;` +
    `opacity:${data.active || data.related ? 1 : 0.78};` +
    (data.tone === 'historical' ? 'stroke-dasharray:7 4;' : data.tone === 'policy' ? 'stroke-dasharray:4 3;' : ''));
</script>

<BaseEdge {id} path={edge[0]} {markerEnd} style={line} interactionWidth={20} />
{#if !data.spotlight || data.active || data.record.kind !== 'obligation' || data.record.mapLabel}
<EdgeLabel x={edge[1]} y={edge[2]} transparent>
  <button
    type="button"
    class="edge nopan"
    style:--edge-color={data.color}
    style:max-width={labelWidth + 'px'}
    aria-pressed={data.active}
    title={data.record.verb}
    onclick={(event) => {
      event.stopPropagation();
      select(data.record.id);
    }}
  >{data.record.mapLabel || (data.record.kind === 'swap' && data.record.amount
    ? displayAmount(data.record.amount.raw, data.record.amount.decimals, data.record.amount.symbol || data.record.amount.unit)
    : data.record.verb)}</button>
</EdgeLabel>
{/if}

<style>
  .edge {
    border: 1px solid transparent;
    color: var(--edge-color);
    background: #f8f3ec;
    border-radius: 4px;
    padding: 1px 4px;
    font-size: 12.5px;
    font-weight: 650;
    line-height: 1.08;
    text-wrap: balance;
    min-width: min-content;
    white-space: normal;
  }
  .edge:hover, .edge[aria-pressed='true'] {
    border-color: var(--edge-color);
  }
  .edge[aria-pressed='true'] {
    background: var(--edge-color);
    color: #fffdf9;
  }
</style>
