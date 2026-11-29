import { MarkerType } from '@xyflow/svelte';
import Banknote from '@lucide/svelte/icons/banknote';
import Box from '@lucide/svelte/icons/box';
import Building2 from '@lucide/svelte/icons/building-2';
import CircleDollarSign from '@lucide/svelte/icons/circle-dollar-sign';
import Fingerprint from '@lucide/svelte/icons/fingerprint';
import Layers from '@lucide/svelte/icons/layers';
import LockKeyhole from '@lucide/svelte/icons/lock-keyhole';
import Route from '@lucide/svelte/icons/route';
import ShieldCheck from '@lucide/svelte/icons/shield-check';
import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
import UserRound from '@lucide/svelte/icons/user-round';
import { routeRelationships } from './map-geometry.js';

export const lenses = [
  { id: 'authority', label: 'Authority', question: 'Who can act?', icon: ShieldCheck },
  { id: 'capital', label: 'Capital', question: 'Where are the funds?', icon: CircleDollarSign },
  { id: 'settlement', label: 'Settlement', question: 'What settled?', icon: Route },
];

const nodeTypes = {
  issuer: { label: 'Capital owner', icon: Building2, tone: 'authority' },
  registry: { label: 'Registry', icon: Fingerprint, tone: 'authority' },
  provider: { label: 'Service provider', icon: ShieldCheck, tone: 'authority' },
  operator: { label: 'Operating authority', icon: ShieldCheck, tone: 'authority' },
  vault: { label: 'Issuer inventory', icon: LockKeyhole, tone: 'capital' },
  hook: { label: 'Pool policy', icon: SlidersHorizontal, tone: 'policy' },
  pool: { label: 'Pool identity', icon: Layers, tone: 'settlement' },
  manager: { label: 'Settlement contract', icon: Layers, tone: 'settlement' },
  escrow: { label: 'Service compensation', icon: Banknote, tone: 'capital' },
  customer: { label: 'Trader', icon: UserRound, tone: 'settlement' },
  router: { label: 'Execution route', icon: Route, tone: 'settlement' },
  rule: { label: 'Policy rule', icon: SlidersHorizontal, tone: 'policy' },
};
const genericType = { label: 'Market record', icon: Box, tone: 'policy' };

export function nodeType(node) {
  if (node.id === 'operator' || node.anchor === 'operator') return nodeTypes.operator;
  return nodeTypes[node.kind] || genericType;
}

const edgeColors = {
  authority: '#9f4726',
  capital: '#8e5a2c',
  settlement: '#9f4469',
  policy: '#74655e',
  historical: '#b04f7e',
};

export function edgeTone(edge) {
  if (edge.kind === 'historical_authority') return 'historical';
  if (/settlement|trade|swap|execution|receipt/.test(edge.kind)) return 'settlement';
  if (/capital|finance|escrow|fee|pay|fund|inventory|recover|obligation|refund|position/.test(edge.kind)) return 'capital';
  if (/policy|rule|limit/.test(edge.kind)) return 'policy';
  return 'authority';
}

export const mapInteractions = Symbol('market map interactions');
export const nodeWidth = 174;
export const nodeHeight = 68;

const anchors = {
  authority: {
    issuer: [0, 166], registry: [249, 62], primary: [249, 166], standby: [249, 270],
    operator: [498, 166], hook: [747, 62], pool: [747, 166], vault: [747, 270],
    escrow: [498, 348], customer: [0, 62], router: [498, 62],
  },
  handover: {
    issuer: [300, -18], primary: [0, 248], operator: [0, 130],
    vault: [300, 130], pool: [632, 130], escrow: [300, 248],
  },
  capital: {
    issuer: [0, 166], vault: [291, 42], escrow: [291, 255], pool: [627, 42],
    operator: [476, 260], primary: [711, 215], standby: [711, 321],
    hook: [711, 70], registry: [0, 270], customer: [0, 62], router: [476, 166],
  },
  settlement: {
    customer: [0, 166], router: [237, 95], manager: [476, 166], pool: [711, 166], hook: [711, 52],
    vault: [711, 238], escrow: [476, 285], issuer: [0, 285], operator: [476, 48],
    primary: [237, 48], standby: [0, 48], registry: [237, 285],
  },
};

function layoutAnchors(graph) {
  if (graph.overview === 'handover') return anchors.handover;
  if (graph.lens !== 'capital') return anchors[graph.lens] || anchors.authority;
  const payees = graph.nodes.filter(({ id, kind }) => kind === 'provider' && !Object.hasOwn(anchors.capital, id))
    .map(({ id }) => id).sort();
  return { ...anchors.capital, ...Object.fromEntries(payees.slice(0, 3).map((id, index) => [id, [651, 161 + index * 126]])) };
}

