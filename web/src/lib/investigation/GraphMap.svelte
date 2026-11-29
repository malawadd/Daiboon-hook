<script>
  import { Background, SvelteFlow } from '@xyflow/svelte';
  import { setContext, untrack } from 'svelte';
  import workerUrl from 'elkjs/lib/elk-worker.min.js?url';
  import '@xyflow/svelte/style.css';
  import MarketEdge from './MarketEdge.svelte';
  import MarketNode from './MarketNode.svelte';
  import GraphControls from './GraphControls.svelte';
  import { anchorPositions, flowElements, layoutNeighbors, mapInteractions, mapRelationships, mapRoutes, nodeHeight, nodeWidth } from './graph.js';
  import { freeCardPosition } from './map-geometry.js';

  let { graph, focus, onSelect, onList, hidden } = $props();
  const nodeTypes = { market: MarketNode };
  const edgeTypes = { market: MarketEdge };
  const minZoom = 0.32;
  const maxZoom = 2;
  let arranged = $state.raw(null);
  let measurements = $state.raw({ cards: new Map(), labels: new Map() });
  let dragging = $state.raw(null);
  let fitRequest = $state(0);
  let moveMessage = $state('');
  let engine;
  let stopEngine;
  let layoutGraph;
  const storageKey = untrack(() => `daiboon:market-map:${JSON.stringify([graph.marketId, graph.lens, graph.overview || 'market'])}`);
  let saved = $state.raw(restore());
  const layoutKey = $derived(JSON.stringify([graph.nodes.map(({ id, anchor }) => [id, anchor]), graph.edges.map(({ id }) => id)]));
  const initial = $derived(anchorPositions(graph));
  const needsArrangement = $derived(graph.nodes.some(({ id }) => initial.get(id).y >= 408));
  const positions = $derived(arranged?.key === layoutKey ? arranged.positions : initial);
  const cards = $derived.by(() => {
    const boxes = new Map();
    for (const { id } of graph.nodes) {
      if (saved.has(id)) boxes.set(id, cardBox(id, saved.get(id)));
    }
    for (const { id } of graph.nodes) {
      if (boxes.has(id)) continue;
      const box = cardBox(id, positions.get(id));
      const position = freeCardPosition(box, [...boxes.values()]);
      boxes.set(id, { ...box, ...position });
    }
    return boxes;
  });
  const liveCards = $derived(dragging ? new Map(cards).set(dragging.id, cardBox(dragging.id, dragging.position)) : cards);
  const visibleEdges = $derived(mapRelationships(graph, focus).filter((edge) => cards.has(edge.source) && cards.has(edge.target)));
  const geometry = $derived(mapRoutes(graph, liveCards, visibleEdges, measurements.labels));
  const elements = $derived(flowElements(graph, liveCards, visibleEdges, geometry, focus));
  const fitReady = $derived(!hidden && (!needsArrangement || arranged?.key === layoutKey) &&
    visibleEdges.every(({ id }) => measurements.labels.get(id)?.content === geometry.captions.get(id).content));
  const selectedCard = $derived(graph.nodes.find(({ id }) => id === focus));
  const mapCount = $derived(graph.edges.length - visibleEdges.length);

  const pendingMeasurements = { cards: new Map(), labels: new Map() };
  let measurementFrame;
  setContext(mapInteractions, { select: (id) => onSelect(id), measure, move });

  $effect(() => {
    const key = layoutKey;
    const base = initial;
    if (needsArrangement) void untrack(() => arrange(key, graph, base));
    else layoutGraph = null;
  });

  $effect(() => () => {
    stopEngine?.();
    cancelAnimationFrame(measurementFrame);
    engine = null;
    layoutGraph = null;
  });

  async function arrange(key, data, base) {
    layoutGraph = key;
    try {
      if (!engine) {
        const { default: ELK } = await import('elkjs/lib/elk-api.js');
        if (!layoutGraph) return;
        engine ||= new ELK({ workerUrl, algorithms: ['layered'] });
        stopEngine = () => engine?.terminateWorker();
      }
      const positions = await layoutNeighbors(data, base, engine);
      if (layoutGraph === key) arranged = { key, positions };
    } catch {
      if (layoutGraph === key) arranged = { key, positions: base };
    }
  }

  function cardBox(id, position) {
    return { width: nodeWidth, height: nodeHeight, ...measurements.cards.get(id), ...position };
  }

  function measure(element, metadata) {
    function read() {
      const { offsetWidth: width, offsetHeight: height } = element;
      if (!width || !height) return;
      pendingMeasurements[metadata.card ? 'cards' : 'labels'].set(metadata.id, { width, height, content: metadata.content });
      measurementFrame ??= requestAnimationFrame(() => {
        measurementFrame = undefined;
        const updated = { ...measurements };
        let changed = false;
        for (const key of ['cards', 'labels']) {
          for (const [id, next] of pendingMeasurements[key]) {
            const previous = updated[key].get(id);
            if (previous?.width === next.width && previous.height === next.height && previous.content === next.content) continue;
            if (updated[key] === measurements[key]) updated[key] = new Map(updated[key]);
            updated[key].set(id, next);
            changed = true;
          }
          pendingMeasurements[key].clear();
        }
        if (changed) measurements = updated;
      });
    }
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return {
      update(next) {
        if (next.content === metadata.content) return;
        metadata = next;
        read();
      },
      destroy: () => observer.disconnect(),
    };
  }

  function restore() {
    try {
      const entries = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
      return new Map(entries.filter((entry) => typeof entry[0] === 'string' &&
        Number.isFinite(entry[1]?.x) && Number.isFinite(entry[1]?.y)));
    } catch {
      return new Map();
    }
  }

  function save(positions) {
    saved = positions;
    try {
      if (positions.size) sessionStorage.setItem(storageKey, JSON.stringify([...positions]));
      else sessionStorage.removeItem(storageKey);
    } catch {
      // The in-memory layout still works when session storage is unavailable.
    }
  }

  function place(id, position) {
    const box = cardBox(id, position);
    const otherBoxes = [...cards].filter(([key]) => key !== id).map(([, value]) => value);
    const available = freeCardPosition(box, otherBoxes);
    save(new Map(saved).set(id, available));
    const label = graph.nodes.find((node) => node.id === id)?.label;
    moveMessage = `${label} moved to ${Math.round(available.x)}, ${Math.round(available.y)}.`;
  }

  function move(id, dx, dy) {
    const position = cards.get(id);
    if (position) place(id, { x: position.x + dx, y: position.y + dy });
  }

  function reset() {
    save(new Map());
    fitRequest += 1;
    moveMessage = 'Card positions reset.';
  }
