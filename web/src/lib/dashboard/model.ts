export type Moment = string | number;
export type Count = number | null;
export type View = 'overview' | 'category' | 'hook' | 'directory' | 'coverage' | 'evidence';
export type Lens = 'timeline' | 'atlas';

export type Totals = Partial<Record<
  'hooks' | 'newHooks' | 'activeHooks' | 'pools' | 'swaps' | 'returningHooks' |
  'hookedSwaps' | 'allSwaps' | 'classifiedHooks' | 'documentedHooks' | 'unresolvedSwaps' | 'hooklessSwaps', Count
>>;

export type Bucket = Totals & { from: Moment; to?: Moment; coverage?: string; activityCoverage?: string; discoveryCoverage?: string; attributionCoverage?: string };

export type CoverageDomain = {
  status?: string;
  throughBlock?: number | null;
  latestObservedBlock?: number | null;
  intervals?: { fromBlock: number; toBlock: number }[];
  gaps?: { fromBlock: number; toBlock: number }[];
  observedBlocks?: Count;
  rangeCount?: Count;
  independentlyCheckedRanges?: Count;
  sources?: string[];
};

export type Chain = Totals & {
  chainId: number;
  name: string;
  managerCount?: number;
  manager?: string;
  explorerUrl?: string;
  source?: string;
  fromBlock?: number | null;
  throughBlock?: number | null;
  finalizedBlock?: number | null;
  coverage?: string;
  status?: string;
  updatedAt?: Moment;
  issue?: string;
  gaps?: { fromBlock: number; toBlock: number }[];
  discovery?: CoverageDomain;
  activity?: CoverageDomain;
};

export type Category = Totals & { id: string; label: string; description?: string };

export type HookSummary = Totals & {
  chainId: number;
  chainName?: string;
  address: string;
  name?: string;
  description?: string;
  firstSeen?: Moment;
  lastSeen?: Moment;
  categoryId?: string;
  categoryLabel?: string;
  permissions?: string[];
  sourceStatus?: string;
  explorerUrl?: string;
  sourceUrl?: string;
  attached?: boolean;
  family?: string;
  returning?: boolean;
  evidenceCount?: Count;
  facts?: Fact[];
  inPrimaryCohort?: boolean;
  external?: { url?: string; reportedPools?: Count; trades7d?: Count; trades30d?: Count; asOf?: Moment; firstSeenAt?: Moment };
};

export type Pool = {
  id?: string;
  poolId: string;
  token0?: string;
  token1?: string;
  token0Symbol?: string;
  token1Symbol?: string;
  fee?: number;
  dynamicFee?: boolean;
  tickSpacing?: number;
  firstSeen?: Moment;
  swaps?: Count;
  explorerUrl?: string;
};

export type ChainEvent = {
  id?: string;
  chainId: number;
  type: string;
  time?: Moment;
  timestamp?: Moment;
  blockNumber?: number | string;
  blockHash?: string;
  txHash: string;
  logIndex?: number | string;
  poolId?: string;
  hookAddress?: string;
  explorerUrl?: string;
  amount0?: string;
  amount1?: string;
  liquidity?: string;
  fee?: number;
  dynamicFee?: boolean;
  tick?: number;
  sqrtPriceX96?: string;
  currency0?: string;
  currency1?: string;
  manager?: string;
  tickSpacing?: number;
};

export type EvidenceLog = { address: string; logIndex: number | string; topic0?: string; event?: string };

export type Fact = {
  id: string;
  chainId: number;
  hook: string;
  txHash: string;
  blockNumber?: number | string;
  blockHash?: string;
  timestamp?: Moment;
  kind: string;
  asset?: string;
  symbol?: string;
  decimals?: number | null;
  amountRaw?: string;
  from?: string;
  to?: string;
  beneficiary?: string;
  beneficiaryRole?: string;
  poolId?: string;
  scope?: string;
  stage?: string;
  verification?: string;
  explorerUrl?: string;
  logs?: EvidenceLog[];
  priceStatus?: string;
  estimatedUsdMicros?: string;
  valuation?: { source?: string; sourceUrl?: string; feed?: string; roundId?: string; updatedAt?: Moment; observedAtBlock?: number };
};

export type FeeGroup = Pick<Fact, 'chainId' | 'id' | 'hook' | 'asset' | 'symbol' | 'decimals' | 'amountRaw' | 'stage' | 'beneficiaryRole'> & { count: number };

