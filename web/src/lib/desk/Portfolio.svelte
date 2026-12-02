<script>
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import Plus from '@lucide/svelte/icons/plus';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import MarketRegister from './MarketRegister.svelte';
  import RecordedMarketRegister from './RecordedMarketRegister.svelte';
  import RecordedMarketFeature from './RecordedMarketFeature.svelte';
  import ContinuityPreview from './ContinuityPreview.svelte';
  import { api, amount, short, stage, textDate, url } from './client.js';

  let portfolio = $state(null);
  let recorded = $state(null);
  let historyRequest = 0;
  let historyError = $state('');
  let operations = $state(null);
  let runtime = $state(null);
  let drafts = $state([]);
  let examples = $state(null);
  let filter = $state('all');
  let query = $state('');
  let error = $state('');
  let busy = $state(false);
  let timer;
  let liveTimer;
  let revisionKey = '';
  const commissioning = new Set(['requested', 'selected', 'awaiting_acceptance', 'ready']);
  const closed = new Set(['ended', 'closed', 'self_managed', 'recovered']);
  const issuerActions = new Set(['selection', 'fund', 'accept', 'launch', 'claim', 'close', 'pending']);
  const priority = {
    pending: 0,
    outage: 1,
    handover: 1,
    coverage: 1,
    renewal: 2,
    close: 2,
    claim: 2,
    refresh: 4,
  };
  const workView = $derived(page.url.searchParams.get('view') === 'work');
  const markets = $derived(portfolio?.commissions || []);
  const historyMarkets = $derived(recorded?.markets || []);
  const archivedMarkets = $derived(historyMarkets.filter(item=>!markets.some(m=>m.id===item.id)));
  const historyOnly = $derived(!!portfolio && !markets.length && archivedMarkets.length > 0);
  const recordedSources = $derived([...new Set(archivedMarkets.map(m => m.coverage?.source).filter(Boolean))]);
  const filteredArchivedMarkets = $derived(archivedMarkets.filter(m =>
    (filter === 'all' || filter === 'recorded') && m.label.toLowerCase().includes(query.trim().toLowerCase())));
  const visibleMarketCount = $derived(new Set([...markets,...historyMarkets].map(m=>m.id)).size);
  const historyReceipts = $derived(historyMarkets.reduce((n,m)=>n+m.receipts,0));
  const volume = $derived((recorded?.bins || []).map((_,i)=>historyMarkets.reduce((n,m)=>n+(m.series[i]?.receipts || 0),0)));
  let selectedHandover = $state('');
  const handovers = $derived(markets.filter(market => market.investigation?.handover));
  const handoverMarket = $derived(handovers.find(market => market.id === selectedHandover) || handovers[0]);
  const tasks = $derived.by(() => {
    if (!operations) return [];
    const work = [];
    for (const market of operations.markets) {
      for (const signal of market.signals) {
        work.push({
          id: market.id,
          title: market.title,
          label: signal.label,
          owner: signal.owner,
          detail: signal.detail,
          link: issuerActions.has(signal.kind)
            ? url('commission', { id: market.id, op: signal.action || ({fund:"provision",selection:"select"}[signal.kind] || signal.kind) })
            : url('operations', { id: market.id }),
          priority: priority[signal.kind] ?? 3,
        });
      }
    }
    for (const item of operations.cases.filter((item) => item.status !== 'resolved')) {
      work.push({
        id: item.commission_id,
        title: operations.markets.find(m => m.id === item.commission_id)?.title || item.title,
        label: item.title,
        owner: item.assignee || 'Operations',
        detail: `${stage(item.severity)} · ${stage(item.status)}`,
        link: url('operations', { id: item.commission_id, view: 'cases', case: item.id }),
        priority: item.severity === 'critical' ? 0 : 2,
      });
    }
    const reviews = new Map();
    for (const offer of operations.offers.filter((offer) => !offer.review))
      reviews.set(offer.commission_id, offer.market_title);
    for (const [id, title] of reviews)
      work.push({
        id,
        title,
        label: 'Review provider offers',
        owner: 'Curator',
        detail: 'Current offers are awaiting a curator decision.',
        link: url('operations', { id, view: 'offers' }),
        priority: 3,
      });
    return work.sort((a, b) => a.priority - b.priority);
  });
  const filtered = $derived(
    markets.filter((market) => {
      const status =
        filter === 'all' ||
        (filter === 'active' && market.status === 'active') ||
        (filter === 'commissioning' && commissioning.has(market.status)) ||
        (filter === 'closed' && closed.has(market.status));
      return (
        status &&
        `${market.title} ${market.capital_owner_name}`.toLowerCase().includes(query.trim().toLowerCase())
      );
    }),
  );

  function watchExamples() {
    clearTimeout(timer);
    if (examples?.state === 'running')
      timer = setTimeout(async () => {
        try {
          examples = await api('platform-examples');
          if (examples.state === 'completed') await load();
          else watchExamples();
        } catch (err) {
          error = err.message;
        }
      }, 1800);
  }

  async function load() {
    busy = true;
    error = '';
    const request = ++historyRequest;
    void api('market-history').then(data => {
      if (request === historyRequest) { recorded = data; historyError = ''; }
    }).catch(() => {
      if (request === historyRequest) historyError = 'The history index is unavailable.';
    });
    try {
      [portfolio, operations, runtime] = await Promise.all([
        api('commission-portfolio'),
        api('operations'),
        api('commission-runtime'),
      ]);
      [drafts, examples] = await Promise.all([
        api('workspace/drafts')
          .then((data) => data.drafts)
          .catch(() => drafts),
        api('platform-examples').catch(() => null),
      ]);
      watchExamples();
    } catch (err) {
      error = err.message;
    } finally {
      busy = false;
    }
  }

  async function buildExamples() {
    busy = true;
    error = '';
    try {
      examples = await api('platform-examples', { body: {} });
      watchExamples();
    } catch (err) {
      error = err.message;
    } finally {
      busy = false;
    }
  }

  function updatePortfolio(event) {
    const { markets = [], drafts = [] } = event.detail || {};
    const snapshot = JSON.stringify([
      markets.map(({ id, revision }) => [id, revision]),
      drafts.map(({ id, revision }) => [id, revision]),
    ]);
    if (snapshot === revisionKey) return;
    const first = !revisionKey;
    revisionKey = snapshot;
    if (first && !portfolio) return;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => {
      if (!busy) load();
    }, 450);
  }

  onMount(() => {
    load();
    window.addEventListener('daiboon:workspace', updatePortfolio);
    return () => {
      clearTimeout(timer);
      clearTimeout(liveTimer);
      window.removeEventListener('daiboon:workspace', updatePortfolio);
    };
  });
