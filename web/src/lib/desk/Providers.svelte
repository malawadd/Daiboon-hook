<script>
  import { onMount } from 'svelte';
  import Pairs from './Pairs.svelte';
  import { amount, api, fields, pretty, short, stage, url } from './client.js';
  let { params } = $props();
  let directory = $state(null);
  let selected = $state('');
  let query = $state('');
  let kind = $state('');
  let invite = $state(null);
  let busy = $state(false);
  let error = $state('');
  const results = $derived(
    (directory?.providers || []).filter(
      (entry) =>
        (!kind || entry.kind === kind) &&
        `${entry.label} ${entry.commercial_wallet || ''}`.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  );
  const provider = $derived(results.find((entry) => entry.id === selected) || results[0]);
  async function load() {
    busy = true;
    error = '';
    try {
      directory = await api('providers');
      selected ||= params.get('id') || '';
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

    <h1>Operator directory</h1>
    <p>See who signed each offer, who operated the market, and which wallet received service payments.</p>
  </div>
  <button class="d-secondary" onclick={load} disabled={busy}>Refresh</button>
</header>
{#if error}<p class="d-notice" data-error="true" role="alert">{error}</p>{/if}
<div class="d-split">
  <section class="d-panel">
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
            onclick={() => {
              selected = entry.id;
              invite = null;
            }}
          >
            {entry.label}
          </button><small>{pretty(entry.kind)}</small>
        </div>{:else}<p class="d-empty">
          {directory ? 'No matching providers.' : 'Loading directory…'}
        </p>{/each}
    </div>
  </section>
  {#if provider}<div class="d-stack">
      <section class="d-panel">
        <div class="d-row d-between">
          <h2>{provider.label}</h2>
          <span class="d-pill">{pretty(provider.kind)}</span>
        </div>
        <Pairs
          rows={[
            ['Commercial signer', provider.commercial_wallet],
            ['Recorded offers', provider.offers.length],
            ['Service agreements', provider.mandates.length],
            ['Verified operations', provider.operations.length],
          ]}
        />
        {#if provider.commercial_wallet && directory.open_requests.length}
          <form onsubmit={issue}>
            <label>
              Invite to an open commission<select name="id" required>
                {#each directory.open_requests as entry}<option value={entry.id}>{entry.title}</option>{/each}
              </select>
            </label><button disabled={busy}>Create supplier invitation</button>
          </form>
          {#if invite}<a href={invite.url} target="_blank" rel="noopener noreferrer">
              Open private supplier invitation
            </a>{/if}
        {/if}
      </section>
      {#if provider.balances.length}<section class="d-panel">
          <h2>Observed service payments</h2>
          {#each provider.balances as balance}<Pairs
              rows={[
                ['Earned', amount(balance.earned_raw)],
                ['Paid', amount(balance.paid_raw)],
                ['Claimable', amount(balance.due_raw)],
                ['Matched transfers', amount(balance.matched_transfer_raw)],
                ['Paid to commercial signer', amount(balance.paid_to_commercial_wallet_raw)],
                ['Quote token', short(balance.quote_token)],
              ]}
            />{/each}
        </section>{/if}
      <section class="d-panel">
        <h2>Offers and service record</h2>
        <div class="d-stack d-list">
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
          {#each provider.mandates as entry}<details>
              <summary>Agreement {entry.agreement_id} · {entry.commission_title}</summary><Pairs
                rows={[
                  ['Role', pretty(entry.slot)],
                  ['Recipient', entry.recipient],
                  ['Paid', amount(entry.paid_raw)],
                  ['Claimable', amount(entry.claimable_raw)],
                  ['Receipt match', entry.receipt_matches ? 'Matched' : 'Review required'],
                ]}
              />{#each entry.transfers as receipt}<a
                  href={url('activity', { id: entry.commission_id, tx: receipt.tx_hash })}
                >
                  {amount(receipt.amount_raw)} dUSD · {short(receipt.tx_hash)}
                </a>{/each}
            </details>{/each}
          {#each provider.operations as entry}<a
              href={url('activity', { id: entry.commission_id, tx: entry.hash })}
            >
              Verified operation · {entry.commission_title} · block {entry.block}
            </a>{/each}
        </div>
      </section>
    </div>{/if}
</div>
