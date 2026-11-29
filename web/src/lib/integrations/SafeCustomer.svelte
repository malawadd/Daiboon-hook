<script>
  import { onMount } from 'svelte';
  import { amount, download, fields, pretty, raw, textDate } from '#lib/desk/client.js';
  import Pairs from '#lib/desk/Pairs.svelte';
  import EvidencePath from './EvidencePath.svelte';
  import SafePayload from './SafePayload.svelte';
  import { safeExecutionPath } from './integration-evidence.mjs';
  import { conversionUrl, directions, runState, safePost, safeRead, venues } from './safe.mjs';

  let { status, params } = $props();
  let state = $state({ busy: false, error: '' });
  let mandates = $state([]);
  let history = $state(null);
  let selected = $state('');
  let card = $state(null);
  let order = $state(null);
  let plan = $state(null);
  let execution = $state(null);
  let outcome = $state(null);
  let arc = $state(null);
  let sender = $state('');
  let floor = $state('');
  let validity = $state(1200);
  let cutoff = $state(true);
  let first = $state(null);
  let last = $state(null);
  let settling = $state(false);
  let termsVersion = 0;

  const execute = (operation) => runState(state, operation);
  const link = (id, extra = {}) => conversionUrl('customer', { offer: id, ...extra });

  async function loadHistory() {
    history = selected ? await safeRead('journey-records', { mandate_id: selected }) : null;
  }

  function showCard(record) {
    termsVersion += 1;
    card = record;
    floor =
      record.payload.service.minimum_out == null ? '' : amount(record.payload.service.minimum_out, false);
    sender = status.roles.customer;
    selected = record.payload.mandate.id;
    order = plan = execution = outcome = arc = null;
  }

  function showMined(record) {
    execution = record;
    const blocks = record.payload.receipts.map(({ receipt }) => Number(receipt.blockNumber));
    first = Math.min(...blocks);
    last = Math.max(...blocks);
    if (plan.payload.customer_order.venue === 'hook' && status.journey_demo?.mandate_id === selected) {
      first = Math.min(first, status.journey_demo.start_block);
    }
  }

  onMount(
    () =>
      void execute(async () => {
        mandates = (await safeRead('mandates')).filter(({ draft }) => draft.profile === 'A');
        selected = params.get('mandate') || mandates[0]?.id || '';
        const offer = params.get('offer') || (!params.get('mandate') && status.journey_demo?.offer_id);
        if (offer) showCard(await safeRead('market-card', { id: offer }));
        const saved = params.get('execution') || params.get('exec');
        if (offer && saved) {
          const mined = await safeRead('observation', { id: saved });
          const prepared = await safeRead('observation', { id: mined.payload.plan_id });
          if (mined.kind !== 'local_execution' || prepared.payload.customer_order?.offer.id !== offer)
            throw new Error('The execution belongs to a different market card.');
          plan = prepared;
          order = await safeRead('observation', { id: prepared.payload.customer_order.order_id });
          sender = order.payload.intent.sender;
          floor = amount(order.payload.intent.minimum_out, false);
          validity = order.payload.intent.valid_for_seconds;
          cutoff = order.payload.intent.require_onchain_expiry;
          showMined(mined);
        }
        await loadHistory();
      }),
  );

  function makeCard(event) {
    const input = fields(event);
    return execute(async () => {
      const mandate = mandates.find((entry) => entry.id === selected);
      showCard(
        await safePost('market-card', {
          mandate_id: mandate.id,
          revision: mandate.revision,
          direction: input.direction,
          amount_in: raw(input.amount, true),
          ...(input.shortfall ? { shortfall_bps: Number(input.shortfall) } : {}),
        }),
      );
      await loadHistory();
    });
  }

  function compare(event) {
    event.preventDefault();
    return execute(async () => {
      const { direction, amount_in } = card.payload.service;
      order = plan = execution = outcome = null;
      const result = await forCurrentTerms(() => safePost('customer-order', {
        offer_id: card.id,
        sender,
        direction,
        amount_in,
        minimum_out: raw(floor),
        valid_for_seconds: validity,
        require_onchain_expiry: cutoff,
      }));
      if (result) order = result;
    });
  }

  function invalidateTerms() {
    termsVersion += 1;
    if (!execution) order = plan = null;
  }

  async function forCurrentTerms(operation) {
    const version = termsVersion;
    try {
      const result = await operation();
      return version === termsVersion ? result : null;
    } catch (error) {
      if (version === termsVersion) throw error;
      return null;
    }
  }

  function prepare(venue) {
    return execute(async () => {
      plan = null;
      const result = await forCurrentTerms(() => safePost('customer-plan', { order_id: order.id, venue }));
      if (result) plan = result;
    });
  }

  function settle() {
    return execute(async () => {
      settling = true;
      try {
        showMined(await safePost('execute-local', { plan_id: plan.id }));
      } finally {
        settling = false;
      }
    });
  }

  function reconcile(event) {
    event.preventDefault();
    return execute(async () => {
      const { mandate } = card.payload;
      const wallets = [order.payload.intent.sender];
      const cursor = await safeRead('ledger/status', [['wallet', wallets[0]]]);
      if (cursor.start_block != null && cursor.start_block > first)
        throw new Error('The saved wallet ledger begins after the selected first block.');
      const receiptBlocks = execution.payload.receipts.map(({ receipt }) => Number(receipt.blockNumber));
      if (first > Math.min(...receiptBlocks) || last < Math.max(...receiptBlocks))
        throw new Error('Choose an interval containing every transaction in the order.');
      await safePost('ledger/sync', { start_block: cursor.start_block ?? first, end_block: last, wallets });
      const statement = await safePost('statement', {
        mandate_id: mandate.id,
        revision: mandate.revision,
        start_block: first,
        end_block: last,
        venue: plan.payload.customer_order.venue,
        wallets,
      });
      outcome = await safePost('journey-outcome', {
        order_id: order.id,
        plan_id: plan.id,
        execution_id: execution.id,
        statement_sha256: statement.sha256,
      });
      await loadHistory();
    });
  }