</script>

<div class="map" class:hidden inert={hidden}>
  <SvelteFlow
    nodes={elements.nodes}
    edges={elements.edges}
    {nodeTypes}
    {edgeTypes}
    aria-label="Interactive market relationship graph"
    {minZoom}
    {maxZoom}
    nodesDraggable
    nodeDragThreshold={5}
    selectNodesOnDrag={false}
    nodesConnectable={false}
    nodesFocusable={false}
    edgesFocusable={false}
    elementsSelectable={false}
    deleteKey={[]}
    selectionKey={[]}
    multiSelectionKey={[]}
    zoomOnScroll={false}
    preventScrolling={false}
    onnodedrag={({ targetNode }) => {
      if (targetNode) dragging = { id: targetNode.id, position: targetNode.position };
    }}
    onnodedragstop={({ targetNode }) => {
      if (targetNode && dragging) place(targetNode.id, targetNode.position);
      dragging = null;
    }}
    onedgeclick={({ edge }) => onSelect(edge.id)}
    attributionPosition="bottom-left"
  >
    <Background gap={15} size={1.05} patternColor="#d5c6ba" bgColor="#f8f3ec" />
    <GraphControls {minZoom} {maxZoom} bounds={geometry.bounds} {fitReady} {fitRequest} {selectedCard}
      onMove={(dx, dy) => move(selectedCard.id, dx, dy)} onReset={reset} moved={saved.size > 0} />
  </SvelteFlow>
  {#if mapCount > 0}
    <button type="button" class="map-density" onclick={onList}>View all {graph.edges.length} relationships</button>
  {/if}
  <span class="map-announcement" aria-live="polite">{moveMessage}</span>
</div>

<style>
  .map {
    position: absolute;
    inset: 0;
  }
  .map.hidden {
    visibility: hidden;
  }
  .map :global(.svelte-flow) {
    --xy-edge-stroke-default: #8c7868;
    --xy-node-boxshadow-selected-default: none;
  }
  .map :global(.svelte-flow__edge-interaction) { cursor: pointer; }
  .map-density {
    position: absolute;
    top: 10px;
    right: 12px;
    z-index: 3;
    border: 1px solid #dfd1c5;
    border-radius: 5px;
    background: #fffbf5;
    color: #67452f;
    font-size: 11px;
    font-weight: 650;
    padding: 5px 7px;
  }
  .map-density:hover { background: #f1e6d9; }
  .map-announcement { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; }
</style>
