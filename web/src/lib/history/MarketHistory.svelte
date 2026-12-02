<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { onMount, tick } from 'svelte';
  import ArrowDownRight from '@lucide/svelte/icons/arrow-down-right';
  import CalendarDays from '@lucide/svelte/icons/calendar-days';
  import ChartNoAxesCombined from '@lucide/svelte/icons/chart-no-axes-combined';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Clock3 from '@lucide/svelte/icons/clock-3';
  import GitCompareArrows from '@lucide/svelte/icons/git-compare-arrows';
  import GitFork from '@lucide/svelte/icons/git-fork';
  import History from '@lucide/svelte/icons/history';
  import Layers3 from '@lucide/svelte/icons/layers-3';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Search from '@lucide/svelte/icons/search';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import ZoomIn from '@lucide/svelte/icons/zoom-in';
  import { api, url } from '../desk/client.js';
  import BalanceHistory from './BalanceHistory.svelte';
  import BalancePreview from './BalancePreview.svelte';
  import HistoryInspector from './HistoryInspector.svelte';
  import PeriodCompare from './PeriodCompare.svelte';
  import Timeline from './Timeline.svelte';
  import {
    bucketCoverage, coverageStatus, datetimeValue, defaultPeriods, displayNumber, extent, kinds, latestRange, parseDatetime, rangeLabel,
    readWindow, recordOrder, relationshipIndex, safeKind, scopedMarkets, totals, type BucketSelection, type Checkpoint,
    type HistoryEvent, type Kind, type Market, type Overview, type ReceiptProof, type RecordPage, type Relationship, type Window,
  } from './model';
  import './history.css';

  const sources = [ ['', 'Commissioned markets'], ['base', 'Base fork'], ['safe', 'Safe lab'], ['routes', 'Route observations'] ];
  const address = $derived(page.shallow?.url || page.url);
  const query = $derived(address.searchParams);
  const byRelationship = $derived(query.get('mode') === 'relationships');
  const source = $derived(sources.find(([id]) => id === query.get('source'))?.[0] || '');
  const id = $derived(query.get('id') || '');
  const wallet = $derived(query.get('wallet') || '');
  const surface = $derived(page.data.surface as Overview['surface']);
  const requestedRelationship = $derived(query.get('entity') || '');
  const requestedMarket = $derived(query.get('market') || '');
  const eventKey = $derived(query.get('event') || '');
  const proofOpen = $derived(query.get('proof') === 'indexed');
  const proofLog = $derived(query.has('proofLog') && /^(0|[1-9][0-9]{0,8})$/.test(query.get('proofLog') || '') ? Number(query.get('proofLog')) : null);
  const kind = $derived(safeKind(query.get('kind')));
  const requestedWindow = $derived(readWindow(query, 'start', 'end'));
  const requestedBucket = $derived(readWindow(query, 'bucketFrom', 'bucketTo'));
  const showCompare = $derived(query.get('compare') === 'periods');
  const showBalances = $derived(query.get('balances') === 'show');
  const balanceMarket = $derived(query.get('balanceMarket') || '');
  const balanceMetric = $derived(query.get('metric') || '');
  const balancePoint = $derived(query.get('point') || '');
  const clearProof = { proof: null, proofLog: null };
  const clearDetail = { ...clearProof, market: null, event: null, bucketFrom: null, bucketTo: null };

  let ready = $state(false);
  let bearer = $state('');
  let refresh = $state(0);
  let retryRecord = $state(0);
  let retryCompare = $state(0);
  let catalog = $state<Overview | null>(null);
  let catalogError = $state('');
  let chart = $state<Overview | null>(null);
  let chartLoading = $state(false);
  let chartError = $state('');
  let records = $state<HistoryEvent[]>([]);
  let nextCursor = $state<string | null>(null);
  let recordsLoading = $state(false);
  let moreLoading = $state(false);
  let recordsError = $state('');
  let recordContext: { controller: AbortController; params: Record<string, string | number | undefined> } | null = null;
  let detail = $state<HistoryEvent | null>(null);
  let detailLoading = $state(false);
  let detailError = $state('');
  let compareBefore = $state<Overview | null>(null);
  let compareAfter = $state<Overview | null>(null);
  let compareLoading = $state(false);
  let compareError = $state('');
  let walletDraft = $state('');
  let search = $state('');
  let moreRelations = $state<Relationship[]>([]);
  let relationSearchError = $state('');
  let relationshipDirectory = $state(false);
  let showDateRange = $state(false);
  let rangeFrom = $state('');
  let rangeTo = $state('');
  let rangeError = $state('');

  const allRelations = $derived(relationshipIndex(catalog?.markets ?? []));
  const relation = $derived(byRelationship ? requestedRelationship : '');
  const choosingRelationship = $derived(byRelationship && !relation);
  const relationship = $derived(allRelations.find((item) => item.id === relation));
  const activeWindow = $derived(requestedWindow ?? extent(chart ?? catalog));
  const chartMarkets = $derived(scopedMarkets(chart?.markets ?? [], relation));
  const balanceMarkets = $derived(chartMarkets.filter((market) => market.checkpoints?.length));
  const selectedBucket = $derived(requestedBucket && requestedMarket ? { market: requestedMarket, ...requestedBucket } : null);
  const recordMarket = $derived(choosingRelationship ? '' : requestedMarket);
  const recordWindow = $derived(selectedBucket ? { from: selectedBucket.from, to: selectedBucket.to } : activeWindow);
  const selectedMarket = $derived(chartMarkets.find((market) => market.id === recordMarket) ?? catalog?.markets.find((market) => market.id === recordMarket));
  const selectedGap = $derived.by(() => {
    if (!recordWindow || !selectedMarket || !chart) return '';
    const matching = chart.bins.flatMap((bin, position) => {
      if (recordWindow.to < bin.from || recordWindow.from > bin.to) return [];
      return [bucketCoverage(selectedMarket.series[position], selectedMarket.coverage)];
    });
    const gaps = [...new Set(matching.filter(Boolean))];
    if (!gaps.length) return '';
    if (matching.some((gap) => !gap)) return 'Partial coverage in this period';
    return gaps.length === 1 ? gaps[0] : 'Coverage unverified';
  });
  const chosenRecord = $derived(detail?.key === eventKey ? detail : records.find((record) => record.key === eventKey) ?? null);
  const scope = $derived({ id: id || undefined, wallet: wallet || undefined, source: source || undefined });
  const scopes = $derived(catalog?.markets ?? []);
  const reportCount = $derived(totals(chartMarkets, kind));
  const gapCount = $derived(chartMarkets.filter((market) => coverageStatus(market.coverage) !== 'complete').length);
  const validWallet = $derived(/^0x[0-9a-fA-F]{40}$/.test(wallet));
  const periodA = $derived(readWindow(query, 'aFrom', 'aTo'));
  const periodB = $derived(readWindow(query, 'bFrom', 'bTo'));
  const periods = $derived(periodA && periodB && periodA.to < periodB.from ? [periodA, periodB] as [Window, Window] : defaultPeriods(activeWindow));
  const relationOptions = $derived.by(() => {
    const label = search.trim().toLowerCase();
    const matches = allRelations.filter((item) => !label || `${item.label} ${item.id} ${item.roles.join(' ')}`.toLowerCase().includes(label));
    const remote = moreRelations.filter((item) => !allRelations.some((local) => local.id === item.id)).map((item) => ({
      ...item, roles: item.role ? [item.role] : [], markets: [],
    }));
    const combined = [...matches, ...remote];
    if (label || relationshipDirectory) return combined;
    const visible = combined.slice(0, 7);
    if (!label && relation && !visible.some((item) => item.id === relation) && relationship)
      return [relationship, ...visible.slice(0, 6)];
    return visible;
  });

  function modify(changes: Record<string, string | number | null>) {
    const destination = new URL(address.href);
    for (const [key, value] of Object.entries(changes)) {
      if (value == null || value === '') destination.searchParams.delete(key);
      else destination.searchParams.set(key, String(value));
    }
    if (destination.href !== address.href) return goto(destination, { shallow: true, reset: false });
  }

  function request<T>(params: Record<string, string | number | undefined>, signal: AbortSignal, token: string): Promise<T> {
    return api('market-history', { params, bearer: token || undefined, signal });
  }

  function errorText(error: unknown) {
    return error instanceof Error ? error.message : 'History is temporarily unavailable.';
  }

  function openBucket(bucket: BucketSelection) {
    void modify({ ...clearDetail, market: bucket.market, bucketFrom: bucket.from, bucketTo: bucket.to });
  }

  function openMarket(market: string) {
    void modify({ ...clearDetail, market });
  }

  function openRecord(record: HistoryEvent) {
    void modify({ ...clearProof, market: record.marketId, event: record.key,
      bucketFrom: selectedBucket?.from ?? null, bucketTo: selectedBucket?.to ?? null });
  }

  function openRelationship(entity: string) {
    search = '';
    void modify({ ...clearDetail, mode: 'relationships', entity });
  }

  function setWindow(window: Window | null) {
    void modify({ ...clearDetail, start: window?.from ?? null, end: window?.to ?? null });
  }

  function selectRange(event: Event) {
    const field = event.currentTarget as HTMLSelectElement;
    const window = extent(catalog);
    if (field.value === 'dates') {
      rangeFrom = activeWindow ? datetimeValue(activeWindow.from) : '';
      rangeTo = activeWindow ? datetimeValue(activeWindow.to) : '';
      rangeError = '';
      showDateRange = true;
      field.value = requestedWindow ? 'custom' : '';
    } else {
      showDateRange = false;
      if (field.value && window) setWindow(latestRange(window, Number(field.value)));
      else setWindow(null);
    }
  }

  function submitRange(event: SubmitEvent) {
    event.preventDefault();
    const from = parseDatetime(rangeFrom);
    const to = parseDatetime(rangeTo);
    if (from == null || to == null || from > to) {
      rangeError = 'Choose an end at or after the start.';
      return;
    }
    showDateRange = false;
    setWindow({ from, to });
  }

  async function showPeriods() {
    const points = selectedMarket?.checkpoints ?? [];
    const focusWindow = points.length > 1 && !requestedWindow ? {
      from: Math.min(...points.map((point) => point.at)), to: Math.max(...points.map((point) => point.at)),
    } : null;
    const coverageWindow = focusWindow ?? activeWindow;
    const anchor = chosenRecord?.at;
    const width = coverageWindow && anchor != null
      ? Math.min(anchor - coverageWindow.from, coverageWindow.to - anchor + 1) : 0;
    const binWidth = coverageWindow ? Math.max(1, (coverageWindow.to - coverageWindow.from) / 36) : 1;
    const aroundRecord = anchor != null && width >= binWidth
      ? [{ from: anchor - width, to: anchor - 1 }, { from: anchor, to: anchor + width - 1 }] : null;
    const suggested = !periodA && !periodB ? aroundRecord ?? defaultPeriods(coverageWindow) : null;
    await modify(showCompare ? { compare: null } : { compare: 'periods',
      aFrom: suggested?.[0].from ?? periodA?.from ?? null, aTo: suggested?.[0].to ?? periodA?.to ?? null,
      bFrom: suggested?.[1].from ?? periodB?.from ?? null, bTo: suggested?.[1].to ?? periodB?.to ?? null });
    if (showCompare) {
      await tick();
      document.getElementById('history-periods')?.scrollIntoView({ block: 'nearest' });
    }
  }

  async function toggleBalances() {
    await modify({ balances: showBalances ? null : 'show' });
    if (showBalances) {
      await tick();
      document.getElementById('history-balances')?.scrollIntoView({ block: 'nearest' });
    }
  }

  async function openBalances(market: string) {
    await modify({ balances: 'show', balanceMarket: market,
      ...(balanceMarket !== market ? { metric: null, point: null } : {}) });
    await tick();
    const heading = document.getElementById('mh-balance-title');
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'nearest' });
  }

  function withHistoryReturn(href: string) {
    if (!/^\/desk\/(?:activity|trade|wallet|supplier|market|finance)(?:[?#]|$)/.test(href)) return href;
    const destination = new URL(href, address.origin);
    destination.searchParams.set('historyReturn', address.pathname + address.search);
    return destination.pathname + destination.search + destination.hash;
  }

  function evidenceHref(href: string) {
    return !source && !selectedMarket?.nativeDesk && href.startsWith('/desk/') ? '' : withHistoryReturn(href);
  }

  function activityHref(record: HistoryEvent, logIndex?: number | null) {
    if (surface !== 'issuer' || source || !selectedMarket?.nativeDesk) return '';
    return withHistoryReturn(url('activity', { id: record.marketId, event: record.key, tx: record.txHash ?? undefined,
      log: logIndex ?? undefined, from: query.get('from') ?? undefined }));
  }

  function revisionHref(market: Market, point: Checkpoint) {
    return surface === 'issuer' && !source && market.nativeDesk && point.revision != null
      ? withHistoryReturn(url('market', { id: market.id, revision: point.revision, lens: 'capital', from: query.get('from') ?? undefined })) : '';
  }

  function loadProof(record: HistoryEvent, index: number | null, signal: AbortSignal) {
    return request<ReceiptProof>({ ...scope, view: 'proof', market: record.marketId,
      event: record.key, log: index ?? undefined }, signal, bearer);
  }

  const marketHref = $derived(surface === 'issuer' && !source && selectedMarket?.nativeDesk
    ? withHistoryReturn(url('market', { id: selectedMarket.id, revision: chosenRecord?.revision ?? undefined, from: query.get('from') ?? undefined })) : '');

  onMount(() => {
    if (surface === 'supplier') {
      try { bearer = sessionStorage.getItem('daiboon.supplier.invitation') || ''; } catch { /* Storage is optional. */ }
    }
    walletDraft = wallet;
    ready = true;
  });

  $effect(() => {
    if (!ready) return;
    refresh;
    const controller = new AbortController();
    const params = { ...scope };
    const token = bearer;
    const allowed = (surface !== 'supplier' || token) && !(surface === 'trader' && wallet && !validWallet);
    catalog = null;
    catalogError = '';
    if (allowed) {
      void request<Overview>(params, controller.signal, token).then((response) => {
        if (!controller.signal.aborted) catalog = response;
      }).catch((error) => {
        if (!controller.signal.aborted) catalogError = errorText(error);
      });
    }
    return () => controller.abort();
  });

  $effect(() => {
    const current = catalog;
    const time = requestedWindow;
    const entity = relation;
    const params = { ...scope, from: time?.from, to: time?.to, entity: entity || undefined };
    const token = bearer;
    chartError = '';
    if (!current || (!time && !entity)) {
      chart = current;
      chartLoading = false;
      return;
    }
    const controller = new AbortController();
    chart = null;
    chartLoading = true;
    void request<Overview>(params, controller.signal, token).then((response) => {
      if (!controller.signal.aborted) chart = response;
    }).catch((error) => {
      if (!controller.signal.aborted) chartError = errorText(error);
    }).finally(() => {
      if (!controller.signal.aborted) chartLoading = false;
    });
    return () => controller.abort();
  });

  $effect(() => {
    const searchTerm = search.trim();
    const markets = id ? [id] : scopes.map((market) => market.id);
    const token = bearer;
    const params = { ...scope, view: 'relationships', search: searchTerm };
    moreRelations = [];
    relationSearchError = '';
    if (!byRelationship || !markets.length || searchTerm.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const results = await Promise.allSettled(markets.map((market) => request<{ relationships: Relationship[] }>(
        { ...params, market }, controller.signal, token,
      )));
      if (controller.signal.aborted) return;
      const matches = results.flatMap((result) => result.status === 'fulfilled' ? result.value.relationships ?? [] : []);
      moreRelations = [...new Map(matches.map((item) => [item.id, item])).values()];
      if (results.every((result) => result.status === 'rejected')) relationSearchError = 'The full directory is unavailable.';
    }, 230);
    return () => { clearTimeout(timer); controller.abort(); };
  });

  async function loadPage(context: NonNullable<typeof recordContext>, cursor?: string) {
    if (cursor) moreLoading = true;
    else recordsLoading = true;
    recordsError = '';
    try {
      const response = await request<RecordPage>({ ...context.params, cursor }, context.controller.signal, bearer);
      if (recordContext !== context || context.controller.signal.aborted) return;
      records = cursor ? [...records, ...response.events].sort(recordOrder) : response.events.sort(recordOrder);
      nextCursor = response.nextCursor;
    } catch (error) {
      if (recordContext === context && !context.controller.signal.aborted) recordsError = errorText(error);
    } finally {
      if (recordContext === context && !context.controller.signal.aborted) {
        recordsLoading = false;
        moreLoading = false;
      }
    }
  }

  $effect(() => {
    retryRecord;
    const from = recordWindow?.from;
    const to = recordWindow?.to;
    const params = { ...scope, view: 'records', market: recordMarket, from, to, kind: kind || undefined, entity: relation || undefined };
    const visible = Boolean(ready && recordMarket);
    records = [];
    nextCursor = null;
    recordsError = '';
    recordsLoading = false;
    moreLoading = false;
    if (!visible) return;
    const context = { controller: new AbortController(), params };
    recordContext = context;
    void loadPage(context);
    return () => { recordContext = null; context.controller.abort(); };
  });

  $effect(() => {
    retryRecord;
    const params = { ...scope, view: 'event', market: recordMarket, event: eventKey };
    const token = bearer;
    detail = null;
    detailError = '';
    detailLoading = false;
    if (!ready || !recordMarket || !eventKey) return;
    const controller = new AbortController();
    detailLoading = true;
    void request<{ event: HistoryEvent }>(params, controller.signal, token).then((response) => {
      if (!controller.signal.aborted) detail = response.event;
    }).catch((error) => {
      if (!controller.signal.aborted) detailError = errorText(error);
    }).finally(() => {
      if (!controller.signal.aborted) detailLoading = false;
    });
    return () => controller.abort();
  });

  $effect(() => {
    retryCompare;
    const ranges = periods;
    const params = { ...scope, entity: relation || undefined };
    const token = bearer;
    compareBefore = null;
    compareAfter = null;
    compareError = '';
    compareLoading = false;
    if (!showCompare || choosingRelationship || !catalog || !ranges) return;
    const controller = new AbortController();
    compareLoading = true;
    void Promise.all(ranges.map((range) => request<Overview>({ ...params, ...range }, controller.signal, token))).then(([before, after]) => {
      if (!controller.signal.aborted) {
        compareBefore = { ...before, markets: scopedMarkets(before.markets, params.entity || '') };
        compareAfter = { ...after, markets: scopedMarkets(after.markets, params.entity || '') };
      }
    }).catch((error) => {
      if (!controller.signal.aborted) compareError = errorText(error);
    }).finally(() => {
      if (!controller.signal.aborted) compareLoading = false;
    });
    return () => controller.abort();
  });

  function chooseKind(value: Kind | '') {
    void modify({ ...clearDetail, kind: kind === value ? null : value });
  }

  function loadMore() {
    if (recordContext && nextCursor && !moreLoading) void loadPage(recordContext, nextCursor);
  }

  function submitWallet(event: SubmitEvent) {
    event.preventDefault();
    void modify({ ...clearDetail, wallet: walletDraft.trim(), entity: null });
  }
</script>

<div class="mh-page">
  <header class="mh-heading">
    <div>
      <h1 data-tour="desk-history-title">Market history</h1>
      <p>Trace trades, funds and operating authority across recorded markets.</p>
    </div>
    <button type="button" class="mh-compare-toggle" aria-pressed={showCompare} onclick={showPeriods} disabled={!catalog || choosingRelationship}>
      <GitCompareArrows size={17} strokeWidth={1.8} />{showCompare ? 'Hide comparison' : 'Compare periods'}
    </button>
  </header>

  <div class="mh-controls">
    <div class="mh-view-switch" role="group" aria-label="History view">
      <button type="button" aria-pressed={!byRelationship} onclick={() => byRelationship && modify({ ...clearDetail, mode: null })}><Clock3 size={16} /> By time</button>
      <button type="button" aria-pressed={byRelationship} onclick={() => !byRelationship && modify({ ...clearDetail, mode: 'relationships', kind: null })}><GitFork size={16} /> By relationship</button>
    </div>
    <div class="mh-scope-controls">
      {#if surface === 'issuer'}
        <label class="mh-picker">
          <Layers3 size={15} /><span class="mh-sr">History source</span>
          <select aria-label="History source" value={source} onchange={(event) => modify({ ...clearDetail, source: event.currentTarget.value, id: null, entity: null, start: null, end: null, aFrom: null, aTo: null, bFrom: null, bTo: null })}>
            {#each sources as [key, label] (key)}
              <option value={key}>{!key && scopes.some((market) => market.coverage?.source === 'Generated local workload')
                ? 'Indexed markets' : label}</option>
            {/each}
          </select><ChevronDown size={13} class="mh-picker-icon" />
        </label>
      {/if}
      {#if surface === 'issuer' && !source && scopes.length}
        <label class="mh-picker mh-market-picker">
          <span class="mh-sr">Market scope</span>
          <select aria-label="Market scope" value={id} onchange={(event) => modify({ ...clearDetail, id: event.currentTarget.value, entity: null, start: null, end: null })}>
            <option value="">All markets</option>
            {#each scopes as market (market.id)}<option value={market.id}>{market.label}</option>{/each}
          </select><ChevronDown size={13} class="mh-picker-icon" />
        </label>
      {/if}
      <button type="button" class="mh-icon mh-refresh" aria-label="Refresh history" title="Refresh history" onclick={() => refresh += 1}><RefreshCw size={16} strokeWidth={1.65} /></button>
    </div>
  </div>

  {#if surface === 'trader'}
    <form class="mh-wallet-filter" onsubmit={submitWallet}>
      <label>Public wallet address<input type="text" placeholder="0x…" bind:value={walletDraft} pattern={'0x[a-fA-F0-9]{40}'} autocomplete="off" spellcheck="false" required /></label>
      <button type="submit" class="mh-primary">Show wallet activity</button>
      {#if wallet}<button type="button" class="mh-plain" onclick={() => { walletDraft = ''; void modify({ ...clearDetail, wallet: null }); }}>Clear wallet</button>{/if}
    </form>
  {/if}

  {#if catalogError}
    <div class="mh-page-empty" role="alert"><TriangleAlert size={24} /><h2>History is unavailable</h2><p>{catalogError}</p><button class="mh-primary" type="button" onclick={() => refresh += 1}>Retry</button></div>
  {:else if ready && surface === 'supplier' && !bearer}
    <div class="mh-page-empty"><History size={24} /><h2>Open an invitation</h2><p>Open your supplier invitation to see market history for its wallet and agreement.</p><a href="/desk/supplier">Go to my invitation <ArrowDownRight size={15} /></a></div>
  {:else if ready && surface === 'trader' && wallet && !validWallet}
    <div class="mh-page-empty"><TriangleAlert size={24} /><h2>Check the wallet address</h2><p>Enter a public address with 40 hexadecimal characters after 0x.</p></div>
  {:else if !catalog}
    <div class="mh-page-empty" role="status"><History size={25} strokeWidth={1.4} /><p>Reading market history…</p></div>
  {:else}
    {#if byRelationship}
      <section class="mh-relationships" aria-labelledby="mh-relationships-title">
        <div class="mh-relationships-head">
          <div><h2 id="mh-relationships-title">Relationships</h2><p>{choosingRelationship ? 'Choose a relationship to see its activity.' : 'Follow a wallet or party across markets and roles.'}</p></div>
          <div class="mh-relationship-tools"><label class="mh-search"><Search size={15} /><span class="mh-sr">Search relationships</span><input type="search" placeholder="Search name or address" bind:value={search} /></label>
            {#if allRelations.length > 7 && !search}<button type="button" class="mh-plain" aria-expanded={relationshipDirectory} onclick={() => relationshipDirectory = !relationshipDirectory}>{relationshipDirectory ? 'Show fewer' : `Browse ${allRelations.length} parties`}</button>{/if}
            {#if relation}<button type="button" class="mh-plain" onclick={() => modify({ ...clearDetail, entity: null })}>Clear relationship</button>{/if}</div>
        </div>
        {#if relationOptions.length}
          <div class="mh-relationship-list" data-expanded={relationshipDirectory || Boolean(search)} aria-label="Related parties" role="group">
            {#each relationOptions as option (option.id)}
              <button type="button" aria-pressed={option.id === relation} onclick={() => openRelationship(option.id)}>
                <span class="mh-relationship-marker"><GitFork size={15} strokeWidth={1.65} /></span>
                <span><strong>{option.label}</strong>
                  <small>{[option.roles.join(', '), option.markets.length ? `${option.markets.length} ${option.markets.length === 1 ? 'market' : 'markets'}` : ''].filter(Boolean).join(' · ') || 'Relationship'}</small></span>
              </button>
            {/each}
          </div>
        {:else}<p class="mh-relation-empty">{search ? 'No matching parties.' : 'No relationships are available in this scope.'} {relationSearchError}</p>{/if}
      </section>
    {/if}

    {#if !byRelationship && chartMarkets.length === 1}
      <BalancePreview market={chartMarkets[0]} onOpen={() => openBalances(chartMarkets[0].id)} />
    {/if}

    {#if !choosingRelationship}
    <div class="mh-workbench">
      <section class="mh-chart" aria-labelledby="mh-chart-title" aria-busy={chartLoading}>
        <div class="mh-chart-head">
          <div>
            <h2 id="mh-chart-title">{byRelationship && relation ? 'Relationship activity' : 'Market timeline'}</h2>
            <p>{byRelationship && relation ? `${relationship?.label ?? chartMarkets.flatMap((market) => market.relationships ?? []).find((item) => item.id === relation)?.label ?? relation} · ` : ''}{rangeLabel(activeWindow)}</p>
          </div>
          <div class="mh-chart-tools">
            {#if selectedBucket && (selectedBucket.from !== activeWindow?.from || selectedBucket.to !== activeWindow?.to)}
              <button class="mh-icon" type="button" aria-label="Zoom to selected period" title="Zoom to selected period" onclick={() => setWindow(selectedBucket)}><ZoomIn size={16} /></button>
            {/if}
            <label class="mh-picker mh-time-picker">
              <span class="mh-sr">Time range</span><Clock3 size={14} />
              <select aria-label="Time range" value={requestedWindow ? 'custom' : ''} onchange={selectRange}>
                {#if requestedWindow}<option value="custom" disabled>Selected period</option>{/if}
                <option value="">All history</option><option value="7">Last 7 recorded days</option><option value="30">Last 30 recorded days</option><option value="90">Last 90 recorded days</option>
                <option value="dates">Choose dates…</option>
              </select><ChevronDown size={13} class="mh-picker-icon" />
            </label>
          </div>
        </div>

        {#if showDateRange}
          <form class="mh-date-range" onsubmit={submitRange} aria-label="Choose timeline dates">
            <label><CalendarDays size={13} /> Start (UTC)<input type="datetime-local" step="0.001" bind:value={rangeFrom} required /></label>
            <label>End (UTC)<input type="datetime-local" step="0.001" bind:value={rangeTo} required /></label>
            <div><button class="mh-icon" type="submit">Apply dates</button><button class="mh-plain" type="button" onclick={() => showDateRange = false}>Cancel</button></div>
            {#if rangeError}<p role="alert">{rangeError}</p>{/if}
          </form>
        {/if}

        <div class="mh-plot-guide" aria-label="Filter by event type">
          <button type="button" aria-pressed={!kind} onclick={() => chooseKind('')}>All events</button>
          {#each kinds as item (item.id)}
            <button type="button" aria-pressed={kind === item.id} title={`${displayNumber(totals(chartMarkets, item.id))} recorded`} onclick={() => chooseKind(item.id)}><i data-kind={item.id}></i>{item.label}</button>
          {/each}
        </div>

        {#if chartError}<div class="mh-plot-empty" role="alert"><TriangleAlert size={24} /><p>{chartError}</p><button type="button" class="mh-icon" onclick={() => refresh += 1}>Retry</button></div>
        {:else if chartLoading}<div class="mh-plot-empty" role="status"><History size={24} strokeWidth={1.4} /><p>Reading timeline…</p></div>
        {:else}
          <Timeline markets={chartMarkets} bins={chart?.bins ?? []} window={activeWindow} {kind} selection={selectedBucket}
            focusedMarket={recordMarket} relationship={relation} onSelect={openBucket} onMarket={openMarket} />
        {/if}

        <footer class="mh-chart-foot">
          <div><span class="mh-quiet-key"><i></i> Quiet</span><span class="mh-gap-key"><i></i> Coverage gap</span></div>
          <span>{displayNumber(chartMarkets.length)} {chartMarkets.length === 1 ? 'market' : 'markets'} <span aria-hidden="true">·</span> {displayNumber(reportCount)} {kind ? 'matching ' : ''}{reportCount === 1 ? 'record' : 'records'}</span>
        </footer>
      </section>

      <HistoryInspector market={selectedMarket} window={recordWindow} {records} selected={chosenRecord} selectedKey={eventKey}
        gap={selectedGap}
        loading={eventKey ? detailLoading : recordsLoading} error={eventKey ? detailError : recordsError}
        more={Boolean(nextCursor)} {moreLoading} onMore={loadMore} onSelect={openRecord} onClose={() => modify({ ...clearProof, event: null })}
        onRetry={() => retryRecord += 1} onRelate={openRelationship} {activityHref} {marketHref} decorateHref={evidenceHref}
        allowProof={!source} {proofOpen} {proofLog} {loadProof} onProof={(index) => modify({ proof: 'indexed', proofLog: index })}
        onCloseProof={() => modify(clearProof)} />
    </div>

    <div class="mh-coverage-summary">
      <div><span class="mh-source-dot"></span><strong>{catalog.scopeLabel || 'Saved market history'}</strong>
        {#if gapCount}<span class="mh-coverage-warning"><TriangleAlert size={14} /> Partial or unverified coverage in {gapCount} {gapCount === 1 ? 'market' : 'markets'}</span>{/if}
      </div>
      <div class="mh-coverage-tools">
        {#if balanceMarkets.length || showBalances}<button class="mh-plain" type="button" aria-expanded={showBalances} onclick={toggleBalances}><ChartNoAxesCombined size={14} /> {showBalances ? 'Hide saved balances' : 'View saved balances'}</button>{/if}
        {#if chartMarkets.some((market) => market.coverage?.source)}
          <details><summary>Coverage details</summary>
          <dl>{#each chartMarkets as market (market.id)}
            <div><dt>{market.label}</dt><dd>{market.coverage?.source || 'Source unavailable'}{#if market.coverage?.latestRevision != null}
              · index {market.coverage.indexedRevision == null ? 'unavailable' : `r${market.coverage.indexedRevision}`} / journal r{market.coverage.latestRevision}{/if}
              {#if market.coverage?.unverifiedReceipts} · {market.coverage.unverifiedReceipts} unverified receipts{/if}
              {#if market.coverage?.checkpointGaps?.length} · {market.coverage.checkpointGaps.length} unverified balance observations{/if}</dd></div>
          {/each}</dl>
          </details>
        {/if}
      </div>
    </div>

    {#if showBalances}
      <BalanceHistory markets={balanceMarkets} window={activeWindow} initialMarket={recordMarket} marketParam={balanceMarket}
        metricParam={balanceMetric} pointParam={balancePoint} onChange={modify} {revisionHref} />
    {/if}

    {#if showCompare}
      <PeriodCompare {periods} before={compareBefore} after={compareAfter} loading={compareLoading} error={compareError}
        onApply={([a, b]) => modify({ aFrom: a.from, aTo: a.to, bFrom: b.from, bTo: b.to })}
        onReset={() => modify({ aFrom: null, aTo: null, bFrom: null, bTo: null })} onRetry={() => retryCompare += 1} />
    {/if}
    {/if}
  {/if}
</div>
