<script>
  import { onMount } from 'svelte';
  import Plus from '@lucide/svelte/icons/plus';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import MarketRegister from './MarketRegister.svelte';
  import ContinuityPreview from './ContinuityPreview.svelte';
  import { api, amount, short, stage, textDate, url } from './client.js';

  let portfolio = $state(null);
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
  const markets = $derived(portfolio?.commissions || []);
  const handoverMarket = $derived(markets.find((market) => market.investigation?.handover));
  const tasks = $derived.by(() => {
    if (!operations) return [];
    const work = [];
    for (const market of operations.markets) {
      for (const signal of market.signals) {
        work.push({
          id: market.id,
          title: market.title,
          label: signal.label,
          detail: signal.detail,
          link: issuerActions.has(signal.kind)
            ? url('commission', { id: market.id, op: signal.action })
            : url('operations', { id: market.id }),
          priority: priority[signal.kind] ?? 3,
        });
      }
    }
    for (const item of operations.cases.filter((item) => item.status !== 'resolved')) {
      work.push({
        id: item.commission_id,
        title: item.title,
        label: 'Open incident',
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
    <p>{portfolio ? markets.length : '…'} markets <span>·</span>
      {markets.filter(m => m.status === 'active').length} in service <span>·</span>
      {markets.filter(m => commissioning.has(m.status)).length} in commissioning
    </p>
  </div>
  <a class="d-btn commission-button" href={url('commission')}><Plus size={16}/> Commission a market</a>
</header>
{#if error}<p class="d-notice" data-error="true" role="alert">{error}</p>{/if}
{#if handoverMarket}<ContinuityPreview market={handoverMarket}/>{/if}

<section class="register-section" aria-labelledby="register-title">
  <div class="register-toolbar">
    <div><h2 id="register-title">Market coverage</h2>
      <small>{runtime?.connected ? 'Private chain ' + runtime.chain_id : runtime ? 'Saved records' : 'Connecting to workspace'}</small>
    </div>
    <div class="filter-tools">
      <input aria-label="Search markets" type="search" bind:value={query} placeholder="Find a market or owner"/>
      <select aria-label="Market status" bind:value={filter}>
        <option value="all">All statuses</option><option value="active">In service</option>
        <option value="commissioning">In commissioning</option><option value="closed">Ended or closed</option>
      </select>
      <button class="d-secondary refresh" onclick={load} disabled={busy} aria-label="Refresh portfolio" title="Refresh portfolio"><RefreshCw size={15}/></button>
    </div>
  </div>
  {#if filtered.length}
    <MarketRegister {markets} {filtered}/>
  {:else}<p class="d-empty">
    {!portfolio ? 'Loading saved markets…' : markets.length ? 'No markets match these filters.' : 'Your first commissioned market will appear here.'}
  </p>{/if}
      {#if examples && ['available', 'error', 'running'].includes(examples.state)}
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
    <section class="d-panel">
      <div class="d-row d-between">
        <h2>Needs attention</h2>
        <a href={url('operations')}>Operations</a>
      </div>
      {#if tasks.length}
        <div class="d-stack d-list">
          {#each tasks.slice(0, 7) as task}
            <article class="d-stack">
              <div>
                <small>{task.title}</small>
                <h3><a href={task.link}>{task.label}</a></h3>
              </div>
              <p class="d-muted">{task.detail}</p>
            </article>
          {/each}
        </div>
      {:else}<p class="d-empty">
          {operations
            ? 'No pending decisions in the saved market records.'
            : 'Loading coverage and incidents…'}
        </p>{/if}
    </section>
    {#if portfolio?.provider_balances.length}
      <section class="d-panel">
        <h2>Provider balances</h2>
        <div class="d-stack d-list">
          {#each portfolio.provider_balances as provider}
            <details>
              <summary>{amount(provider.claimable_raw)} dUSD claimable · {short(provider.provider)}</summary>
              <p>{amount(provider.paid_raw)} dUSD paid · {amount(provider.earned_raw)} dUSD earned</p>
              <code>{provider.provider}</code>
            </details>
          {/each}
        </div>
      </section>
    {/if}
  </aside>
</div>

<style>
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