type CreatorRange = { first: number; last: number };
type CreatorCoverage = CreatorRange & { blocks: number; covered: number; total: number; sources: string[];
  spans: (CreatorRange & { count: number; source: string })[]; gaps: CreatorRange[]; removalCount?: number };
export type CreatorFeeArchive = { history: { count: number }; receipts: { count: number }; feeCoverage: CreatorCoverage;
  liquidityCoverage: CreatorCoverage; zeroClaims: number; recipients: string[];
  totals: { sells: number; buys: number; removals: number; additions: number } };
export type CreatorArchivePage = { collection: string; count: number; next: number | null; events: {
  id: string; blockNumber: number; blockHash: string; logIndex: number; transactionHash: string; timestamp: number;
  poolId?: string; kind?: string; creator?: string; amountRaw?: string | null; rateBps?: string; original: unknown;
  receiptHash?: string; amount0?: string; amount1?: string; liquidityDelta?: string }[];
  original?: { id: string; status: string; source?: string; receipt?: { logs: unknown[] } } };

export type ElysiumClaimArchive = { history: { count: number };
  totals: { asset: string; currencyId: string; unit: string; amountRaw: string; count: number;
    creatorPendingRaw?: string; protocolPendingRaw?: string }[];
  coverage: { matched: number; checked: number; unavailable: number; restored: number;
    matchKinds?: { publisherEvent: number; samePoolLog: number; singleSwapOnly: number; ambiguousMarker: number };
    attributionExclusions?: Record<string, number> } };
export type ElysiumClaimPage = { count: number; next: number | null; events: {
  id: string; blockNumber: number; blockHash: string; logIndex: number; transactionHash: string; poolId: string;
  currencyId: string; unit: string; amountRaw: string; coreFeePips: number; rawTopics: string[]; rawData: string;
  anchor: unknown; hookMark: unknown; pool: unknown;
}[]; original?: { id: string; source?: string; receipt?: { logs: unknown[] } } };

export type DashboardData = {
  history?: { count: number; days: Record<string, Record<string, number>> };
  creatorFeeArchive?: CreatorFeeArchive;
  creatorArchivePage?: CreatorArchivePage;
  elysiumClaimArchive?: ElysiumClaimArchive;
  elysiumClaimPage?: ElysiumClaimPage;
  archivePage?: { count: number; next: number | null; events: { id: string; event: string; blockNumber: number;
    logIndex: number; transactionHash: string; poolId: string; timestamp: number; amount0?: string; amount1?: string; rawData?: string; rawTopics?: string[]; receiptHash?:string }[];
    original?: { id:string; status:string; source?:string; reason?:string; logIndex?:number;
      receipt?: { blockHash:string; transactionHash:string; logs: { address:string; logIndex:string|number; data:string; topics:string[] }[] } } };
  edition?: { id: string; cutoff?: string; status?: string } | null;
  unavailable?: string;
  period?: { supported?: boolean; available?: { from?: Moment; to?: Moment } } | null;
  gaps?: { type?: string; chainId?: number; message?: string }[];
  boundaries?: { chainId?: number; status?: string; number?: Count; hash?: string; reason?: string }[];
  asOf?: Moment;
  range?: { from?: Moment; to?: Moment };
  totals?: Totals;
  series?: Bucket[];
  chains?: Chain[];
  managers?: Chain[];
  projection?: {ready: boolean; phase: string; stamp?: number};
  projectionAsOf?: Moment;
  coverageUpdating?: boolean;
  categories?: Category[];
  category?: Category;
  hook?: HookSummary;
  hooks?: HookSummary[];
  highlights?: HookSummary[];
  pools?: Pool[];
  recent?: ChainEvent[];
  facts?: Fact[];
  evidence?: Fact | ChainEvent;
  total?: Count;
  nextCursor?: string | null;
  factTotal?: Count;
  factNextCursor?: string | null;
  registry?: {
    digest: string; cutoff: string; startedAt?: string; finishedAt?: string; sourceContextAt?: string;
    primary: number; snapshotted: number; overlap: number; externalOnly: number; remaining: Count;
    localRowsRead: number; excludedLaterVersions: number; excludedUndatedVersions: number;
  } | null;
  registryReport?: HookSummary;
  external?: { name?: string; url?: string; chains?: Count; reportedTotal?: Count; reportedTotalAt?: Moment; collected?: Count; fetchedAt?: Moment;
    status?: string; issue?: string; scopesDone?: number; scopesTotal?: number; scopesLimited?: number; activeChain?: string; activePrefix?: string };
  status?: string;
  message?: string;
  run?: { stage?: string; at?: Moment; lastPass?: Moment; targetDay?: string; addedRanges?: Count; message?: string | null };
  feeCoverage?: {
    chainId: number; mode?: string; status?: string; day?: string; stream?: string; selectedTransactions?: Count;
    matchingTransactions?: Count; fetchedTransactions?: Count; fromBlock?: Count; toBlock?: Count; source?: string;
    pricedFacts?: Count; unpricedFacts?: Count;
  }[];
  feeSummary?: { hooks?: Count; transactions?: Count; facts?: Count; pricedFacts?: Count; amounts?: FeeGroup[] };
  repeat?: { active?: Count; activeOnMultipleDays?: Count; returning?: Count; leaders?: (HookSummary & { activeDays?: Count })[] };
  comparison?: {
    limited?: boolean;
    criteria: { minutes: number; sizeTolerancePercent: number; maxLiquidityMultiple: number };
    hookSamples: number; controlSamples: number; matched: number; medianDifferenceBps: string | number | null;
    examples: { hookEvent: string; controlEvent: string; timeApartSeconds: number; hookFeePpm?: number; controlFeePpm?: number; rateDifferenceBps: string | number }[];
  };
  concentration?: { families?: { family: string; swaps: number }[]; denominator?: Count };
};