</script>

<header class="portfolio-head">
  <div><h1>Market portfolio</h1>
    <p>{recorded || markets.length ? visibleMarketCount : '…'} markets
      {#if markets.length}<span>·</span> {markets.filter(m => m.status === 'active').length} in service <span>·</span>
      {markets.filter(m => commissioning.has(m.status)).length} in commissioning{/if}
      {#if historyOnly}<span>·</span> {recordedSources.length === 1 ? recordedSources[0] : 'Recorded histories'}
      {:else if archivedMarkets.length}<span>·</span> {archivedMarkets.length} in recorded history{/if}
    </p>
  </div>
  <a class="d-btn commission-button" href={url('commission')}><Plus size={16}/> Commission a market</a>
</header>
{#if error}<p class="d-notice" data-error="true" role="alert">{error}</p>{/if}
<nav class="view-switch" aria-label="Portfolio views">
  <a href={url('portfolio')} aria-current={!workView ? 'page' : undefined}>By market</a>
  <a href={url('portfolio',{view:'work'})} aria-current={workView ? 'page' : undefined}>By decision {#if tasks.length}<span>{tasks.length}</span>{/if}</a>
</nav>
<a class={historyMarkets.length ? 'history-overview' : 'history-link'} href="/desk/history" aria-label="Explore market history">
  {#if historyMarkets.length}
    <div><strong>Explore market history <ArrowRight size={16}/></strong>
      <small>{historyReceipts.toLocaleString()} indexed receipts across {historyMarkets.length} market histories</small>
    </div>
    <svg viewBox="0 0 212 32" aria-hidden="true" preserveAspectRatio="none">
      {#each volume as n,i}
        {@const height = n ? 2 + 27*Math.sqrt(n / Math.max(1,...volume)) : 1}
        <rect x={i*212/volume.length} y={31-height} width={Math.max(1,212/volume.length-2)} height={height} rx="1"/>
      {/each}
    </svg>
  {:else}Explore market history <ArrowRight size={15}/>{/if}
</a>
{#if historyError}<small role="status">{historyError}</small>{/if}
{#if !workView}
{#if markets.length && (tasks.length || handoverMarket)}
<div class="decision-overview" class:paired={!!handoverMarket && !!tasks.length}>
{#if tasks.length}
<section class="decision-strip" aria-label="Needs attention">
  <div class="decision-label"><i></i> Needs attention</div>
    <div><strong>{tasks[0].label}</strong><small>{tasks[0].title} · {stage(tasks[0].owner)}</small></div>
    <a href={tasks[0].link} aria-label={'Open decision: '+tasks[0].label}>Review decision <ArrowRight size={15}/></a>
</section>
{/if}
{#if handoverMarket}<ContinuityPreview market={handoverMarket} {handovers} onMarket={(id) => selectedHandover = id} compact/>{/if}
</div>
{:else if portfolio && archivedMarkets.length}
  <RecordedMarketFeature markets={archivedMarkets} bins={recorded.bins}/>
{:else if markets.length && operations}
  <small>No pending commissioning decisions.</small>
{/if}
{:else}
<section class="worklist" aria-label="Decisions by owner">
  <h2>Needs attention</h2>
  {#each [...new Set(tasks.map(t => t.owner))] as owner}
    <div class="workgroup"><h3>{stage(owner)}</h3><div>
      {#each tasks.filter(t => t.owner === owner) as task}
        {@const change = markets.find(market => market.id === task.id)?.investigation?.handover}
        <article><div><a href={task.link}><strong>{task.label}</strong></a><p>{task.detail}</p></div>
          <div class="work-context"><a class="origin-market" href={url('market',{id:task.id})}>{task.title} ↗</a>
            {#if change}<a href={url('market',{id:task.id,revision:change.revision,compare:change.revision-1,lens:'authority'})}>Inspect handover · r{change.revision}</a>{/if}
          </div></article>
      {/each}
    </div></div>
  {:else}<p class="d-empty">{historyOnly ? 'This workspace contains recorded market histories. Current commissioning decisions appear here when a market is commissioned.' : operations ? 'No pending decisions.' : 'Loading decisions…'}</p>{/each}
</section>
{/if}

<section class="register-section" aria-labelledby="register-title">
  <div class="register-toolbar">
    <div><h2 id="register-title" data-tour="desk-market-register">{historyOnly ? 'Compare recorded markets' : 'Market coverage'}</h2>
      {#if !historyOnly}<small>{runtime?.connected ? 'Private chain ' + runtime.chain_id : runtime ? 'Saved records' : 'Connecting to workspace'}</small>{/if}
    </div>
    <div class="filter-tools">
      <input aria-label="Search markets" type="search" bind:value={query} placeholder={historyOnly ? 'Find a market' : 'Find a market or owner'}/>
      {#if !historyOnly}<select aria-label="Market status" bind:value={filter}>
        <option value="all">All statuses</option><option value="active">In service</option>
        <option value="commissioning">In commissioning</option><option value="closed">Ended or closed</option>
        {#if archivedMarkets.length}<option value="recorded">Recorded history</option>{/if}
      </select>{/if}
      <button class="d-secondary refresh" onclick={load} disabled={busy} aria-label="Refresh portfolio" title="Refresh portfolio"><RefreshCw size={15}/></button>
    </div>
  </div>
  {#if filtered.length}
    <MarketRegister {markets} {filtered} {tasks}/>
  {:else if !filteredArchivedMarkets.length}<p class="d-empty" role="status">
    {!portfolio || (!recorded && !historyError) ? 'Loading saved markets…' : visibleMarketCount ? 'No markets match these filters.' : historyError ? 'Commission register empty. Indexed history is unavailable.' : 'Your first commissioned market will appear here.'}
  </p>{/if}
  {#if filteredArchivedMarkets.length}
    <RecordedMarketRegister markets={filteredArchivedMarkets} bins={recorded.bins} standalone={historyOnly}/>
  {/if}
      {#if recorded && !archivedMarkets.length && examples && ['available', 'error', 'running'].includes(examples.state)}
        <div class="d-stack">
          <button class="d-secondary" onclick={buildExamples} disabled={busy || examples.state === 'running'}>
            {examples.state === 'running'
              ? `Creating examples · ${examples.commands} commands complete`
              : examples.state === 'error'
                ? 'Retry example markets'
                : 'Create two example markets'}
          </button>
          {#if examples.detail}<small>{examples.detail}</small>{/if}
        </div>
      {/if}
    </section>
{#if workView && handoverMarket}<ContinuityPreview market={handoverMarket} {handovers} onMarket={(id) => selectedHandover = id}/>{/if}
<div class="follow-up">
    {#if drafts.length}
      <section class="d-panel">
        <h2>Commissioning drafts</h2>
        <div class="d-stack d-list">
          {#each drafts as draft (draft.id)}
            <div class="d-row d-between">
              <div>
                <h3>{draft.values?.title || 'Untitled market'}</h3>
                <small>
                  {draft.mode === 'guided' ? 'Guided' : 'Self-serve'} · {textDate(
                    draft.updatedAt ?? draft.updated_at,
                  )}
                </small>
              </div>
              {#if draft.marketId}<a
                  class="d-btn d-secondary"
                  href={url('commission', { id: draft.marketId })}
                >
                  Open commission
                </a>
              {:else}<a class="d-btn d-secondary" href={url('commission', { draft: draft.id })}>
                  {draft.status === 'submitted' ? 'Check submission' : 'Resume'}
                </a>{/if}
            </div>
          {/each}
        </div>
      </section>
    {/if}
  <aside class="d-stack">
    {#if portfolio?.provider_balances.length}
      <section class="d-panel">
        <h2>Provider balances</h2>
        <div class="d-stack d-list">
          {#each portfolio.provider_balances as provider}
            <details>
              <summary>{amount(provider.claimable_raw)} dUSD claimable · {short(provider.provider)}</summary>
              <p>{amount(provider.paid_raw)} dUSD paid · {amount(provider.earned_raw)} dUSD earned</p>
              <a href={url('providers',{wallet:provider.provider})}>View provider agreements ↗</a>
            </details>
          {/each}
        </div>
      </section>
    {/if}
  </aside>
</div>

<style>
  .history-overview {display:flex;align-items:center;justify-content:space-between;gap:22px;padding:13px 20px;color:var(--ink);background:#f4e9dc;text-decoration:none;border-left:3px solid #ad5325;border-radius:0 8px 8px 0}
  .history-overview strong,.history-link {display:inline-flex;align-items:center;gap:8px}
  .history-overview small {display:block;color:var(--muted);margin-top:2px}
  .history-overview svg[viewBox="0 0 212 32"] {width:clamp(125px,28%,300px);height:32px;fill:#9c502a}
  .history-overview:hover {background:#eee0ce}
  .view-switch {display:flex;gap:18px;border-bottom:1px solid var(--line);font-size:.92rem}
  .view-switch a {text-decoration:none;color:var(--muted);padding:8px 2px}
  .view-switch a[aria-current] {border-bottom:2px solid #a3421b;font-weight:700;color:var(--ink)}
  .view-switch span {margin-left:3px;font-size:.77rem;background:#ebdfd1;border-radius:5px;padding:1px 5px}
  .decision-overview {display:grid;gap:clamp(14px,1.6vw,24px)}
  .decision-overview.paired {grid-template-columns:minmax(0,1fr) minmax(0,1.13fr)}
  .decision-strip {display:flex;flex-direction:column;align-items:flex-start;justify-content:space-between;gap:12px;padding:clamp(16px,2vw,28px);border-radius:10px;background:#2b2822;color:#fff7e9}
  .decision-strip strong {display:block;font:clamp(1.5rem,2.25vw,2.25rem)/1.04 var(--serif);max-width:34ch;margin-bottom:7px}
  .decision-strip .decision-label {color:#ffbc88}
  .decision-strip .decision-label i {background:#ffae70}
  .decision-strip small {color:#e4d5c4}
  .decision-strip a {color:#ffc19b}
  @media(max-width:1050px){.decision-overview.paired{grid-template-columns:1fr}}
  .decision-label {display:flex;align-items:center;gap:8px;font-weight:650;color:#7d3c21;white-space:nowrap}
  .decision-label i {background:#b14f25;border-radius:100%;width:8px;height:8px}
  .decision-strip small {display:block}
  .decision-strip a {display:inline-flex;align-items:center;gap:6px;font-weight:650}
  .workgroup {display:grid;grid-template-columns:minmax(100px,1fr) 4fr;border-top:1px solid var(--line);padding:12px 0;gap:16px}
  .worklist h2 {margin-bottom:10px}
  .workgroup article {display:flex;align-items:center;justify-content:space-between;gap:14px;padding:8px 0}
  .workgroup p,.origin-market {font-size:.86rem}
  .work-context {display:grid;gap:4px;text-align:right}
  @media(max-width:780px){.decision-strip,.workgroup article {align-items:flex-start;flex-wrap:wrap}.decision-strip a{margin-left:0}}

  .portfolio-head,
  .register-toolbar,
  .filter-tools {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
  }
  .portfolio-head {
    align-items: flex-end;
    padding-bottom: 5px;
    flex-wrap: wrap;
  }
  .portfolio-head p {
    margin-top: 8px;
    color: #6d6255;
    font-size: 0.9rem;
  }
  .portfolio-head p span {
    padding-inline: 5px;
    color: #a39685;
  }
  .portfolio-head a.commission-button {
    background: #302a24;
    border-color: #302a24;
    border-radius: 30px;
    padding-inline: 15px;
  }
  .register-section {
    padding: 8px 0 15px;
    min-width: 0;
  }
  .register-toolbar {
    margin-bottom: 13px;
    flex-wrap: wrap;
  }
  .register-toolbar h2 {
    font-family: var(--serif);
    font-size: 2.4rem;
    font-weight: 400;
  }
  .filter-tools {
    gap: 7px;
  }
  .filter-tools input {
    width: 170px;
  }
  .filter-tools select {
    width: 135px;
  }
  .filter-tools .refresh {
    padding: 8px;
  }
  .follow-up {
    border-top: 1px solid var(--line);
    padding-top: 12px;
    display: grid;
    gap: 1.25rem;
    align-items: start;
  }
  .follow-up aside {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr));
    align-items: start;
  }
  .follow-up .d-panel {
    background: transparent;
    border: 0;
    border-radius: 0;
    padding: 0.6rem 0;
  }
</style>
