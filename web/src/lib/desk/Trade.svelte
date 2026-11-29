<script>
  import { onMount } from 'svelte';
  import Pairs from './Pairs.svelte';
  import { carryWorkspaceSource } from '#lib/workspace-navigation.mjs';
  import {
    amount,
    api,
    download,
    fields,
    raw,
    readDraft,
    saveDraft,
    short,
    textDate,
    url,
  } from './client.js';

  let { params, walletMode = false } = $props();
  let catalog = $state(null);
  let market = $state(null);
  let query = $state('');
  let availability = $state('all');
  let direction = $state('asset_to_quote');
  let size = $state('');
  let floor = $state('');
  let ticket = $state(null);
  let trade = $state(null);
  let depth = $state([]);
  let address = $state('');
  let wallet = $state(null);
  let intent = $state(null);
  let busy = $state(false);
  let message = $state('');
  let bad = $state(false);
  const id = $derived(params.get('id'));
  const source = $derived(carryWorkspaceSource(params, walletMode ? 'wallet' : 'trader'));
  const from = $derived(direction === 'asset_to_quote' ? market?.symbol : market?.quote_symbol);
  const to = $derived(direction === 'asset_to_quote' ? market?.quote_symbol : market?.symbol);
  const filtered = $derived(
    (catalog?.markets || []).filter(
      (entry) =>
        (availability === 'all' || entry.open === (availability === 'open')) &&
        [entry.title, entry.symbol, entry.pool_id].some((value) =>
          value?.toLowerCase().includes(query.trim().toLowerCase()),
        ),
    ),
  );
  const symbol = (unit) => (unit === 'asset' ? market?.symbol : market?.quote_symbol);
  const refusal = (ticket) =>
    ticket.code === 'OUTFLOW_LIMIT'
      ? 'This order exceeds the remaining net quote outflow allowance.'
      : ticket.reason || 'The pool refused this request.';

  async function run(task, pending = '', success = '') {
    if (busy) return;
    busy = true;
    bad = false;
    message = pending;
    try {
      await task();
      message = success;
    } catch (err) {
      message = err.message;
      bad = true;
    } finally {
      busy = false;
    }
  }
  async function load(reset = false) {
    if (id) {
      market = await api('trader-market', { params: { id } });
      if (reset) {
        size = amount(market.suggested_amount, false);
        direction = walletMode ? 'quote_to_asset' : 'asset_to_quote';
        restoreOrder();
      }
    } else catalog = await api('trader-markets');
  }
  function setQuote(quote) {
    ticket = quote;
    floor = amount(quote.amount_out, false);
  }
  function restoreOrder() {
    if (walletMode) return;
    const saved = readDraft(`daiboon.trader.${id}`);
    if (saved) {
      direction = saved.ticket.input_token === 'asset' ? 'asset_to_quote' : 'quote_to_asset';
      size = amount(saved.ticket.amount, false);
      setQuote(saved.ticket);
      floor = amount(saved.floor, false);
    }
  }
  onMount(() => run(() => load(true), 'Loading markets…'));

  function clearPreview() {
    ticket = null;
    depth = [];
    intent = null;
    trade = null;
  }
  function quote(event) {
    event.preventDefault();
    return run(async () => {
      clearPreview();
      const result = await api('trader-quote', { body: { id, direction, amount: raw(size, true) } });
      if (result.status !== 'quoted') throw new Error(refusal(result));
      setQuote(result);
    }, 'Simulating this customer order…');
  }
  function checkDepth() {
    return run(async () => {
      const target = BigInt(raw(size, true));
      const sizes = [
        ...new Set([target / 2n || 1n, target, target * 2n].filter((value) => value < 2n ** 96n)),
      ];
      const results = [];
      for (const amount of sizes)
        results.push(await api('trader-quote', { body: { id, direction, amount: String(amount) } }));
      depth = results;
    }, 'Checking each size against the pool…');
  }
  function settle(event) {
    event.preventDefault();
    return run(
      async () => {
        const next = raw(floor, true);
        if (BigInt(next) > BigInt(ticket.amount_out))
          throw new Error('The minimum exceeds the available quote.');
        const key = `daiboon.trader.${id}`;
        const saved = readDraft(key);
        if (saved?.ticket.id === ticket.id && saved.floor !== next)
          throw new Error('Retry this order with the minimum from the original submission.');
        saveDraft(key, { ticket, floor: next });
        const result = await api('trader-order', { body: { quote_id: ticket.id, minimum_out: next } });
        saveDraft(key, null);
        ticket = null;
        await load();
        if (result.status !== 'filled') throw new Error(refusal(result));
        trade = result;
      },
      'Settling the order and checking both wallet transfers…',
      'Customer order settled.',
    );
  }
  async function sendWallet(action, extra = {}) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address.trim())) throw new Error('Enter the public test wallet address.');
    return api(`customer-wallet/${action}`, { body: { id, wallet: address.trim(), ...extra } });
  }
  async function packet(file) {
    if (!(file instanceof File) || !file.size || file.size > 24000)
      throw new Error('Select the small JSON packet produced by your offline signer.');
    const data = JSON.parse(await file.text());
    if (data.wallet?.toLowerCase() !== wallet.customer.toLowerCase())
      throw new Error('This signed packet belongs to a different wallet.');
    return data;
  }
  function connect(event) {
    event.preventDefault();
    return run(async () => {
      clearPreview();
      wallet = await sendWallet('state');
    }, 'Reading the selected wallet…');
  }
  function fund(event) {
    const data = fields(event);
    return run(
      async () => {
        const signed = await packet(data.faucet);
        await sendWallet('fund', { signature: signed.signature });
        wallet = await sendWallet('state');
      },
      'Verifying the faucet signature…',
      'Private test wallet funded.',
    );
  }
  function prepareWallet(event) {
    event.preventDefault();
    return run(
      async () => {
        intent = null;
        const order = { direction, amount: raw(size, true) };
        if (floor.trim()) order.minimum_out = raw(floor, true);
        intent = await sendWallet('prepare', order);
      },
      'Simulating the wallet transaction…',
      'Review the ticket on your signer.',
    );
  }
  function submitWallet(event) {
    const data = fields(event);
    return run(async () => {
      const signed = await packet(data.signed);
      if (intent && signed.intent_id !== intent.id)
        throw new Error('Choose the signed packet for this preparation.');
      trade = await sendWallet('submit', {
        intent_id: signed.intent_id,
        raw_transaction: signed.raw_transaction,
      });
      intent = null;
      wallet = await sendWallet('state');
    }, 'Relaying the signed transaction and checking the receipt…');
  }
