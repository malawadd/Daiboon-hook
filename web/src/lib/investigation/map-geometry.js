const sides = {
  top: { x: 0, y: -1 }, right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 },
};

const add = (point, vector, distance) => ({ x: point.x + vector.x * distance, y: point.y + vector.y * distance });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const center = ({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2 });
const grow = ({ x, y, width, height }, gap) => ({ x: x - gap, y: y - gap, width: width + gap * 2, height: height + gap * 2 });
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function rayHits(start, end, box) {
  let first = 0;
  let last = 1;
  for (const [axis, span] of [['x', 'width'], ['y', 'height']]) {
    const delta = end[axis] - start[axis];
    const low = box[axis] - start[axis];
    const high = low + box[span];
    if (!delta) {
      if (low >= 0 || high <= 0) return false;
    } else {
      first = Math.max(first, Math.min(low / delta, high / delta));
      last = Math.min(last, Math.max(low / delta, high / delta));
      if (first >= last) return false;
    }
  }
  return last > first;
}

function connectionSides(source, target) {
  const a = center(source);
  const b = center(target);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const freeX = Math.abs(dx) - (source.width + target.width) / 2;
  const freeY = Math.abs(dy) - (source.height + target.height) / 2;
  if ((freeX >= 44 && Math.abs(dx) >= Math.abs(dy) * 0.85) || freeY <= freeX) {
    return dx >= 0 ? ['right', 'left'] : ['left', 'right'];
  }
  return dy >= 0 ? ['bottom', 'top'] : ['top', 'bottom'];
}

function port(box, side, fraction) {
  const middle = center(box);
  const vector = sides[side];
  const horizontal = Boolean(vector.x);
  const range = horizontal ? Math.min(24, box.height - 16) : box.width - 56;
  return {
    x: middle.x + (horizontal ? vector.x * box.width / 2 : fraction * range),
    y: middle.y + (horizontal ? fraction * range : vector.y * box.height / 2),
  };
}

function portsFor(edges, boxes, overview) {
  const groups = new Map();
  const ports = new Map();
  for (const edge of edges) {
    const source = boxes.get(edge.source);
    const target = boxes.get(edge.target);
    const archivePort = overview === 'handover' && edge.id === 'authority:former-operator' &&
      source.y > target.y + target.height + 30 && source.x + source.width < target.x;
    const [fromSide, toSide] = edge.source === edge.target ? ['right', 'top'] :
      archivePort ? ['top', 'left'] : connectionSides(source, target);
    const entry = { fromSide, toSide };
    ports.set(edge.id, entry);
    for (const [id, other, side, endpoint] of [[edge.source, target, fromSide, 'from'], [edge.target, source, toSide, 'to']]) {
      const key = `${id}|${side}`;
      const opposite = center(other);
      const order = sides[side].x ? opposite.y : opposite.x;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ id, side, order, entry, endpoint, edgeId: edge.id });
    }
  }
  for (const group of groups.values()) {
    group.sort((a, b) => a.order - b.order || a.edgeId.localeCompare(b.edgeId));
    group.forEach(({ id, side, entry, endpoint }, index) => {
      entry[endpoint] = port(boxes.get(id), side, group.length === 1 ? 0 : index / (group.length - 1) - 0.5);
    });
  }
  return ports;
}

function labelBox(point, size) {
  return { x: point.x - size.width / 2, y: point.y - size.height / 2, ...size };
}

function locateLabel({ from, to, fromSide, toSide }, size, boxes, labels, runs, lane) {
  const start = add(from, sides[fromSide], 22);
  const end = add(to, sides[toSide], 22);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const span = Math.hypot(dx, dy) || 1;
  // Keep the normal in the same direction for reciprocal edges.
  const direction = dx > 0 || (dx === 0 && dy > 0) ? 1 : -1;
  const normal = { x: -dy / span * direction, y: dx / span * direction };
  const pitch = Math.abs(normal.x) * (size.width + 15) + Math.abs(normal.y) * (size.height + 17);
  const preferred = add({ x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }, normal, lane * pitch);
  const obstacles = [...boxes, ...labels];
  let best;
  for (const slide of [0, -0.2, 0.2, -0.38, 0.38]) {
    for (const lift of [0, -0.66, 0.66, -1.32, 1.32, -2, 2, -3, 3]) {
      const point = add({ x: preferred.x + dx * slide, y: preferred.y + dy * slide }, normal, lift * pitch);
      const box = labelBox(point, size);
      if (obstacles.some((obstacle) => overlaps(box, obstacle))) continue;
      const blocked = obstacles.filter((obstacle) => rayHits(start, point, obstacle) || rayHits(end, point, obstacle)).length;
      const covering = runs.filter(([a, b]) => rayHits(a, b, grow(box, 3))).length;
      const cost = distance(preferred, point) + blocked * 55 + covering * 29;
      if (!best || cost < best.cost) best = { point, box, cost };
    }
  }
  if (best) return best;
  // This is reached when neighboring cards and their labels occupy every local candidate.
  // Grow outward from the natural midpoint until a rectangle fits.
  for (let radius = 1; ; radius++) {
    for (let step = 0; step < 12; step++) {
      const angle = step * Math.PI / 6;
      const point = { x: preferred.x + Math.cos(angle) * radius * 48, y: preferred.y + Math.sin(angle) * radius * 48 };
      const box = labelBox(point, size);
      if (!obstacles.some((obstacle) => overlaps(box, obstacle))) return { point, box };
    }
  }
}

