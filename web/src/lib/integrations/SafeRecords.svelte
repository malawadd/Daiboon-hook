<script>
  import { onMount } from 'svelte';
  import { amount, fields, pretty, raw, textDate } from '#lib/desk/client.js';
  import Pairs from '#lib/desk/Pairs.svelte';
  import EvidencePath from './EvidencePath.svelte';
  import SafePayload from './SafePayload.svelte';
  import { settlementComparisonPath } from './integration-evidence.mjs';
  import { conversionUrl, runState, safePost, safeRead } from './safe.mjs';

  const caseNames = {
    'isolated/0.1pct/sell': 'Sell · 0.1% of initial capital',
    'isolated/0.1pct/buy': 'Buy · 0.1% of initial capital',
    'isolated/1pct/sell': 'Sell · 1% of initial capital',
    'isolated/1pct/buy': 'Buy · 1% of initial capital',
    'isolated/5pct/sell': 'Sell · 5% of initial capital',
    'isolated/5pct/buy': 'Buy · 5% of initial capital',
    'sequence/sell_only': 'One-way selling · 64 requests',
    'sequence/alternating': 'Alternating directions · 64 requests',
  };

  let { mode, params } = $props();
  let state = $state({ busy: false, error: '' });
  let logs = $state([]);
  let inspected = $state(null);
  let archive = $state(null);
  let selected = $state('isolated/1pct/sell');
  let index = $state(0);
  let group = $state(null);
  let armPath = $state('H');
  let receipt = $state(null);
  let service = $state(null);
  let workload = $derived(archive?.cases.find(({ series }) => series === selected));
  const execute = (operation) => runState(state, operation);

  async function loadGroup() {
    receipt = null;
    group = null;
    group = await safeRead('group', { case: selected, index });
  }

  function load() {
    return execute(async () => {
      if (mode === 'archive') {
        archive = await safeRead('archive');
        await loadGroup();
      } else {
        logs = await safeRead('observations');
        if (params.get('observation')) inspected = await safeRead('observation', { id: params.get('observation') });
      }
    });
  }

  onMount(() => void load());

  function testService(event) {
    const evidence = fields(event);
    return execute(async () => {
      service = await safePost('service-test', {
        case: selected,
        direction: evidence.direction,
        amount_in: raw(evidence.input, true),
        shortfall_bps: Number(evidence.threshold),
        required_fills: Number(evidence.fills),
      });
    });
  }
</script>

