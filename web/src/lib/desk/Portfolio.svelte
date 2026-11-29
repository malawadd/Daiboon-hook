<script>
  import { onMount } from 'svelte';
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

<header class="d-head">
  <div>

    <h1>Market portfolio</h1>
    <p>
      Commission liquidity, follow provider coverage, and reconcile the capital and service payments in each
      market.
    </p>
  </div>
  <a class="d-btn" href={url('commission')}>Commission a market <span aria-hidden="true">↗</span></a>
</header>

{#if error}<p class="d-notice" data-error="true" role="alert">{error}</p>{/if}
<div class="d-row d-between">
  <span class="d-pill" data-tone={runtime?.connected ? 'active' : ''}>
    {runtime
      ? runtime.connected
        ? `Private chain ${runtime.chain_id}`
        : 'Saved records'
      : 'Connecting to workspace'}
  </span>
  <button class="d-secondary" onclick={load} disabled={busy}>Refresh</button>
</div>
<div class="d-metrics" aria-label="Portfolio totals">
  <div class="d-metric"><strong>{portfolio ? markets.length : '—'}</strong><span>Issuer markets</span></div>
  <div class="d-metric">
    <strong>{portfolio ? markets.filter((m) => m.status === 'active').length : '—'}</strong><span>
      In service
    </span>
  </div>
  <div class="d-metric">
    <strong>{portfolio ? markets.filter((m) => commissioning.has(m.status)).length : '—'}</strong><span>
      In commissioning
    </span>
  </div>
  <div class="d-metric">
    <strong>{operations ? new Set(tasks.map((task) => task.id)).size : '—'}</strong><span>
      Markets needing attention
    </span>
  </div>
</div>

<div class="d-split">
  <div class="d-stack">
    <section class="d-panel">
      <div class="d-row d-between">
        <h2>Markets</h2>
        <small>{filtered.length} {filtered.length === 1 ? 'record' : 'records'}</small>
      </div>
      <div class="d-fields">
        <label>
          Search markets<input type="search" bind:value={query} placeholder="Market or capital owner" />
        </label>
        <label>
          Market status<select bind:value={filter}>
            <option value="all">All markets</option><option value="active">In service</option><option
              value="commissioning"
            >
              In commissioning
            </option><option value="closed">Ended or closed</option>
          </select>
        </label>
      </div>
      {#if filtered.length}
        <div class="d-stack d-list">
          {#each filtered as market (market.id)}
            <article class="d-stack">
              <div class="d-row d-between">
                <h3><a href={url('commission', { id: market.id })}>{market.title}</a></h3>
                <span class="d-pill" data-tone={market.status}>{stage(market.status)}</span>
              </div>
              <small>
                {market.capital_owner_name} · Revision {market.revision}{market.block == null
                  ? ''
                  : ` · Block ${market.block}`}
              </small>
              <div class="d-row">
                <a href={url('operations', { id: market.id })}>Operations</a>
                <a href={url('activity', { id: market.id })}>Activity</a>
                {#if market.pool_id}<a href={url('finance', { id: market.id })}>Finance</a>{/if}
                {#if market.status === 'active'}<a
                    href={url('trade', { id: market.id })}
                    data-sveltekit-reload
                  >
                    Trade
                  </a><a href={url('evaluation', { id: market.id })}>Evaluate</a>{/if}
              </div>
            </article>
          {/each}
        </div>
      {:else}<p class="d-empty">
          {!portfolio
            ? 'Loading saved markets…'
            : markets.length
              ? 'No markets match these filters.'
              : 'Your first commissioned market will appear here.'}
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
  </div>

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