export function anchorPositions(graph) {
  const positions = new Map();
  const fixed = layoutAnchors(graph);
  let remaining = 0;
  for (const node of graph.nodes) {
    const [x, y] = fixed[node.anchor ?? node.id] || [(remaining % 4) * 237, 408 + Math.floor(remaining++ / 4) * 102];
    positions.set(node.id, { x, y });
  }
  return positions;
}

export async function layoutNeighbors(graph, positions, elk) {
  const fixed = layoutAnchors(graph);
  const nodeAnchors = new Map(graph.nodes.map((node) => [node.id, fixed[node.anchor ?? node.id]]));
  const neighbors = graph.nodes.filter((node) => !nodeAnchors.get(node.id));
  if (!neighbors.length) return positions;
  const ids = new Set(neighbors.map((node) => node.id));
  const links = graph.edges
    .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
    .map(({ id, source, target }) => ({ id, sources: [source], targets: [target] }));
  const result = await elk.layout({
    id: 'neighbors',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.spacing.nodeNode': '33',
      'elk.layered.spacing.nodeNodeBetweenLayers': '75',
      'elk.padding': '[top=0,left=0,bottom=0,right=0]',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.aspectRatio': '5',
    },
    children: neighbors.map(({ id }) => ({ id, width: nodeWidth, height: nodeHeight })),
    edges: links,
  });
  const maximum = Math.max(1, ...result.children.map((node) => node.x + nodeWidth));
  const vertical = !links.length && maximum < 340;
  const groupSpan = Math.min(vertical ? (Math.min(neighbors.length, 4) - 1) * 213 + nodeWidth : maximum, 869);
  const adjacent = graph.edges
    .flatMap((edge) => ids.has(edge.source) ? [edge.target] : ids.has(edge.target) ? [edge.source] : [])
    .map((id) => nodeAnchors.get(id)?.[0])
    .filter((value) => value != null);
  const center = adjacent.length ? (adjacent.reduce((sum, x) => sum + x, 0) / adjacent.length) + nodeWidth / 2 : 434;
  const startX = Math.max(0, Math.min(center - groupSpan / 2, 869 - groupSpan));
  const startY = Math.max(270, ...Array.from(nodeAnchors.values(), (position) => position?.[1] ?? 0)) + 125;
  const arranged = new Map(positions);
  for (const node of result.children) {
    // Independent ELK components are commonly packed in a single column. Place that column across
    // the lower band so expanding a short list does not push the map off screen.
    const slots = 4;
    const slot = Math.round(node.y / (nodeHeight + 33));
    const x = vertical ? (slot % slots) * 213 + node.x : node.x;
    const y = vertical ? Math.floor(slot / slots) * 108 : node.y;
    arranged.set(node.id, { x: startX + x, y: startY + y });
  }
  return arranged;
}

export function handoverOverview(graph, formerId) {
  const edges = graph.edges
    .filter(({ id }) => ['authority:owns', 'authority:operator', 'authority:former-operator', 'authority:pool', 'authority:former-claim'].includes(id))
    .map((edge) => edge.id === 'authority:former-claim' ? { ...edge, mapLabel: 'Keeps claim' } : edge);
  const landmarks = new Set(['issuer', 'operator', 'vault', 'pool', 'escrow', formerId, ...edges.flatMap(({ source, target }) => [source, target])]);
  const nodes = graph.nodes.filter(({ id }) => landmarks.has(id)).map((record) =>
    record.id === formerId ? { ...record, anchor: 'primary', graphRole: 'Former operator' } :
    record.id === 'operator' ? { ...record, graphRole: 'Incoming operator' } : record,
  );
  return { ...graph, nodes, edges, overview: 'handover' };
}

export function mapRelationships(graph, focus) {
  const priorities = new Map([['obligation', 0], ['payment', 1]]);
  const ranked = [...graph.edges].sort((a, b) => (priorities.get(a.kind) ?? 2) - (priorities.get(b.kind) ?? 2));
  const shown = new Set();
  const pairs = new Map();
  for (const edge of ranked) {
    const pair = [edge.source, edge.target].sort().join('|');
    const count = pairs.get(pair) || 0;
    if (count >= 5 || shown.size >= 22) continue;
    shown.add(edge.id);
    pairs.set(pair, count + 1);
  }
  if (graph.edges.some(({ id }) => id === focus)) shown.add(focus);
  return ranked.filter(({ id }) => shown.has(id));
}

export function edgeLabel(edge) {
  return edge.mapLabel || (edge.kind === 'swap' && edge.amount
    ? displayAmount(edge.amount.raw, edge.amount.decimals, edge.amount.symbol || edge.amount.unit)
    : edge.verb);
}

export function relationshipEvent(edge) {
  const proof = edge.evidence?.find(({ logIndex }) => logIndex != null);
  return [edge.revision != null && `r${edge.revision}`, proof?.logIndex != null && `Log ${proof.logIndex}`]
    .filter(Boolean).join(' · ');
}

