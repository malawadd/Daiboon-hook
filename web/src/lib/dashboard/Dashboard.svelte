<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { tick } from 'svelte';
  import ArrowDownRight from '@lucide/svelte/icons/arrow-down-right';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import CalendarDays from '@lucide/svelte/icons/calendar-days';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import Compass from '@lucide/svelte/icons/compass';
  import Layers from '@lucide/svelte/icons/layers';
  import Radar from '@lucide/svelte/icons/radar';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Search from '@lucide/svelte/icons/search';
  import Atlas from './Atlas.svelte';
  import Adoption from './Adoption.svelte';
  import Coverage from './Coverage.svelte';
  import Evidence from './Evidence.svelte';
  import FeeEvidence from './FeeEvidence.svelte';
  import EventList from './EventList.svelte';
  import HookDetail from './HookDetail.svelte';
  import HookList from './HookList.svelte';
  import RegistrySummary from './RegistrySummary.svelte';
  import SwapComparison from './SwapComparison.svelte';
  import Trend from './Trend.svelte';
  import {
    amount, apiFor, date, evidenceLink, hookLink, number, observed, readLocation, registryTime, safeLink, short, statusOf, time, timestamp, urlFor, words,
    type Bucket, type Chain, type Changes, type DashboardData,
  } from './model';

  let { initial }: { initial?: { endpoint: string; data?: DashboardData; error?: string } } = $props();

  const ranges = [ ['7', '7d'], ['30', '30d'], ['90', '90d'], ['all', 'All'] ];
  const stats = [
    { key: 'documentedHooks', label: 'Documented contracts', scope: 'Registry, pools, or receipts' },
    { key: 'hooks', label: 'Pool-linked hooks', scope: 'Observed through end of range' },
    { key: 'newHooks', label: 'New hooks', scope: 'First observed in range' },
    { key: 'activeHooks', label: 'Hooks with swaps', scope: 'Observed swapping in range' },
  ] as const;

  let location = $derived.by(() => {
    const value = readLocation(page.url);
    const snapshot = initial?.data?.edition?.id;
    if (!value.params.snapshot && snapshot) value.params.snapshot = snapshot;
    return value;
  });
  let endpoint = $derived(apiFor(location));
  let response = $state<DashboardData | null>(null);
  let responseEndpoint = $state('');
  let error = $state('');
  let refreshing = $state(false);
  let currentRefresh: AbortController | undefined;
  let search = $state('');
  let searchParam = $derived(location.params.q);
  let knownChains = $state<Chain[]>([]);
  let knownCategories = $state<NonNullable<DashboardData['categories']>>([]);
  let knownExternal = $state<DashboardData['external']>();
  let customDates = $state<HTMLDetailsElement>();
  let data = $derived(responseEndpoint === endpoint && response ? response : initial?.data);
  let currentError = $derived(responseEndpoint === endpoint ? error : (initial?.error || ''));
  let chains = $derived(data?.chains?.length ? data.chains : knownChains);
  let availableChains = $derived(location.params.scope === 'reported' && data?.chains?.length ? data.chains : knownChains.length ? knownChains : chains);
  let totals = $derived(data?.totals ?? {});
  let activeRange = $derived(location.params.range || '30');
  let customRange = $derived(Boolean(location.params.from || location.params.to));
  let reportedView = $derived(location.view === 'directory' && location.params.scope === 'reported');
  let rangedView = $derived(location.view !== 'coverage' && location.view !== 'evidence');
  let registryReport = $derived(data?.registryReport);
  let latest = $derived(data?.asOf);
  let selectedChain = $derived(availableChains.find((chain) => String(chain.chainId) === location.params.chain));
  let overview = $derived(location.view === 'overview');
  let displayStats = $derived(overview || location.view === 'category');
  let rankedChains = $derived(data?.chains ? [...data.chains].sort((left, right) => (right.hooks ?? -1) - (left.hooks ?? -1) || left.name.localeCompare(right.name)).slice(0, 6) : []);
  let largestChain = $derived(Math.max(1, ...rankedChains.map((chain) => chain.hooks ?? 0)));
  let rangeChains = $derived(location.params.chain ? chains.filter((chain) => String(chain.chainId) === location.params.chain) : chains);
  let discoveryComplete = $derived(rangeChains.length > 0 && rangeChains.every((chain) => statusOf(chain.discovery || chain).tone === 'complete'));
  let activityComplete = $derived(rangeChains.length > 0 && rangeChains.every((chain) => statusOf(chain.activity || {}).tone === 'complete'));
  let deskLink = $derived(page.data.deskOrigin ? new URL('/desk/portfolio', page.data.deskOrigin).href : '/desk/portfolio');
  let maxCategory = $derived(Math.max(1, ...(data?.categories || []).map((category) => category.hooks ?? 0)));
  let outside = $derived(data?.external || (reportedView ? undefined : knownExternal));
  let sourceProgress = $derived(outside?.scopesTotal ? `${number(outside.scopesDone ?? 0)} of ${number(outside.scopesTotal)} chain and address groups checked` : '');
  let externalHref = $derived(safeLink(outside?.url) || 'https://unihooks.com/api');
  let coverageCounts = $derived({
    complete: chains.filter((chain) => statusOf(chain).tone === 'complete').length,
    partial: chains.filter((chain) => statusOf(chain).tone === 'partial').length,
    waiting: chains.filter((chain) => statusOf(chain).tone === 'unscanned').length,
  });
  let explicitBack = $derived.by(() => {
    if (!location.back) return null;
    const view = readLocation(new URL(location.back, page.url.origin)).view;
    const label = view === 'category' ? 'category' : view === 'hook' ? 'hook contract' : view === 'directory' ? 'directory' : 'ecosystem';
    return { href: location.back, label: `Back to ${label}` };
  });

  $effect(() => {
    const hash = page.url.hash;
    if (!['#category-fees', '#fee-coverage'].includes(hash)) return;
    void tick().then(() => { if (page.url.hash === hash) document.getElementById(hash.slice(1))?.scrollIntoView(); });
  });

  let heading = $derived.by(() => {
    if (reportedView) return registryReport ? registryReport.name || short(registryReport.address) : 'External registry reconciliation';
    if (location.view === 'directory') return 'Hook directory';
    if (location.view === 'coverage') return 'Index coverage';
    if (location.view === 'category') return data?.category?.label || 'Hook category';
    if (location.view === 'hook') return data?.hook?.name || (data?.hook?.address ? short(data.hook.address) : 'Hook contract');
    if (location.view === 'evidence') return 'On-chain receipt';
    if (location.lens === 'atlas') return 'Chain Atlas';
    return 'Hook Observatory';
  });

  $effect(() => { search = searchParam; });

  $effect(() => {
    endpoint;
    refreshing = false;
    return () => currentRefresh?.abort();
  });

  function refreshData() {
    currentRefresh?.abort();
    currentRefresh = new AbortController();
    error = '';
    refreshing = true;
    void fetchData(endpoint, currentRefresh.signal);
  }

  $effect(() => {
    if (!reportedView && !location.params.chain && data?.chains?.length) knownChains = data.chains;
    if (data?.categories?.length) knownCategories = data.categories;
    if (data?.external) knownExternal = data.external;
  });

  async function fetchData(request: string, signal: AbortSignal) {
    try {
      const result = await fetch(request, { signal, headers: { accept: 'application/json' } });
      const payload = await result.json();
      if (!result.ok) throw new Error(payload?.error || `The index returned HTTP ${result.status}.`);
      if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('The index responded with an unreadable record.');
      if (signal.aborted) return;
      error = '';
      responseEndpoint = request;
      response = payload;
    } catch (failure) {
      if (signal.aborted) return;
      responseEndpoint = request;
      const message = failure instanceof Error ? failure.message : '';
      error = failure instanceof SyntaxError || failure instanceof TypeError || !message ? 'The dashboard could not read the index. Try again in a moment.' : message;
    } finally {
      if (!signal.aborted) refreshing = false;
    }
  }

  function href(changes: Changes) {
    return urlFor(location, changes);
  }

  function browseChain() {
    let source = location;
    for (let depth = 0; depth < 3 && (source.view === 'hook' || source.view === 'evidence'); depth += 1) {
      if (!source.back) return null;
      source = readLocation(new URL(source.back, page.url.origin));
    }
    return source.view === 'hook' || source.view === 'evidence' ? null : source.params.chain || null;
  }

  function section(view: 'overview' | 'directory' | 'coverage', lens: 'timeline' | 'atlas' = 'timeline') {
    return href({ view, lens, chain: view === 'coverage' ? null : browseChain(), address: null, category: null, id: null, q: null, cursor: null, factCursor: null, scope: null, back: null });
  }

  function searchHooks(event: SubmitEvent) {
    event.preventDefault();
    void goto(href({ view: 'directory', chain: browseChain(), q: search.trim() || null, cursor: null, factCursor: null, category: null, id: null, address: null, back: null, scope: location.view === 'directory' ? location.params.scope : null }));
  }

  function filterDate(bucket: Bucket) {
    const start = time(bucket.from);
    const finish = time(bucket.to);
    if (!start) return;
    const from = start.toISOString().slice(0, 10);
    const inclusiveEnd = finish && finish > start ? finish : start;
    void goto(href({ from, to: inclusiveEnd.toISOString().slice(0, 10), cursor: null, factCursor: null }), { reset: false });
  }

  function setDates(event: SubmitEvent) {
    event.preventDefault();
    if (!(event.currentTarget instanceof HTMLFormElement)) return;
    const form = new FormData(event.currentTarget);
    if (customDates) customDates.open = false;
    void goto(href({ from: String(form.get('from') || ''), to: String(form.get('to') || ''), cursor: null, factCursor: null }), { reset: false });
  }
