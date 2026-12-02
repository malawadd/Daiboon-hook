<script>
  import { onMount } from 'svelte';
  import Pairs from './Pairs.svelte';
  import Workflow from './Workflow.svelte';
  import ServiceCheck from './ServiceCheck.svelte';
  import { amount, api, command, fields, pretty, short, stage, textDate, url } from './client.js';
  import { roleLabel } from './commission.js';

  let { params } = $props();
  let data = $state(null);
  let view = $state('coverage');
  let marketId = $state('');
  let selectedOffer = $state('');
  let offerFilter = $state('pending');
  let caseDoc = $state(null);
  let caseHistory = $state([]);
  let caseFilter = $state('open');
  let creating = $state(false);
  let caseAction = $state('note');
  let timeline = $state([]);
  let before = $state(null);
  let busy = $state(false);
  let notice = $state('');
  let error = $state(false);
  const tabs = [
    ['coverage', 'Coverage'],
    ['execution', 'Holder execution'],
    ['offers', 'Offer reviews'],
    ['cases', 'Incidents'],
    ['history', 'Timeline'],
  ];
  const markets = $derived((data?.markets || []).filter((entry) => !marketId || entry.id === marketId));
  const offers = $derived(
    (data?.offers || []).filter(
      (entry) => (!marketId || entry.commission_id === marketId) && (offerFilter === 'all' || !entry.review),
    ),
  );
  const offerKey = (entry) => `${entry.commission_id}/${entry.id}`;
  const offer = $derived(offers.find((entry) => offerKey(entry) === selectedOffer) || offers[0]);
  const cases = $derived(
    (data?.cases || []).filter(
      (entry) =>
        (!marketId || entry.commission_id === marketId) &&
        (caseFilter === 'all' || (caseFilter === 'resolved') === (entry.status === 'resolved')),
    ),
  );
  const pendingReviews = $derived(
    (data?.offers || []).filter((entry) => !entry.review && (!marketId || entry.commission_id === marketId))
      .length,
  );
  const openIncidents = $derived(
    (data?.cases || []).filter(
      (entry) => entry.status !== 'resolved' && (!marketId || entry.commission_id === marketId),
    ).length,
  );
  const caseMarket = $derived(data?.markets.find((entry) => entry.id === caseDoc?.commission_id));
  const canActivateStandby = $derived(caseMarket?.signals.some((signal) => signal.kind === 'handover'));
  const timelineMarket = $derived(markets[0]);
  const interruption = $derived(caseHistory.find((entry) =>
    entry.action === 'outage' && entry.rationale?.startsWith('Case ' + caseDoc?.id + ' ·')));
  const successor = $derived.by(() => {
    if (!interruption) return null;
    const responses = caseHistory.filter((entry) => entry.revision > interruption.revision).reverse();
    for (const entry of responses) {
      if (entry.action === 'outage' || entry.action === 'end') break;
      if (entry.action === 'replace') return entry;
    }
    return null;
  });
  const caseProgress = $derived.by(() => {
    if (!caseDoc) return null;
    const assigned = Boolean(caseDoc.assignee);
    const resolved = caseDoc.status === 'resolved';
    const acknowledged = caseDoc.status === 'acknowledged' ||
      (resolved && caseDoc.events.some((entry) => entry.action === 'acknowledge'));
    const stages = [
      { label: 'Recorded', done: true },
      { label: 'Assigned', done: assigned },
      { label: 'Acknowledged', done: acknowledged },
      { label: 'Remedy', done: Boolean(successor) || resolved },
      { label: 'Resolved', done: resolved },
    ];
    if (resolved) return { stages, current: 4, owner: caseDoc.assignee, next: 'Review the recorded remedy and retained evidence.' };
    if (!assigned) return { stages, current: 1, owner: 'Desk operator', next: 'Assign the incident to an accountable operator.' };
    if (!acknowledged) return { stages, current: 2, owner: caseDoc.assignee, next: 'Acknowledge the issue and record the first observation.' };
    if (successor) return { stages, current: 4, owner: caseDoc.assignee, next: 'Inspect the standby activation receipt and record the remedy before resolving.' };
    return {
      stages, current: 3, owner: caseDoc.assignee,
      next: interruption ? canActivateStandby ? 'The issuer can inspect the active operator and activate an accepted standby.' :
        'The issuer reviews service coverage and available recovery controls.' :
        'Record the remedy or request an issuer outage decision if the operator cannot continue.',
    };
  });
  const caseActions = $derived(
    caseDoc?.status === 'resolved'
      ? ['reopen']
      : ['note', 'assign', ...(caseDoc?.status === 'open' ? ['acknowledge'] : []), 'resolve'],
  );

  async function run(task, result = '') {
    if (busy) return;
    busy = true;
    notice = '';
    error = false;
    try {
      await task();
      notice = result;
    } catch (err) {
      notice = err.message;
      error = true;
    } finally {
      busy = false;
    }
  }
  async function openCase(id) {
    caseDoc = await api('operations-case', { params: { id } });
    caseFilter = caseDoc.status === 'resolved' ? 'resolved' : 'open';
    caseAction = caseDoc.status === 'resolved' ? 'reopen' :
      !caseDoc.assignee ? 'assign' : caseDoc.status === 'open' ? 'acknowledge' : 'note';
    creating = false;
    await readCaseHistory();
  }
  async function readCaseHistory() {
    caseHistory = [];
    if (!caseDoc) return;
    let cursor;
    const entries = [];
    do {
      const result = await api('operations-history', { params: { id: caseDoc.commission_id, before: cursor } });
      entries.push(...result.history);
      cursor = result.next_before;
    } while (cursor && cursor > caseDoc.opened_at_revision);
    caseHistory = entries.filter((entry) => entry.revision >= caseDoc.opened_at_revision);
  }
  async function history(append = false) {
    if (!timelineMarket) {
      timeline = [];
      before = null;
      return;
    }
    const page = await api('operations-history', {
      params: { id: timelineMarket.id, before: append ? before : null },
    });
    timeline = append ? [...timeline, ...page.history] : page.history;
    before = page.next_before;
  }
  async function load() {
    data = await api('operations');
    if (view === 'history') await history();
    if (view === 'cases' && caseDoc) await readCaseHistory();
  }
  async function reload() {
    await load();
    if (caseDoc) await openCase(caseDoc.id);
  }
  onMount(() =>
    run(async () => {
      marketId = params.get('id') || '';
      view = tabs.some(([key]) => key === params.get('view')) ? params.get('view') : 'coverage';
      if (params.has('offer') && marketId) {
        selectedOffer = marketId + '/' + params.get('offer');
        offerFilter = 'all';
      }
      await load();
      if (params.has('case')) {
        view = 'cases';
        await openCase(params.get('case'));
      }
    }),
  );
  function changeView(next) {
    view = next;
    if (next === 'history') run(() => history());
  }
  function review(event) {
    const { rationale } = fields(event);
    const { value: decision } = event.submitter;
    return run(async () => {
      const selectedKey = offerKey(offer);
      await command('operations-review', {
        id: offer.commission_id,
        revision: offer.revision,
        offer_sha256: offer.sha256,
        offer_id: offer.id,
        decision,
        rationale,
      });
      selectedOffer = selectedKey;
      offerFilter = 'all';
      await load();
    }, 'Curator decision recorded.');
  }
  function updateCase(event) {
    const work = fields(event);
    return run(
      async () => {
        const terms = creating
          ? { action: 'create', ...work }
          : { ...work, case_id: caseDoc.id, revision: caseDoc.revision };
        const saved = await command('operations-case', terms);
        await load();
        await openCase(saved.id);
      },
      creating ? 'Incident opened.' : 'Case update saved.',
    );
  }
  function outage(event) {
    const { rationale } = fields(event);
    return run(async () => {
      await command('operations-outage', {
        case_id: caseDoc.id,
        id: caseMarket.id,
        revision: caseMarket.revision,
        rationale,
      });
      await load();
    }, 'Issuer outage recorded.');
  }
