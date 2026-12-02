<script>
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { onMount, tick, untrack } from 'svelte';
  import ArrowDown from '@lucide/svelte/icons/arrow-down';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import Download from '@lucide/svelte/icons/download';
  import Filter from '@lucide/svelte/icons/sliders-horizontal';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Search from '@lucide/svelte/icons/search';
  import './activity.css';
  import ActivityInspector from './ActivityInspector.svelte';
  import { actor, dayLabel, eventName, eventSummary, filters, groupEvents, lanes, time } from './activity-model.js';
  import { api, apiUrl, pretty, short, url } from './client.js';

  const address = $derived(page.shallow?.url || page.url);
  const params = $derived(address.searchParams);
  const requestedId = $derived(params.get('id') || '');
  const lane = $derived(params.get('lane') || '');
  const selectedKey = $derived.by(() => {
    const key = params.get('event') || (params.get('tx') ? 'tx:' + params.get('tx') : '');
    return key.startsWith('tx:') ? key.toLowerCase() : key;
  });
  const selectedLog = $derived(params.get('log'));
  const filterQuery = $derived(JSON.stringify(filters.map(([key]) => [key, params.get(key) || ''])));
  const filterValues = $derived(Object.fromEntries(JSON.parse(filterQuery)));
  const activeFilters = $derived(Object.values(filterValues).filter(Boolean).length);
  const graphKeys = ['fromRevision', 'fromCompare', 'fromLens', 'fromEdge', 'fromFocus', 'fromScope', 'fromView'];
  const hasReturn = $derived(graphKeys.some((key) => params.has(key)));

  let catalog = $state(null);
  let catalogError = $state('');
  const marketId = $derived(requestedId || catalog?.[0]?.id || '');
  const chosenMarket = $derived(catalog?.find((item) => item.id === marketId));
  const graphReturn = $derived(url('market', {
    id: marketId, revision: params.get('fromRevision'), compare: params.get('fromCompare'),
    lens: params.get('fromLens') || 'settlement', focus: params.get('fromEdge') || params.get('fromFocus'),
    scope: params.get('fromScope'), view: params.get('fromView'),
    from: params.get('from'),
  }));

  let feed = $state(null);
  let entries = $state([]);
  let pendingFeed = $state(false);
  let pendingPage = $state(false);
  let feedError = $state('');
  let listRequest;
  let refresh = $state(0);
  let detail = $state(null);
  let pendingDetail = $state(false);
  let detailError = $state('');
  let retry = $state(0);
  let lookup = $state('');
  let filtersOpen = $state(false);
  let toolsOpen = $state(false);
  let compactToolsOpen = $state(false);
  let timeline = $state(null);
  let timelineHeading = $state(null);
  let inspectorHeading = $state(null);
  let narrow = $state(false);
  let returnFocus;
  let returnScroll = 0;
  let lastSelection = '';
  let initialSelection = $state('');
  let pendingReveal = $state(false);

  const groups = $derived(groupEvents(entries));
  const selectedEntry = $derived(detail?.entry || entries.find((entry) => entry.key === selectedKey));
  const market = $derived(detail?.market || feed?.market || chosenMarket);

  function modify(changes, replace = false) {
    const destination = new URL(address);
    for (const [key, value] of Object.entries(changes)) {
      if (value == null || value === '') destination.searchParams.delete(key);
      else destination.searchParams.set(key, String(value));
    }
    if (destination.href !== address.href) void goto(destination, { shallow: true, reset: false, replace });
  }

  function setMarket(id) {
    returnFocus = null;
    returnScroll = 0;
    modify({ id, event: null, tx: null, log: null, ...Object.fromEntries(graphKeys.map((key) => [key, null])) });
  }

  function selectEntry(key, log = null, element = null) {
    if (element) {
      returnFocus = element;
      returnScroll = timeline?.scrollTop || 0;
    } else if (!selectedKey) {
      returnScroll = timeline?.scrollTop || 0;
    }
    const tx = key?.startsWith('tx:') ? key.slice(3) : null;
    modify({ id: marketId, event: key, tx, log });
  }

  function closeInspector() {
    modify({ event: null, tx: null, log: null }, true);
  }

  function timelineRow(key) {
    return timeline?.querySelector('[data-event-key="' + CSS.escape(key) + '"]');
  }

  function revealRow(row) {
    if (!row || !timeline) return;
    const relative = row.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
    timeline.scrollTop += relative - (timeline.clientHeight - row.offsetHeight) / 2;
  }

  function findReceipt(event) {
    event.preventDefault();
    const hash = lookup.trim().toLowerCase();
    selectEntry('tx:' + hash, null, event.currentTarget.querySelector('button'));
  }

  function resetFilters() {
    modify({ lane: null, ...Object.fromEntries(filters.map(([key]) => [key, null])) });
  }

  async function loadPage(request, cursor = null) {
    if (cursor) pendingPage = true;
    else pendingFeed = true;
    feedError = '';
    try {
      const result = await api('activity', {
        params: { ...request.params, cursor }, signal: request.controller.signal,
      });
      if (listRequest !== request) return;
      feed = result;
      entries = cursor ? [...entries, ...result.events] : result.events;
    } catch (error) {
      if (listRequest === request && error.name !== 'AbortError') feedError = error.message;
    } finally {
      if (listRequest === request) {
        pendingFeed = false;
        pendingPage = false;
      }
    }
  }

  onMount(() => {
    const controller = new AbortController();
    const media = window.matchMedia('(max-width: 1050px)');
    const updateWidth = () => { narrow = media.matches; };
    updateWidth();
    initialSelection = selectedKey;
    pendingReveal = Boolean(initialSelection);
    media.addEventListener('change', updateWidth);
    api('activity-markets', { signal: controller.signal }).then((result) => {
      catalog = result.requests;
    }).catch((error) => {
      if (error.name !== 'AbortError') catalogError = error.message;
    });
    return () => {
      media.removeEventListener('change', updateWidth);
      controller.abort();
    };
  });

  $effect(() => {
    const request = { params: { id: marketId, ...filterValues, lane }, controller: new AbortController() };
    refresh;
    listRequest = request;
    feed = null;
    entries = [];
    pendingPage = false;
    pendingFeed = false;
    feedError = '';
    if (request.params.id) void loadPage(request);
    const scroller = untrack(() => timeline);
    if (scroller) scroller.scrollTop = 0;
    return () => {
      listRequest = null;
      request.controller.abort();
    };
  });

  $effect(() => {
    const id = marketId;
    const event = selectedKey;
    const log = selectedLog;
    refresh;
    retry;
    detail = null;
    detailError = '';
    pendingDetail = Boolean(id && event);
    if (!id || !event) return;
    const controller = new AbortController();
    const { signal } = controller;
    api('activity-event', { params: { id, event, log }, signal }).then((result) => {
      if (!signal.aborted) detail = result;
    }).catch((error) => {
      if (!signal.aborted) detailError = error.message;
    }).finally(() => {
      if (!signal.aborted) pendingDetail = false;
    });
    return () => controller.abort();
  });

  $effect(() => {
    lookup = selectedKey.startsWith('tx:') ? selectedKey.slice(3) : '';
  });

  $effect(() => {
    const key = initialSelection;
    if (!pendingReveal || narrow || key !== selectedKey || !entries.some((entry) => entry.key === key)) return;
    pendingReveal = false;
    void tick().then(() => {
      if (key === selectedKey) revealRow(timelineRow(key));
    });
  });

  $effect(() => {
    const key = selectedKey;
    const compact = narrow;
    const previous = lastSelection;
    lastSelection = key;
    if (key === previous) return;
    void tick().then(() => {
      if (key !== selectedKey) return;
      if (key && compact) inspectorHeading?.focus({ preventScroll: true });
      if (!key && previous && compact) {
        const initialRow = pendingReveal && previous === initialSelection ? timelineRow(previous) : null;
        const target = returnFocus?.isConnected ? returnFocus : initialRow || timelineHeading;
        if (initialRow) revealRow(initialRow);
        else if (timeline) timeline.scrollTop = returnScroll;
        pendingReveal = false;
        target?.focus({ preventScroll: true });
      }
    });
  });

  function loadMore() {
    if (!pendingFeed && !pendingPage && feed?.next_cursor && listRequest)
      void loadPage(listRequest, feed.next_cursor);
  }

  function updateFilter(name, value) {
    returnScroll = 0;
    modify({ id: marketId, [name]: value });
  }

  function optionLabel(key, value) {
    if (key === 'role') return actor(value);
    if (key === 'action') return eventName({ action: value, tx_hash: true, details: {} });
    return pretty(value);
  }
