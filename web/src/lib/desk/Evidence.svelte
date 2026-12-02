<script>
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { share } from './service-amounts.js';
  import Pairs from './Pairs.svelte';
  import { amount, api, apiUrl, download, pretty, short, url } from './client.js';
  let { params } = $props();
  let catalog = $state([]);
  let marketId = $state('');
  let issuer = $state('');
  let first = $state('');
  let last = $state('');
  let provider = $state('');
  let statement = $state(null);
  let feedback = $state('');
  let failed = $state(false);
  let busy = $state(false);
  const available = $derived(catalog.filter((market) => !issuer || market.issuer === issuer));
  const selected = $derived(available.find((market) => market.id === marketId));
  const sameInvestigation = $derived(params.get('id') === marketId && params.has('fromRevision'));
  const graphReturn = $derived(url('market', sameInvestigation ? {
    id: marketId, revision: params.get('fromRevision') || statement?.period.last_revision,
    compare: params.get('fromCompare'), lens: params.get('fromLens') || 'capital',
    focus: params.get('fromEdge') || params.get('fromFocus'),
    scope: params.get('fromScope'), view: params.get('fromView'),
  } : { id: marketId, revision: statement?.period.last_revision, lens: 'capital' }));
  const allocation = $derived(statement ? [
    ['Earned and unpaid',statement.closing.due_raw],
    ['Reserved for future service',statement.closing.unvested_reserved_raw],
    ['Refundable to issuer',statement.closing.refundable_raw],
  ] : []);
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

  async function load() {
    if (!marketId) { statement = null; return; }
    statement = await api('finance-statement', { params: { id: marketId, first, last, provider } });
  }

  async function init() {
    catalog = (await api('finance-markets')).markets;
    const requested = params.get('id');
    marketId = requested ? catalog.find(m => m.id === requested)?.id || '' : catalog[0]?.id || '';
    if (requested && !marketId) throw new Error('This market has no finance statement.');
    dates();
    const periods = new Set((selected?.periods || []).map(p => String(p.revision)));
    if (periods.has(params.get('first'))) first = Number(params.get('first'));
    if (periods.has(params.get('last'))) last = Number(params.get('last'));
    if (Object.hasOwn(selected?.payees || {}, params.get('provider'))) provider = params.get('provider');
    await load();
  }
  onMount(() => run(init));

  function setMarket(value) {
    marketId = value;
    statement = null;
    dates();
    const address = url('finance', { id: value });
    void goto(address, { shallow: true, reset: false, replace: true });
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

    <h1>Market finance</h1>
    <p>Reconcile inventory, service compensation and customer settlements at a saved revision.</p>
  </div>
  <button class="d-secondary" onclick={() => run(load)} disabled={busy || !marketId}>Refresh</button>
</header>
{#if feedback}<p class="d-notice" data-error={failed} role={failed ? 'alert' : 'status'}>{feedback}</p>{/if}
{#if marketId}<a href={graphReturn}>{sameInvestigation ? 'Return to market investigation' : 'Investigate this market'}</a>{/if}
{#if catalog.length}
  <details class="finance-filters"><summary data-tour="desk-finance-filters">Statement filters · {selected?.title || 'Select a market'}</summary>
    <div class="d-fields">
      <label>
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
        </label>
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
  </details>
{:else}<p class="d-empty">
    {busy
      ? 'Loading market records…'
      : 'Funded commissions will appear here.'}
  </p>{/if}

{#if statement}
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
  <section class="allocation">
    <div><h3>Held in service escrow</h3><strong>{amount(statement.closing.escrow_raw)} <small>{statement.symbols.quote}</small></strong></div>
    <div class="allocation-breakdown">
      <div class="allocation-bar" aria-hidden="true">{#each allocation as segment, i}<i data-part={i} style:width={share(segment[1],statement.closing.escrow_raw)+'%'}></i>{/each}</div>
      <div class="parts">{#each allocation as [label,value], i}<a href={url('market',{id:marketId,revision:statement.period.last_revision,lens:'capital',focus:'escrow'})}><i data-part={i}></i>{label}<b>{amount(value)} {statement.symbols.quote}</b></a>{/each}</div>
    </div>
  </section>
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
                ['Payment receipts in period', agreement.payment_receipts.length],
              ]}
            />
            {#each agreement.payment_receipts as hash}
              {@const payment = statement.entries.find(e => e.kind === 'provider_payment' && String(e.agreement_id) === String(agreement.id) && e.tx_hash === hash)}
              <a href={url('activity',{id:marketId,tx:hash,log:payment?.claim_log_index})}>{payment ? amount(payment.amount_raw) + ' ' + statement.symbols.quote : short(hash)} · Inspect payment</a>
            {/each}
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
            href={url('activity', { id: marketId, tx: entry.tx_hash, log: entry.log_index })}
          >
            {short(entry.tx_hash)}
          </a>
        </article>{:else}<p class="d-muted">No attributed movements in this period.</p>{/each}
    </div>
  </section>
{/if}

<style>
  .finance-filters {border-block:1px solid var(--line); padding:10px 0}
  .finance-filters summary {font-weight:650; color:var(--accent); cursor:pointer}
  .finance-filters[open] .d-fields {margin:10px 0}
  .allocation {display:grid;grid-template-columns:minmax(170px,1fr) minmax(0,2.5fr);gap:25px;align-items:center;background:#f0e7da;border-radius:8px;padding:clamp(16px,2.4vw,30px)}
  .allocation strong {font:clamp(2rem,3vw,3rem)/1.2 var(--serif);font-variant-numeric:tabular-nums}
  .allocation strong small {font:500 1rem/1.2 'Instrument Sans Variable',sans-serif}
  .allocation-bar {display:flex;overflow:hidden;border-radius:3px;height:14px;background:#d8cdbf}
  .parts {display:flex;gap:18px;justify-content:space-between;margin-top:10px;flex-wrap:wrap}
  .parts a {color:var(--ink);text-decoration:none;font-size:.85rem}
  .parts a:hover{text-decoration:underline}
  .parts b {display:block;font-variant-numeric:tabular-nums}
  .parts i {display:inline-block;width:9px;height:9px;margin-right:5px}
  i[data-part='0'] {background:repeating-linear-gradient(135deg,#ba748b 0 4px,#d9a5b4 4px 6px)}
  i[data-part='1'] {background:#a99175}
  i[data-part='2'] {background:#a54e28}
  @media(max-width:900px){.allocation{grid-template-columns:1fr}}
</style>