export function mapRoutes(graph, boxes, edges, measured) {
  const keys = new Map();
  for (const edge of graph.edges) {
    const key = JSON.stringify([edge.source, edge.target, edgeLabel(edge)]);
    keys.set(key, (keys.get(key) || 0) + 1);
  }
  const captions = new Map();
  const labelSizes = new Map();
  for (const edge of edges) {
    const label = edgeLabel(edge);
    const repeated = keys.get(JSON.stringify([edge.source, edge.target, label])) > 1;
    const amount = edge.amount && displayAmount(edge.amount.raw, edge.amount.decimals, edge.amount.symbol || edge.amount.unit);
    const context = repeated ? [amount, relationshipEvent(edge)].filter(Boolean).join(' · ') : '';
    const content = JSON.stringify([label, context]);
    const observed = measured.get(edge.id);
    captions.set(edge.id, { label, context, content });
    labelSizes.set(edge.id, observed?.content === content ? observed : {
      width: Math.max(32, Math.min(146, label.length * 7.4 + 14)),
      height: (label.length > 19 ? 38 : 25) + (context ? (context.length > 25 ? 27 : 14) : 0),
    });
  }
  return { ...routeRelationships(edges, boxes, labelSizes, graph.overview), captions };
}

export function flowElements(graph, boxes, edges, geometry, focus) {
  const nodeNames = new Map(graph.nodes.map((node) => [node.id, node.label]));
  const selectedEdge = graph.edges.find((edge) => edge.id === focus);
  const activeNeighbors = new Set(
    graph.edges.filter((edge) => edge.source === focus || edge.target === focus)
      .flatMap(({ source, target }) => [source, target]),
  );
  return {
    nodes: graph.nodes.map((node) => ({
      id: node.id,
      type: 'market',
      width: nodeWidth,
      height: nodeHeight,
      position: { x: boxes.get(node.id).x, y: boxes.get(node.id).y },
      data: {
        record: node, active: node.id === focus,
        related: activeNeighbors.has(node.id) || node.id === selectedEdge?.source || node.id === selectedEdge?.target,
      },
    })),
    edges: edges.map((edge) => {
      const tone = edgeTone(edge);
      const color = edgeColors[tone];
      const route = geometry.routes.get(edge.id);
      const active = edge.id === focus;
      const related = edge.source === focus || edge.target === focus;
      return {
        id: edge.id, source: edge.source, target: edge.target, type: 'market',
        sourceHandle: `out-${route.fromSide}`, targetHandle: `in-${route.toSide}`,
        markerEnd: { type: MarkerType.ArrowClosed, width: 34, height: 34, color, markerUnits: 'userSpaceOnUse' },
        ariaLabel: `${nodeNames.get(edge.source)} ${edge.verb} ${nodeNames.get(edge.target)}`,
        data: { record: edge, tone, color, active, related, route, caption: geometry.captions.get(edge.id),
          sourceName: nodeNames.get(edge.source), targetName: nodeNames.get(edge.target) },
        zIndex: active ? 2 : related ? 1 : 0,
      };
    }),
  };
}

export const shortAddress = (value) => (
  value && value.length > 17 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value
);

export function displayAmount(raw, decimals = 6, unit = '') {
  if (raw == null) return 'Unavailable';
  const value = String(raw);
  if (!/^-?\d+$/.test(value) || !Number.isInteger(decimals) || decimals < 0 || decimals > 36)
    return [value, unit].filter(Boolean).join(' ');
  const negative = value.startsWith('-') ? '−' : '';
  const digits = value.replace('-', '').padStart(decimals + 1, '0');
  const whole = (decimals ? digits.slice(0, -decimals) : digits).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = decimals ? digits.slice(-decimals).replace(/0+$/, '') : '';
  return `${negative}${whole}${fraction ? '.' + fraction : ''}${unit ? ' ' + unit : ''}`;
}

const actions = {
  commission_request: 'Market requested',
  request: 'Market requested',
  invite: 'Provider invited',
  choose: 'Provider selected',
  negotiate: 'Terms updated',
  fund: 'Market funded',
  activate: 'Market activated',
  launch: 'Market activated',
  simulate_outage: 'Service interrupted',
  outage: 'Service interrupted',
  report_outage: 'Service interrupted',
  handover: 'Standby handover',
  replace: 'Standby handover',
  recover: 'Capital recovered',
  close: 'Market closed',
  close_recover: 'Market closed and recovered',
  claim: 'Compensation claimed',
  trade: 'Swap settled',
};

export function actionLabel(value) {
  if (!value) return 'Revision recorded';
  if (actions[value]) return actions[value];
  const words = value.replace(/[_-]+/g, ' ');
  return words[0].toUpperCase() + words.slice(1);
}

export function isHandover(step) {
  return /handover|failover|standby_active|activate_standby|switch_operator|^replace$/.test(step?.action || '') ||
    step?.tags?.includes('handover');
}