</script>

<section class="activity-workspace" class:compact-tools-open={compactToolsOpen} aria-labelledby="activity-title">
  <header class="activity-page-head">
    <div>
      <h1 id="activity-title">Market activity</h1>
      {#if market?.title}<p>{market.title}</p>{/if}
    </div>
    <div class="activity-head-actions">
        <a class="d-btn d-secondary" href={'/desk/history'+(marketId?'?id='+encodeURIComponent(marketId):'')}>See market history</a>
      <button type="button" class="compact-tools-toggle" aria-expanded={compactToolsOpen}
        aria-controls="activity-tools activity-filters" onclick={() => compactToolsOpen = !compactToolsOpen}>
        <Search size={14}/> Search and filters
      </button>
      {#if marketId}
        <a class="activity-return" href={graphReturn}>
          {#if hasReturn}<ArrowLeft size={15} />Return to market investigation
          {:else}Market investigation<ArrowRight size={15} />{/if}
        </a>
        <button class="activity-icon" type="button" aria-label="Refresh activity" title="Refresh activity"
          disabled={pendingFeed} onclick={() => { refresh += 1; }}><RefreshCw size={16} /></button>
        <div class="activity-export">
          <button class="activity-icon" type="button" title="Exports" aria-label="Exports"
            aria-expanded={toolsOpen} onclick={() => { toolsOpen = !toolsOpen; }}><Download size={17} /></button>
          {#if toolsOpen}
            <div class="activity-export-links">
              <a href={apiUrl('activity-export', { id: marketId })}
                download={'market-activity-' + marketId + '.json'}>Download audit JSON</a>
              {#if feed?.market.pool_id}<a href={apiUrl('market-handoff', { id: marketId })} download>Download market handoff</a>{/if}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </header>

  {#if catalogError || (catalog && requestedId && !chosenMarket)}
    <p class="activity-error" role="alert">{catalogError || 'This market has no records available.'}</p>
  {/if}

  <div class="activity-tools" id="activity-tools">
    <label class="activity-market-picker">Market
      <select value={marketId} onchange={(event) => setMarket(event.currentTarget.value)} disabled={!catalog?.length}>
        {#if !catalog?.length}<option value="">{catalog ? 'No markets available' : 'Loading markets…'}</option>{/if}
        {#if catalog && requestedId && !chosenMarket}<option value={requestedId}>Unknown market</option>{/if}
        {#each catalog || [] as item (item.id)}<option value={item.id}>{item.title}</option>{/each}
      </select>
    </label>
    <form class="activity-lookup" onsubmit={findReceipt}>
      <label for="activity-hash">Find a receipt</label>
      <div>
        <input id="activity-hash" name="tx" bind:value={lookup} required pattern={'0x[0-9a-fA-F]{64}'}
          spellcheck="false" placeholder="Transaction hash (0x…)" disabled={!marketId} />
        <button type="submit" title="Look up receipt" aria-label="Look up receipt" disabled={!marketId}><Search size={17}/></button>
      </div>
    </form>
    <button class="activity-filter-button" class:active={filtersOpen} type="button" aria-expanded={filtersOpen}
      aria-controls="activity-filters" onclick={() => { filtersOpen = !filtersOpen; }}>
      <Filter size={16} />Filters{#if activeFilters}<span>{activeFilters}</span>{/if}
    </button>
  </div>
  <div class="activity-filters" id="activity-filters" hidden={!filtersOpen}>
    {#each filters as [key, label]}
      <div>
        <label for={'activity-filter-' + key}>{label}</label>
        <select id={'activity-filter-' + key} value={filterValues[key]}
          onchange={(event) => updateFilter(key, event.currentTarget.value)}>
          <option value="">All</option>
          {#if filterValues[key] && !feed?.options[key]?.includes(filterValues[key])}
            <option value={filterValues[key]}>{optionLabel(key, filterValues[key])}</option>
          {/if}
          {#each feed?.options[key] || [] as option}
            <option value={option}>{optionLabel(key, option)}</option>
          {/each}
        </select>
      </div>
    {/each}
    <button type="button" onclick={resetFilters} disabled={!activeFilters && !lane}>Reset filters</button>
  </div>

  <div class="activity-board" class:has-inspector={selectedKey}>
    <section class="activity-timeline" aria-labelledby="activity-timeline-heading">
      <div class="activity-timeline-head">
        <div>
          <h2 id="activity-timeline-heading" data-tour="desk-activity-timeline" tabindex="-1" bind:this={timelineHeading}>Timeline</h2>
          {#if feed}<span>{entries.length} of {feed.matched} events</span>{/if}
        </div>
        <div class="activity-lanes" role="group" aria-label="Activity lanes">
          <button type="button" aria-pressed={lane === ''} onclick={() => updateFilter('lane', '')}>All</button>
          {#each lanes as [key, label]}
            <button type="button" aria-pressed={lane === key} data-lane={key} onclick={() => updateFilter('lane', key)}>
              <i aria-hidden="true"></i>{label}
            </button>
          {/each}
        </div>
      </div>
      <div class="activity-events" aria-label="Timeline events" aria-busy={pendingFeed} bind:this={timeline}>
        {#if feedError}<p class="activity-error" role="alert">{feedError}</p>
        {:else if pendingFeed || !catalog}<p class="activity-empty" role="status">Loading activity…</p>
        {:else if !marketId}<p class="activity-empty">Create a commission to start an activity record.</p>
        {:else if !entries.length}<p class="activity-empty">No events match these filters.</p>{/if}
        {#each groups as group, index (group.key)}
          {#if group.day !== groups[index - 1]?.day}<div class="activity-day">{dayLabel(group.day)}</div>{/if}
          <section class="activity-revision" aria-label={group.revision == null ? 'Desk and customer records' : 'Revision ' + group.revision}>
            <div class="activity-revision-label">
              <strong>{group.revision == null ? '·' : 'r' + group.revision}</strong>
              {#if group.entries[0].at}<time datetime={group.entries[0].at}>{time(group.entries[0].at)}</time>{/if}
            </div>
            <div class="activity-rows">
              {#each group.entries as entry (entry.key)}
                <button type="button" class="activity-row" aria-current={selectedKey === entry.key ? 'true' : undefined}
                  data-event-key={entry.key} data-lane={entry.lane}
                  onclick={(event) => selectEntry(entry.key, null, event.currentTarget)}>
                  <i aria-hidden="true"></i>
                  <span class="activity-row-description">
                    <strong>{eventName(entry)}</strong>
                    <span>{eventSummary(entry, feed?.market)}</span>
                  </span>
                  <span class="activity-coordinate">
                    {#if entry.block != null}<span>b{entry.block}</span><small>{entry.tx_hash ? short(entry.tx_hash) : 'Desk journal'}</small>
                    {:else}<small>{actor(entry.role)}</small>{/if}
                  </span>
                  <ArrowRight size={14} />
                </button>
              {/each}
            </div>
          </section>
        {/each}
        {#if feed?.next_cursor}
          <div class="activity-more">
            <button type="button" onclick={loadMore} disabled={pendingPage}><ArrowDown size={16} />{pendingPage ? 'Loading…' : 'Load more activity'}</button>
          </div>
        {/if}
      </div>
    </section>

    <ActivityInspector
      entry={selectedEntry} {detail} {market} {selectedKey} {selectedLog} {pendingDetail} {detailError}
      {closeInspector} {selectEntry} retry={() => { retry += 1; }} bind:heading={inspectorHeading} />
  </div>
</section>
