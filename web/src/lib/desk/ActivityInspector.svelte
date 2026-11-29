<script>
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import Wallet from '@lucide/svelte/icons/wallet';
  import Banknote from '@lucide/svelte/icons/banknote';
  import FileSearch from '@lucide/svelte/icons/file-search';
  import X from '@lucide/svelte/icons/x';
  import Pairs from './Pairs.svelte';
  import { actor, address, eventName, fee, payment, quantity, verification } from './activity-model.js';
  import { pretty, short, textDate } from './client.js';

  let { entry, detail, market, selectedKey, selectedLog, pendingDetail, detailError,
    closeInspector, selectEntry, retry, heading = $bindable() } = $props();
  const paid = $derived(entry ? payment(entry) : null);
  const swap = $derived(entry?.details.settlement);
  const context = $derived(detail?.context || {});
  const receipt = $derived(detail?.receipt);
  const proof = $derived(verification(detail?.verification.status, detail?.verification.source));
  const role = $derived(entry && actor(entry.role));
  let scroller = $state(null);
  let copyStatus = $state('');
  let lastTarget = '';

  $effect(() => {
    const target = selectedKey + '/' + selectedLog;
    if (target !== lastTarget) {
      if (scroller) scroller.scrollTop = 0;
      copyStatus = '';
    }
    lastTarget = target;
  });

  function selectLog(index) {
    selectEntry(selectedKey, index);
  }

  async function copyIdentity() {
    try {
      await navigator.clipboard.writeText(context.pool_id);
      copyStatus = 'Pool ID copied';
    } catch {
      copyStatus = 'Open Pool ID to copy the value.';
    }
  }

  function logFields(log) {
    const field = log.fields;
    return [
      ['Token amount', field.amount_raw != null ? quantity(field.amount_raw, field.unit, market) : null],
      ['Vested at cancellation', field.earned_raw != null ? quantity(field.earned_raw, field.unit, market) : null],
      ['Released from agreement', field.released_raw != null ? quantity(field.released_raw, field.unit, market) : null],
      ['From', field.from], ['To', field.to], ['Agreement', field.agreement_id],
      ['Pool ID', field.pool_id], ['Hook LP fee', field.fee_pips != null ? fee(field.fee_pips) : null],
      ['Previous operator', field.previous_operator], ['New operator', field.current_operator], ['Epoch', field.epoch],
    ].filter(([, value]) => value != null);
  }
</script>