export const views: View[] = ['overview', 'category', 'hook', 'directory', 'coverage', 'evidence'];
const queryFields = ['chain', 'range', 'category', 'address', 'q', 'cursor', 'id', 'from', 'to', 'scope', 'factCursor', 'snapshot'] as const;
const integer = new Intl.NumberFormat('en-US');
const shortNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const fullDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const fullTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

export function readLocation(url: { searchParams: Pick<URLSearchParams, 'get'> }) {
  const view = url.searchParams.get('view') as View | null;
  return {
    view: view && views.includes(view) ? view : 'overview' as View,
    lens: url.searchParams.get('lens') === 'atlas' ? 'atlas' as Lens : 'timeline' as Lens,
    back: dashboardReturn(url.searchParams.get('back')),
    params: Object.fromEntries(queryFields.map((key) => [key, url.searchParams.get(key) || ''])) as Record<typeof queryFields[number], string>,
  };
}

export type Location = ReturnType<typeof readLocation>;
export type Changes = Partial<Record<typeof queryFields[number] | 'view' | 'lens' | 'back', string | number | null>>;

export function dashboardReturn(value: string | null) {
  if (!value || !/^\/dashboard(?:\?|$)/.test(value) || value.length > 2000) return null;
  try {
    const url = new URL(value, 'https://dashboard.invalid');
    return url.origin === 'https://dashboard.invalid' && url.pathname === '/dashboard' ? url.pathname + url.search : null;
  } catch {
    return null;
  }
}

export function urlFor(location: Location, changes: Changes) {
  const options = { view: location.view, lens: location.lens, back: location.back, ...location.params, ...changes };
  const params = new URLSearchParams();
  if (options.view) params.set('view', String(options.view));
  if (options.lens === 'atlas') params.set('lens', options.lens);
  for (const key of queryFields) {
    const value = options[key];
    if (value !== '' && value !== null && value !== undefined) params.set(key, String(value));
  }
  const back = dashboardReturn(typeof options.back === 'string' ? options.back : null);
  if (back) params.set('back', back);
  const query = params.toString();
  return query ? `/dashboard?${query}` : '/dashboard';
}

export function apiFor(location: Location) {
  const params = new URLSearchParams({ view: location.view });
  if (location.view === 'hook') params.set('comparison', '0');
  for (const key of queryFields) {
    const value = location.params[key];
    if (value) params.set(key, value);
  }
  if (!params.has('range')) params.set('range', '30');
  return `/api/dashboard?${params}`;
}

export function number(value?: Count) {
  return typeof value === 'number' && Number.isFinite(value) ? integer.format(value) : '—';
}

export function compact(value?: Count) {
  return typeof value === 'number' && Number.isFinite(value) ? shortNumber.format(value) : '—';
}

export function time(value?: Moment | null) {
  if (value === null || value === undefined || value === '') return null;
  const result = typeof value === 'number' ? new Date(value < 10_000_000_000 ? value * 1000 : value) : new Date(value);
  return Number.isNaN(result.getTime()) ? null : result;
}

export function date(value?: Moment | null, short = false) {
  const result = time(value);
  return result ? (short ? shortDate : fullDate).format(result) : '—';
}

export function timestamp(value?: Moment | null) {
  const result = time(value);
  return result ? `${fullTime.format(result)} UTC` : '—';
}

