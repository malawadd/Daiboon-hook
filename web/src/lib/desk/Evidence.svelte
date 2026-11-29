<script>
  import { onMount } from 'svelte';
  import Pairs from './Pairs.svelte';
  import { amount, api, apiUrl, download, fields, pretty, short, stage, textDate, url } from './client.js';
  let { params, section } = $props();
  let catalog = $state([]);
  let marketId = $state('');
  let issuer = $state('');
  let first = $state('');
  let last = $state('');
  let provider = $state('');
  let statement = $state(null);
  let feed = $state(null);
  let events = $state([]);
  let receipt = $state(null);
  let hash = $state('');
  let feedback = $state('');
  let failed = $state(false);
  let busy = $state(false);
  let filters = $state({ role: '', action: '', kind: '', status: '' });
  const finance = $derived(section === 'finance');
  const available = $derived(catalog.filter((market) => !issuer || market.issuer === issuer));
  const selected = $derived(available.find((market) => market.id === marketId));
  const selectedLog = $derived(
    receipt && hash === params.get('tx') && params.has('log')
      ? receipt.receipt.logs?.find((log) => String(log.index ?? log.logIndex) === params.get('log'))
      : null,
  );
  const graphReturn = $derived(url('market', {
    id: marketId, revision: params.get('fromRevision'), compare: params.get('fromCompare'),
    lens: params.get('fromLens') || (finance ? 'capital' : 'settlement'),
    focus: params.get('fromEdge') || params.get('fromFocus'),
  }));
  const metrics = $derived(
    statement
      ? [
          ['Held in service escrow', statement.closing.escrow_raw],
          ['Earned and unpaid', statement.closing.due_raw],
          ['Reserved for unearned service', statement.closing.unvested_reserved_raw],
          ['Available to refund', statement.closing.refundable_raw],
        ]
      : [],
  );

  async function run(task, success = '') {
    if (busy) return;
    busy = true;
    failed = false;
    feedback = '';
    try {
      await task();
      feedback = success;
    } catch (err) {
      feedback = err.message;
      failed = true;
    } finally {
      busy = false;
    }
  }

  function dates() {
    first = selected?.periods?.[0]?.revision ?? '';
    last = selected?.periods?.at(-1)?.revision ?? '';
    provider = '';
  }

  async function load(append = false) {
    if (!marketId) {
      statement = null;
      feed = null;
      events = [];
      return;
    }
    if (finance)
      statement = await api('finance-statement', { params: { id: marketId, first, last, provider } });
    else {
      feed = await api('activity', {
        params: { id: marketId, ...filters, cursor: append ? feed?.next_cursor : null },
      });
      events = append ? [...events, ...feed.events] : feed.events;
    }
  }

  async function inspect(target) {
    if (!target) return;
    receipt = await api('activity-receipt', { params: { id: marketId, hash: target.trim() } });
    hash = receipt.entry.tx_hash;
  }

  async function init() {
    const data = await api(finance ? 'finance-markets' : 'activity-markets');
    catalog = finance ? data.markets : data.requests;
    const requested = params.get('id');
    marketId = requested ? catalog.find((market) => market.id === requested)?.id || '' : catalog[0]?.id || '';
    if (requested && !marketId) throw new Error('This market has no records available in this view.');
    if (finance) {
      dates();
      const periods = new Set((selected?.periods || []).map((p) => String(p.revision)));
      if (periods.has(params.get('first'))) first = Number(params.get('first'));
      if (periods.has(params.get('last'))) last = Number(params.get('last'));
    }
    else {
      hash = params.get('tx') || '';
      for (const key of Object.keys(filters)) filters[key] = params.get(key) || '';
    }
    await load();
    if (!finance && marketId && hash) await inspect(hash);
  }

  onMount(() => run(init));

  function setMarket(value) {
    marketId = value;
    if (finance) dates();
    else {
      filters = { role: '', action: '', kind: '', status: '' };
      receipt = null;
      hash = '';
    }
    const address = new URL(location.href);
    address.searchParams.delete('tx');
    address.searchParams.set('id', value);
    history.replaceState(history.state, '', address);
    run(load);
  }

  function exportCsv() {
    const columns = [
      'record',
      'kind',
      'unit',
      'amount_raw',
      'payee',
      'revision',
      'block',
      'transaction',
      'log_index',
    ];
    const rows = [columns];
    for (const [name, balances] of [
      ['opening', statement.opening],
      ['closing', statement.closing],
    ]) {
      if (!balances) continue;
      for (const key of [
        'escrow_raw',
        'earned_raw',
        'paid_raw',
        'due_raw',
        'reserved_raw',
        'refundable_raw',
        'unvested_reserved_raw',
      ])
        rows.push([name, key, 'quote', balances[key], '', '', balances.block]);
      for (const [key, value] of Object.entries(balances.inventory))
        rows.push([
          name,
          key,
          key.toLowerCase().includes('asset') ? 'asset' : 'quote',
          value,
          '',
          '',
          balances.block,
        ]);
    }
    for (const entry of statement.agreements)
      for (const key of [
        'total',
        'earned',
        'paid',
        'claimable',
        'period_paid_raw',
        'period_earned_raw',
        'matched_payments_raw',
      ])
        rows.push([
          `agreement ${entry.id}`,
          key,
          'quote',
          entry[key],
          entry.provider,
          statement.period.last_revision,
          statement.closing.block,
        ]);
    for (const entry of statement.entries)
      rows.push([
        'movement',
        entry.kind,
        entry.unit,
        entry.amount_raw,
        entry.to,
        entry.revision,
        entry.block,
        entry.tx_hash,
        entry.log_index,
      ]);
    for (const fill of statement.customer_settlements) {
      rows.push([
        'settlement',
        'customer debit',
        fill.input_unit,
        fill.input_debited_raw,
        fill.wallet,
        fill.revision,
        fill.block,
        fill.tx_hash,
        fill.swap_log_index,
      ]);
      rows.push([
        'settlement',
        'customer credit',
        fill.output_unit,
        fill.output_credited_raw,
        fill.recipient,
        fill.revision,
        fill.block,
        fill.tx_hash,
        fill.swap_log_index,
      ]);
      rows.push([
        'settlement',
        'minimum output',
        fill.output_unit,
        fill.minimum_out_raw,
        fill.recipient,
        fill.revision,
        fill.block,
        fill.tx_hash,
        fill.swap_log_index,
      ]);
    }
    const csv = rows
      .map((row) =>
        row
          .map((value) => {
            const text = String(value ?? '');
            return `"${(/^[=+@\t\r]/.test(text) ? "'" + text : text).replaceAll('"', '""')}"`;
          })
          .join(','),
      )
      .join('\r\n');
    download(`market-finance-${statement.request_id}.csv`, csv, 'text/csv;charset=utf-8');
  }
