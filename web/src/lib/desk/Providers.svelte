<script>
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { supplierInviteHref } from '#lib/workspace-navigation.mjs';
  import { serviceAmount, share, paymentStatus } from './service-amounts.js';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import Pairs from './Pairs.svelte';
  import { amount, api, fields, pretty, short, stage, textDate, url } from './client.js';
  let { params } = $props();
  let directory = $state(null);
  let selected = $state('');
  let query = $state('');
  let kind = $state('');
  let invite = $state(null);
  let busy = $state(false);
  let error = $state('');
  let balanceFilter = $state(null);
  const results = $derived(
    (directory?.providers || []).filter(
      (entry) =>
        (!kind || entry.kind === kind) &&
        `${entry.label} ${entry.commercial_wallet || ''} ${entry.mandates.map(m => m.recipient).join(' ')}`.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );
  const provider = $derived(results.find((entry) => entry.id === selected) || results[0]);
  const marketGroups = $derived.by(() => {
    const groups = new Map();
    for (const term of provider?.mandates || []) {
      if (balanceFilter && (term.network !== balanceFilter.network || term.quote_token !== balanceFilter.token ||
          (balanceFilter.kind === 'paid' && !term.transfers.length && BigInt(term.paid_raw) === 0n) ||
          (balanceFilter.kind === 'due' && BigInt(term.claimable_raw) === 0n))) continue;
      if (!groups.has(term.commission_id)) groups.set(term.commission_id, { market: term, terms: [] });
      groups.get(term.commission_id).terms.push(term);
    }
    return [...groups.values()].sort((a, b) => Number(b.market.market_status === 'active') - Number(a.market.market_status === 'active'));
  });
  function choose(id) {
    selected = id;
    invite = null;
    balanceFilter = null;
    const location = new URL(window.location.href);
    location.searchParams.set('id', id);
    void goto(location, { shallow: true, reset: false, replace: true });
  }
  $effect(() => { provider?.id; balanceFilter = null; invite = null; });
  function inspectBalance(balance, kind) {
    balanceFilter = { network: balance.network, token: balance.quote_token, kind };
    document.getElementById('agreement-records')?.focus();
  }
  async function load() {
    busy = true;
    error = '';
    try {
      directory = await api('providers');
      selected ||= params.get('id') || '';
      if (!selected && params.get('wallet')) query = params.get('wallet');
    } catch (err) {
      error = err.message;
    } finally {
      busy = false;
    }
  }
  async function issue(event) {
    const body = fields(event);
    busy = true;
    error = '';
    try {
      invite = await api('supplier-invitations', {
        body: {
          id: body.id,
          provider_wallet: provider.commercial_wallet,
          label: `Repeat supplier: ${provider.label}`.slice(0, 120),
        },
      });
    } catch (err) {
      error = err.message;
    } finally {
      busy = false;
    }
  }
  onMount(load);
</script>

<header class="d-head">
  <div>

    <h1 data-tour="desk-providers-title">Operator directory</h1>
    <p>See who signed each offer, who operated the market, and which wallet received service payments.</p>
  </div>
  <button class="d-secondary" onclick={load} disabled={busy}>Refresh</button>
</header>
{#if error}<p class="d-notice" data-error="true" role="alert">{error}</p>{/if}
<div class="provider-layout">
  <section class="directory-index" aria-label="Provider selection">
    <h2>Providers</h2>
    <label>Search<input type="search" bind:value={query} placeholder="Name or wallet" /></label><label>
      Identity<select bind:value={kind}>
        <option value="">
          All identities
        </option>{#each [...new Set((directory?.providers || []).map((entry) => entry.kind))] as type}<option
            value={type}
          >
            {pretty(type)}
          </option>{/each}
      </select>
    </label>
    <div class="d-stack d-list">
      {#each results as entry (entry.id)}<div class="d-row d-between">
          <button
            class="d-secondary"
            aria-current={provider?.id === entry.id ? 'true' : undefined}
            onclick={() => choose(entry.id)}
          >
            {entry.label}
          </button><small>{pretty(entry.kind)}</small>
        </div>{:else}<p class="d-empty">
          {directory ? 'No matching providers.' : 'Loading directory…'}
        </p>{/each}
    </div>
  </section>
  {#if provider}<div class="profile">
      <section class="identity">

        <h2>{provider.label}</h2>
        <p>{provider.kind === 'desk_reference' ? 'Desk reference profile' : provider.kind === 'unsigned_import' ? 'Imported proposal' : 'Signed provider profile'}
          · {provider.mandates.length} agreements across {new Set(provider.mandates.map(m => m.commission_id)).size} markets.</p>
        {#if provider.commercial_wallet}<p>Commercial signer <code>{provider.commercial_wallet}</code></p>
        {:else}<small>No commercial signer recorded</small>{/if}
        {#if provider.commercial_wallet && directory.open_requests.length}
          <form onsubmit={issue}>
            <label>
              Invite to an open commission<select name="id" required>
                {#each directory.open_requests as entry}<option value={entry.id}>{entry.title}</option>{/each}
              </select>
            </label><button disabled={busy}>Create supplier invitation</button>
          </form>
          {#if invite}<a href={supplierInviteHref(invite.url)} target="_blank" rel="noopener noreferrer">
              Open private supplier invitation
            </a>{/if}
        {/if}
      </section>
      {#each provider.balances as balance}
        {@const transfers = provider.mandates.filter(m => m.network === balance.network && m.quote_token === balance.quote_token).reduce((n,m) => n + m.transfers.length,0)}
        <section class="earnings" aria-label="Service compensation">
          <div class="earn-title"><h3>Service compensation</h3><span title={'Network ' + balance.network + ' · token ' + balance.quote_token}>dUSD · {short(balance.quote_token)}</span></div>
          <button class="earned" onclick={() => inspectBalance(balance,'all')}>{serviceAmount(balance.earned_raw)} <span>dUSD earned</span></button>
          <div class="money-bar" aria-hidden="true"><i style:width={share(balance.paid_raw,balance.earned_raw)+'%'}></i><b style:width={share(balance.due_raw,balance.earned_raw)+'%'}></b></div>
          <div class="money-legend">
            <button onclick={() => inspectBalance(balance,'paid')}><i></i>{serviceAmount(balance.paid_raw)} paid <span>· {transfers} {transfers === 1 ? 'transfer' : 'transfers'}</span></button>
            <button onclick={() => inspectBalance(balance,'due')}><b></b>{serviceAmount(balance.due_raw)} claimable</button>
          </div>
        </section>
      {/each}
      <section class="records" aria-labelledby="agreement-records">
        <div class="d-row d-between"><h2 id="agreement-records" tabindex="-1">Agreements by market</h2>
          {#if balanceFilter}<button class="d-secondary" onclick={() => balanceFilter=null}>Show all agreements</button>{/if}
        </div>
        {#each marketGroups as group (group.market.commission_id)}
          <article class="market-agreements">
            <h3><a href={url('market',{id:group.market.commission_id,lens:'authority',focus:group.market.recipient})}>{group.market.commission_title} <ArrowUpRight size={14}/></a></h3>
            {#each group.terms as term (term.agreement_id)}
              <div class="agreement">
                <div><strong>{pretty(term.slot)} · Agreement {term.agreement_id}</strong>
                  <small>{term.cancelled ? 'Cancelled' : term.covers ? 'Accepted for coverage' : term.accepted ? 'Accepted' : 'Offered'} · Recorded at revision {term.source_revision}</small>
                  {#if term.start}<small>{textDate(term.start)} through {textDate(term.cancelled_at ?? term.end)}</small>{/if}
                  <small>Payee <code title={term.recipient}>{short(term.recipient)}</code></small>
                </div>
                <div class="figures">
                  {#if term.transfers.length}
                    {#each term.transfers as transfer (transfer.tx_hash)}
                      <a href={url('activity',{id:term.commission_id,tx:transfer.tx_hash})}>{serviceAmount(transfer.amount_raw)} dUSD paid ↗</a>
                    {/each}
                  {/if}
                  <a href={url('market',{id:term.commission_id,lens:'capital',focus:BigInt(term.claimable_raw)>0n?'claimable:'+term.agreement_id:term.recipient})}>{serviceAmount(term.claimable_raw)} dUSD claimable</a>
                  <small>{paymentStatus(term)}</small>
                </div>
              </div>
            {/each}
          </article>
        {:else}<p class="d-empty">{balanceFilter ? 'No agreements match this amount.' : 'No service agreements recorded.'}</p>{/each}
      </section>
      <details class="other-records"><summary>Offers ({provider.offers.length}) and verified operations ({provider.operations.length})</summary><div class="d-stack d-list">
          {#each provider.offers as entry}<details>
              <summary>{entry.name} · {entry.commission_title}</summary><Pairs
                rows={[
                  ['Term price', `${amount(entry.term_price_raw)} dUSD`],
                  ['Execution', pretty(entry.execution_mode)],
                  ['Review', entry.review ? pretty(entry.review) : 'Awaiting review'],
                  ['Status', stage(entry.market_status)],
                ]}
              /><a href={url('commission', { id: entry.commission_id })}>Open commission</a>
            </details>{/each}
          {#each provider.operations as entry}<a
              href={url('activity', { id: entry.commission_id, tx: entry.hash })}
            >
              Verified operation · {entry.commission_title} · block {entry.block}
            </a>{/each}
        </div>
      </details>
    </div>{/if}
</div>

<style>
  .provider-layout { display:grid; grid-template-columns:minmax(190px,.75fr) minmax(0,2.1fr); gap:clamp(22px,3vw,48px); align-items:start }
  .directory-index { display:grid; gap:12px; padding-top:12px; border-top:2px solid var(--ink) }
  .directory-index .d-row { align-items:start; flex-direction:column; gap:2px; padding:9px 0 }
  .directory-index .d-row button { justify-content:flex-start; text-align:left; border:0; border-left:3px solid transparent; border-radius:0; background:transparent; width:100%; padding:8px 10px }
  .directory-index .d-row button[aria-current] { background:#f6e4d5; border-left-color:#a3451f }
  .directory-index .d-row small { margin-left:13px }
  .profile,.records,.identity { display:grid; gap:12px; min-width:0 }
  .profile { gap:22px }
  .identity h2 { font:clamp(2rem,3vw,3.1rem)/1.04 var(--serif) }
  .identity { gap:4px }
  .identity code,.agreement code { overflow-wrap:anywhere }
  .earnings { border-radius:10px; background:#2c2822; color:#fff5e9; padding:clamp(18px,2vw,28px) }
  .earn-title,.money-legend { display:flex; align-items:center; flex-wrap:wrap; justify-content:space-between; gap:8px }
  .earn-title span,.money-legend span { color:#e0c8b3; font-size:.84rem }
  .earnings button { background:transparent; color:inherit; border:0; border-radius:0; padding:0; min-height:0; text-align:left }
  .earnings button:focus-visible { outline-color:#ffc49d }
  .earnings button:hover { text-decoration:underline; text-underline-offset:4px }
  .earnings button.earned { font:clamp(2rem,3.2vw,3.3rem)/1.2 var(--serif); margin:13px 0 12px; font-variant-numeric:tabular-nums }
  .earned span { font:500 .95rem/1.1 'Instrument Sans Variable',sans-serif }
  .money-bar { display:flex; height:12px; border-radius:3px; overflow:hidden; background:#554e44 }
  .money-bar i,.money-legend i { background:#f2a067 }
  .money-bar b,.money-legend b { background:repeating-linear-gradient(135deg,#de99aa 0 4px,#73495a 4px 6px) }
  .money-legend { margin-top:10px }
  .money-legend i,.money-legend b { display:inline-block; width:10px; height:10px; border-radius:2px; margin-right:5px }
  .market-agreements { padding:12px 0 0; border-top:1px solid var(--line) }
  .market-agreements h3 a { display:inline-flex; align-items:center; gap:4px }
  .agreement { display:flex; align-items:start; justify-content:space-between; gap:12px; border-left:2px solid #d8b199; margin:11px 0 0 5px; padding:1px 0 3px 13px }
  .agreement > div { display:grid; gap:3px }
  .figures { text-align:right; font-variant-numeric:tabular-nums }
  .agreement small,.identity small { color:var(--muted) }
  .other-records { border-top:1px solid var(--line); padding:12px 0 }
  @media(max-width:900px) { .provider-layout { grid-template-columns:minmax(0,1fr) } .directory-index .d-list {display:flex; flex-wrap:wrap; gap:5px} }
  @media(max-width:600px) { .agreement { flex-direction:column } .figures { text-align:left } }
</style>
