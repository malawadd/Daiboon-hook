<script>
  import { Background, SvelteFlow } from '@xyflow/svelte';
  import { setContext } from 'svelte';
  import workerUrl from 'elkjs/lib/elk-worker.min.js?url';
  import '@xyflow/svelte/style.css';
  import MarketEdge from './MarketEdge.svelte';
  import MarketNode from './MarketNode.svelte';
  import GraphControls from './GraphControls.svelte';
  import { anchorPositions, flowElements, graphSelection, layoutNeighbors } from './graph.js';

  let { graph, focus, onSelect, hidden } = $props();
  const nodeTypes = { market: MarketNode };
  const edgeTypes = { market: MarketEdge };
  const minZoom = 0.32;
  const maxZoom = 2;
  let arranged = $state.raw(null);
  let engine;
  let stopEngine;
  const layoutKey = $derived(JSON.stringify([graph.lens, graph.overview, graph.nodes.map(({ id }) => id), graph.edges.map(({ id }) => id)]));
  const positions = $derived(arranged?.key === layoutKey ? arranged.positions : anchorPositions(graph));
  const elements = $derived(flowElements(graph, positions, focus));
  let layoutGraph;

  setContext(graphSelection, (id) => onSelect(id));

  $effect(() => {
    const key = layoutKey;
    void arrange(key);
  });

  $effect(() => () => {
    stopEngine?.();
    engine = null;
    layoutGraph = null;
  });

  async function arrange(key) {
    const data = graph;
    const initial = anchorPositions(data);
    if (data.nodes.every((node) => initial.get(node.id).y < 408)) return;
    layoutGraph = key;
    try {
      if (!engine) {
        const { default: ELK } = await import('elkjs/lib/elk-api.js');
        if (!layoutGraph) return;
        engine ||= new ELK({ workerUrl, algorithms: ['layered'] });
        stopEngine = () => engine?.terminateWorker();
      }
      const positions = await layoutNeighbors(data, initial, engine);
      if (layoutGraph === key) arranged = { key, positions };
    } catch {
      // Anchor placement already includes a deterministic position for every neighbor.
    }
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
    fitView
    fitViewOptions={{ padding: '6%', maxZoom: 1.4 }}
    nodesDraggable={false}
    nodesConnectable={false}
    nodesFocusable={false}
    edgesFocusable={false}
    elementsSelectable={false}
    deleteKey={null}
    zoomOnScroll={false}
    preventScrolling={false}
    onedgeclick={({ edge }) => onSelect(edge.id)}
    attributionPosition="bottom-left"
  >
    <Background gap={15} size={1.05} patternColor="#d5c6ba" bgColor="#f8f3ec" />
    <GraphControls {minZoom} {maxZoom} />
  </SvelteFlow>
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
</style>