</script>

<header class="d-head">
  <div>

    <h1>{finance ? 'Market finance' : 'Market activity'}</h1>
    <p>
      {finance
        ? 'Reconcile issuer inventory, service escrow, provider payments, and customer settlements.'
        : 'Follow issuer decisions, supplier operations, customer settlements, and private-chain receipts.'}
    </p>
  </div>
  <button class="d-secondary" onclick={() => run(load)} disabled={busy || !marketId}>Refresh</button>
</header>
{#if feedback}<p class="d-notice" data-error={failed} role={failed ? 'alert' : 'status'}>{feedback}</p>{/if}
{#if marketId}<a href={graphReturn}>{params.has('fromRevision') ? 'Return to market investigation' : 'Investigate this market'}</a>{/if}
{#if receipt && params.has('log') && hash === params.get('tx')}
  <section class="d-panel" aria-label="Selected receipt log">
    <div class="d-row d-between"><h2>Receipt log {params.get('log')}</h2><strong>{pretty(receipt.verification.status)}</strong></div>
    <p>{pretty(receipt.entry.action)} · Block {receipt.receipt.blockNumber}</p>
    {#if selectedLog}
      <Pairs rows={[['Emitting contract', selectedLog.address], ['Transaction', hash]]}/>
      <details><summary>Topics and data</summary><pre>{JSON.stringify(selectedLog, null, 2)}</pre></details>
    {:else}<p>This log index is unavailable in the saved receipt.</p>{/if}
  </section>
{/if}

{#if catalog.length}
  <section class="d-panel">
    <h2>{finance ? 'Statement filters' : 'Activity filters'}</h2>
    <div class="d-fields">
      {#if finance}<label>
          Issuer<select
            bind:value={issuer}
            onchange={() =>
              setMarket(
                available.some((market) => market.id === marketId) ? marketId : available[0]?.id || '',
              )}
          >
            <option value="">
              All issuers
            </option>{#each [...new Set(catalog.map((market) => market.issuer))] as owner}<option
                value={owner}
              >
                {pretty(owner)}
              </option>{/each}
          </select>
        </label>{/if}
      <label>
        Market<select
          value={marketId}
          onchange={(event) => setMarket(event.currentTarget.value)}
          disabled={busy}
        >
          {#each available as market (market.id)}<option value={market.id}>{market.title}</option>{/each}
        </select>
      </label>
    </div>
    {#if finance}
      <form
        onsubmit={(event) => {
          event.preventDefault();
          run(load);
        }}
      >
        <div class="d-fields">
          <label>
            First revision<select bind:value={first}>
              {#each selected?.periods || [] as period}<option value={period.revision}>
                  {period.revision} · {pretty(period.action)}
                </option>{/each}
            </select>
          </label><label>
            Last revision<select bind:value={last}>
              {#each selected?.periods || [] as period}<option value={period.revision}>
                  {period.revision} · {pretty(period.action)}
                </option>{/each}
            </select>
          </label><label>
            Payee<select bind:value={provider}>
              <option value="">
                All payees
              </option>{#each Object.entries(selected?.payees || {}) as [address, role]}<option
                  value={address}
                >
                  {pretty(role.startsWith('external_') ? 'Supplier wallet' : role)} · {short(address)}
                </option>{/each}
            </select>
          </label>
        </div>
        <button disabled={busy || !marketId}>Load statement</button>
      </form>
    {:else if feed}
      <div class="d-fields">
        {#each Object.entries(feed.options) as [key, values]}<label>
            {key === 'kind' ? 'Record type' : pretty(key)}<select
              bind:value={filters[key]}
              onchange={() => run(load)}
              disabled={busy}
            >
              <option value="">All</option>{#each values as option}<option value={option}>
                  {pretty(option)}
                </option>{/each}
            </select>
          </label>{/each}
      </div>
    {/if}
  </section>
{:else}<p class="d-empty">
    {busy
      ? 'Loading market records…'
      : finance
        ? 'Funded commissions will appear here.'
        : 'Create a commission to start an activity record.'}
  </p>{/if}

{#if finance && statement}
  <div class="d-row d-between">
    <div>
      <h2>{statement.title}</h2>
      <small>
        Revisions {statement.period.first_revision}–{statement.period.last_revision} · block {statement
          .closing.block}
      </small>
    </div>
    <div class="d-row">
      <button
        class="d-secondary"
        onclick={() => download(`market-finance-${statement.request_id}.json`, statement)}
      >
        Export JSON
      </button><button class="d-secondary" onclick={exportCsv}>Export CSV</button><a
        class="d-btn"
        href={apiUrl('market-handoff', { id: marketId })}
        download
      >
        Market handoff
      </a>
    </div>
  </div>
  <div class="d-metrics">
    {#each metrics as [label, value]}<div class="d-metric">
        <strong>{amount(value)}</strong><span>{label} · {statement.symbols.quote}</span>
      </div>{/each}
  </div>
  <div class="d-split">
    <section class="d-panel">
      <h2>Issuer inventory</h2>
      <div class="d-scroll">
        <table>
          <thead>
            <tr><th>Position</th><th>{statement.symbols.asset}</th><th>{statement.symbols.quote}</th></tr>
          </thead><tbody>
            {#each [['Idle in vault', 'idleAsset', 'idleQuote'], ['In liquidity positions', 'positionAsset', 'positionQuote'], ['Total holdings', 'totalAsset', 'totalQuote'], ['Cumulative LP fees', 'collectedAssetFees', 'collectedQuoteFees']] as [label, asset, quote]}<tr>
                <th scope="row">{label}</th><td>{amount(statement.closing.inventory[asset])}</td><td>
                  {amount(statement.closing.inventory[quote])}
                </td>
              </tr>{/each}
          </tbody>
        </table>
      </div>
      <a href={url('commission', { id: marketId, op: 'close' })}>Issuer recovery controls</a>
    </section>
    <section class="d-panel">
      <h2>Service agreements</h2>
      <p>
        {amount(statement.payee_totals.period_paid_raw)}
        {statement.symbols.quote} paid in period · {amount(statement.payee_totals.due_raw)} due at close
      </p>
      <div class="d-stack d-list">
        {#each statement.agreements as agreement}<details>
            <summary>Agreement {agreement.id} · {pretty(agreement.role_in_term || 'service')}</summary><Pairs
              rows={[
                ['Payee', agreement.provider],
                ['Contracted', amount(agreement.total)],
                ['Paid', amount(agreement.paid)],
                ['Claimable', amount(agreement.claimable)],
                ['Paid in period', amount(agreement.period_paid_raw)],
                ['Matched receipts', agreement.payment_receipts.length],
              ]}
            />
          </details>{:else}<p class="d-muted">No service agreements in this selection.</p>{/each}
      </div>
    </section>
  </div>
  <section class="d-panel">
    <h2>Customer settlements</h2>
    <div class="d-stack d-list">
      {#each [...statement.customer_settlements].reverse() as fill (fill.tx_hash)}<details
          open={params.get('tx') === fill.tx_hash}
        >
          <summary>
            {amount(fill.input_debited_raw)}
            {statement.symbols[fill.input_unit]} for {amount(fill.output_credited_raw)}
            {statement.symbols[fill.output_unit]} · block {fill.block}
          </summary><Pairs
            rows={[
              ['Wallet', fill.wallet],
              ['Recipient', fill.recipient],
              ['Minimum', amount(fill.minimum_out_raw)],
              ['Transaction', fill.tx_hash],
            ]}
          /><a href={url('activity', { id: marketId, tx: fill.tx_hash })}>Inspect receipt</a>
        </details>{:else}<p class="d-empty">No settled customer orders in this period.</p>{/each}
    </div>
  </section>
  <section class="d-panel">
    <h2>Attributed movements</h2>
    <div class="d-stack d-list">
      {#each statement.entries as entry}<article class="d-row d-between">
          <span>{pretty(entry.kind)} · {amount(entry.amount_raw)} {statement.symbols[entry.unit]}</span><a
            href={url('activity', { id: marketId, tx: entry.tx_hash })}
          >
            {short(entry.tx_hash)}
          </a>
        </article>{:else}<p class="d-muted">No attributed movements in this period.</p>{/each}
    </div>
  </section>
{:else if !finance && marketId}
  <div class="d-split">
    <section class="d-panel">
      <div class="d-row d-between">
        <h2>{feed?.market.title || 'Records'}</h2>
        {#if feed}<small>{events.length} shown · {feed.matched} matching</small>{/if}
      </div>
      <div class="d-stack d-list">
        {#each events as entry}<article class="d-stack">
            <small>
              {textDate(entry.at)} · {pretty(entry.kind)} · {pretty(entry.role)}{entry.block == null
                ? ''
                : ` · block ${entry.block}`}
            </small>
            <div class="d-row d-between">
              <h3>{pretty(entry.action)}</h3>
              <span class="d-pill">{stage(entry.status)}</span>
            </div>
            <p>{entry.summary}</p>
            {#if entry.details?.order}<p>
                {amount(entry.details.order.input_debited)}
                {entry.details.order.input_token} debited · {amount(entry.details.order.output_credited)}
                {entry.details.order.output_token} credited
              </p>{/if}
            {#each entry.details?.movements || [] as movement}<small>
                {pretty(movement.kind)} · {amount(movement.amount_raw)}
                {movement.unit}
              </small>{/each}
            {#if entry.tx_hash}<button
                class="d-secondary"
                disabled={busy}
                onclick={() => run(() => inspect(entry.tx_hash))}
              >
                Inspect receipt
              </button>{/if}
            <details>
              <summary>Source record</summary>
              <pre>{JSON.stringify(entry, null, 2)}</pre>
            </details>
          </article>{:else}<p class="d-empty">No records match these filters.</p>{/each}
      </div>
      {#if feed?.next_cursor}<button
          class="d-secondary"
          disabled={busy}
          onclick={() => run(() => load(true))}
        >
          Load more activity
        </button>{/if}
    </section>
    <aside class="d-stack">
      <section class="d-panel">
        <h2>Find a receipt</h2>
        <form
          onsubmit={(event) => {
            const data = fields(event);
            run(() => inspect(data.tx));
          }}
        >
          <label>
            Transaction hash<input
              name="tx"
              bind:value={hash}
              required
              pattern={'0x[0-9a-fA-F]{64}'}
              spellcheck="false"
            />
          </label><button disabled={busy}>Look up receipt</button>
        </form>
        {#if receipt}<Pairs
            rows={[
              ['Verification', pretty(receipt.verification.status)],
              ['Block', receipt.receipt.blockNumber],
              ['Action', pretty(receipt.entry.action)],
              ['Hash', receipt.entry.tx_hash],
            ]}
          />
          <details>
            <summary>Signer, receipt and logs</summary>
            <pre>{JSON.stringify(receipt, null, 2)}</pre>
          </details>{/if}
      </section>
      {#if feed}<section class="d-panel">
          <h2>Exports</h2>
          <button
            class="d-secondary"
            disabled={busy}
            onclick={() =>
              run(async () =>
                download(
                  `market-activity-${marketId}.json`,
                  await api('activity-export', { params: { id: marketId } }),
                ),
              )}
          >
            Download audit JSON
          </button>{#if feed.market.pool_id}<a href={apiUrl('market-handoff', { id: marketId })} download>
              Download market handoff
            </a>{/if}
        </section>{/if}
    </aside>
  </div>
{/if}