</script>

<div class="d-stack">
  <h2>Customer orders</h2>
  {#if state.error}<p class="d-notice" data-error="true" role="alert">{state.error}</p>{/if}
  {#if state.busy}<p class="d-muted" role="status">Working with the private chain…</p>{/if}
  <details class="d-panel" open={!card}>
    <summary>Prepare a market card</summary>
    {#if mandates.length}
      <form onsubmit={makeCard}>
        <div class="d-fields">
          <label>
            Saved mandate<select
              value={selected}
              disabled={state.busy}
              onchange={(event) => {
                selected = event.currentTarget.value;
                void execute(loadHistory);
              }}
            >
              {#each mandates as mandate}<option value={mandate.id}>
                  {mandate.draft.title} · revision {mandate.revision}
                </option>{/each}
            </select>
          </label>
          <label>
            Conversion<select name="direction">
              {#each directions as [value, label]}<option {value}>{label}</option>{/each}
            </select>
          </label>
          <label>
            Input in whole tokens<input name="amount" value="1000" inputmode="decimal" required />
          </label>
          <label>
            Maximum shortfall (bps, optional)<input name="shortfall" type="number" min="0" max="10000" />
          </label>
        </div>
        <button disabled={state.busy} type="submit">Create market card</button>
      </form>
    {:else}<p>
        Save an operated-liquidity <a href={conversionUrl('mandates')}>mandate</a> to prepare a market card.
      </p>{/if}
  </details>

  {#if card}
    {@const captured = card.payload}
    <section class="d-panel">
      <div class="d-row d-between">
        <h3>{captured.mandate.title}</h3>
        <a href={link(card.id)}>Market card link</a>
      </div>
      <p>
        {amount(captured.service.amount_in)} tokens · {directions.find(
          ([direction]) => direction === captured.service.direction,
        )?.[1]}
      </p>
      <Pairs
        rows={[
          ['Revision', captured.mandate.revision],
          ['Captured block', captured.block.number],
          ['Managed hook quote', amount(captured.service.quote?.amount_out)],
          ['Offer minimum', amount(captured.service.minimum_out)],
          ['Protected facility quote', amount(captured.comparator?.quote?.amount_out)],
        ]}
      />
      {#if captured.blockers?.length}<p class="d-notice" data-error="true">
          {captured.blockers.map(pretty).join('. ')}
        </p>{/if}
      <SafePayload value={captured} label="Pool, authority and captured state" file="safe-market-card" />
      <button
        type="button"
        class="d-secondary"
        disabled={state.busy}
        onclick={() =>
          execute(async () => {
            const { direction, amount_in } = captured.service;
            arc = await safePost('arc-quote', { direction, amount_in });
          })}
      >
        Read public Arc quote at this size
      </button>
      {#if arc}<p>
          {pretty(arc.payload.status)} · {amount(arc.payload.amount_out)} output · block {arc.payload.block
            ?.number ?? 'unavailable'}
        </p>{/if}
      <SafePayload value={arc} label="Independent Arc observation" file="arc-quote" />
    </section>
    <form
      class="d-panel"
      onsubmit={compare}
      oninput={invalidateTerms}
      onchange={invalidateTerms}
    >
      <h3>Customer terms</h3>
      <fieldset disabled={settling}>
        <div class="d-fields">
          <label>Customer wallet<input bind:value={sender} pattern={'0x[0-9a-fA-F]{40}'} required /></label>
          <label>Minimum output (whole tokens)<input bind:value={floor} inputmode="decimal" required /></label>
          <label>
            Order validity (seconds)<input type="number" min="1" max="86400" bind:value={validity} required />
          </label>
        </div>
        <label class="d-check"><input type="checkbox" bind:checked={cutoff} /> Require onchain expiry</label>
      </fieldset>
      <button disabled={state.busy} type="submit">Compare routes</button>
    </form>
  {/if}

  {#if order}
    <section class="d-panel">
      <h3>Choose a route</h3>
      <p>
        Compared at block {order.payload.block.number}. Expires at {textDate(order.payload.expires_at)} chain time.
      </p>
      <div class="d-grid">
        {#each Object.entries(order.payload.venues) as [venue, quote]}
          <article class="d-panel">
            <h3>{venues[venue]}</h3>
            <p>{amount(quote.amount_out)} output before gas</p>
            <p>{quote.onchain_expiry ? 'Onchain expiry enforced' : 'Onchain expiry unavailable'}</p>
            {#if quote.reasons?.length}<p class="d-muted">{quote.reasons.join('. ')}</p>{/if}
            {#if quote.eligible && !execution}<button
                type="button"
                disabled={state.busy}
                onclick={() => prepare(venue)}
              >
                Prepare {venues[venue].toLowerCase()}
              </button>{/if}
          </article>
        {/each}
      </div>
      <SafePayload value={order} label="Order comparison evidence" />
    </section>
  {/if}

  {#if plan}
    <section class="d-panel">
      <h3>Prepared order</h3>
      <EvidencePath
        title="Customer authorization and settlement"
        source={execution ? 'settled' : 'planned'}
        steps={safeExecutionPath(plan, execution, status.safe_sponsor)}
      />
      {#if plan.payload.preflight.blockers.length}<p class="d-notice" data-error="true">
          {plan.payload.preflight.blockers.join('. ')}
        </p>{/if}
      <ol>
        {#each plan.payload.preflight.transactions as transaction}<li>{transaction.label}</li>{/each}
      </ol>
      <div class="d-row">
        <button class="d-secondary" type="button" onclick={() => download('safe-customer-plan.json', plan)}>
          Export unsigned plan
        </button>
        {#if !execution && !plan.payload.preflight.blockers.length && plan.payload.preflight.transactions.length}
          <button
            type="button"
            disabled={state.busy}
            onclick={settle}
          >
            Settle on private chain
          </button>
        {/if}
      </div>
      <SafePayload value={plan} label="Unsigned transactions and preflight" />
    </section>
  {/if}

  {#if execution}
    <section class="d-panel">
      <div class="d-row d-between">
        <h3>Customer settlement</h3>
        <a href={link(card.id, { execution: execution.id })}>Execution link</a>
      </div>
      <Pairs rows={execution.payload.receipts.map(({ step, receipt }) => [step, receipt.transactionHash])} />
      <form onsubmit={reconcile}>
        <div class="d-fields">
          <label>First included block<input type="number" min="1" bind:value={first} required /></label>
          <label>Last included block<input type="number" min="1" bind:value={last} required /></label>
        </div>
        <button type="submit" disabled={state.busy}>Build statement and outcome</button>
      </form>
    </section>
  {/if}

  {#if outcome}
    {@const result = outcome.payload.outcome}
    <section class="d-panel">
      <h3>Operating outcome</h3>
      <Pairs
        rows={[
          ['Customer received', amount(result.customer.delivered_raw)],
          ['Minimum output', amount(result.customer.minimum_out_raw)],
          ['Input paid', amount(result.customer.input_raw)],
          ['Sponsor change in shares', amount(result.sponsor.net_inventory_after_external_flows.share)],
          ['Sponsor change in cash', amount(result.sponsor.net_inventory_after_external_flows.cash)],
          ['Customer gas paid (wei)', result.gas.customer_batch_execution_fee_wei],
        ]}
      />
      <a href={conversionUrl('statements', { sha256: result.links.statement_sha256 })}>
        Open operating statement
      </a>
      <SafePayload value={outcome} label="Outcome evidence" file="safe-customer-outcome" />
    </section>
  {/if}

  {#if history?.market_cards?.length || history?.outcomes?.length}
    <section class="d-panel">
      <h3>Saved cards and outcomes</h3>
      {#each history.market_cards as row}<a href={link(row.id)}>
          Market card · revision {row.revision} · {textDate(row.saved)}
        </a>{/each}
      {#each history.outcomes as row}<button
          type="button"
          class="d-secondary"
          disabled={state.busy}
          onclick={() =>
            execute(async () => {
              outcome = await safeRead('journey-outcome', { id: row.id });
            })}
        >
          Open outcome · revision {row.revision} · {textDate(row.saved)}
        </button>{/each}
    </section>
  {/if}
</div>

<style>
  fieldset {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
</style>
