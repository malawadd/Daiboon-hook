<script>
  import { onMount } from 'svelte';
  import Pairs from './Pairs.svelte';
  import ServiceCheck from './ServiceCheck.svelte';
  import Workflow from './Workflow.svelte';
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
  let originalFloor = $state('');
  let ticket = $state(null);
  let capOption = $state(null);
  let walletCapOrder = $state(null);
  let partialFloor = $state('');
  let quoteContext = $state(null);
  let trade = $state(null);
  let depth = $state([]);
  let address = $state('');
  let wallet = $state(null);
  let intent = $state(null);
  let approval = $state(null);
  let walletDetails = $state(null);
  let signedPacket = $state(null);
  let relaying = $state(false);
  let hydrated = $state(false);
  let receiptId = $state('');
  let busy = $state(false);
  let message = $state('');
  let bad = $state(false);
  const id = $derived(params.get('id'));
  const pairFields = ['network', 'token_in', 'token_out'];
  const pair = $derived(pairFields.some(key => params.has(key))
    ? Object.fromEntries(pairFields.map(key => [key, (params.get(key) || '').toLowerCase()])) : null);
  const source = $derived(carryWorkspaceSource(params, walletMode ? 'wallet' : 'trader'));
  const section = $derived(walletMode ? 'wallet' : 'trade');
  const draftKey = $derived(`daiboon.order-controls.${id}`);
  const from = $derived(direction === 'asset_to_quote' ? market?.symbol : market?.quote_symbol);
  const to = $derived(direction === 'asset_to_quote' ? market?.quote_symbol : market?.symbol);
  const recipient = $derived(walletMode ? wallet?.customer : market?.wallet?.address);
  const marketPair = $derived(market ? {
    network: market.network,
    token_in: direction === 'asset_to_quote' ? market.asset : market.quote_token,
    token_out: direction === 'asset_to_quote' ? market.quote_token : market.asset,
  } : {});
  const quoteSelection = $derived(pair && market
    ? { ...marketPair, id, pool_id: market.pool_id }
    : { id, direction });
  const selectedReceipt = $derived(
    receiptId && ((trade?.tx_hash === receiptId && trade.status === 'filled' && trade) ||
      (walletMode ? wallet?.orders : market?.orders)?.find((entry) => entry.tx_hash === receiptId)),
  );
  const receiptView = $derived(Boolean(params.get('receipt') && selectedReceipt));
  const walletStages = [
    { label: 'Wallet' }, { label: 'Approval' }, { label: 'Prepare swap' }, { label: 'Sign' },
    { label: 'Relay' }, { label: 'Verify receipt' },
  ];
  const walletStep = $derived.by(() => {
    if (trade?.status === 'filled' || selectedReceipt) return 6;
    if (!wallet) return 0;
    if (intent?.step === 'approve') return 1;
    if (relaying || signedPacket) return 4;
    if (intent?.step === 'swap' || approval) return intent ? 3 : 2;
    return 1;
  });
  const walletNext = $derived.by(() => {
    if (relaying) return 'The local relay is checking the signed packet and its private-chain receipt.';
    if (trade?.status === 'filled' || selectedReceipt) return 'Review the confirmed order and both token movements.';
    if (!market?.open && market?.reason) return market.reason;
    if (!wallet) return 'Load the public address controlled by your offline signer.';
    if (signedPacket) return 'Relay the signed packet for verification and broadcast.';
    if (intent) return 'Sign the downloaded ticket offline, then attach the signed packet.';
    if (approval && walletCapOrder) return 'Prepare the approved smaller sale again to check the allowance at the new block.';
    if (approval) return 'Prepare a fresh swap using the same input and minimum.';
    if (!wallet.funded) return 'Sign the faucet request with the customer wallet to obtain synthetic funds.';
    return 'Prepare the order. The router needs an exact allowance for the input token.';
  });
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
    ticket.cap_option_code === 'BELOW_ORIGINAL_RATE'
      ? 'The cap blocked the full sale. No smaller quote met your original minimum rate.'
      : ticket.code === 'OUTFLOW_LIMIT'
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
    if (pair && (pairFields.some(key => params.getAll(key).length !== 1)
      || !/^0x[0-9a-f]{64}$/.test(pair.network)
      || ![pair.token_in, pair.token_out].every(token => /^0x[0-9a-f]{40}$/.test(token) && BigInt(token) > 0n)
      || pair.token_in === pair.token_out)) throw new Error('This pair link needs a network identity and two different token contract addresses.');
    if (id) {
      const selected = await api('trader-market', { params: { id } });
      const linkedDirection = pair && pair.token_in === selected.asset.toLowerCase() ? 'asset_to_quote' : 'quote_to_asset';
      if (pair) {
        const [input, output] = linkedDirection === 'asset_to_quote'
          ? [selected.asset, selected.quote_token] : [selected.quote_token, selected.asset];
        if (selected.network.toLowerCase() !== pair.network || input.toLowerCase() !== pair.token_in ||
            output.toLowerCase() !== pair.token_out) {
          market = null;
          hydrated = false;
          throw new Error('This market does not serve the network and token pair in the link.');
        }
      }
      market = selected;
      if (reset) {
        size = amount(market.suggested_amount, false);
        direction = pair ? linkedDirection : walletMode ? 'quote_to_asset' : 'asset_to_quote';
        const prior = readDraft(draftKey);
        if (prior?.pool === market.pool_id && prior.network === market.network && (!pair || prior.direction === linkedDirection)) {
          if (['asset_to_quote', 'quote_to_asset'].includes(prior.direction)) direction = prior.direction;
          if (typeof prior.size === 'string') size = prior.size;
          if (typeof prior.floor === 'string') floor = prior.floor;
          if (typeof prior.originalFloor === 'string') originalFloor = prior.originalFloor;
          if (prior.ticket?.pool_id === market.pool_id &&
              prior.ticket.input_token === (direction === 'asset_to_quote' ? 'asset' : 'quote')) ticket = prior.ticket;
          quoteContext = prior.quoteContext ?? prior.ticket ?? null;
          if (/^0x[0-9a-fA-F]{40}$/.test(prior.address || '')) address = prior.address;
          if (prior.walletDetails?.recipient?.toLowerCase() === address.toLowerCase()) walletDetails = prior.walletDetails;
        }
        const pending = readDraft(`daiboon.trader.${id}`);
        if (!walletMode && pending?.ticket?.pool_id === market.pool_id &&
          (!pair || pending.ticket.input_token === (linkedDirection === 'asset_to_quote' ? 'asset' : 'quote'))) {
          direction = pending.ticket.input_token === 'asset' ? 'asset_to_quote' : 'quote_to_asset';
          size = amount(pending.ticket.amount, false);
          setQuote(pending.ticket);
          floor = amount(pending.floor, false);
        }
        const requestedReceipt = params.get('receipt');
        if (/^0x[0-9a-fA-F]{64}$/.test(requestedReceipt || '')) receiptId = requestedReceipt;
        hydrated = true;
        if (walletMode && address) wallet = await sendWallet('state');
      }
    } else catalog = await api('trader-markets', { params: pair || {} });
  }
  function setQuote(quote) {
    ticket = quote;
    quoteContext = quote;
    floor = amount(quote.cap_authorization?.minimum_out ?? quote.amount_out, false);
  }
  onMount(() => run(() => load(true), 'Loading markets…'));
  $effect(() => {
    if (hydrated && market) saveDraft(draftKey, {
      pool: market.pool_id, network: market.network, direction, size, floor, originalFloor, ticket, quoteContext, address, walletDetails,
    });
  });

  function clearPreview() {
    capOption = null;
    walletCapOrder = null;
    partialFloor = '';
    ticket = null;
    quoteContext = null;
    depth = [];
    intent = null;
    signedPacket = null;
    approval = null;
    walletDetails = null;
    trade = null;
    receiptId = '';
  }
  function reviseInput() {
    clearPreview();
    floor = '';
    originalFloor = '';
  }
  function reviseOriginalFloor() {
    clearPreview();
    floor = '';
  }
  function reviseMinimum() {
    capOption = null;
    walletCapOrder = null;
    intent = null;
    signedPacket = null;
    trade = null;
    walletDetails = null;
    receiptId = '';
  }
  function quote(event) {
    event.preventDefault();
    return run(async () => {
      clearPreview();
      const originalMinimum = direction === 'asset_to_quote' && originalFloor.trim() ? raw(originalFloor, true) : undefined;
      const result = await api('trader-quote', { body: { ...quoteSelection, amount: raw(size, true), original_minimum_out: originalMinimum } });
      if (result.cap_option) { showCap(result, originalMinimum); return; }
      if (result.status !== 'quoted') throw new Error(refusal(result));
      setQuote(result);
      if (originalMinimum) floor = amount(originalMinimum, false);
    }, 'Simulating this customer order…');
  }
  function showCap(result, originalMinimum) {
    if (result.cap_option.original_minimum_out !== originalMinimum) throw new Error('The smaller quote differs from your original minimum.');
    capOption = { ...result.cap_option, requested: raw(size, true) };
    partialFloor = capOption.minimum_out ? amount(capOption.minimum_out, false) : '';
    if (walletMode && floor.trim()) {
      const input = BigInt(capOption.requested);
      const minimum = BigInt(raw(floor,true)) * BigInt(capOption.amount);
      partialFloor = amount((minimum + input - 1n) / input,false);
    }
    ticket = null;
    quoteContext = null;
  }
  function authorizePartial(event) {
    event.preventDefault();
    return run(async () => {
      if (!capOption || raw(size,true) !== capOption.requested) throw new Error('Request a fresh quote for this sale.');
      const minimum = raw(partialFloor,true);
      if (BigInt(minimum) > BigInt(capOption.amount_out)) throw new Error('Your minimum exceeds the quoted proceeds.');
      if (capOption.minimum_out && BigInt(minimum) < BigInt(capOption.minimum_out)) {
        throw new Error('Set a minimum at or above your original rate for this smaller sale.');
      }
      const order = {amount:capOption.amount, requested_amount:capOption.requested,
        minimum_out:minimum, source_block_hash:capOption.block_hash, original_minimum_out:capOption.original_minimum_out};
      if (walletMode) {
        await walletTicket({direction,...order});
        walletCapOrder = { ...order, wallet: wallet.customer };
      }
      else {
        const reduced = await api('trader-quote',{body:{...quoteSelection,...order}});
        if (reduced.status !== 'quoted') throw new Error(refusal(reduced));
        if (reduced.amount !== order.amount || reduced.cap_authorization?.minimum_out !== minimum ||
          reduced.cap_authorization?.original_minimum_out !== order.original_minimum_out)
          throw new Error('The refreshed ticket differs from your authorized partial sale.');
        size = amount(reduced.amount,false);
        originalFloor = '';
        setQuote(reduced);
      }
      capOption = null;
    },'Checking the smaller sale against the current allowance…');
  }
  function checkDepth() {
    return run(async () => {
      const target = BigInt(raw(size, true));
      const sizes = [
        ...new Set([target / 2n || 1n, target, target * 2n].filter((value) => value < 2n ** 96n)),
      ];
      const results = [];
      for (const amount of sizes)
        results.push(await api('trader-quote', { body: { ...quoteSelection, amount: String(amount) } }));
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
        if (result.status !== 'filled') throw new Error(refusal(result));
        trade = result;
        market = { ...market, orders: [result, ...market.orders.filter((row) => row.tx_hash !== result.tx_hash)] };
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
      intent = null;
      signedPacket = null;
      approval = null;
      capOption = null;
      walletCapOrder = null;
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
  async function walletTicket(order) {
    const prepared = await sendWallet('prepare', order);
    const { reviewWalletTicket } = await import('./wallet-order-review.mjs');
    const encodedMinimum = reviewWalletTicket(prepared, wallet, order);
    intent = prepared;
    if (intent.step === 'swap') {
      if (!order.requested_amount) floor = amount(encodedMinimum, false);
      walletDetails = { recipient: intent.customer, expires: intent.expiresAt, deadline: intent.deadline,
        block: intent.sourceNumber, intent: intent.id, encodedMinimum };
    }
  }
  function prepareWallet(event) {
    event.preventDefault();
    return run(
      async () => {
        intent = null;
        signedPacket = null;
        capOption = null;
        const order = { direction, amount: raw(size, true) };
        if (floor.trim()) order.minimum_out = raw(floor, true);
        if (direction === 'asset_to_quote') {
          const preview = await api('trader-quote',{body:{...quoteSelection,amount:order.amount,wallet:wallet.customer,
            original_minimum_out:order.minimum_out}});
          if (preview.cap_option) {
            const accepted = walletCapOrder;
            if (accepted?.wallet === wallet.customer && accepted.requested_amount === order.amount
                && accepted.original_minimum_out === order.minimum_out
                && accepted.amount === preview.cap_option.amount
                && BigInt(accepted.minimum_out) <= BigInt(preview.cap_option.amount_out)) {
              const refreshed = {amount:accepted.amount, requested_amount:accepted.requested_amount,
                minimum_out:accepted.minimum_out, source_block_hash:preview.cap_option.block_hash,
                original_minimum_out:accepted.original_minimum_out};
              await walletTicket({direction,...refreshed});
              walletCapOrder = { ...refreshed, wallet: wallet.customer };
            } else {
              walletCapOrder = null;
              showCap(preview, order.minimum_out);
            }
            return;
          }
          if (preview.status === 'refused') throw new Error(refusal(preview));
          if (walletCapOrder) {
            walletCapOrder = null;
            throw new Error('The original sale now fits. Review its input and minimum before preparing it.');
          }
        }
        await walletTicket(order);
      },
      'Simulating the wallet transaction…',
    );
  }
  function downloadReceipt(order) {
    const signing = walletMode && walletDetails?.hash === order.tx_hash
      ? { signing_ticket_expiry: walletDetails.expires, signed_swap_deadline: walletDetails.deadline }
      : {};
    download(`trade-${order.tx_hash}.json`, { ...order, ...signing });
  }
  function selectSigned(event) {
    const file = event.currentTarget.files[0];
    signedPacket = null;
    if (!file) return;
    return run(async () => {
      const signed = await packet(file);
      if (!intent || signed.intent_id !== intent.id)
        throw new Error('Choose the signed packet for this preparation.');
      if (!/^0x(?:[0-9a-fA-F]{2}){1,3200}$/.test(signed.raw_transaction || ''))
        throw new Error('Choose a packet containing a signed transaction.');
      signedPacket = signed;
    }, 'Reading the signed packet…', 'Signed packet attached. The local relay will verify the signature.');
  }
  function submitWallet(event) {
    event.preventDefault();
    return run(async () => {
      if (!signedPacket || !intent) throw new Error('Attach the signed packet for this preparation.');
      relaying = true;
      try {
        const result = await sendWallet('submit', {
          intent_id: signedPacket.intent_id,
          raw_transaction: signedPacket.raw_transaction,
        });
        intent = null;
        signedPacket = null;
        wallet = { ...wallet, balances: result.balances ?? wallet.balances };
        if (result.status === 'approved') {
          approval = result;
        } else {
          walletCapOrder = null;
          trade = result;
          receiptId = result.tx_hash;
          if (walletDetails?.intent === result.order_id) walletDetails = { ...walletDetails, hash: result.tx_hash };
          wallet = { ...wallet, orders: [result, ...(wallet.orders || []).filter((row) => row.tx_hash !== result.tx_hash)] };
        }
      } finally {
        relaying = false;
      }
    }, 'Relaying the signed transaction and checking the receipt…');
  }
</script>

{#snippet capOffer()}
  {#if capOption}
    <form class="cap-offer" onsubmit={authorizePartial} aria-label="Review a smaller sale">
      <h3>Part of your sale fits the issuer’s allowance</h3>
      <p>Sell <strong>{amount(capOption.amount)} {from}</strong> for approximately <strong>{amount(capOption.amount_out)} {to}</strong>.
        You keep {amount(capOption.unfilled_amount)} {from} in your wallet.</p>
      <small>Remaining allowance at block {capOption.block} · {amount(capOption.remaining_outflow)} {to}</small>
      {#if capOption.minimum_out}<small>The minimum that preserves your original rate is {amount(capOption.minimum_out)} {to}.</small>{/if}
      <label>Minimum {to} you accept for this smaller sale<input required bind:value={partialFloor} inputmode="decimal" /></label>
      <div class="d-row"><button disabled={busy}>{walletMode ? 'Prepare smaller sale for signing' : 'Quote this smaller sale'}</button>
        <button type="button" class="d-secondary" disabled={busy} onclick={() => {capOption = null; partialFloor = '';}}>Keep original order</button></div>
    </form>
  {/if}
{/snippet}

<header class="d-head">
  <div>

    <h1>{receiptView ? 'Order receipt' : walletMode ? 'Trade with your wallet' : market?.title || 'Market trading'}</h1>
    <p>
      {receiptView ? market.title : walletMode
        ? 'Prepare a private-chain trade and sign the exact transaction in your own wallet.'
        : market?.objective ||
          'Find a commissioned market and check the live quote before placing a test order.'}
    </p>
  </div>
  {#if id}<div class="d-row">
      {#if walletMode}<a class="d-btn d-secondary" href={url('trade', { id, ...(pair && marketPair), ...source })}>Back to market</a>{/if}
      <a class="d-btn d-secondary" href={url('history',{id,wallet:walletMode ? wallet?.customer : undefined})}>Explore order history</a>
      <a class="d-btn d-secondary" href={url(section, source)}>All markets</a>
    </div>{/if}
</header>
{#if message}<p class="d-notice" data-error={bad} role={bad ? 'alert' : 'status'}>{message}</p>{/if}
{#if !id}
  <section class="d-panel">
    <div class="d-row d-between">
      <h2>{pair ? 'Open markets for this pair' : 'Market directory'}</h2>
      <button class="d-secondary" onclick={() => run(load)} disabled={busy}>Refresh</button>
    </div>
    {#if pair}
      <p><code title={pair.token_in}>{short(pair.token_in)}</code> → <code title={pair.token_out}>{short(pair.token_out)}</code>
        · <a href={url(section, source)}>View all markets</a></p>
    {:else}<div class="d-fields">
      <label>
        Search market<input data-tour="desk-trade-search" type="search" bind:value={query} placeholder="Market, symbol, or pool ID" />
      </label><label>
        Availability<select bind:value={availability}>
          <option value="all">All markets</option><option value="open">Open</option><option value="closed">
            Unavailable
          </option>
        </select>
      </label>
    </div>{/if}
    <div class="d-stack d-list">
      {#each filtered as entry (entry.id)}<article class="d-row d-between">
          <div>
            <h3><a href={url(section, { id: entry.id, ...pair, ...source })}>{entry.title}</a></h3>
            <small>{entry.symbol} / {entry.quote_symbol || 'dUSD'} · {short(entry.pool_id)}</small>
          </div>
          <span class="d-pill" data-tone={entry.open ? 'active' : 'outage'}>
            {entry.open ? 'Open' : 'Unavailable'}
          </span>
        </article>{:else}<p class="d-empty">
          {bad ? '' : catalog ? (pair ? 'No open market serves this pair on this network.' : 'No markets match this selection.') : 'Loading the market directory…'}
        </p>{/each}
    </div>
  </section>
{:else if market}
  {#if !receiptView}
  {#if receiptId && walletMode && !wallet && !busy}<p class="d-notice">Load the public address that signed this order to open its receipt.</p>{/if}
  {#if receiptId && !busy && (!walletMode || wallet) && !selectedReceipt}<p class="d-notice" role="status">There is no confirmed order with this hash in the selected market and wallet history.</p>{/if}
  {#if walletMode}
    <Workflow title="Independent wallet order" stages={walletStages} current={walletStep} next={walletNext} owner="Private chain" />
  {:else}
    <Workflow title="Example wallet order" stages={[{ label: 'Quote' }, { label: 'Set minimum' }, { label: 'Verify receipt' }]}
      current={trade || selectedReceipt ? 3 : ticket ? 1 : 0}
      next={trade || selectedReceipt ? 'Review the exact debit and credit.' : ticket ? 'Review the quote and choose the minimum to settle.' : 'Choose which token to spend and request a live quote.'} />
  {/if}
  {/if}
  <div class="d-split" class:receipt-only={receiptView}>
    <div class="d-stack">
      {#if !receiptView}
      {#if walletMode}
        <section class="d-panel">
          <div class="d-row d-between">
            <h2>Customer wallet</h2>
            <a href="/api/customer-wallet.zip" download>Download customer wallet kit</a>
          </div>
          <form onsubmit={connect} inert={busy}>
            <label>
              Public test wallet address<input
                bind:value={address}
                oninput={() => {
                  wallet = null;
                  approval = null;
                  reviseMinimum();
                  if (/^0x[0-9a-fA-F]{64}$/.test(params.get('receipt') || '')) receiptId = params.get('receipt');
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
            <form onsubmit={prepareWallet} inert={busy}>
              <div class="d-fields">
                <label>
                  Direction<select bind:value={direction} oninput={reviseInput}>
                    <option value="quote_to_asset">Buy {market.symbol}</option><option value="asset_to_quote">
                      Sell {market.symbol}
                    </option>
                  </select>
                </label><label>
                  Exact input · {from}<input bind:value={size} inputmode="decimal" oninput={reviseInput} required />
                </label><label class="d-wide">
                  Minimum output · {to} · optional<input bind:value={floor} inputmode="decimal" oninput={reviseMinimum} />
                </label>
              </div>
              <p class="d-muted">Recipient <code>{recipient}</code></p>
              {#if quoteContext}<p class="d-muted">Example wallet quote at block {quoteContext.block} · expires {textDate(quoteContext.expires_at)}. Prepare a fresh quote for the independent wallet.</p>{/if}
              {#if walletDetails}<p class="d-muted">Last wallet quote at block {walletDetails.block} · signing ticket expires {textDate(walletDetails.expires)}.</p>{/if}
              <button disabled={busy || !market.open || !market.connected}>Prepare wallet transaction</button>
            </form>
            {@render capOffer()}
            {#if intent}<h3>{intent.step === 'approve' ? 'Approve exact input' : 'Sign the swap'}</h3>
              <Pairs
                rows={[
                  ['Input', `${amount(intent.amount)} ${from}`],
                  ['Unspent original input', intent.cap_authorization ? `${amount(intent.cap_authorization.unfilled_amount)} ${from}` : null],
                  ['Expected output', intent.output == null ? null : `${amount(intent.output)} ${to}`],
                  ['Minimum enforced by the transaction', intent.step === 'swap' ? `${amount(walletDetails.encodedMinimum)} ${to}` : null],
                  ['Minimum for the smaller sale', intent.step === 'approve' && intent.cap_authorization ? `${amount(intent.cap_authorization.minimum_out)} ${to}` : null],
                  ['Recipient', intent.customer],
                  ['Source block', intent.sourceNumber],
                  ['Signing ticket expires', textDate(intent.expiresAt)],
                  ['Swap deadline', intent.step === 'swap' ? textDate(intent.deadline) : null],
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
              </details>
            <form onsubmit={submitWallet} inert={busy}>
              <label>
                Signed transaction packet<input
                  name="signed"
                  type="file"
                  accept=".json,application/json"
                  required
                  onchange={selectSigned}
                />
              </label><button class="d-secondary" disabled={busy || !signedPacket}>Relay signed transaction</button>
            </form>
            {/if}
            {#if approval}<p class="d-notice">Exact allowance confirmed. <code>{approval.tx_hash}</code></p>{/if}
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
          <form onsubmit={quote} inert={busy}>
            <div class="d-fields">
              <label>
                Direction<select bind:value={direction} oninput={reviseInput}>
                  <option value="asset_to_quote">Sell {market.symbol}</option><option value="quote_to_asset">
                    Buy {market.symbol}
                  </option>
                </select>
              </label><label>
                Exact input · {from}<input bind:value={size} inputmode="decimal" oninput={reviseInput} required />
              </label>
              {#if direction === 'asset_to_quote'}<label class="d-wide">
                Minimum for the full sale · {to} · optional<input bind:value={originalFloor} inputmode="decimal" oninput={reviseOriginalFloor} />
              </label>{/if}
            </div>
            <small>
              Example wallet · {amount(market.wallet?.[direction === 'asset_to_quote' ? 'asset' : 'quote'])}
              {from} available
            </small>
            <div class="d-row">
              <button data-tour="desk-trade-quote" disabled={busy || !market.open || !market.connected}>Request live quote</button><button
                type="button"
                class="d-secondary"
                onclick={checkDepth}
                disabled={busy || !market.open || !market.connected}
              >
                Check depth
              </button>
            </div>
          </form>
          {@render capOffer()}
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
          {#if ticket}<form data-tour="desk-trade-quote-result" onsubmit={settle}>
              <div class="d-metric">
                <strong>{amount(ticket.amount_out)} {to}</strong><span>
                  Quoted at block {ticket.block} · expires {textDate(ticket.expires_at)}
                </span>
              </div>
              <p class="d-muted">Recipient <code>{recipient}</code></p>
              {#if ticket.cap_authorization}<p>Authorized sale {amount(ticket.amount)} {from} · {amount(ticket.cap_authorization.unfilled_amount)} {from} stays in your wallet.</p>{/if}
              <label>
                Minimum output · {to}<input bind:value={floor} inputmode="decimal" required readonly={!!ticket.cap_authorization} />
              </label><button disabled={busy}>Settle test order</button>
            </form>{/if}
        </section>
      {/if}
      {/if}
      {#if !walletMode && !receiptView}{#key market.id}<ServiceCheck marketId={market.id} assetSymbol={market.symbol} quoteSymbol={market.quote_symbol} />{/key}{/if}
      {#if trade?.status === 'filled' || selectedReceipt}
        {@const settled = selectedReceipt || trade}
        {@const hasTransfers = settled.input_debited != null && settled.output_credited != null && settled.verified_at_execution === true}
        <section class="d-panel" id="order-receipt" aria-label="Confirmed order receipt">
          <div class="d-row d-between">
            <h2>{hasTransfers ? 'Verified transfer' : 'Recorded order'}</h2><span class="d-pill" data-tone="active">{hasTransfers ? 'Verified at execution' : 'Saved fill'}</span>
          </div>
          <dl class="settled-flow" aria-label={hasTransfers ? 'Verified token movements' : 'Saved order amounts'}>
            <div><dt>{hasTransfers ? 'Input debited' : 'Recorded input'}</dt><dd>{amount(settled.input_debited ?? settled.amount_in)} <small>{symbol(settled.input_token)}</small></dd></div>
            <span aria-hidden="true">→</span>
            <div><dt>{hasTransfers ? 'Output credited' : 'Recorded output'}</dt><dd>{amount(settled.output_credited ?? settled.amount_out)} <small>{symbol(settled.output_token)}</small></dd></div>
          </dl>
          <Pairs rows={[
            ['Minimum output', `${amount(settled.minimum_out)} ${symbol(settled.output_token)}`],
            ...(settled.cap_authorization ? [['Unspent original input', `${amount(settled.cap_authorization.unfilled_amount)} ${symbol(settled.input_token)}`]] : []),
            ['Recipient', settled.recipient || settled.trader],
            ...(walletMode && walletDetails?.hash === settled.tx_hash ? [
              ['Signing ticket expiry', textDate(walletDetails.expires)], ['Signed swap deadline', textDate(walletDetails.deadline)],
            ] : !walletMode && quoteContext?.id === settled.order_id ? [
              ['Quote expiry', textDate(quoteContext.expires_at)], ['Swap deadline', textDate(quoteContext.deadline)],
            ] : []),
            ['Private-chain block', settled.block],
            ['Transaction hash', settled.tx_hash],
          ]} />
          <div class="d-row">
            <button class="d-secondary" onclick={() => downloadReceipt(settled)}>Download receipt</button>
            {#if receiptView}<a href={url(section, { id, ...source })}>Back to order ticket</a>
            {:else}<a href={url(section, { id, ...source, receipt: settled.tx_hash }) + '#order-receipt'}>Open receipt view</a>{/if}
          </div>
        </section>
      {/if}
      {#if !receiptView && (!walletMode || wallet)}<section class="d-panel">
          <h2>Recorded customer orders</h2>
          <div class="d-stack d-list">
            {#each (walletMode ? wallet?.orders : market.orders) || [] as order (order.tx_hash)}<details>
                <summary>
                  {amount(order.amount_in)}
                  {symbol(order.input_token)} for {amount(order.amount_out)}
                  {symbol(order.output_token)} · block {order.block}
                </summary>
                <a href={url(section, { id, ...source, receipt: order.tx_hash }) + '#order-receipt'}>Inspect confirmed order</a>
                <details><summary>Source record</summary><pre>{JSON.stringify(order, null, 2)}</pre></details>
                <button class="d-secondary" onclick={() => downloadReceipt(order)}>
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
    {#if !receiptView}<aside class="d-panel">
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
      <a href={url(section, { ...marketPair, ...source })}>Find markets for this pair</a>
      {#if !walletMode}<a class="d-btn d-secondary" href={url('wallet', { id, ...(pair && marketPair), ...source })}>
          Use an independent wallet
        </a>{/if}<button class="d-secondary" onclick={() => run(load)} disabled={busy}>Refresh market</button>
    </aside>{/if}
  </div>
{/if}

<style>
  .receipt-only { grid-template-columns: minmax(0, 57rem); }
  .settled-flow { display:flex; flex-wrap:wrap; align-items:center; gap:clamp(1rem,4vw,4rem); margin:1.25rem 0; padding:1.4rem; border-block:1px solid var(--border,#ded2c2); background:#f7f2e8; }
  .receipt-only :global(.d-pairs div:nth-child(2)), .receipt-only :global(.d-pairs div:last-child) { grid-column:1 / -1; }
  .settled-flow dt { font-size:.82rem; color:#655b50; }
  .settled-flow dd { margin:.3rem 0 0; font:600 clamp(1.3rem,2.5vw,2.3rem)/1.15 var(--font-mono,monospace); overflow-wrap:anywhere; }
  .settled-flow dd small { font-size:.85rem; font-weight:500; }
  .settled-flow > span { font-size:1.7rem; color:#97451e; }
</style>
