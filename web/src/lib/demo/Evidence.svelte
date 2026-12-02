<script>
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { tick, untrack } from 'svelte';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import ArrowDownLeft from '@lucide/svelte/icons/arrow-down-left';
  import Check from '@lucide/svelte/icons/check';
  import FileSearch from '@lucide/svelte/icons/file-search';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import { demoRequest, display, short } from './client.js';
  import { canContinueAction, isSwapRecord, marketToken, receiptFacts, receiptHash, receiptTimeline } from './evidence.mjs';

  let { data, market, env, onRetry, onContinue } = $props();

  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const numbers = new Intl.NumberFormat();
  const stages = { recorded: 'Recorded', confirmed: 'Confirmed', reverted: 'Reverted', submitted: 'Awaiting confirmation' };
  const roles = { issuer: 'Issuer', operator: 'Supplier', supplier: 'Supplier', standby: 'Standby supplier', trader: 'Trader', deployer: 'Deployment', 'connected-wallet': 'Connected wallet' };

  let read;
  let selected = $state('');
  let receipt = $state(null);
  let receiptError = $state('');
  let pendingAction = $state('');
  let actionError = $state('');
  let receiptHeading = $state();
  let entries = $derived(receiptTimeline(data, market));
  let selectedEntry = $derived(entries.find((row) => row.hash === selected));
  let facts = $derived(receiptFacts(receipt, market));
  let scope = $derived(JSON.stringify([env, market?.id]));
  let requestedHash = $derived(receiptHash((page.shallow?.url || page.url).searchParams.get('tx')));
  let explorer = $derived(env === 'sepolia' && Number(receipt?.network) === 84532 ?
    'https://sepolia.basescan.org/tx/' + receipt.hash : '');

  $effect(() => {
    const current = scope;
    actionError = '';
    pendingAction = '';
    return () => {
      if (read?.scope === current) read.controller.abort();
    };
  });

  $effect(() => {
    const tx = requestedHash;
    const current = scope;
    untrack(() => {
      if (tx && (tx !== selected || read?.scope !== current)) void showReceipt(tx);
      else if (!tx) {
        read?.controller.abort();
        selected = receiptError = '';
        receipt = null;
      }
    });
  });

  async function showReceipt(hash) {
    read?.controller.abort();
    const controller = new AbortController();
    const current = scope;
    read = { controller, scope: current };
    selected = hash;
    receipt = null;
    receiptError = '';
    const network = env;
    try {
      const loaded = await demoRequest('receipt', { env: network, hash }, controller.signal);
      if (controller.signal.aborted || current !== scope) return;
      if (receiptHash(loaded.hash) !== hash) throw Error('The response identifies a different transaction.');
      receipt = loaded;
    } catch (error) {
      if (!controller.signal.aborted && current === scope) receiptError = error.message;
    }
  }

  async function selectReceipt(hash) {
    const address = new URL(location.href);
    if (requestedHash !== hash) {
      address.searchParams.set('tx', hash);
      await goto(address, { shallow: true, state: page.state });
    } else if (receiptError) {
      void showReceipt(hash);
    }
    await tick();
    receiptHeading?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    receiptHeading?.focus({ preventScroll: true });
  }

  async function runRow(row, resume) {
    if (pendingAction) return;
    const network = env;
    const currentMarket = market?.id;
    pendingAction = row.id;
    actionError = '';
    try {
      if (resume) await onContinue?.(row);
      else await onRetry?.(row.id);
    } catch (error) {
      if (env === network && market?.id === currentMarket) actionError = error.message;
    } finally {
      if (env === network && market?.id === currentMarket && pendingAction === row.id) pendingAction = '';
    }
  }

  function amountLabel(raw, token) {
    if (raw == null) return 'Unavailable';
    const decimals = Number(token?.decimals);
    if (!token?.symbol || !Number.isInteger(decimals) || decimals < 0 || decimals > 36) return `${raw} raw units`;
    return `${display(raw, decimals, decimals)} ${token.symbol}`;
  }

  function eventValue(value) {
    if (typeof value === 'object' && value !== null) return JSON.stringify(value);
    return String(value);
  }
</script>

