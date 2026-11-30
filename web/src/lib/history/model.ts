export const kinds = [
  { id: 'trade', label: 'Trades' },
  { id: 'authority', label: 'Authority' },
  { id: 'capital', label: 'Inventory' },
  { id: 'compensation', label: 'Compensation' },
  { id: 'policy', label: 'Policy' },
  { id: 'lifecycle', label: 'Lifecycle' },
  { id: 'failure', label: 'Failures' },
  { id: 'unknown', label: 'Unclassified' },
] as const;

export type Kind = (typeof kinds)[number]['id'];
export type Counts = Partial<Record<Kind, number>>;
export type Window = { from: number; to: number };
export type Relationship = { id: string; label: string; role?: string };
export type Coverage = {
  source: string;
  status?: 'complete' | 'partial' | 'unavailable';
  indexedRevision?: number | null;
  latestRevision?: number | null;
  firstObserved?: number | null;
  lastObserved?: number | null;
  unverifiedReceipts?: number;
  checkpointGaps?: {metric: string; at: number; revision: number}[];
};
export type Bucket = {
  counts: Counts;
  receipts?: number;
  status?: 'complete' | 'partial' | 'unavailable';
  reason?: string;
};
export type Checkpoint = {
  at: number;
  revision?: number | null;
  label: string;
  value: string;
  unit: string;
  metric: string;
};
export type Market = {
  id: string;
  label: string;
  status?: string;
  nativeDesk?: boolean;
  coverage?: Coverage;
  totals: Counts;
  series: Bucket[];
  relationships: Relationship[];
  checkpoints: Checkpoint[];
};
export type Overview = {
  surface: 'issuer' | 'supplier' | 'trader';
  scopeLabel: string;
  from: number | null;
  to: number | null;
  bins: Window[];
  markets: Market[];
  entity?: string;
};
export type Evidence = { label: string; href?: string; logIndex?: number | null };
export type HistoryEvent = {
  key: string;
  marketId: string;
  revision: number | null;
  at: number | null;
  kind: Kind;
  label: string;
  description?: string;
  relationships: Relationship[];
  txHash?: string | null;
  block?: number | null;
  status?: string;
  amounts: {
    label: string; raw: string; decimals: number; symbol?: string;
    assetId?: string; actionId?: string; recipient?: string; agreement?: string; logIndices?: number[];
  }[];
  evidence: Evidence[];
};
export type ReceiptLog = { logIndex: number; address: string; topics: string[]; data: string };
export type ReceiptProof = {
  revision: number;
  verification: 'canonical' | 'mismatch' | 'unverified';
  source?: string;
  observedAt: number;
  block: number;
  blockHash: string;
  transactionHash: string;
  logs: ReceiptLog[];
  selectedLog?: ReceiptLog | null;
};
export type RecordPage = { events: HistoryEvent[]; nextCursor: string | null };
export type BucketSelection = Window & { market: string };

export const labelOf = (kind: Kind) => kinds.find((item) => item.id === kind)?.label ?? 'Unclassified';
export const displayNumber = (value: number) => Intl.NumberFormat('en-US').format(value);
export const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const fineClock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' });
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dated = new Intl.DateTimeFormat('en-GB', {day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
function dateFormat(window: Window) {
  return new Date(window.from).getUTCFullYear() === new Date(window.to).getUTCFullYear() ? date : dated;
}
const full = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC',
});

export function stamp(value: number | null, precision = false) {
  return value == null || !Number.isFinite(value) ? 'Time unavailable' : (precision ? full : date).format(value);
}

export function tickLabel(value: number, window: Window) {
  const span = window.to - window.from;
  return (span < 120_000 ? fineClock : span < 86_400_000 ? clock : dateFormat(window)).format(value);
}