</script>

<header class="d-head">
  <div>

    <h1>{walletMode ? 'Trade with your wallet' : market?.title || 'Market trading'}</h1>
    <p>
      {walletMode
        ? 'Prepare a private-chain trade and sign the exact transaction in your own wallet.'
        : market?.objective ||
          'Find a commissioned market and check the live quote before placing a test order.'}
    </p>
  </div>
  {#if id}<a class="d-btn d-secondary" href={url('trade', walletMode ? { id, ...source } : source)}>
      {walletMode ? 'Back to market' : 'All markets'}
    </a>{/if}
</header>
{#if message}<p class="d-notice" data-error={bad} role={bad ? 'alert' : 'status'}>{message}</p>{/if}
{#if !id}
  <section class="d-panel">
    <div class="d-row d-between">
      <h2>Market directory</h2>
      <button class="d-secondary" onclick={() => run(load)} disabled={busy}>Refresh</button>
    </div>
    <div class="d-fields">
      <label>
        Search market<input type="search" bind:value={query} placeholder="Market, symbol, or pool ID" />
      </label><label>
        Availability<select bind:value={availability}>
          <option value="all">All markets</option><option value="open">Open</option><option value="closed">
            Unavailable
          </option>
        </select>
      </label>
    </div>
    <div class="d-stack d-list">
      {#each filtered as entry (entry.id)}<article class="d-row d-between">
          <div>
            <h3><a href={url('trade', { id: entry.id, ...source })}>{entry.title}</a></h3>
            <small>{entry.symbol} / {entry.quote_symbol || 'dUSD'} · {short(entry.pool_id)}</small>
          </div>
          <span class="d-pill" data-tone={entry.open ? 'active' : 'outage'}>
            {entry.open ? 'Open' : 'Unavailable'}
          </span>
        </article>{:else}<p class="d-empty">
          {catalog ? 'No markets match this selection.' : 'Loading the market directory…'}
        </p>{/each}
    </div>
  </section>
{:else if market}
  <div class="d-split">
    <div class="d-stack">
      {#if walletMode}
        <section class="d-panel">
          <div class="d-row d-between">
            <h2>Customer wallet</h2>
            <a href="/api/customer-wallet.zip" download>Download customer wallet kit</a>
          </div>
          <form onsubmit={connect}>
            <label>
              Public test wallet address<input
                bind:value={address}
                oninput={() => {
                  wallet = null;
                  clearPreview();
                }}
                pattern={'0x[0-9a-fA-F]{40}'}
                required
                spellcheck="false"
                placeholder="0x…"
              />
            </label><button disabled={busy}>Load customer wallet</button>
          </form>
          {#if wallet}<Pairs
              rows={[
                [market.symbol, amount(wallet.balances.asset)],
                [market.quote_symbol, amount(wallet.balances.quote)],
                ['Private test ETH · wei', wallet.balances.gas_wei],
                ['Asset router allowance', amount(wallet.balances.asset_allowance)],
                ['Quote router allowance', amount(wallet.balances.quote_allowance)],
                ['Chain', wallet.chainId],
              ]}
            /><button class="d-secondary" onclick={() => download('market.json', wallet)}>
              Download market descriptor
            </button>{/if}
        </section>
        {#if wallet && !wallet.funded}<section class="d-panel">
            <h2>Fund the private test wallet</h2>
            <p>Use the offline signer to sign the grant request for this address.</p>
            <form onsubmit={fund}>
              <label>
                Signed faucet JSON<input type="file" name="faucet" accept=".json,application/json" required />
              </label><button disabled={busy}>Request test funds</button>
            </form>
          </section>{/if}
        {#if wallet}<section class="d-panel">
            <h2>Prepare a wallet transaction</h2>
            <form onsubmit={prepareWallet} oninput={clearPreview}>
              <div class="d-fields">
                <label>
                  Direction<select bind:value={direction}>
                    <option value="quote_to_asset">Buy {market.symbol}</option><option value="asset_to_quote">
                      Sell {market.symbol}
                    </option>
                  </select>
                </label><label>
                  Exact input · {from}<input bind:value={size} inputmode="decimal" required />
                </label><label class="d-wide">
                  Minimum output · {to} · optional<input bind:value={floor} inputmode="decimal" />
                </label>
              </div>
              <button disabled={busy}>Prepare wallet transaction</button>
            </form>
            {#if intent}<h3>{intent.step === 'approve' ? 'Approve exact input' : 'Sign the swap'}</h3>
              <Pairs
                rows={[
                  ['Exact amount', amount(intent.amount)],
                  ['Expected output', amount(intent.output)],
                  ['Minimum output', amount(intent.minimum)],
                ]}
              /><button class="d-secondary" onclick={() => download('ticket.json', intent)}>
                Download signing ticket
              </button>
              <details>
                <summary>Offline signing command</summary>
                <pre>node customer.mjs sign --wallet customer.json --market market.json --ticket ticket.json --side {intent.direction ===
                  'quoteIn'
                    ? 'buy'
                    : 'sell'} --step {intent.step} --amount {intent.amount}{intent.minimum
                    ? ` --minimum ${intent.minimum}`
                    : ''} --out signed-{intent.id}.json</pre>
              </details>{/if}
            <form onsubmit={submitWallet}>
              <label>
                Signed transaction packet<input
                  name="signed"
                  type="file"
                  accept=".json,application/json"
                  required
                />
              </label><button class="d-secondary" disabled={busy}>Relay signed transaction</button>
            </form>
            {#if trade}<p class="d-notice">
                {trade.status === 'approved'
                  ? 'Exact allowance confirmed. Prepare the swap using the approved amount.'
                  : 'Wallet transfer verified.'} <code>{trade.tx_hash}</code>
              </p>{/if}
          </section>{/if}
      {:else}
        <section class="d-panel">
          <div class="d-row d-between">
            <h2>Order ticket</h2>
            <span class="d-pill" data-tone={market.open ? 'active' : 'outage'}>
              {market.open ? 'Open' : 'Unavailable'}
            </span>
          </div>
          {#if market.reason}<p class="d-muted">{market.reason}</p>{/if}
          <form onsubmit={quote} oninput={clearPreview} inert={busy}>
            <div class="d-fields">
              <label>
                Direction<select bind:value={direction}>
                  <option value="asset_to_quote">Sell {market.symbol}</option><option value="quote_to_asset">
                    Buy {market.symbol}
                  </option>
                </select>
              </label><label>
                Exact input · {from}<input bind:value={size} inputmode="decimal" required />
              </label>
            </div>
            <small>
              Example wallet · {amount(market.wallet?.[direction === 'asset_to_quote' ? 'asset' : 'quote'])}
              {from} available
            </small>
            <div class="d-row">
              <button disabled={busy || !market.open || !market.connected}>Request live quote</button><button
                type="button"
                class="d-secondary"
                onclick={checkDepth}
                disabled={busy || !market.open || !market.connected}
              >
                Check depth
              </button>
            </div>
          </form>
          {#if depth.length}<div class="d-stack d-list">
              {#each depth as item}<div class="d-row d-between">
                  <span>{amount(item.amount)} {from}</span>{#if item.status === 'quoted'}<button
                      class="d-secondary"
                      onclick={() => {
                        size = amount(item.amount, false);
                        setQuote(item);
                      }}
                    >
                      {amount(item.amount_out)}
                      {to} · Use quote
                    </button>{:else}<small>{refusal(item)}</small>{/if}
                </div>{/each}
            </div>{/if}
          {#if ticket}<form onsubmit={settle}>
              <div class="d-metric">
                <strong>{amount(ticket.amount_out)} {to}</strong><span>
                  Quoted at block {ticket.block} · expires {textDate(ticket.expires_at)}
                </span>
              </div>
              <label>
                Minimum output · {to}<input bind:value={floor} inputmode="decimal" required />
              </label><button disabled={busy}>Settle test order</button>
            </form>{/if}
          {#if trade}<div class="d-note">
              <h3>Verified transfer</h3>
              <p>
                {amount(trade.input_debited)}
                {symbol(trade.input_token)} debited · {amount(trade.output_credited)}
                {symbol(trade.output_token)} credited
              </p>
              <button class="d-secondary" onclick={() => download(`trade-${trade.tx_hash}.json`, trade)}>
                Download receipt
              </button>
            </div>{/if}
        </section>
      {/if}
      {#if !walletMode || wallet}<section class="d-panel">
          <h2>Recorded customer orders</h2>
          <div class="d-stack d-list">
            {#each (walletMode ? wallet?.orders : market.orders) || [] as order (order.tx_hash)}<details>
                <summary>
                  {amount(order.amount_in)}
                  {symbol(order.input_token)} for {amount(order.amount_out)}
                  {symbol(order.output_token)} · block {order.block}
                </summary>
                <pre>{JSON.stringify(order, null, 2)}</pre>
                <button class="d-secondary" onclick={() => download(`trade-${order.tx_hash}.json`, order)}>
                  Save receipt
                </button>
              </details>{:else}<p class="d-empty">No settled orders in this view.</p>{/each}
            {#if !walletMode}{#each market.quote_refusals || [] as entry}<p class="d-muted">
                  Quote refused · {refusal(entry)}
                </p>{/each}{#each market.attempts || [] as entry}<p class="d-muted">
                  {entry.status === 'pending' ? 'Pending order' : 'Refused order'} · {entry.reason ||
                    entry.order_id}
                </p>{/each}{/if}
          </div>
        </section>{/if}
    </div>
    <aside class="d-panel">
      <h2>Market details</h2>
      <Pairs
        rows={[
          ['Pair', `${market.symbol} / ${market.quote_symbol}`],
          ['Recorded block', market.block],
          ['Swap fee', market.lp_fee == null ? '—' : `${market.lp_fee / 10000}%`],
          ['Remaining quote outflow', `${amount(market.remaining_outflow)} ${market.quote_symbol}`],
          ['Pool ID', market.pool_id],
          ['Router', market.router],
        ]}
      />
      {#if !walletMode}<a class="d-btn d-secondary" href={url('wallet', { id, ...source })}>
          Use an independent wallet
        </a>{/if}<button class="d-secondary" onclick={() => run(load)} disabled={busy}>Refresh market</button>
    </aside>
  </div>
{/if}