{#snippet evidenceButton(index, label)}
  <button class="activity-log-link" type="button" onclick={() => selectLog(index)}>
    <span>{label}</span><span>Log {index} <ArrowRight size={13}/></span>
  </button>
{/snippet}

{#snippet pathBetween(LeftIcon, leftLabel, leftValue, RightIcon, rightLabel, rightValue, verb)}
  <div class="record-path">
    <div class="path-end"><span><LeftIcon size={18}/></span><strong>{leftLabel}</strong><small>{leftValue}</small></div>
    <div class="path-verb"><small>{verb}</small><i aria-hidden="true"></i></div>
    <div class="path-end"><span><RightIcon size={18}/></span><strong>{rightLabel}</strong><small>{rightValue}</small></div>
  </div>
{/snippet}

<aside class="activity-inspector" aria-labelledby="activity-inspector-heading">
  <header>
    {#if selectedKey}
      <button class="activity-back" type="button" onclick={closeInspector}><ArrowLeft size={16} />Back to timeline</button>
    {/if}
    <h2 id="activity-inspector-heading" tabindex="-1" bind:this={heading}>Event inspector</h2>
    {#if selectedKey}
      <button class="activity-close" type="button" onclick={closeInspector} aria-label="Close event inspector"><X size={17} /></button>
    {/if}
  </header>
  <div class="activity-evidence" bind:this={scroller} aria-busy={pendingDetail}>
    {#if !selectedKey}
      <div class="activity-inspector-empty">
        <FileSearch size={25} strokeWidth={1.55} />
        <h3>Select an event</h3>
        <p>Open a timeline row to see the recorded decision or its receipt and logs.</p>
      </div>
    {:else}
      {#if entry}
        <section class="activity-record-head" data-lane={entry.lane}>
          <span>
            <i aria-hidden="true"></i>{entry.lane === 'desk' ? 'Desk' : pretty(entry.lane)}
            {#if entry.revision != null}<span>· r{entry.revision}</span>{/if}
            {#if entry.block != null}<span>· Block {entry.block}</span>{/if}
          </span>
          <h3>{eventName(entry)}</h3>
          {#if context.initialize_log != null}
            <p>The issuer initialized the pool.{#if context.fee_pips != null} The hook set its LP fee to {fee(context.fee_pips)}.{/if}</p>
          {:else if entry.summary !== entry.action.replaceAll('_', ' ')}
            <p>{entry.summary}</p>
          {/if}
        </section>
      {/if}
      {#if detailError}
        <div class="activity-error activity-retry">
          <p role="alert">{detailError}</p>
          <button type="button" onclick={retry}>Retry evidence</button>
        </div>
      {:else if pendingDetail}<p class="activity-empty" role="status">Loading event evidence…</p>
      {:else if detail}
        <div class="activity-verification" data-status={detail.verification.status}>
          <strong>{proof[0]}</strong>
          <p>{proof[1]}</p>
        </div>

        {#if selectedLog != null}
          <section class="activity-evidence-section activity-selected-log" aria-label="Selected receipt log">
            <h4>Receipt log {selectedLog}</h4>
            {#if detail.selected_log}
              {@const log = detail.selected_log}
              <h5>{log.name}</h5>
              <Pairs rows={[['Emitting contract', log.address], ...logFields(log), ['Transaction', entry.tx_hash]]} />
              <details><summary>Topics and data</summary><pre>{JSON.stringify({ topics: log.topics, data: log.data }, null, 2)}</pre></details>
            {:else}
              <p>This log index is unavailable in the saved receipt.</p>
            {/if}
          </section>
        {/if}

        {#if entry.action === 'outage'}
          <section class="activity-evidence-section">
            <h4>Outage report</h4>
            <Pairs rows={[
              ['Reported by', context.actor_role || role],
              ...(context.actor ? [['Issuer wallet', context.actor]] : []),
              ['Operator at the time', address(context.operator_role, context.operator) || 'Unavailable'],
              ...(context.epoch == null ? [] : [['Operator wallet', context.operator], ['Operator epoch', context.epoch]]),
              ...(context.observed_block == null ? [] : [['Observed block', context.observed_block]]),
            ]} />
            {#if context.authority_effect}<p>{context.authority_effect}</p>{/if}
            {#if context.snapshot_unavailable}<p>The saved market snapshot is unavailable.</p>{/if}
          </section>
        {:else if entry.action === 'replace' && context.appointment_log != null}
          <section class="activity-evidence-section">
            <h4>Operator authority</h4>
            {@render pathBetween(ShieldCheck,context.previous_role || 'Previous operator',short(context.previous_operator),ShieldCheck,context.current_role || 'New operator',short(context.current_operator),'Hands over to')}
            <Pairs rows={[
              ['Previous wallet', context.previous_operator],
              ['New wallet', context.current_operator],
              ['Vault epoch', context.before ? context.before.epoch + ' → ' + context.epoch : context.epoch],
            ]} />
            {@render evidenceButton(context.appointment_log, 'OperatorAccepted')}
            {#each context.cancellations || [] as cancellation}
              {@render evidenceButton(cancellation.index, 'Cancelled · agreement ' + cancellation.agreement_id)}
            {/each}
          </section>
          {#if context.before && context.after}
            <section class="activity-evidence-section">
              <h4>Market continuity</h4>
              <p>Saved market snapshots at blocks {context.before.block} and {context.after.block}.</p>
              <Pairs rows={[
                ['Pool', context.same_pool ? 'Same network, manager and pool ID' : 'Pool identity changed'],
                ['Pool manager at r' + context.before.revision, context.before.manager],
                ...(context.before.manager !== context.after.manager ? [['Pool manager at r' + context.after.revision, context.after.manager]] : []),
                ['Pool ID at r' + context.before.revision, context.before.pool_id],
                ...(!context.same_pool ? [['Pool ID at r' + context.after.revision, context.after.pool_id]] : []),
                ['Vault positions', context.same_positions ? 'Same positions and liquidity' : 'Positions or liquidity changed'],
                ...context.before.positions.map((position) => [context.same_positions ? 'Position ID' : 'Position at r' + context.before.revision, position.id]),
                ...(!context.same_positions ? context.after.positions.map((position) => ['Position at r' + context.after.revision, position.id]) : []),
                ['Escrow at r' + context.before.revision, quantity(context.before.escrow_raw, 'quote', market)],
                ['Escrow at r' + context.after.revision, quantity(context.after.escrow_raw, 'quote', market)],
              ]} />
            </section>
          {:else if context.snapshot_unavailable}
            <p class="activity-empty">The saved before and after market snapshots are unavailable.</p>
          {/if}
          {#if context.later_payment}
            <section class="activity-evidence-section">
              <h4>Former operator payment</h4>
              <button class="activity-log-link" type="button"
                onclick={() => selectEntry(context.later_payment.key, context.later_payment.index)}>
                <span>{quantity(context.later_payment.amount_raw, 'quote', market)}</span>
                <span>r{context.later_payment.revision} <ArrowRight size={13}/></span>
              </button>
            </section>
          {/if}
        {:else if entry.action === 'launch' && context.initialize_log != null}
          <section class="activity-evidence-section">
            <h4>Pool initialization</h4>
            {@render evidenceButton(context.initialize_log, 'Initialize')}
            {#if context.fee_log != null}{@render evidenceButton(context.fee_log, 'FeeChanged')}{/if}
            <div class="activity-pool-identity">
              <details>
                <summary title={context.pool_id}>Pool ID <code>{short(context.pool_id)}</code></summary>
                <p><code>{context.pool_id}</code></p>
              </details>
              <button type="button" onclick={copyIdentity}>Copy pool ID</button>
              {#if copyStatus}<p class="activity-copy-status" role="status">{copyStatus}</p>{/if}
            </div>
          </section>
        {:else if paid}
          <section class="activity-evidence-section">
            <h4>Service payment</h4>
            {#each entry.details.movements.filter((movement) => movement.kind === 'provider_payment') as movement (movement.log_index)}
              <div class="activity-payment">
                <strong>{quantity(movement.amount_raw, movement.unit, market)}</strong>
                {@render pathBetween(Banknote,'Service escrow',short(movement.from),Wallet,'Agreement payee',short(movement.to),'Pays')}
                <Pairs rows={[
                  ['Payee wallet', movement.to], ['Agreement', movement.agreement_id],
                  ['Service escrow', movement.from], ['Token', movement.contract],
                ]} />
                {@render evidenceButton(movement.log_index, 'Transfer')}
                {@render evidenceButton(movement.claim_log_index, 'Claimed')}
              </div>
            {/each}
          </section>
        {:else if swap}
          <section class="activity-evidence-section">
            <h4>Customer settlement</h4>
            {@render pathBetween(Wallet,'Wallet debit',quantity(swap.input_debited_raw,swap.input_unit,market),Wallet,'Recipient credit',quantity(swap.output_credited_raw,swap.output_unit,market),'Swapped for')}
            <Pairs rows={[
              ['Minimum output', quantity(swap.minimum_out_raw, swap.output_unit, market)],
              ['Customer wallet', swap.wallet],
              ['Router', swap.router],
              ['Pool ID', swap.pool_id],
            ]} />
            {@render evidenceButton(swap.swap_log_index, 'Swap')}
            {#each swap.transfers as transfer (transfer.log_index)}
              {@render evidenceButton(transfer.log_index, transfer.from === swap.wallet ? 'Customer debit · Transfer' : 'Customer credit · Transfer')}
            {/each}
          </section>
        {:else if entry.details.movements?.length}
          <section class="activity-evidence-section">
            <h4>Attributed movements</h4>
            {#each entry.details.movements as movement (movement.log_index)}
              {@render evidenceButton(movement.log_index, pretty(movement.kind) + ' · ' + quantity(movement.amount_raw, movement.unit, market))}
            {/each}
          </section>
        {:else if !receipt}
          <section class="activity-evidence-section">
            <h4>Journal details</h4>
            <Pairs rows={[
              ['Actor', entry.details.staff_label || role], ['Status', pretty(entry.status)],
              ...(entry.details.case_revision == null ? [] : [['Case revision', entry.details.case_revision]]),
              ...(entry.details.assignee ? [['Assignee', entry.details.assignee]] : []),
              ...(entry.details.objective ? [['Objective', entry.details.objective]] : []),
              ...(entry.details.note ? [['Note', entry.details.note]] : []),
              ...(entry.details.message ? [['Message', entry.details.message]] : []),
            ]} />
          </section>
        {/if}

        {#if receipt}
          <section class="activity-evidence-section">
            <h4>Transaction receipt</h4>
            <Pairs rows={[
              ['Signer', receipt.signer], ['Action', pretty(entry.action)],
              ['Status', pretty(entry.status)], ['Block', receipt.blockNumber],
              ...(detail.verification.chain_timestamp == null ? [] : [['Block time', textDate(detail.verification.chain_timestamp)]]),
              ['Gas used', receipt.gasUsed], ['Hash', entry.tx_hash],
            ]} />
            {#if detail.logs.length}
              <details open={selectedLog != null}>
                <summary>Receipt logs ({detail.logs.length})</summary>
                {#each detail.logs as log (log.index)}
                  {@render evidenceButton(log.index, log.name)}
                {/each}
              </details>
            {/if}
          </section>
        {/if}
        <details class="activity-source">
          <summary>Source record</summary>
          <pre>{JSON.stringify(receipt || entry, null, 2)}</pre>
        </details>
      {/if}
    {/if}
  </div>
</aside>

<style>
  .record-path {display:grid;grid-template-columns:minmax(0,1fr) minmax(48px,.8fr) minmax(0,1fr);align-items:start;margin:10px 0 14px;padding:14px 8px;background:#f6eee3;border-radius:8px}
  .path-end {display:grid;justify-items:center;gap:3px;text-align:center;line-height:1.25;min-width:0}
  .path-end span {display:grid;place-items:center;width:32px;height:32px;border:1px solid #baa087;border-radius:50%;background:#faf5ec;color:#74472a;margin-bottom:3px}
  .path-end:last-child span {background:#f5ded1;border-color:#ab613d}
  .path-end strong {font-size:.89rem}
  .path-end small {font:500 .76rem/1.25 var(--mono);overflow-wrap:anywhere}
  .path-verb {display:grid;text-align:center;color:#804420}
  .path-verb small {font-size:.72rem}
  .path-verb i {display:block;position:relative;border-bottom:1.5px solid #9a5c36}
  .path-verb i::after {content:'';position:absolute;right:0;top:-3px;border-right:1.5px solid #9a5c36;border-top:1.5px solid #9a5c36;width:6px;height:6px;transform:rotate(45deg)}
</style>
