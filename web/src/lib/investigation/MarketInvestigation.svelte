<script>
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { onMount, tick, untrack } from 'svelte';
  import ArrowDownRight from '@lucide/svelte/icons/arrow-down-right';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import Banknote from '@lucide/svelte/icons/banknote';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import CircleDot from '@lucide/svelte/icons/circle-dot';
  import GitCompareArrows from '@lucide/svelte/icons/git-compare-arrows';
  import Layers from '@lucide/svelte/icons/layers';
  import Link2 from '@lucide/svelte/icons/link-2';
  import List from '@lucide/svelte/icons/list';
  import Network from '@lucide/svelte/icons/network';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import { apiUrl, stage, url } from '#lib/desk/client.js';
  import MarketActions from '#lib/desk/MarketActions.svelte';
  import { actionLabel, displayAmount, edgeTone, handoverOverview, isHandover, lenses, nodeType, relationshipEvent, shortAddress } from './graph.js';
  import GraphMap from './GraphMap.svelte';
  import MarketInspector from './MarketInspector.svelte';
  import RevisionTimeline from './RevisionTimeline.svelte';
  import './investigation.css';

  let graph = $state.raw(null);
  let activeQuery = $state('');
  let projection = $state.raw(null);
  let loading = $state(false);
  let error = $state('');
  let copied = $state('');
  let refresh = $state(0);
  let loadingMore = $state(false);
  let relationshipListHeading = $state();
  let liveTimer;
  let lastSignal;
  let moreRequest;
  const openedAt = new Map();

  const investigationUrl = $derived(page.shallow?.url || page.url);
  const parameters = $derived(investigationUrl.searchParams);
  const marketId = $derived(parameters.get('id') || '');
  const requestedRevision = $derived(parameters.get('revision') || '');
  const requestedCompare = $derived(parameters.get('compare') || '');
  const requestedFocus = $derived(parameters.get('focus') || '');
  const lens = $derived(lenses.find(({ id }) => id === parameters.get('lens'))?.id || 'authority');
  const listView = $derived(parameters.get('view') === 'list');
  const fullScope = $derived(parameters.get('scope') === 'full');
  const group = $derived(['payments', 'swaps'].includes(requestedFocus) ? requestedFocus : '');
  const settlementPayments = $derived(lens === 'settlement' && /^(?:payments$|payment:|claimable:|provider:)/.test(requestedFocus));
  const query = $derived(JSON.stringify({ id: marketId, revision: requestedRevision, compare: requestedCompare, lens,
    focus: settlementPayments ? 'payments' : '' }));
  const current = $derived(graph?.marketId === marketId ? graph : null);
  const activeProjection = $derived(projection?.query === query && projection?.focus === requestedFocus ? projection : null);
  const inspectionGraph = $derived(group && activeProjection ? { ...current, nextCursor: activeProjection.nextCursor } : current);
  const summary = $derived(current?.summary || {});
  const steps = $derived(current?.timeline || []);
  const step = $derived(steps.find(({ revision }) => revision === current?.revision));
  const handover = $derived(isHandover(step));
  const outgoing = $derived(current?.nodes.find(({ id }) => id === current?.edges.find(({ id }) => id === 'authority:former-claim')?.target));
  const incoming = $derived(current?.nodes.find(({ id }) => id === 'operator'));
  const transition = $derived(step?.handover);
  const nextPayout = $derived(handover && step.payout);
  const newer = $derived(current?.latestRevision > current?.revision ? current.latestRevision : null);
  const selected = $derived.by(() => {
    if (requestedFocus === 'none') return '';
    if (!requestedFocus) return handover && current?.lens === 'authority' ? 'authority:operator' : '';
    if (!current) return requestedFocus;
    return current.nodes.find(({ id }) => id === requestedFocus)?.id || current.edges.find(({ id }) => id === requestedFocus)?.id
      || current.nodes.find(({ address }) => typeof address === 'string' && address.toLowerCase() === requestedFocus.toLowerCase())?.id
      || current.nodes.find(({ anchor }) => anchor === requestedFocus)?.id
      || activeProjection?.resolved
      || requestedFocus;
  });
  const focusedGraph = $derived(current && handover && current.lens === 'authority' ? handoverOverview(current, outgoing?.id) : null);
  const shownGraph = $derived(focusedGraph && !fullScope &&
    (!selected || focusedGraph.nodes.some(({ id }) => id === selected) || focusedGraph.edges.some(({ id }) => id === selected))
    ? focusedGraph : current);
  const edgeNames = $derived(new Map(current?.nodes.map(({ id, label }) => [id, label]) || []));
  const verification = $derived(current?.coverage?.verification?.state);
  const comparedVerification = $derived(current?.comparison?.verification?.state);
  const indexRevision = $derived(current?.coverage?.indexedRevision);
  const comparisonRows = $derived(current?.comparison
    ? [...(current.comparison.changes || []), ...(current.comparison.unchanged || [])]
    : []);
  const providerEscrow = $derived(summary.escrow
    ? displayAmount(summary.escrow.balance, summary.escrow.decimals, summary.escrow.symbol || summary.escrow.unit)
    : 'Unfunded');

  $effect(() => {
    const key = query;
    const request = JSON.parse(key);
    refresh;
    moreRequest?.abort();
    const controller = new AbortController();
    if (request.id) untrack(() => load(request, key, controller.signal));
    return () => controller.abort();
  });

  $effect(() => {
    const key = query;
    const focus = requestedFocus;
    const revision = current?.revision;
    if (!focus || focus === 'none' || activeQuery !== key || !revision || activeProjection) return;
    if (!group && (current.nodes.some(({ id }) => id === selected) || current.edges.some(({ id }) => id === selected))) return;
    const controller = new AbortController();
    void untrack(() => loadProjection(key, revision, focus, controller.signal));
    return () => controller.abort();
  });

  onMount(() => {
    function update(event) {
      const record = event.detail?.markets?.find(({ id }) => id === marketId);
      if (!record) return;
      const signal = [record.id, record.revision, record.indexedRevision].join(':');
      if (lastSignal === signal) return;
      lastSignal = signal;
      clearTimeout(liveTimer);
      liveTimer = setTimeout(() => refresh += 1, 300);
    }
    window.addEventListener('daiboon:workspace', update);
    return () => {
      clearTimeout(liveTimer);
      moreRequest?.abort();
      window.removeEventListener('daiboon:workspace', update);
    };
  });

  async function fetchGraph(request, signal) {
    const response = await fetch(apiUrl('market-graph', request), { cache: 'no-store', signal });
    const value = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(value.error || value.message || `Market records are unavailable (HTTP ${response.status}).`);
    return value;
  }

  async function load(request, key, signal) {
    loading = true;
    error = '';
    try {
      const value = await fetchGraph({
        ...request,
        revision: request.revision || openedAt.get(request.id),
      }, signal);
      if (!signal.aborted) {
        if (!request.revision) openedAt.set(request.id, value.revision);
        projection = null;
        activeQuery = key;
        graph = value;
      }
    } catch (problem) {
      if (!signal.aborted) error = problem.message;
    } finally {
      if (!signal.aborted) loading = false;
    }
  }

  function mergeRecords(base, other) {
    const nodes = new Map([...base.nodes, ...other.nodes].map((node) => [node.id, node]));
    const edges = new Map([...base.edges, ...other.edges].map((edge) => [edge.id, edge]));
    return { ...base, nodes: [...nodes.values()], edges: [...edges.values()] };
  }

  async function loadProjection(key, revision, focus, signal) {
    try {
      const value = await fetchGraph({ ...JSON.parse(key), revision, focus }, signal);
      if (!signal.aborted && activeQuery === key && current?.revision === revision) {
        graph = mergeRecords(graph, value);
        projection = { query: key, focus, resolved: value.focus, nextCursor: value.nextCursor };
      }
    } catch (problem) {
      if (!signal.aborted) error = problem.message;
    }
  }

  async function more() {
    const scoped = group && activeProjection;
    const cursor = scoped ? scoped.nextCursor : current?.nextCursor;
    if (!cursor || loadingMore || activeQuery !== query) return;
    const key = query;
    const request = JSON.parse(key);
    const controller = new AbortController();
    moreRequest = controller;
    loadingMore = true;
    try {
      const next = await fetchGraph({ ...request, revision: current.revision, cursor,
        focus: scoped ? scoped.focus : request.focus }, controller.signal);
      if (controller.signal.aborted || activeQuery !== key || next.revision !== current?.revision) return;
      graph = mergeRecords(scoped ? graph : { ...graph, nextCursor: next.nextCursor }, next);
      if (scoped && activeProjection?.focus === scoped.focus) projection = { ...scoped, nextCursor: next.nextCursor };
    } catch (problem) {
      if (!controller.signal.aborted) error = problem.message;
    } finally {
      loadingMore = false;
    }
  }

  function navigate(changes) {
    const destination = new URL(investigationUrl);
    for (const [name, value] of Object.entries(changes)) {
      if (value == null || value === '') destination.searchParams.delete(name);
      else destination.searchParams.set(name, String(value));
    }
    if (destination.href !== investigationUrl.href) {
      copied = '';
      return goto(destination, { shallow: true, reset: false });
    }
  }

  async function openRelationshipList() {
    await navigate({ view: 'list' });
    await tick();
    relationshipListHeading?.focus();
  }

  function onRevision(revision) {
    if (revision === undefined) return;
    const person = current?.nodes.find(({ id, kind }) => id === selected && kind === 'provider');
    const provider = person?.address;
    if (revision === null) {
      if (current?.latestRevision != null) openedAt.set(marketId, current.latestRevision);
      if (!requestedRevision) refresh += 1;
      navigate({ revision: null, focus: provider || requestedFocus, compare: Number(requestedCompare) === current?.latestRevision ? null : requestedCompare });
      return;
    }
    const target = steps.find((item) => item.revision === revision);
    const targetLens = target?.focus === 'swaps' ? 'settlement' :
      target?.focus === 'payments' || target?.focus === 'vault' ? 'capital' :
        isHandover(target) ? 'authority' : null;
    navigate({
      revision,
      compare: Number(requestedCompare) === (revision ?? current?.latestRevision) ? null : requestedCompare,
      lens: targetLens || lens,
      focus: provider || (isHandover(target) ? 'authority:operator' : target?.focus || requestedFocus),
      scope: null,
    });
  }

  function tracePayments() {
    navigate({ lens: 'capital', focus: 'payments' });
  }

  function jumpToPayout() {
    navigate({
      revision: nextPayout.revision,
      lens: 'capital',
      focus: nextPayout.focus || 'payments',
      compare: Number(requestedCompare) === nextPayout.revision ? null : requestedCompare,
    });
  }

  function receiptLink(item, edge) {
    return url('activity', {
      id: marketId,
      tx: item.tx,
      log: item.logIndex,
      fromRevision: current?.revision,
      fromCompare: requestedCompare,
      fromLens: lens,
      fromFocus: selected,
      fromEdge: edge?.id,
      fromScope: fullScope ? 'full' : null,
      fromView: listView ? 'list' : null,
    });
  }

  async function copyLink() {
    try {
      const destination = new URL(investigationUrl);
      if (current?.revision != null) destination.searchParams.set('revision', current.revision);
      await navigator.clipboard.writeText(destination.href);
      copied = 'Link copied';
    } catch {
      copied = 'Copy the address from your browser';
    }
  }