<section class="evidence" aria-labelledby="demo-activity-title">
  <header class="evidence-heading">
    <div>
      <h2 id="demo-activity-title">Market activity</h2>
      <p>Inspect the transactions behind {market ? market.name || market.symbol : 'the selected environment'}.</p>
    </div>
    {#if entries.length}<small>{numbers.format(entries.length)} {entries.length === 1 ? 'transaction' : 'transactions'}</small>{/if}
  </header>

  <div class="proof-layout">
    <section class="history" aria-labelledby="demo-history-title">
      <h3 id="demo-history-title">Transaction history</h3>
      <p class="muted">Newest first</p>
      {#if actionError}<p class="proof-error" role="alert">{actionError}</p>{/if}
      {#if entries.length}
        <ol class="timeline">
          {#each entries as row (row.key)}
            <li class:chosen={selected === row.hash && !!row.hash}>
              <div class="record-meta">
                <span>{!row.market && row.action === 'issue' ? 'Environment issuance' : roles[row.role] || 'Transaction'}</span>
                <span class="record-stage" data-stage={row.stage}>{stages[row.stage] || row.stage}</span>
              </div>
              <strong>{row.label || 'Recorded chain operation'}</strong>
              <div class="record-meta">
                {#if row.blockNumber != null}<span>Block {numbers.format(row.blockNumber)}</span>
                {:else if row.created}<time datetime={new Date(row.created).toISOString()}>{date.format(row.created)}</time>{/if}
                {#if row.hash}<code title={row.hash}>{short(row.hash)}</code>{/if}
              </div>
              {#if row.failure}<p class="proof-error">{row.failure}</p>{/if}
              <div class="record-actions">
                {#if row.hash && row.stage !== 'submitted'}
                  <button type="button" data-tour="demo-receipt" data-tour-swap={isSwapRecord(row) ? 'true' : undefined} aria-controls="demo-current-receipt"
                    aria-expanded={selected === row.hash} onclick={() => selectReceipt(row.hash)}>
                    <FileSearch size={15} aria-hidden="true" /> Inspect receipt
                  </button>
                {/if}
                {#if row.stage === 'submitted' && onRetry}
                  <button type="button" onclick={() => runRow(row, false)} disabled={!!pendingAction}>
                    <RefreshCw size={15} aria-hidden="true" /> {pendingAction === row.id ? 'Checking…' : 'Check submission'}
                  </button>
                {/if}
                {#if onContinue && canContinueAction(row)}
                  <button type="button" onclick={() => runRow(row, true)} disabled={!!pendingAction}>
                    {pendingAction === row.id ? 'Preparing…' : 'Continue action'} <ArrowUpRight size={15} aria-hidden="true" />
                  </button>
                {/if}
              </div>
            </li>
          {/each}
        </ol>
      {:else}<p class="empty" role="status">{data ? 'No transactions are recorded for this selection.' : 'Loading transaction history…'}</p>{/if}
    </section>

    <section class="receipt" id="demo-current-receipt" aria-labelledby="demo-receipt-heading"
      data-tour={receipt ? 'demo-receipt-detail' : undefined} aria-busy={!!selected && !receipt && !receiptError}>
      <header class="receipt-heading">
        <div>
          <h3 id="demo-receipt-heading" tabindex="-1" bind:this={receiptHeading}>Transaction receipt</h3>
          {#if selectedEntry?.label}<p>{selectedEntry.label}</p>{/if}
        </div>
        {#if receipt?.canonical}<span class="proof-check"><Check size={15} aria-hidden="true" /> Canonical block</span>{/if}
      </header>
      {#if !selected}
        <p class="empty">Choose a transaction to inspect its block, signer and event logs.</p>
      {:else if receiptError}
        <p class="proof-error" role="alert">{receiptError}</p>
        <button type="button" onclick={() => showReceipt(selected)}><RefreshCw size={15} aria-hidden="true" /> Retry receipt</button>
      {:else if !receipt}
        <p class="empty" role="status">Checking the receipt against the selected network…</p>
      {:else}
        {#if receipt.canonical === false}<p class="proof-error" role="status">The receipt’s block hash differs from the current canonical block.</p>{/if}
        <p class="receipt-lead">{Number(receipt.status) === 1 ? 'The receipt reports successful execution.' : 'The receipt reports a revert.'}
          The receipt records {receipt.logs?.length || 0} {(receipt.logs?.length || 0) === 1 ? 'event log' : 'event logs'}.</p>
        <dl class="receipt-meta">
          <div><dt>Transaction hash</dt><dd><code>{receipt.hash}</code></dd></div>
          <div><dt>Block</dt><dd><span>{numbers.format(receipt.blockNumber)}</span> <code>{receipt.blockHash}</code></dd></div>
          <div><dt>Signer</dt><dd><code>{receipt.from}</code></dd></div>
          <div><dt>Destination</dt><dd>{#if receipt.to}<code>{receipt.to}</code>{:else}Contract creation{/if}</dd></div>
          <div><dt>Gas used</dt><dd>{receipt.gasUsed == null ? 'Unavailable' : numbers.format(BigInt(receipt.gasUsed))}</dd></div>
        </dl>
        {#if explorer}<a class="explorer" href={explorer} target="_blank" rel="noopener noreferrer">Open on Base Sepolia explorer <ArrowUpRight size={15} aria-hidden="true" /></a>{/if}

        {#if facts.transfers.length}
          <section class="fact-group" aria-label="Token transfers">
            <h4>Token transfers</h4>
            <p>Amounts and addresses from each distinct ERC-20 transfer event.</p>
            {#each facts.transfers as fact (fact.key)}
              {@const token = marketToken(market, fact.address)}
              <div class="fact">
                <strong><ArrowDownLeft size={15} aria-hidden="true" /> {amountLabel(fact.args.value ?? fact.args.amount, token)}</strong>
                <span>{fact.args.from ? short(fact.args.from) : 'Unknown sender'} → {fact.args.to ? short(fact.args.to) : 'Unknown recipient'}</span>
                {#if fact.address}<code title={fact.address}>{short(fact.address)}</code>{/if}
                <small>Log {fact.index}</small>
                <details class="fact-detail"><summary>Transfer addresses and units</summary>
                  <dl><div><dt>From</dt><dd><code>{fact.args.from}</code></dd></div>
                    <div><dt>To</dt><dd><code>{fact.args.to}</code></dd></div>
                    <div><dt>Token contract</dt><dd><code>{fact.address || fact.source}</code></dd></div>
                    <div><dt>Amount in raw units</dt><dd><code>{fact.args.value ?? fact.args.amount}</code></dd></div></dl>
                </details>
              </div>
            {/each}
          </section>
        {/if}
        {#if facts.swaps.length}
          <section class="fact-group" aria-label="Pool swaps">
            <h4>Pool swaps</h4>
            <p>Signed currency deltas reported by the Uniswap v4 PoolManager Swap event.</p>
            {#each facts.swaps as fact (fact.key)}
              <div class="fact">
                <strong>{amountLabel(fact.args.amount0, marketToken(fact.market, fact.market?.poolKey?.[0]))}</strong>
                <strong>{amountLabel(fact.args.amount1, marketToken(fact.market, fact.market?.poolKey?.[1]))}</strong>
                <small>Log {fact.index}</small>
                <details class="fact-detail"><summary>Pool identity and deltas</summary>
                  <dl><div><dt>Pool ID</dt><dd><code>{fact.args.id ?? fact.args.poolId}</code></dd></div>
                    <div><dt>Currency 0 delta in raw units</dt><dd><code>{fact.args.amount0}</code></dd></div>
                    <div><dt>Currency 1 delta in raw units</dt><dd><code>{fact.args.amount1}</code></dd></div></dl>
                </details>
              </div>
            {/each}
          </section>
        {/if}
        {#if facts.events.length}
          <section class="fact-group" aria-label="Contract events">
            <h4>Contract events</h4>
            {#each facts.events as fact (fact.key)}
              <details class="event-detail">
                <summary><strong>{fact.name}</strong> <span>{fact.source} · log {fact.index}</span></summary>
                <dl>{#each Object.entries(fact.args) as [field, value] (field)}<div><dt>{field}</dt><dd><code>{eventValue(value)}</code></dd></div>{/each}</dl>
              </details>
            {/each}
          </section>
        {/if}
        {#if receipt.logs?.length}
          <details class="event-detail raw-logs">
            <summary>Raw event logs</summary>
            {#each receipt.logs as log, position (log.index ?? position)}
              <dl><div><dt>Log {log.index ?? position}</dt><dd><code>{log.address}</code></dd></div>
                {#each log.topics as topic, index}<div><dt>Topic {index}</dt><dd><code>{topic}</code></dd></div>{/each}
                <div><dt>Data</dt><dd><code>{log.data}</code></dd></div>
              </dl>
            {/each}
          </details>
        {/if}
      {/if}
    </section>
  </div>
</section>

<style>
  .evidence { min-width: 0; color: #322923; }
  .evidence-heading, .receipt-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 15px; justify-content: space-between; }
  .evidence-heading { margin-bottom: 14px; }
  .evidence-heading h2, .history h3, .receipt-heading h3, .fact-group h4 { font: 400 1.85rem/1.1 var(--serif, Georgia, serif); margin: 0; }
  .evidence-heading h2 { font-size: 2.35rem; }
  .fact-group h4 { font-size: 1.55rem; }
  .evidence-heading p, .receipt-heading p { margin: 4px 0 0; }
  .evidence-heading small, .muted, .receipt-heading p, .empty, .receipt-lead, .fact-group p { color: #6b594d; }
  .proof-layout { display: grid; grid-template-columns: minmax(250px, .8fr) minmax(0, 1.2fr); align-items: start; gap: 16px; }
  .history, .receipt { min-width: 0; background: #fffcf6; border: 1px solid #ded1c4; border-radius: 10px; padding: 15px 16px; }
  .history > p, .receipt-lead { margin: 5px 0 12px; }
  .timeline { list-style: none; display: grid; margin: 0 -6px 0 0; padding: 0 6px 0 0; max-height: min(33rem, 67dvh); overflow: auto; }
  .timeline li { padding: 10px 7px; border-top: 1px solid #e5d8c9; }
  .timeline li.chosen { background: #f8e9d9; }
  .record-meta, .record-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 10px; }
  .record-meta { justify-content: space-between; font-size: .79rem; color: #6b594d; margin: 2px 0; }
  .record-stage { color: #41603f; font-weight: 650; }
  .record-stage[data-stage='submitted'] { color: #82500f; }
  .record-stage[data-stage='reverted'], .proof-error { color: #9b371d; }
  .record-actions { margin-top: 5px; }
  button, a.explorer { display: inline-flex; align-items: center; gap: 5px; }
  button {
    min-height: 34px; border-radius: 6px; padding: 5px 7px; color: #803a18; border: 1px solid #cfb19a;
    background: #fffaf3; font-size: .85rem; font-weight: 650;
  }
  button:enabled:hover { background: #f7e5d3; border-color: #a46135; }
  .receipt-heading { margin-bottom: 11px; }
  .receipt-heading h3:focus { outline: none; }
  .proof-check { display: inline-flex; align-items: center; gap: 4px; color: #365c37; font-size: .82rem; font-weight: 700; }
  .receipt-meta, .fact-detail dl, .event-detail dl { margin: 0; }
  dl > div { display: grid; grid-template-columns: minmax(6rem, .38fr) minmax(0, 1fr); align-items: baseline; gap: 7px; border-top: 1px solid #ece0d4; padding: 5px 0; }
  dt { color: #68574b; }
  dd { margin: 0; overflow-wrap: anywhere; }
  code { font: .78rem var(--mono, monospace); overflow-wrap: anywhere; }
  .explorer { margin-top: 7px; }
  .fact-group { margin-top: 16px; }
  .fact-group p { margin: 3px 0 7px; font-size: .86rem; }
  .fact { display: flex; flex-wrap: wrap; gap: 3px 9px; align-items: baseline; border-top: 1px solid #e5d8c9; padding-block: 7px; }
  .fact strong { display: inline-flex; align-items: center; gap: 4px; }
  .fact small, .event-detail summary span { color: #6f5c4e; }
  .fact-detail { width: 100%; }
  .fact-detail summary, .event-detail summary { cursor: pointer; color: #803a18; font-size: .84rem; }
  .event-detail { border-top: 1px solid #e5d8c9; padding: 7px 0; }
  .raw-logs { margin-top: 10px; }
  @media (max-width: 770px) {
    .proof-layout { grid-template-columns: minmax(0, 1fr); }
    .timeline { max-height: 17rem; }
  }
</style>