<div class="d-stack">
  <div class="d-row d-between">
    <h2>{mode === 'archive' ? 'Settlement comparison' : 'Observation log'}</h2>
    <button type="button" class="d-secondary" disabled={state.busy} onclick={load}>Refresh</button>
  </div>
  {#if state.error}<p class="d-notice" data-error="true" role="alert">{state.error}</p>{/if}
  {#if mode === 'observations'}
    <div class="d-grid">
      <section class="d-panel">
        <h3>Recent records</h3>
        {#if !logs.length}<p class="d-muted">
            A quote, chain read or prepared plan creates an observation.
          </p>{/if}
        <div class="d-list d-stack">
          {#each logs as row (row.id)}<div class="d-row d-between">
              <span>{pretty(row.kind)} <small>{textDate(row.saved)}</small></span>
              <button
                class="d-secondary"
                disabled={state.busy}
                onclick={() =>
                  execute(async () => {
                    inspected = await safeRead('observation', { id: row.id });
                  })}
              >
                Inspect
              </button>
            </div>{/each}
        </div>
      </section>
      {#if inspected}<section class="d-panel">
          <h3>{pretty(inspected.kind)}</h3>
          <Pairs
            rows={[
              ['Saved', textDate(inspected.saved)],
              ['Content SHA-256', inspected.sha256],
              ['Record ID', inspected.id],
            ]}
          />
          <a href={conversionUrl('mandates', { observation: inspected.id })}>Attach to a mandate</a>
          <SafePayload
            value={inspected}
            label="Observation evidence"
            file={`observation-${inspected.id.slice(0, 8)}`}
          />
        </section>{/if}
    </div>
  {:else if archive}
    <section class="d-panel">
      <p class="d-muted">{archive.source}</p>
      <div class="d-fields">
        <label>
          Workload<select
            value={selected}
            disabled={state.busy}
            onchange={(event) => {
              selected = event.currentTarget.value;
              index = 0;
              service = null;
              void execute(loadGroup);
            }}
          >
            {#each archive.cases as item}<option value={item.series}>
                {caseNames[item.series] || item.series}
              </option>{/each}
          </select>
        </label>
        <label>
          Request<select
            value={index}
            disabled={state.busy}
            onchange={(event) => {
              index = Number(event.currentTarget.value);
              void execute(loadGroup);
            }}
          >
            {#each workload.outcomes as filled, request}<option value={request}>
                {request + 1} · {filled ? 'Filled' : 'Refused'}
              </option>{/each}
          </select>
        </label>
      </div>
      <Pairs
        rows={[
          ['Requests attempted', workload.arms.H.attempted],
          ['Filled per path', workload.arms.H.delivered],
          ['Refused per path', workload.arms.H.refused],
        ]}
      />
    </section>
    {#if group}
      <section class="d-panel">
        <h3>Request {group.index + 1}</h3>
        <p>
          {pretty(group.arms.H.direction)} · {amount(group.arms.H.amountIn)} input · {amount(
            group.arms.H.minimumOut,
          )} minimum
        </p>
        <label class="comparison-relationship">
          Settlement path
          <select bind:value={armPath}>
            {#each Object.entries(archive.arms) as [arm, name]}
              <option value={arm}>{name}</option>
            {/each}
          </select>
        </label>
        <EvidencePath
          title={archive.arms[armPath]}
          source="archived"
          steps={settlementComparisonPath(group.arms[armPath], amount)}
        />
        <div class="d-grid">
          {#each Object.entries(group.arms) as [arm, outcome]}
            <article class="d-panel">
              <h3>{archive.arms[arm]}</h3>
              <p>{outcome.success ? `${amount(outcome.actualOutput)} delivered` : pretty(outcome.reason)}</p>
              <Pairs
                rows={[
                  ['Request gas', outcome.gas_used],
                  ['Owner shares after', amount(outcome.after.ledger.owner0)],
                  ['Owner cash after', amount(outcome.after.ledger.owner1)],
                ]}
              />
              <button
                class="d-secondary"
                disabled={state.busy}
                onclick={() =>
                  execute(async () => {
                    receipt = await safeRead('archive-receipt', {
                      label: `${group.case}/${arm}/${group.index}`,
                    });
                  })}
              >
                View receipt
              </button>
              <SafePayload
                value={outcome}
                label="Quote and request ledger evidence"
              />
            </article>
          {/each}
        </div>
        {#if receipt}<h3>Archived transaction receipt</h3>
          <Pairs
            rows={[
              ['Hash', receipt.receipt.transactionHash],
              ['Block', Number(receipt.receipt.blockNumber)],
              ['Gas used', Number(receipt.receipt.gasUsed)],
              ['Logs', receipt.receipt.logs.length],
            ]}
          /><SafePayload value={receipt} label="Raw receipt" file="archived-settlement-receipt" />{/if}
        <a href={conversionUrl('mandates', { case: group.case, index: group.index })}>
          Attach this comparison to a mandate
        </a>
      </section>
      {@const recovery = group.exits[armPath]}
      <section class="d-panel">
        <h3>Recovery after the full workload</h3>
        <p class="d-muted">The recorded withdrawal follows all {workload.arms[armPath].attempted} requests for {archive.arms[armPath]}.</p>
        <EvidencePath
          title="Final withdrawal"
          source="archived"
          steps={[
            {
              id: 'withdrawal',
              label: 'Owner recovery',
              summary: recovery.reconciled ? 'Reconciled' : 'Review required',
              unavailable: !recovery.reconciled,
              facts: [
                ['Shares returned', amount(recovery.received[0])],
                ['Cash returned', amount(recovery.received[1])],
                ['Transaction hash', recovery.hash],
              ],
            },
          ]}
        />
        <SafePayload value={recovery} label="Final withdrawal and ledger evidence" />
      </section>
    {/if}
    <form class="d-panel" onsubmit={testService}>
      <h3>Test a sponsor’s required depth</h3>
      <div class="d-fields">
        <label>
          Direction<select name="direction">
            <option value="sell_shares">Sell shares</option><option value="buy_shares">Buy shares</option>
          </select>
        </label>
        <label>Exact input (whole tokens)<input name="input" value="25092.026140" required /></label>
        <label>
          Maximum shortfall (bps)<input
            name="threshold"
            type="number"
            min="0"
            max="10000"
            value="50"
            required
          />
        </label>
        <label>
          Required fills<input name="fills" type="number" min="1" max="100000" value="1" required />
        </label>
      </div>
      <button type="submit" disabled={state.busy}>Test observed fills</button>
      {#if service}
        <p>Minimum acceptable output {amount(service.payload.customer_minimum_base_units)}</p>
        <div class="d-grid">
          {#each Object.entries(service.payload.arms) as [arm, result]}
            <article class="d-panel">
              <h3>{archive.arms[arm]}</h3>
              <Pairs
                rows={[
                  ['Qualifying fills', `${result.fills_meeting_threshold} of ${result.required_fills}`],
                  ['Assessment', pretty(result.assessment)],
                  ['Matching attempts', result.matching_attempts],
                  ['Refusals submitted', result.submitted_refusals],
                  ['Gas on refusals', result.refusal_gas],
                ]}
              />
            </article>
          {/each}
        </div>
        <a href={conversionUrl('mandates', { observation: service.id })}>Attach service test to a mandate</a>
        <SafePayload value={service} label="Service threshold evidence" />
      {/if}
    </form>
  {/if}
</div>

<style>
  .comparison-relationship {
    max-width: 420px;
  }
</style>