</script>

<div class="market-investigation">
  <div class="mi-topline">
    <nav aria-label="Breadcrumb">
      <a href="/desk/portfolio">Portfolio</a>
      <ChevronRight size={13} aria-hidden="true" />
      <span aria-current="page">Market investigation</span>
    </nav>
    {#if marketId}
      <button type="button" class="mi-share" onclick={copyLink}><Link2 size={15} /> {copied || 'Copy view link'}</button>
    {/if}
  </div>

  {#if current}
    <header class="mi-hero">
      <div>
        <h1>{current.title}</h1>
        <div class="mi-market-meta">
          <span class="mi-status" data-status={summary.status}><CircleDot size={12} /> {stage(summary.status)}</span>
          <span>Uniswap v4</span>
          {#if current.coverage?.chainId}<span>Private chain {current.coverage.chainId}</span>{/if}
        </div>
      </div>
      <div class="mi-revision" class:pinned={requestedRevision || newer}>
        <span>{requestedRevision || newer ? 'Viewing revision' : 'Latest revision'}</span>
        <strong>r{current.revision}</strong>
        {#if newer}
          <button type="button" onclick={() => onRevision(null)}>{requestedRevision ? 'View latest' : 'View new'} r{newer} <ArrowDownRight size={13} /></button>
        {/if}
      </div>
    </header>

    <dl class="mi-metrics" aria-label="Market state at selected revision">
      <div>
        <dt><ShieldCheck size={14} /> Operator</dt>
        <dd>{summary.operator?.label || 'Unassigned'}</dd>
        {#if summary.operator?.epoch != null}<small>Epoch {summary.operator.epoch}{summary.operator.role ? ` · ${actionLabel(summary.operator.role)}` : ''}</small>{/if}
      </div>
      <div>
        <dt><Layers size={14} /> Pool identity</dt>
        <dd class:mi-code={summary.pool?.id || summary.pool?.address} title={summary.pool?.id || summary.pool?.address}>
          {shortAddress(summary.pool?.id || summary.pool?.address) || 'Uninitialized'}
        </dd>
        {#if summary.pool}<small>Uniswap v4 PoolManager</small>{/if}
      </div>
      <div>
        <dt><Banknote size={14} /> Service escrow</dt>
        <dd>{providerEscrow}</dd>
        {#if summary.escrow?.claimable != null}<small>{displayAmount(summary.escrow.claimable, summary.escrow.decimals, summary.escrow.symbol || summary.escrow.unit)} claimable</small>{/if}
      </div>
    </dl>

    {#if error}<div class="mi-alert" role="alert">{error} <button type="button" onclick={() => refresh += 1}>Retry</button></div>{/if}
    {#if verification === 'mismatch' || comparedVerification === 'mismatch'}
      <p class="mi-alert mi-verification" role="alert">Receipt verification mismatch at r{verification === 'mismatch' ? current.revision : current.comparison.revision}. The retained observation differs from the current private chain.</p>
    {:else if verification === 'unavailable' || comparedVerification === 'unavailable'}
      <p class="mi-alert mi-verification" role="status">Chain verification is unavailable at r{verification === 'unavailable' ? current.revision : current.comparison.revision}. Evidence comes from the saved journal.</p>
    {/if}
    {#if current.comparison}
      <div class="mi-compare-preview">
        <span><GitCompareArrows size={16} /> <strong>r{current.comparison.revision} → r{current.revision}</strong></span>
        {#each ['operator', 'pool', 'claimable'] as key}
          {@const row = comparisonRows.find((item) => item.key === key)}
          {#if row}
            {@const changed = row.before !== row.after}
            <span class="mi-compare-preview-item" class:changed title={changed ? `${row.before} → ${row.after}` : String(row.after)}>
              {key === 'operator' ? 'Operator' : key === 'pool' ? 'Pool' : 'Vested unpaid'} {changed ? 'changed' : 'unchanged'}
            </span>
          {/if}
        {/each}
        <a href="#mi-comparison-title">Compare details <ArrowDownRight size={14} /></a>
      </div>
    {/if}
    {#if handover}
      <div class="mi-handover">
        <div class="mi-handover-transition">
          <span><GitCompareArrows size={16} /> <strong>Standby handover</strong></span>
          {#if transition?.previousOperator || outgoing?.address}
            <span class="mi-handover-address" title={transition?.previousOperator || outgoing.address}>{shortAddress(transition?.previousOperator || outgoing.address)}</span>
            <ArrowRight size={13} />
            <span class="mi-handover-address" title={transition?.currentOperator || incoming?.address}>{shortAddress(transition?.currentOperator || incoming?.address)}</span>
          {/if}
          {#if transition?.escrowBalanceBefore != null && transition.escrowBalanceBefore === transition.escrowBalanceAfter}
            <span class="mi-handover-escrow">{providerEscrow} escrow unchanged</span>
          {/if}
        </div>
        <div class="mi-handover-actions">
          {#if nextPayout}
            <button type="button" onclick={jumpToPayout}>Trace former operator payout · r{nextPayout.revision} <ArrowDownRight size={15} /></button>
          {:else}
            <button type="button" onclick={tracePayments}>Inspect vested payments <ArrowDownRight size={15} /></button>
          {/if}
        </div>
      </div>
    {/if}

    <section class="mi-graph-frame" data-overview={shownGraph.overview} aria-label="Market relationships" aria-busy={loading}>
      <div class="mi-toolbar">
        <div class="mi-lenses" aria-label="Graph lens" role="group">
          {#each lenses as item (item.id)}
            <button type="button" aria-pressed={lens === item.id} aria-label={item.question} title={item.label}
              onclick={() => navigate({ lens: item.id, focus: null, scope: null })}>
              <item.icon size={15} strokeWidth={1.75} />
              <span class="mi-lens-question">{item.question}</span><span class="mi-lens-short">{item.label}</span>
            </button>
          {/each}
        </div>
        <div class="mi-view-tools">
          {#if focusedGraph}
            <button type="button" class="mi-scope" onclick={() => navigate({
              scope: shownGraph.overview ? 'full' : null, focus: shownGraph.overview ? requestedFocus : 'authority:operator',
            })}>{shownGraph.overview ? 'Show full market' : 'Show handover'}</button>
          {/if}
          <div class="mi-mode" aria-label="Relationship display" role="group">
            <button type="button" aria-pressed={!listView} title="Graph view" onclick={() => navigate({ view: null })}><Network size={14} /> Graph</button>
            <button type="button" aria-pressed={listView} title="List view" onclick={() => navigate({ view: 'list' })}><List size={14} /> List</button>
          </div>
        </div>
      </div>
      <div class="mi-graph-body">
        <div class="mi-graph-stage">
          {#if shownGraph.nodes.length}
            {#key JSON.stringify([current.marketId, current.lens, shownGraph.overview])}
              <GraphMap graph={shownGraph} focus={selected} onSelect={(focus) => navigate({ focus })}
                onList={openRelationshipList} hidden={listView} />
            {/key}
            {#if listView}
              <div class="mi-list">
                <h3>Entities</h3>
                <ul>
                  {#each shownGraph.nodes as record (record.id)}
                    {@const type = nodeType(record)}
                    <li><button type="button" aria-pressed={selected === record.id} onclick={() => navigate({ focus: record.id })}>
                      <span class="mi-list-glyph" data-tone={type.tone}><type.icon size={15} /></span>
                      <span><strong>{record.label}</strong><small>{type.label}</small></span>
                      <ChevronRight size={14} />
                    </button></li>
                  {/each}
                </ul>
                {#if shownGraph.edges.length}
                  <h3 bind:this={relationshipListHeading} tabindex="-1">Relationships</h3>
                  <ul>
                    {#each shownGraph.edges as edge (edge.id)}
                      <li><button type="button" aria-pressed={selected === edge.id} onclick={() => navigate({ focus: edge.id })}>
                        <span class="mi-list-glyph" data-tone={edgeTone(edge)}><ArrowRight size={15} /></span>
                        <span><strong>{edge.verb}</strong><small>{edgeNames.get(edge.source)} → {edgeNames.get(edge.target)}</small>
                          {#if edge.amount || relationshipEvent(edge)}
                            <small>{[edge.amount && displayAmount(edge.amount.raw, edge.amount.decimals, edge.amount.symbol || edge.amount.unit),
                              relationshipEvent(edge)].filter(Boolean).join(' · ')}</small>
                          {/if}
                        </span>
                        <ChevronRight size={14} />
                      </button></li>
                    {/each}
                  </ul>
                {/if}
                {#if inspectionGraph.nextCursor}
                  <button type="button" class="mi-list-more" onclick={more} disabled={loadingMore}>{loadingMore ? 'Loading evidence…' : 'Load older relationships'}</button>
                {/if}
              </div>
            {:else}
              <div class="mi-graph-count" aria-hidden="true">{shownGraph.overview ? 'Handover relationships' : `${shownGraph.nodes.length} entities · ${shownGraph.edges.length} relationships`}</div>
            {/if}
          {:else}
            <div class="mi-map-empty"><Network size={25} /> No relationships at this revision.</div>
          {/if}
        </div>
        <MarketInspector graph={inspectionGraph} focus={selected} onSelect={(focus) => navigate({ focus })}
          onClear={() => navigate({ focus: 'none' })} onPayments={tracePayments} onMore={more} {loadingMore} {receiptLink} />
      </div>
      <footer class="mi-graph-footer">
        <div class="mi-legend" aria-label="Relationship legend">
          <span data-tone="authority">Authority</span><span data-tone="capital">Capital</span>
          <span data-tone="settlement">Settlement</span><span data-tone="policy">Policy</span>
          {#if shownGraph.edges.some((edge) => edgeTone(edge) === 'historical')}<span data-tone="historical">Former authority</span>{/if}
        </div>
        <span class="mi-coverage" title="Saved market journal and private chain receipt coverage">
          {#if indexRevision == null}<span>Receipt index unavailable · </span>
          {:else if indexRevision < current.latestRevision}<span>Index r{indexRevision} / journal r{current.latestRevision} · </span>{/if}
          {verification === 'canonical' ? 'Canonical receipts' : verification === 'mismatch' ? 'Receipt mismatch' : verification === 'stored' ? 'Saved receipts' : 'Saved journal'}
        </span>
      </footer>
    </section>

    <RevisionTimeline {steps} revision={current.revision} latest={current.latestRevision}
      compare={current.comparison?.revision ?? (requestedCompare ? Number(requestedCompare) : null)} pinned={Boolean(requestedRevision || newer)}
      {onRevision} onCompare={(compare) => navigate({ compare })} />

    <MarketActions {marketId} revision={current.revision} pinned={current.revision !== current.latestRevision}
      status={summary.status} focus={selected} {lens} />

    {#if current.comparison}
      <section class="mi-compare" aria-labelledby="mi-comparison-title">
        <div class="mi-compare-heading">
          <div><GitCompareArrows size={17} /><h2 id="mi-comparison-title">Compare r{current.comparison.revision} with r{current.revision}</h2></div>
          <button type="button" onclick={() => navigate({ compare: null })}>Clear comparison</button>
        </div>
        {#if comparisonRows.length}
          <dl>
            {#each comparisonRows as row (row.key)}
              <div>
                <dt>{row.label}</dt>
                <dd><span>{row.before ?? 'Unavailable'}</span>
                  {#if row.before !== row.after}<ArrowRight size={14} aria-hidden="true" /><strong>{row.after ?? 'Unavailable'}</strong>{:else}<small>Unchanged</small>{/if}
                </dd>
              </div>
            {/each}
          </dl>
        {:else}<p>No changes recorded between these revisions.</p>{/if}
      </section>
    {/if}
  {:else}
    <header class="mi-hero">
      <h1>Market investigation</h1>
    </header>
    {#if error}
      <p class="mi-alert" role="alert">{error} <button type="button" onclick={() => refresh += 1}>Retry</button></p>
    {:else if marketId}
      <p class="mi-empty" role="status">Loading market records…</p>
    {:else}
      <p class="mi-empty">Open a market from the portfolio to explore its relationships and revision history.</p>
      <a class="mi-portfolio-link" href="/desk/portfolio">Go to portfolio <ArrowRight size={15} /></a>
    {/if}
  {/if}
</div>