export function rangeLabel(window: Window | null) {
  if (!window) return 'Recorded time unavailable';
  if (window.from === window.to) return `${stamp(window.from, true)} UTC`;
  if (stamp(window.from) === stamp(window.to) && window.to - window.from < 86_400_000) {
    const formatter = window.to - window.from < 120_000 ? fineClock : clock;
    return `${stamp(window.from)} · ${formatter.format(window.from)}–${formatter.format(window.to)} UTC`;
  }
  const formatter = dateFormat(window);
  return `${formatter.format(window.from)}–${formatter.format(window.to)} · UTC`;
}

export function count(counts?: Counts, kind?: Kind | '') {
  if (!counts) return 0;
  return kind ? counts[kind] ?? 0 : Object.values(counts).reduce((total, value) => total + (value ?? 0), 0);
}

export function totals(markets: Market[], kind?: Kind | '') {
  return markets.reduce((total, market) => total + count(market.totals, kind), 0);
}

export function coverageStatus(coverage?: Coverage) {
  if (coverage?.status) return coverage.status;
  if (!coverage) return 'unavailable';
  if (coverage.indexedRevision == null) return 'unavailable';
  if (coverage.latestRevision != null && coverage.indexedRevision < coverage.latestRevision) return 'partial';
  return 'complete';
}

export function coverageLabel(coverage?: Coverage) {
  const status = coverageStatus(coverage);
  return status === 'complete' ? 'Coverage complete' : status === 'partial' ? 'Partial coverage' : 'Coverage unverified';
}

export function bucketCoverage(bucket?: Bucket, coverage?: Coverage) {
  const status = bucket?.status ?? (coverage?.firstObserved != null && coverage?.lastObserved != null ? 'complete' : coverageStatus(coverage));
  if (status === 'complete') return '';
  if (bucket?.reason === 'outside recorded history') return 'Outside recorded history';
  if (bucket?.reason === 'unverified receipt') return 'Unverified receipt';
  return status === 'partial' ? 'Partial coverage' : 'Coverage unverified';
}

export function relationshipIndex(markets: Market[]) {
  const result = new Map<string, Relationship & { markets: string[]; roles: string[] }>();
  for (const market of markets) {
    for (const relationship of market.relationships ?? []) {
      const record = result.get(relationship.id) ?? { ...relationship, markets: [], roles: [] };
      if (!record.markets.includes(market.id)) record.markets.push(market.id);
      if (relationship.role && !record.roles.includes(relationship.role)) record.roles.push(relationship.role);
      result.set(relationship.id, record);
    }
  }
  return [...result.values()].sort((a, b) => b.markets.length - a.markets.length || a.label.localeCompare(b.label));
}

export function safeKind(value: string | null): Kind | '' {
  return kinds.find((item) => item.id === value)?.id ?? '';
}