function avoid(start, end, obstacles) {
  const direct = obstacles.filter((box) => rayHits(start, end, box));
  if (!direct.length) return [start, end];
  const corners = direct.flatMap(({ x, y, width, height }) => [
    { x: x - 3, y: y - 3 }, { x: x + width + 3, y: y - 3 },
    { x: x - 3, y: y + height + 3 }, { x: x + width + 3, y: y + height + 3 },
  ]);
  const links = [[start, end], ...corners.flatMap((a) => [[start, a, end], ...corners.map((b) => [start, a, b, end])])];
  let best;
  for (const points of links) {
    let cost = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      cost += distance(a, b) + obstacles.filter((box) => rayHits(a, b, box)).length * 120;
    }
    if (!best || cost < best.cost) best = { points, cost };
  }
  return best.points;
}

function directionFirst(points, endpoint, step) {
  const delta = distance(points[endpoint], points[endpoint + step]);
  return add(points[endpoint], {
    x: (points[endpoint + step].x - points[endpoint].x) / delta,
    y: (points[endpoint + step].y - points[endpoint].y) / delta,
  }, Math.min(10, delta / 3));
}

function roundPath(points) {
  const distinct = points.filter((point, i) => !i || distance(point, points[i - 1]) >= 0.1);
  const asSvg = (point) => `${point.x.toFixed(1)} ${point.y.toFixed(1)}`;
  return distinct.map((point, index) => index === 0 ? `M ${asSvg(point)}` : index === distinct.length - 1 ? `L ${asSvg(point)}` :
    `L ${asSvg(directionFirst(distinct, index, -1))} Q ${asSvg(point)} ${asSvg(directionFirst(distinct, index, 1))}`).join(' ');
}

export function routeRelationships(edges, boxes, labelSizes, overview) {
  const ports = portsFor(edges, boxes, overview);
  const labelObstacles = Array.from(boxes.values(), (box) => grow(box, 13));
  const pairs = new Map();
  for (const edge of edges) {
    const pair = [edge.source, edge.target].sort().join('|');
    if (!pairs.has(pair)) pairs.set(pair, []);
    pairs.get(pair).push(edge.id);
  }
  const routes = new Map();
  const labelRects = [];
  const labels = [];
  const runs = [];
  for (const edge of edges) {
    const endpoint = ports.get(edge.id);
    const pair = pairs.get([edge.source, edge.target].sort().join('|'));
    const lane = pair.indexOf(edge.id) - (pair.length - 1) / 2;
    const label = locateLabel(endpoint, labelSizes.get(edge.id), labelObstacles, labels, runs, lane);
    const start = add(endpoint.from, sides[endpoint.fromSide], 22);
    const end = add(endpoint.to, sides[endpoint.toSide], 22);
    const forward = add(endpoint.to, sides[endpoint.toSide], 2.5);
    const obstacles = [...Array.from(boxes.values(), (box) => grow(box, 7)), ...labels];
    const points = [endpoint.from, ...avoid(start, label.point, obstacles),
      ...avoid(label.point, end, obstacles).slice(1), forward];
    routes.set(edge.id, { ...endpoint, path: roundPath(points), label: label.point });
    points.slice(1).forEach((point, index) => runs.push([points[index], point]));
    labelRects.push(label.box);
    labels.push(grow(label.box, 7));
  }
  const rects = [...boxes.values(), ...labelRects];
  const points = [...runs.flat(), ...rects.flatMap(({ x, y, width, height }) => [{ x, y }, { x: x + width, y: y + height }])];
  if (!points.length) return { routes, bounds: null };
  const margin = 6;
  const x = Math.min(...points.map((point) => point.x)) - margin;
  const y = Math.min(...points.map((point) => point.y)) - margin;
  return { routes, bounds: { x, y, width: Math.max(...points.map((point) => point.x)) + margin - x,
    height: Math.max(...points.map((point) => point.y)) + margin - y } };
}

export function freeCardPosition(box, otherBoxes) {
  const obstacles = otherBoxes.map((other) => grow(other, 10));
  if (!obstacles.some((other) => overlaps(box, other))) return { x: box.x, y: box.y };
  const columns = [box.x, ...obstacles.flatMap((other) => [other.x - box.width, other.x + other.width])];
  const rows = [box.y, ...obstacles.flatMap((other) => [other.y - box.height, other.y + other.height])];
  let best;
  for (const x of columns) {
    for (const y of rows) {
      const point = { x, y };
      const shift = distance(box, point);
      if ((!best || shift < best.shift) && !obstacles.some((other) => overlaps({ ...box, x, y }, other))) best = { ...point, shift };
    }
  }
  const { x, y } = best;
  return { x, y };
}