</script>

<header class="d-head">
  <div>

    <h1>Market operations</h1>
    <p>Review offers, watch for coverage gaps, and record incidents and remedies.</p>
  </div>
  <button class="d-secondary" onclick={() => run(reload, 'Operations refreshed.')} disabled={busy}>
    Refresh records
  </button>
</header>
{#if notice}<p class="d-notice" data-error={error} role={error ? 'alert' : 'status'}>{notice}</p>{/if}
<div class="d-panel d-controls">
  <div class="d-row">
    {#each tabs as [key, label]}<button
        class="d-secondary"
        data-tour={'desk-operations-' + key}
        aria-pressed={view === key}
        onclick={() => changeView(key)}
        disabled={busy}
      >
        {label}
      </button>{/each}
  </div>
  <label>
    Market scope<select
      data-tour="desk-operations-scope"
      bind:value={marketId}
      onchange={() => {
        caseDoc = null;
        caseHistory = [];
        creating = false;
        if (view === 'history') run(() => history());
      }}
    >
      <option value="">All markets</option>{#each data?.markets || [] as market}<option value={market.id}>
          {market.title}
        </option>{/each}
    </select>
  </label>
</div>

{#if view === 'coverage'}
  <Workflow title="Coverage review" owner={openIncidents ? 'Incident assignees' : pendingReviews ? 'Curator' : 'Market operators'}
    stages={[{ label: 'Observe coverage' }, { label: 'Review offers', detail: pendingReviews ? String(pendingReviews) : '' },
      { label: 'Remedy incidents', detail: openIncidents ? String(openIncidents) : '' }]}
    current={openIncidents ? 2 : pendingReviews ? 1 : 0} next={openIncidents
      ? 'Review open incidents and verify any change of operator.' : pendingReviews
        ? 'Review pending offer revisions against the issuer’s terms.' : 'Inspect the latest observations for each market.'} />
  <div class="d-split">
    <section class="d-panel">
      <h2>Needs attention</h2>
      <div class="d-stack d-list">
        {#each markets.flatMap( (market) => market.signals.map( (signal) => ({ market, signal }) ) ) as { market, signal }}
          <article class="d-stack">
            <div>
              <small>{market.title} · {roleLabel(signal.owner)}</small>
              <h3>{signal.label}</h3>
            </div>
            <p>{signal.detail}</p>
            {#if signal.claimable != null}<p>Agreement {signal.agreement_id} · {amount(signal.claimable)} dUSD claimable</p>{/if}
            {#if signal.kind === 'refresh'}<button
                class="d-secondary"
                disabled={busy}
                onclick={() =>
                  run(async () => {
                    await command('operations-refresh', { id: market.id, revision: market.revision });
                    await load();
                  }, 'Contract observation refreshed.')}
              >
                Read current contract state
              </button>
            {:else}<a
                href={url('commission', {
                  id: market.id,
                  op:
                    {
                      coverage: 'refresh',
                      handover: 'replace',
                      renewal: 'renew',
                      selection: 'select',
                      fund: 'provision',
                    }[signal.kind] || signal.kind,
                }) + (signal.section === 'recoveryPanel' || signal.section === 'offersPanel' ? '#' + signal.section : '')}
              >
                Open commission
              </a>{/if}
          </article>
        {:else}<p class="d-empty">
            {data ? 'No outstanding coverage actions for this selection.' : 'Loading operations…'}
          </p>{/each}
      </div>
      {#if pendingReviews || openIncidents}
        <div class="d-row">
          {#if pendingReviews}<button
              class="d-secondary"
              onclick={() => {
                offerFilter = 'pending';
                changeView('offers');
              }}
            >
              Review {pendingReviews} pending {pendingReviews === 1 ? 'offer' : 'offers'}
            </button>{/if}
          {#if openIncidents}<button
              class="d-secondary"
              onclick={() => {
                caseFilter = 'open';
                changeView('cases');
              }}
            >
              View {openIncidents} open {openIncidents === 1 ? 'incident' : 'incidents'}
            </button>{/if}
        </div>
      {/if}
    </section>
    <section class="d-panel d-compact">
      <h2>Market observations</h2>
      <div class="d-stack d-list">
        {#each markets as market (market.id)}<article class="d-stack">
            <div class="d-row d-between">
              <h3>{market.title}</h3>
              <span class="d-pill" data-tone={market.status}>{stage(market.status)}</span>
            </div>
            <Pairs
              rows={market.block == null
                ? [
                    ['Revision', market.revision],
                    ['Chain observation', 'Awaiting funding'],
                  ]
                : [
                    ['Revision', market.revision],
                    ['Observed block', market.block],
                    ['Next agreement ends', textDate(market.coverage_end)],
                    ['Vault operator', short(market.operator)],
                    ['Standby operator', short(market.standby)],
                  ]}
            />
            <div class="d-row">
              <button
                class="d-secondary"
                onclick={() => {
                  marketId = market.id;
                  creating = true;
                  view = 'cases';
                }}
              >
                Open incident
              </button><a href={url('commission', { id: market.id })}>Commission</a>
            </div>
          </article>{:else}<p class="d-empty">Create a commission to monitor service coverage.</p>{/each}
      </div>
    </section>
  </div>
{:else if view === 'execution'}
  {#if marketId && markets[0]?.block != null}
    {#key marketId}<ServiceCheck {marketId} assetSymbol={markets[0].asset_symbol || 'asset'} />{/key}
  {:else}<p class="d-panel">Select a funded market above to check the holder’s order.</p>{/if}
{:else if view === 'offers'}
  <div class="d-split">
    <section class="d-panel">
      <h2>Current offers</h2>
      <label>
        Offer review filter<select bind:value={offerFilter}>
          <option value="pending">Awaiting review</option><option value="all">All current offers</option>
        </select>
      </label>
      <div class="d-stack d-list">
        {#each offers as entry (offerKey(entry))}<div>
            <button
              class="d-secondary"
              aria-current={offer && offerKey(offer) === offerKey(entry) ? 'true' : undefined}
              onclick={() => {
                selectedOffer = offerKey(entry);
              }}
            >
              {entry.name}
            </button>
            <div>
              <small>
                {entry.market_title} · {entry.review
                  ? pretty(entry.review.decision)
                  : entry.eligible
                    ? 'Eligible'
                    : 'Rights or price mismatch'}
              </small>
            </div>
          </div>{:else}<p class="d-empty">No offers match this review filter.</p>{/each}
      </div>
    </section>
    {#if offer}<section class="d-panel">
        <small>{offer.market_title} · request revision {offer.revision}</small>
        <h2>{offer.name}</h2>
        <p>{offer.objective}</p>
        <p>{typeof offer.policy === 'string' ? offer.policy : ''}</p>
        <Pairs
          rows={[
            ['Quoted term', `${amount(offer.total_price)} dUSD`],
            ['Issuer budget', `${amount(offer.budget)} dUSD`],
            ['Primary retainer', `${amount(offer.primary_price)} dUSD`],
            ['Standby retainer', `${amount(offer.standby_price)} dUSD`],
            ['Deployment ceiling', offer.max_deploy_bps == null ? null : `${offer.max_deploy_bps / 100}%`],
            ['Service duration', `${offer.term_seconds} seconds`],
            ['Fee rights', pretty(offer.fee_rights)],
            ['Exit rights', pretty(offer.exit_right)],
            ['Authority', offer.authority],
            ['Commercial signer', offer.provider_wallet],
          ]}
        />
        {#each offer.reasons as reason}<p class="d-muted">{reason}</p>{/each}
        {#if offer.review}<p>
            Last decision · {pretty(offer.review.decision)} · {offer.review.rationale}
          </p>{/if}
        {#if offer.review?.decision === 'approve'}<a href={url('commission', {
          id: offer.commission_id, op: 'select', offer: offer.id,
        }) + '#offer-' + offer.id}>Issuer selection for this offer</a>{/if}
        <form onsubmit={review}>
          <label>
            Curator rationale<textarea name="rationale" rows="2" maxlength="600" required></textarea>
          </label>
          <div class="d-row">
            <button value="approve" disabled={busy || !offer.eligible || offer.pending}>
              Approve this offer revision
            </button><button class="d-secondary" value="reject" disabled={busy || offer.pending}>
              Reject
            </button>
          </div>
        </form>
        <details><summary>Offer digest</summary><code>{offer.sha256}</code></details>
      </section>{/if}
  </div>
{:else if view === 'cases'}
  <div class="d-split">
    <section class="d-panel">
      <div class="d-row d-between">
        <h2>Incident cases</h2>
        <button
          class="d-secondary"
          disabled={!data?.markets.length}
          onclick={() => {
            creating = true;
            caseDoc = null;
          }}
        >
          Open a case
        </button>
      </div>
      <label>
        Case status<select bind:value={caseFilter}>
          <option value="open">Open</option><option value="resolved">Resolved</option><option value="all">
            All cases
          </option>
        </select>
      </label>
      <div class="d-stack d-list">
        {#each cases as entry (entry.id)}<article>
            <button
              class="d-secondary"
              aria-current={caseDoc?.id === entry.id ? 'true' : undefined}
              onclick={() => run(() => openCase(entry.id))}
            >
              {entry.title}
            </button>
            <p>
              <small>
                {pretty(entry.severity)} · {pretty(entry.status)}{entry.assignee
                  ? ` · ${entry.assignee}`
                  : ''}
              </small>
            </p>
          </article>{:else}<p class="d-empty">No matching incidents.</p>{/each}
      </div>
    </section>
    {#if creating || caseDoc}<section class="d-panel">
        <h2>{creating ? 'Open incident case' : caseDoc.title}</h2>
        {#if !creating}<Pairs
            rows={[
              ['Status', pretty(caseDoc.status)],
              ['Priority', pretty(caseDoc.severity)],
              ['Assignee', caseDoc.assignee || 'Unassigned'],
              ['Revision', caseDoc.revision],
              ['Opened at commission revision', caseDoc.opened_at_revision],
              ['Opened at block', caseDoc.opened_at_block],
            ]}
          />
          <Workflow title="Incident progression" {...caseProgress} />
          <a href={url('operations', { id: caseDoc.commission_id, view: 'cases', case: caseDoc.id })}>Open this incident directly</a>
        {/if}
        <form onsubmit={updateCase}>
          {#if creating}<label>
              Commission<select name="commission_id" value={marketId} required>
                <option value="" disabled>Choose a commission</option>{#each data.markets as market}<option
                    value={market.id}
                  >
                    {market.title}
                  </option>{/each}
              </select>
            </label><label>Case title<input name="title" maxlength="140" required /></label><label>
              Priority<select name="severity">
                <option value="routine">Routine</option><option value="urgent">Urgent</option><option
                  value="critical"
                >
                  Critical
                </option>
              </select>
            </label>
          {:else}<label>
              Case action<select name="action" bind:value={caseAction}>
                {#each caseActions as option}<option value={option}>{pretty(option)}</option>{/each}
              </select>
            </label>{#if caseAction === 'assign'}<label>
                Assign to<input name="assignee" maxlength="80" required />
              </label>{/if}{/if}
          <label>Recorded by<input name="actor" maxlength="80" required /></label><label>
            Note or remedy<textarea name="note" maxlength="1600" rows="3" required></textarea>
          </label><button disabled={busy}>{creating ? 'Create case' : 'Save case update'}</button>
        </form>
        {#if caseDoc && caseMarket?.status === 'active' && !caseMarket.outage && !caseMarket.pending && caseDoc.status !== 'resolved'}<details>
            <summary>Report an operator outage</summary>
            <form onsubmit={outage}>
              <label>
                Issuer outage reason<textarea name="rationale" maxlength="480" required></textarea>
              </label><button disabled={busy}>Record issuer outage</button>
            </form>
          </details>{/if}
        {#if caseMarket?.outage}<a href={url('commission', { id: caseMarket.id, op: canActivateStandby ? 'replace' : 'end', case: caseDoc?.id })}>
            {canActivateStandby ? 'Review issuer handover' : 'Review issuer recovery controls'}
          </a>{/if}
        {#if successor}
          <div class="d-note">
            <h3>Standby activation recorded</h3>
            <Pairs rows={[
              ['Commission revision', successor.revision], ['Block', successor.block],
              ['Outgoing operator', successor.previous_operator], ['Activated operator', successor.current_operator],
            ]} />
            {#each successor.receipts as hash}<a href={url('activity', { id: caseDoc.commission_id, tx: hash })}>
              Inspect activation receipt {short(hash)}
            </a>{/each}
          </div>
        {/if}
        {#if caseDoc}<div class="d-stack d-list">
            {#each [...caseDoc.events].reverse() as entry}<article>
                <h3>{pretty(entry.action)} · {entry.actor}</h3>
                <p>{entry.note}</p>
                <small>{textDate(entry.at)}</small>
              </article>{/each}
          </div>{/if}
      </section>{/if}
  </div>
{:else}
  <section class="d-panel">
    <h2>{timelineMarket?.title || 'Commission timeline'}</h2>
    {#if timelineMarket}<a href={url('activity', { id: timelineMarket.id })}>
        Open full activity and receipts
      </a>{/if}
    <div class="d-stack d-list">
      {#each timeline as item}<article>
          <h3>{pretty(item.action)} · {roleLabel(item.role)}</h3>
          <small>{textDate(item.at)} · revision {item.revision}</small>{#if item.rationale}<p>
              {item.rationale}
            </p>{/if}{#each item.receipts as hash}<div>
              <a href={url('activity', { id: timelineMarket.id, tx: hash })}>Inspect receipt {short(hash)}</a>
            </div>{/each}
        </article>{:else}<p class="d-empty">Select a market with recorded activity.</p>{/each}
    </div>
    {#if before}<button class="d-secondary" disabled={busy} onclick={() => run(() => history(true))}>
        Load earlier actions
      </button>{/if}
  </section>
{/if}