</script>

<div class="hook-dashboard">
  <a href="#hook-main" class="dash-skip">Skip to dashboard</a>
  <div class="dash-hero">
    <div class="dash-wrap dash-masthead">
      <a href={deskLink} class="dash-logo" aria-label="Daiboon portfolio"><img src="/daiboon.svg" alt="" /><span>Daiboon</span></a>
      <nav aria-label="Dashboard views" class="dash-nav">
        <a href={`/dashboard${location.params.snapshot ? `?snapshot=${encodeURIComponent(location.params.snapshot)}` : ''}`}>Evidence atlas</a>
        <a href={section('overview')} aria-current={overview && location.lens === 'timeline' ? 'page' : undefined}>Ecosystem</a>
        <a href={section('overview', 'atlas')} aria-current={overview && location.lens === 'atlas' ? 'page' : undefined}>Atlas</a>
        <a href={section('directory')} aria-current={location.view === 'directory' || location.view === 'hook' ? 'page' : undefined}>Directory</a>
        <a href={section('coverage')} aria-current={location.view === 'coverage' ? 'page' : undefined}>Coverage</a>
      </nav>
      <form class="dash-search" aria-label="Search indexed hooks" onsubmit={searchHooks}>
        <label for="hook-search"><Search size={18} aria-hidden="true" /><span class="dash-sr">Hook name or address</span></label>
        <input id="hook-search" type="search" bind:value={search} placeholder="Hook name or address" maxlength="120" />
        <button type="submit" aria-label="Search hooks"><ArrowRight size={17} aria-hidden="true" /></button>
      </form>
    </div>

    <div class="dash-orbits" aria-hidden="true"><span></span><span></span><span></span><span></span></div>
    <div class="dash-wrap dash-heading" data-overview={overview}>
      <div>
        <div class="dash-hero-kicker"><Radar size={17} strokeWidth={2} aria-hidden="true" /> UNISWAP V4</div>
        {#if location.view !== 'overview' && location.view !== 'coverage' && location.view !== 'directory'}
          <div class="dash-breadcrumb">
            {#if explicitBack}
              <a href={explicitBack.href}><ArrowLeft size={13} aria-hidden="true" /> {explicitBack.label}</a>
            {:else if location.view === 'evidence' && location.params.address && location.params.chain}
              <a href={href({ view: 'hook', id: null, back: null })}><ArrowLeft size={13} aria-hidden="true" /> Back to hook contract</a>
            {:else if location.view === 'hook'}<a href={href({ view: 'directory', address: null, id: null, back: null })}><ArrowLeft size={13} aria-hidden="true" /> Back to directory</a>
            {:else}<a href={section('overview')}><ArrowLeft size={13} aria-hidden="true" /> Back to ecosystem</a>{/if}
          </div>
        {/if}
        <h1>{heading}</h1>
        {#if overview && location.lens === 'timeline'}
          <p>Follow the activity of Uniswap v4 hooks across chains.</p>
        {:else if overview}<p>Explore the indexed footprint of Uniswap v4 by chain.</p>
        {:else if location.view === 'coverage'}<p>See which PoolManager deployments and block ranges the index has reached.</p>
        {:else if reportedView}<p>{registryReport ? 'Saved UniHooks deployment report' : 'Search the UniHooks records retained for this edition.'}</p>
        {:else if location.view === 'directory'}<p>Find indexed hook contracts by name, address, category, and chain.</p>
        {:else if data?.category?.description && location.view === 'category'}<p>{data.category.description}</p>
        {:else if data?.hook && location.view === 'hook'}<p>{data.hook.chainName || selectedChain?.name || `Chain ${data.hook.chainId}`}{data.hook.categoryLabel ? ` · ${data.hook.categoryLabel}` : ''}</p>{/if}
      </div>
      {#if overview && data?.chains?.length}
        <a class="dash-index-caption" href={section('coverage')}>
          <span><i aria-hidden="true"></i> DATA COVERAGE</span>
          <strong>{number(coverageCounts.complete + coverageCounts.partial)} of {number(chains.length)} chains</strong>
          <span>{number(coverageCounts.partial)} partial · {number(coverageCounts.complete)} complete <ArrowUpRight size={14} aria-hidden="true" /></span>
        </a>
      {/if}
    </div>
    {#if displayStats}
      <div class="dash-wrap dash-summary">
        <dl aria-label="Indexed totals">
          {#each stats as metric (metric.key)}
            {@const value = observed(totals[metric.key], metric.key === 'documentedHooks' || (metric.key === 'activeHooks' ? activityComplete : discoveryComplete))}
            <div><dt>{metric.label}</dt><dd aria-label={value == null ? 'Count unavailable' : undefined}>{number(value)}</dd><span>{metric.scope}</span></div>
          {/each}
        </dl>
      </div>
    {/if}
  </div>

  <main id="hook-main" tabindex="-1" class="dash-wrap dash-main">
    {#if rangedView}
      <div class="dash-toolbar" aria-label="Dashboard filters">
        <div class="dash-filter-start">
          <label class="dash-chain-filter" for="hook-chain"><Layers size={16} aria-hidden="true" /><span class="dash-sr">Filter by chain</span>
            <select id="hook-chain" value={location.params.chain} disabled={location.view === 'hook' || Boolean(registryReport)} onchange={(event) => goto(href({ chain: event.currentTarget.value || null, cursor: null }), { reset: false })}>
              <option value="">All chains</option>
              {#if location.params.chain && !selectedChain}<option value={location.params.chain}>Chain {location.params.chain}</option>{/if}
              {#each [...availableChains].sort((left, right) => left.name.localeCompare(right.name)) as chain (chain.chainId)}<option value={String(chain.chainId)}>{chain.name}</option>{/each}
            </select>
          </label>
          {#if !reportedView}
          <div class="dash-ranges" aria-label="Date range" role="group">
            {#each ranges as [value, label] (value)}
              <a href={href({ range: value === '30' ? null : value, from: null, to: null, cursor: null, factCursor: null })} aria-current={!customRange && value === activeRange ? 'true' : undefined} data-sveltekit-reset="false">{label}</a>
            {/each}
          </div>
          <details class="dash-custom-range" bind:this={customDates}>
            <summary data-active={customRange}><CalendarDays size={15} aria-hidden="true" /><span>{customRange ? `${date(location.params.from, true)} to ${date(location.params.to, true)}` : 'Custom dates'}</span></summary>
            <form onsubmit={setDates}>
              <label>From (UTC)<input type="date" name="from" value={location.params.from} required /></label>
              <label>To (UTC)<input type="date" name="to" value={location.params.to} required /></label>
              <button type="submit" class="dash-small-button">Apply dates</button>
            </form>
          </details>
          {/if}
        </div>
        {#if data?.registry && reportedView}<span class="dash-updated"><i aria-hidden="true"></i> Edition cutoff {registryTime(data.registry.cutoff)}</span>
        {:else if data?.projectionAsOf && !reportedView}<span class="dash-updated" title={latest ? `Latest indexed observation · ${timestamp(latest)}` : undefined}><i aria-hidden="true"></i> Index snapshot {timestamp(data.projectionAsOf)}</span>
        {:else if latest && !reportedView}<span class="dash-updated"><i aria-hidden="true"></i> Index updated {timestamp(latest)}</span>{/if}
        <button type="button" class="dash-refresh dash-icon-button" aria-label="Refresh indexed data" title="Refresh indexed data" onclick={refreshData} disabled={refreshing}><RefreshCw size={17} aria-hidden="true" /></button>
      </div>
    {/if}

    {#if currentError}
      <div class="dash-state" role="alert"><CircleAlert size={26} aria-hidden="true" /><div><h2>Index record unavailable</h2><p>{currentError}</p><button class="dash-small-button" type="button" onclick={refreshData} disabled={refreshing}>Try again</button></div></div>
    {:else if data}
      {#if data.message}<aside class="dash-notice" role="status"><CircleAlert size={17} aria-hidden="true" /><span>{data.message}</span></aside>{/if}
      {#if data.edition?.status === 'draft'}<aside class="dash-notice"><CircleAlert size={17} aria-hidden="true" /><span>Draft edition through {timestamp(data.edition.cutoff)}.</span></aside>{/if}
      {#if data.unavailable}<aside class="dash-notice" role="status"><CircleAlert size={17} aria-hidden="true" /><span>{data.unavailable}</span></aside>{/if}
      {#if data.period?.supported === false}
        <aside class="dash-notice" role="status"><CircleAlert size={17} aria-hidden="true" /><span>The captured activity for this edition covers {timestamp(data.period.available?.from)} to {timestamp(data.period.available?.to)}.</span></aside>
      {/if}
      {#if overview}
        {#if location.lens === 'atlas'}
          <Atlas chains={data.chains || []} {location} />
        {:else}
          <div class="dash-overview-grid">
            <Trend series={data.series} range={data.range} onDate={filterDate} />
            <section class="dash-panel dash-chains" aria-label="Network ranking">
              <div class="dash-panel-head"><div><p class="dash-kicker">NETWORKS</p><h2>Pool-linked hooks by chain</h2></div><a class="dash-icon-button" href={section('overview', 'atlas')} aria-label="Open chain atlas"><ArrowUpRight size={17} /></a></div>
              {#if rankedChains.length}
                <ul>
                  {#each rankedChains as chain (chain.chainId)}
                    {@const count = observed(chain.hooks, statusOf(chain.discovery || chain).tone === 'complete')}
                    <li>
                      <a href={href({ view: 'directory', chain: chain.chainId, q: null, cursor: null, scope: 'attached' })}>
                        <span><strong>{chain.name}</strong><span class="dash-mono" aria-label={count == null ? 'Count unavailable' : undefined}>{number(count)}</span></span>
                        <span class="chain-bar" data-gap={count == null} aria-hidden="true"><i style:width={`${Math.max(0, (count ?? 0) / largestChain) * 100}%`}></i></span>
                      </a>
                    </li>
                  {/each}
                </ul>
              {:else}<p class="dash-empty">No chain totals are available.</p>{/if}
              <a class="dash-text-button dash-chains-link" href={section('coverage')}>Check indexing coverage <ArrowRight size={14} /></a>
            </section>
          </div>
        {/if}

        <Adoption {totals} {discoveryComplete} {activityComplete} concentration={data.concentration} repeat={data.repeat} {location} />

        {#if data.highlights?.length}
          <section class="dash-editorial" aria-label="Named hooks with indexed evidence">
            <div class="dash-editorial-head"><div><p class="dash-kicker">HOOK PROFILES</p><h2>Start with a hook</h2></div><a class="dash-text-button" href={section('directory')}>Open directory <ArrowRight size={16} /></a></div>
            <div class="highlight-grid">
              {#each data.highlights.slice(0, 4) as hook (`${hook.chainId}:${hook.address}`)}
                {@const fact = hook.facts?.[0]}
                <article class="highlight-card">
                  <a class="highlight-title" href={hookLink(location, hook)}><span><small>{hook.chainName || chains.find((chain) => chain.chainId === hook.chainId)?.name || `Chain ${hook.chainId}`}</small><strong>{hook.name || short(hook.address)}</strong></span><ArrowUpRight size={19} /></a>
                  <span class="dash-mono">{hook.evidenceCount != null ? `${number(hook.evidenceCount)} receipt observations` : hook.sourceStatus || 'Hook record'}</span>
                  {#if fact}<a class="dash-text-button" href={evidenceLink(location, fact.id, hook)}>{amount(fact)} <ArrowUpRight size={14} aria-label="View receipt" /></a>{/if}
                </article>
              {/each}
            </div>
          </section>
        {/if}

        {#if data.categories?.length}
          <section class="dash-editorial" aria-label="Hook categories">
            <div class="dash-editorial-head"><div><p class="dash-kicker">BY PURPOSE</p><h2>Explore categories</h2></div></div>
            <div class="dash-category-grid">
              {#each data.categories as category (category.id)}
                {@const count = observed(category.hooks, discoveryComplete)}
                <a class="dash-category" href={href({ view: 'category', category: category.id, q: null, cursor: null, scope: 'attached', back: href({ back: null }) })}>
                  <div><h3>{category.label}</h3>{#if category.description}<p>{category.description}</p>{/if}</div>
                  <span><strong aria-label={count == null ? 'Count unavailable' : undefined}>{number(count)}</strong><small>pool-linked hooks</small></span>
                  <ArrowUpRight size={19} aria-hidden="true" />
                  <span class="category-track adoption-track" data-gap={count == null} aria-hidden="true"><i style:width={`${(count ?? 0) / maxCategory * 100}%`}></i></span>
                </a>
              {/each}
            </div>
          </section>
        {/if}

        <FeeEvidence summary={data.feeSummary} {chains} {location} />

        {#if data.recent?.length}
          <section class="dash-panel" aria-label="Latest events">
            <div class="dash-panel-head"><div><p class="dash-kicker">ON-CHAIN RECORDS</p><h2>Latest events</h2></div></div>
            <EventList events={data.recent} {chains} {location} />
          </section>
        {/if}
        {#if outside}
          <section class="dash-panel external-index" aria-label="External index">
            <div class="dash-panel-head"><div><p class="dash-kicker">SOURCE-REPORTED DATA</p><h2>{outside.name || 'UniHooks'} index</h2></div>
              <a class="dash-text-button" href={href({ view: 'directory', scope: 'reported', q: null, cursor: null, category: null })}>Browse external catalog <ArrowUpRight size={15} /></a>
            </div>
            <RegistrySummary registry={data.registry} source={outside} />
            {#if sourceProgress}<p class="dash-muted">{sourceProgress}{outside.activeChain ? ` · Reading ${words(outside.activeChain)} ${outside.activePrefix || ''}` : ''}</p>{/if}
            {#if outside.issue}<p class="dash-muted">Source coverage · {outside.issue}</p>{/if}
            <a class="dash-text-button external-source-link" href={externalHref} target="_blank" rel="noreferrer">{outside.name || 'UniHooks'} API documentation <ArrowUpRight size={14} /></a>
          </section>
        {/if}
      {:else if location.view === 'coverage'}
        {#if data.gaps?.length || data.boundaries?.length}
          <section class="dash-panel" aria-label="Edition coverage gaps">
            <div class="dash-panel-head"><div><h2>Frozen boundaries and gaps</h2></div></div>
            {#if data.gaps?.length}<ul class="dash-edition-gaps">{#each data.gaps as gap}<li>{gap.chainId ? `Chain ${gap.chainId} · ` : ''}{gap.message || words(gap.type)}</li>{/each}</ul>{/if}
            {#if data.boundaries?.length}<details class="dash-data-values"><summary>Finalized block boundaries at the edition cutoff</summary><ul>{#each data.boundaries as boundary}<li>Chain {boundary.chainId} · {words(boundary.status)}{boundary.number != null ? ` · Block ${number(boundary.number)}` : ''}{boundary.hash ? ` · ${boundary.hash}` : ''}{boundary.reason ? ` · ${boundary.reason}` : ''}</li>{/each}</ul></details>{/if}
          </section>
        {/if}
        <div class="coverage-summary" aria-label="Coverage summary">
          <div><strong>{chains.length ? number(coverageCounts.complete) : '—'}</strong><span>Complete</span></div>
          <div><strong>{chains.length ? number(coverageCounts.partial) : '—'}</strong><span>Partial coverage</span></div>
          <div><strong>{chains.length ? number(coverageCounts.waiting) : '—'}</strong><span>Awaiting index</span></div>
          {#if data.run?.lastPass}<div><strong>{date(data.run.lastPass)}</strong><span>Last collector pass</span></div>{/if}
        </div>
        <Coverage chains={data.managers || chains} {location} run={data.run} asOf={data.asOf} updating={data.coverageUpdating} projection={data.projection} feeCoverage={data.feeCoverage} onRefresh={refreshData} />
      {:else if registryReport}
        <section class="dash-panel" aria-label="UniHooks registry report">
          <div class="dash-panel-head"><div><h2>UniHooks registry report</h2></div>
            {#if registryReport.inPrimaryCohort}<a class="dash-text-button" href={hookLink(location, registryReport)}>Open Atlas dossier <ArrowUpRight size={14} /></a>{/if}
          </div>
          <div class="registry-provenance">
            <p><code>{registryReport.address}</code> · {words(registryReport.chainName)} · Chain {registryReport.chainId}</p>
            <p>{registryReport.inPrimaryCohort ? 'This deployment also appears in the frozen Atlas cohort.' : 'This deployment appears only in the external registry for this edition.'}</p>
            <p>Registry observation from {registryTime(registryReport.external?.asOf)}.</p>
            {#if registryReport.external?.firstSeenAt}<p>First seen according to UniHooks {registryTime(registryReport.external.firstSeenAt)}.</p>{/if}
            {#if safeLink(registryReport.external?.url)}<a class="dash-text-button" href={safeLink(registryReport.external?.url)} target="_blank" rel="noreferrer">UniHooks source record <ArrowUpRight size={14} /></a>{/if}
          </div>
          <dl class="fee-totals registry-report-counts">
            <div><dt>Reported pools</dt><dd>{number(registryReport.external?.reportedPools)}</dd></div>
            <div><dt>Reported trades in 7 days</dt><dd>{number(registryReport.external?.trades7d)}</dd></div>
            <div><dt>Reported trades in 30 days</dt><dd>{number(registryReport.external?.trades30d)}</dd></div>
          </dl>
          {#if !explicitBack}<div class="registry-provenance"><a class="dash-text-button" href={href({ address: null, chain: null, cursor: null })}><ArrowLeft size={14} /> Back to registry queue</a></div>{/if}
        </section>
      {:else if location.view === 'category' || location.view === 'directory'}
        {#if location.view === 'category' && data.feeSummary?.facts}
          <section class="category-observations" aria-label="Category evidence at a glance">
            <div><strong>{number(data.feeSummary.hooks)}</strong><span>Hooks with fee evidence</span></div>
            <div><strong>{number(data.feeSummary.transactions)}</strong><span>Observed fee transactions</span></div>
            <div><strong>{number(observed(totals.swaps, activityComplete))}</strong><span>Observed swaps</span></div>
            <a class="dash-text-button" href="#category-fees">View fee evidence <ArrowUpRight size={16} /></a>
          </section>
        {/if}
        <section class="dash-panel" aria-label={reportedView ? 'External registry records' : 'Hook records'}>
          <div class="dash-panel-head"><div><h2>{location.params.q ? `Results for “${location.params.q}”` : location.params.scope === 'attached' ? 'Pool-linked hooks' : location.params.scope === 'active' ? 'Hooks with observed swaps' : reportedView ? 'Saved registry rows' : 'All catalog entries'}</h2></div>
            {#if data.total != null}<span class="dash-count">{number(data.total)}</span>{/if}
          </div>
          <div class="directory-controls">
            <nav class="dash-ranges" aria-label="Directory coverage filter">
              <a href={href({ scope: 'attached', cursor: null })} aria-current={location.params.scope === 'attached' ? 'true' : undefined}>Pool-linked</a>
              <a href={href({ scope: 'active', cursor: null })} aria-current={location.params.scope === 'active' ? 'true' : undefined}>Observed swapping</a>
              <a href={href({ scope: null, cursor: null })} aria-current={!location.params.scope ? 'true' : undefined}>All catalog entries</a>
              {#if location.view === 'directory' && (outside || data.registry || reportedView)}
                <a href={href({ scope: 'reported', category: null, cursor: null })} aria-current={location.params.scope === 'reported' ? 'true' : undefined}>External index</a>
              {/if}
            </nav>
            {#if !reportedView && knownCategories.length && location.view === 'directory'}
              <label class="directory-category">Category
                <select value={location.params.category} onchange={(event) => goto(href({ category: event.currentTarget.value || null, cursor: null }))}>
                  <option value="">All categories</option>
                  {#each knownCategories as category (category.id)}<option value={category.id}>{category.label}</option>{/each}
                </select>
              </label>
            {/if}
          </div>
          {#if reportedView}
            <div class="directory-source">
              <span>Source-reported entries from {outside?.name || 'UniHooks'}</span>
              <a class="dash-text-button" href={externalHref} target="_blank" rel="noreferrer">Source documentation <ArrowUpRight size={14} /></a>
            </div>
            <RegistrySummary registry={data.registry} source={outside} provenance />
          {/if}
          {#if reportedView && sourceProgress}<p class="dash-muted">{sourceProgress}</p>{/if}
          {#if reportedView && outside?.issue}<p class="dash-muted">Source coverage · {outside.issue}</p>{/if}
          {#if reportedView && data.unavailable}
            <p class="dash-empty">{data.unavailable}</p>
          {:else}
            <HookList hooks={data.hooks || []} {chains} {location} {discoveryComplete} {activityComplete} />
          {/if}
          {#if data.nextCursor || location.params.cursor}
            <nav class="dash-pages" aria-label="Directory pages">
              {#if location.params.cursor}<a class="dash-small-button" href={href({ cursor: null })}><ArrowLeft size={15} />First page</a>{/if}
              {#if data.nextCursor}<a class="dash-small-button" href={href({ cursor: data.nextCursor })}>Next page <ArrowRight size={15} /></a>{/if}
            </nav>
          {/if}
        </section>
        {#if location.view === 'category'}
          <div id="category-fees"><FeeEvidence summary={data.feeSummary} {chains} {location} /></div>
          <Adoption {totals} {discoveryComplete} {activityComplete} concentration={data.concentration} repeat={data.repeat} {location} />
          <Trend series={data.series} range={data.range} onDate={filterDate} scoped />
        {/if}
      {:else if location.view === 'hook'}
        {#if data.hook}
          {#if data.series?.length}<Trend series={data.series} range={data.range} scoped />{/if}
          <HookDetail hook={data.hook} pools={data.pools || []} facts={data.facts || data.hook.facts || []} events={data.recent || []} {chains} {location} {discoveryComplete} nextCursor={data.nextCursor} factTotal={data.factTotal} factNextCursor={data.factNextCursor} />
          {#if data.comparison || data.hook.sourceStatus !== 'Reported by UniHooks'}{#key endpoint}<SwapComparison initial={data.comparison} {location} />{/key}{/if}
        {:else}
          <div class="dash-state"><Compass size={30} aria-hidden="true" /><div><h2>Hook record unavailable</h2><p>Choose a contract from the directory to open its records.</p><a href={section('directory')} class="dash-small-button">Open directory <ArrowDownRight size={15} /></a></div></div>
        {/if}
      {:else if location.view === 'evidence'}
        {#if data.evidence}<Evidence evidence={data.evidence} id={location.params.id} snapshot={location.params.snapshot} />
        {:else}<div class="dash-state"><CircleAlert size={26} aria-hidden="true" /><div><h2>Receipt unavailable</h2><p>No indexed record was returned for this receipt.</p></div></div>{/if}
      {/if}
    {/if}
  </main>
  <footer class="dash-wrap dash-footer"><span>Daiboon · Hook Observatory</span><nav aria-label="Daiboon workspaces"><a href={deskLink}>Desk</a><a href="/demo" data-sveltekit-reload>Demo</a><a href={section('coverage')}>Index coverage <ArrowUpRight size={13} aria-hidden="true" /></a></nav></footer>
</div>