export function registryTime(value?: Moment | null) {
  return time(value)?.toISOString().slice(0, 19).replace('T', ' ').concat(' UTC') || 'Unavailable';
}

export function short(value?: string | null) {
  return value ? value.length > 17 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value : '—';
}

export function words(value?: string | null) {
  return value ? value.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, first => first.toUpperCase()) : '—';
}

export function statusOf(chain: { status?: string; coverage?: string }) {
  const status = chain.status || chain.coverage;
  if (status === 'complete') return { label: 'Complete through target block', tone: 'complete' };
  if (status === 'partial') return { label: 'Partial coverage', tone: 'partial' };
  if (status === 'unscanned') return { label: 'Awaiting index', tone: 'unscanned' };
  return { label: status ? words(status) : 'Coverage unavailable', tone: 'unscanned' };
}

export function observed(value: Count | undefined, complete: boolean) {
  return value === 0 && !complete ? null : value;
}

export function aggregateSeries(series: Bucket[] = [], range?: DashboardData['range']) {
  const first = time(range?.from)?.getTime();
  const last = time(range?.to)?.getTime();
  if (!series.length || first == null || last == null || last < first) return series;
  const day = 86_400_000;
  const days = Math.floor((last - first) / day) + 1;
  const step = Math.max(1, Math.ceil(days / 96)) * day;
  const byDay = new Map<number, Bucket>();
  for (const row of series) {
    const start = time(row.from)?.getTime();
    if (start == null || start < first || start > last) continue;
    byDay.set(start, row);
  }
  const buckets: Bucket[] = [];
  for (let start = first; start <= last; start += step) {
    const through = Math.min(last, start + step - 1);
    const values: Bucket[] = [];
    for (let date = start; date <= through; date += day) {
      const row = byDay.get(date);
      if (row) values.push(row);
    }
    function sum(key: keyof Totals) {
      const counts = values.flatMap((value) => typeof value[key] === 'number' ? [value[key]] : []);
      return counts.length ? counts.reduce((total, amount) => total + amount, 0) : null;
    }
    const expectedDays = Math.floor((through - start) / day) + 1;
    const allComplete = values.length === expectedDays && values.every(row => row.coverage === 'complete');
    const anyObserved = values.some(row => row.coverage === 'complete' || row.coverage === 'partial');
    buckets.push({
      from: start, to: through, coverage: allComplete ? 'complete' : anyObserved ? 'partial' : 'unscanned',
      newHooks: sum('newHooks'), pools: sum('pools'), swaps: sum('swaps'), hookedSwaps: sum('hookedSwaps'),
    });
  }
  return buckets;
}

export function block(value?: number | string | null) {
  if (value === null || value === undefined || value === '') return '—';
  return number(Number(value));
}

export const dynamicFeeFlag = 0x800000;

export function poolFee(fee?: number, dynamic = false) {
  if (dynamic || fee === dynamicFeeFlag) return 'Dynamic LP fee';
  return fee == null ? null : `${number(fee)} ppm LP fee`;
}

export function safeLink(value?: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function amount(fact: Pick<Fact, 'amountRaw' | 'decimals' | 'symbol'>) {
  if (!fact.amountRaw || !/^-?\d+$/.test(fact.amountRaw)) return '—';
  const suffix = fact.symbol ? ` ${fact.symbol}` : '';
  if (fact.decimals === null || fact.decimals === undefined || !Number.isInteger(fact.decimals) || fact.decimals < 0 || fact.decimals > 255) return `${fact.amountRaw} raw units${suffix}`;
  const negative = fact.amountRaw.startsWith('-');
  const digits = fact.amountRaw.replace(/^-/, '').replace(/^0+(?=\d)/, '').padStart(fact.decimals + 1, '0');
  const split = digits.length - fact.decimals;
  const fraction = digits.slice(split).replace(/0+$/, '');
  return `${negative ? '-' : ''}${digits.slice(0, split)}${fraction ? `.${fraction}` : ''}${suffix}`;
}

export function hookLink(location: Location, hook: Pick<HookSummary, 'chainId' | 'address'>) {
  return urlFor(location, { view: 'hook', chain: hook.chainId, address: hook.address, cursor: null, factCursor: null, q: null, id: null, back: urlFor(location, {}) });
}

export function evidenceLink(location: Location, id: string, hook?: Pick<HookSummary, 'chainId' | 'address'>) {
  return urlFor(location, { view: 'evidence', id, q: null, cursor: null, factCursor: null, back: urlFor(location, {}), ...(hook ? { chain: hook.chainId, address: hook.address } : {}) });
}