export function readTime(value: string | null) {
  if (!value || !/^\d{1,15}$/.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(new Date(number).valueOf()) ? number : null;
}

export function readWindow(params: Pick<URLSearchParams, 'get'>, from = 'from', to = 'to'): Window | null {
  const first = readTime(params.get(from));
  const last = readTime(params.get(to));
  return first != null && last != null && first <= last ? { from: first, to: last } : null;
}

export function extent(overview: Overview | null): Window | null {
  return overview?.from != null && overview.to != null && overview.to > 0 && overview.from <= overview.to
    ? { from: overview.from, to: overview.to }
    : null;
}

export function latestRange(window: Window, days: number): Window {
  return { from: Math.max(window.from, window.to - days * 86_400_000 + 1), to: window.to };
}

export function defaultPeriods(window: Window | null): [Window, Window] | null {
  if (!window || window.from >= window.to) return null;
  const midpoint = Math.floor((window.from + window.to) / 2);
  return [{ from: window.from, to: midpoint }, { from: midpoint + 1, to: window.to }];
}

export function datetimeValue(value: number) {
  return new Date(value).toISOString().slice(0, 23);
}

export function parseDatetime(value: string) {
  if (!value) return null;
  const timestamp = Date.parse(`${value}Z`);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function displayAmount(raw: string, decimals: number, symbol = '') {
  if (!/^-?\d+$/.test(raw) || !Number.isInteger(decimals) || decimals < 0 || decimals > 36) return [raw, symbol].filter(Boolean).join(' ');
  const negative = raw.startsWith('-');
  const digits = raw.replace(/^-/, '').padStart(decimals + 1, '0');
  const whole = BigInt(decimals ? digits.slice(0, -decimals) : digits).toLocaleString('en-US');
  const fraction = decimals ? digits.slice(-decimals).replace(/0+$/, '') : '';
  return `${negative ? '−' : ''}${whole}${fraction ? '.' + fraction : ''}${symbol ? ' ' + symbol : ''}`;
}

export function countDelta(before: number, after: number) {
  const difference = after - before;
  return difference > 0 ? `+${displayNumber(difference)}` : difference < 0 ? `−${displayNumber(-difference)}` : '0';
}

export function tokenDelta(before: string, after: string) {
  if (![before, after].every((value) => /^-?\d+(?:\.\d{1,36})?$/.test(value))) return null;
  const places = Math.max(...[before, after].map((value) => value.split('.')[1]?.length ?? 0));
  const raw = (value: string) => {
    const [whole, fraction = ''] = value.split('.');
    return BigInt(whole + fraction.padEnd(places, '0'));
  };
  const difference = raw(after) - raw(before);
  return (difference > 0n ? '+' : '') + displayAmount(String(difference), places);
}

export function checkpointChanges(before: Market[], after: Market[]) {
  const latest = (market?: Market) => {
    const checkpoints = new Map<string, Checkpoint>();
    for (const point of market?.checkpoints ?? []) {
      if (point.metric.startsWith('inventory.returned.')) continue;
      const prior = checkpoints.get(point.metric);
      if (!prior || point.at > prior.at || (point.at === prior.at && (point.revision ?? 0) >= (prior.revision ?? 0)))
        checkpoints.set(point.metric, point);
    }
    return checkpoints;
  };
  return after.flatMap((market) => {
    const earlier = latest(before.find((candidate) => candidate.id === market.id));
    return [...latest(market)].flatMap(([metric, point]) => {
      const baseline = earlier.get(metric);
      return baseline && baseline.unit === point.unit ? [{ market, metric, before: baseline, after: point }] : [];
    });
  });
}

export function recordOrder(a: HistoryEvent, b: HistoryEvent) {
  return (b.at ?? 0) - (a.at ?? 0) || (b.revision ?? 0) - (a.revision ?? 0) || a.key.localeCompare(b.key);
}

export function scopedMarkets(markets: Market[], entity: string) {
  return entity ? markets.filter((market) => count(market.totals) || market.relationships.some((relation) => relation.id === entity)) : markets;
}

export function pointLayout(checkpoints: Checkpoint[], window: Window | null) {
  const points = checkpoints.filter((point) => /^-?\d+(?:\.\d{1,36})?$/.test(point.value))
    .sort((a, b) => a.at - b.at || (a.revision ?? 0) - (b.revision ?? 0));
  if (!points.length) return [];
  const places = Math.max(...points.map((point) => point.value.split('.')[1]?.length ?? 0));
  const values = points.map((point) => {
    const [whole, fraction = ''] = point.value.split('.');
    return BigInt(whole + fraction.padEnd(places, '0'));
  });
  const minimum = values.reduce((lowest, value) => value < lowest ? value : lowest);
  const maximum = values.reduce((highest, value) => value > highest ? value : highest);
  const from = window?.from ?? points[0].at;
  const to = window?.to ?? points.at(-1)!.at;
  return points.map((point, i) => ({ ...point,
    x: from === to ? 50 : Math.max(0, Math.min(100, 100 * (point.at - from) / (to - from))),
    y: maximum === minimum ? 50 : 90 - Number((values[i] - minimum) * 8000n / (maximum - minimum)) / 100,
  }));
}

export function checkpointGap(coverage: Coverage | undefined, first: Checkpoint, last: Checkpoint) {
  return coverage?.checkpointGaps?.some((gap) => gap.metric === first.metric && gap.at >= first.at && gap.at <= last.at) ?? false;
}
