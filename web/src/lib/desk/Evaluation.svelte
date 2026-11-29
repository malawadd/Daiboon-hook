<script>
  import { onMount } from 'svelte';
  import Pairs from './Pairs.svelte';
  import { api, amount, command, download, pretty, textDate } from './client.js';
  let { params } = $props();
  let catalog = $state(null);
  let marketId = $state('');
  let candidate = $state('');
  let workload = $state('');
  let result = $state(null);
  let branchId = $state(0);
  let busy = $state(false);
  let error = $state(false);
  let message = $state('');
  const market = $derived(catalog?.markets.find((entry) => entry.id === marketId));
  const branches = $derived(result?.report.measurement.branches || []);
  const branch = $derived(branches[branchId]);
  const names = {
    passive: 'Broad range',
    unmanaged: 'Carry existing position',
    inventory: 'Inventory-sensitive',
  };
  const branchName = (entry) =>
    entry.strategy === result.report.measurement.selectedStrategy
      ? result.report.candidate
      : names[entry.strategy] || result.report.candidate;

  function chartPoints(current) {
    if (!current?.steps?.length) return null;
    const spot = [
      Number(current.metrics.openingSpotPpm),
      ...current.steps.map((step) => Number(step.spotPpm)),
    ];
    const reference = [1000000, ...current.steps.map((step) => Number(step.order.markPpm))];
    if ([...spot, ...reference].some((number) => !Number.isFinite(number))) return null;
    const low = Math.min(...spot, ...reference);
    const high = Math.max(...spot, ...reference);
    const pad = Math.max((high - low) / 10, 5000);
    const coords = (series) =>
      series
        .map(
          (number, index) =>
            `${24 + (552 * index) / (series.length - 1)},${118 - (102 * (number - low + pad)) / (high - low + pad * 2)}`,
        )
        .join(' ');
    return { spot: coords(spot), reference: coords(reference), low, high };
  }
  const chart = $derived(chartPoints(branch));

  async function run(task, pending = '', success = '') {
    if (busy) return;
    busy = true;
    error = false;
    message = pending;
    try {
      await task();
      message = success;
    } catch (err) {
      error = true;
      message = err.message;
    } finally {
      busy = false;
    }
  }
  function pickCandidate() {
    candidate =
      market?.candidates.find((entry) => entry.id === market.selected)?.id || market?.candidates[0]?.id || '';
  }
  async function load() {
    catalog = await api('evaluations');
    if (!marketId)
      marketId = catalog.markets.some((entry) => entry.id === params.get('id'))
        ? params.get('id')
        : catalog.markets[0]?.id || '';
    workload ||= catalog.workloads[0]?.id || '';
    pickCandidate();
  }
  async function open(id) {
    result = await api('evaluation', { params: { id } });
    branchId = 0;
  }
  onMount(() =>
    run(async () => {
      await load();
      if (params.has('report')) await open(params.get('report'));
    }, 'Loading evaluation studio…'),
  );
  function evaluate(event) {
    event.preventDefault();
    return run(
      async () => {
        const saved = await command('evaluations', {
          id: market.id,
          revision: market.revision,
          offer_id: candidate,
          workload,
          manifest_sha256: catalog.manifest_sha256,
        });
        await load();
        await open(saved.id);
      },
      'Replaying three policies from the same private-chain state…',
      'Comparison saved. The original market state was restored.',
    );
  }
</script>

<header class="d-head">
  <div>

    <h1>Policy evaluation</h1>
    <p>
      Replay the same customer orders with the supplier policy, a broad position, and the opening position.
    </p>
  </div>
  <button class="d-secondary" disabled={busy} onclick={() => run(load)}>Refresh</button>
</header>
{#if message}<p class="d-notice" data-error={error} role={error ? 'alert' : 'status'}>{message}</p>{/if}
<div class="d-split">
  <section class="d-panel">
    <h2>New comparison</h2>
    {#if catalog?.markets.length}<form onsubmit={evaluate}>
        <div class="d-fields">
          <label>
            Market<select bind:value={marketId} onchange={pickCandidate}>
              {#each catalog.markets as entry}<option value={entry.id}>{entry.title}</option>{/each}
            </select>
          </label><label>
            Candidate policy<select bind:value={candidate}>
              {#each market?.candidates || [] as entry}<option value={entry.id}>{entry.name}</option>{/each}
            </select>
          </label><label class="d-wide">
            Workload<select bind:value={workload}>
              {#each catalog.workloads as entry}<option value={entry.id}>{entry.title}</option>{/each}
            </select>
          </label>
        </div>
        <p class="d-muted">{catalog.workloads.find((entry) => entry.id === workload)?.description}</p>
        <button disabled={busy || !candidate || !catalog.connected}>Run evaluation</button>
      </form>
    {:else}<p class="d-empty">
        Launch an eligible market with accepted operator authority to run a comparison.
      </p>{/if}
  </section>
  <section class="d-panel">
    <h2>Stored evaluations</h2>
    <label>
      Saved report<select
        value={result?.id || ''}
        disabled={busy}
        onchange={(event) => {
          if (event.currentTarget.value) run(() => open(event.currentTarget.value));
        }}
      >
        <option value="">Choose a report</option>{#each catalog?.reports || [] as entry (entry.id)}<option
            value={entry.id}
          >
            {entry.title} · {entry.workload} · {textDate(entry.recorded_at)}
          </option>{/each}
      </select>
    </label><button class="d-secondary" disabled={busy} onclick={() => run(() => open('sample'))}>
      Open recorded whipsaw example
    </button>
  </section>
</div>
{#if result}
  <section class="d-panel">
    <div class="d-row d-between">
      <div>
        <small>
          {result.report.market_title} · {result.report.measurement.tape.length} requests per policy
        </small>
        <h2>{result.report.workload.title}</h2>
      </div>
      <button class="d-secondary" onclick={() => download(`policy-evaluation-${result.id}.json`, result)}>
        Download evidence
      </button>
    </div>
    <div class="d-grid">
      {#each branches as entry}<article class="d-panel">
          <h3>{branchName(entry)}</h3>
          <Pairs
            rows={[
              [
                'Filled / partial / refused',
                `${entry.metrics.fills} / ${entry.metrics.partials} / ${entry.metrics.refused}`,
              ],
              ['Marked change · quote', amount(entry.metrics.netMarkedChangeRaw)],
              ['Excess vs holding · quote', amount(entry.metrics.excessVsHoldingRaw)],
              ['Closing asset', amount(entry.metrics.closingInventory.totalAsset)],
              ['Closing quote', amount(entry.metrics.closingInventory.totalQuote)],
              ['Earned service · quote', amount(entry.metrics.earnedServiceRaw)],
              ['Management gas', entry.metrics.gas.management],
              ['Customer gas', entry.metrics.gas.customer],
              ['Remaining outflow', amount(entry.metrics.remainingAllowance)],
            ]}
          />
        </article>{/each}
    </div>
    <details>
      <summary>Measurement assumptions</summary>
      <p>{result.report.measurement.assumptions.join(' ')}</p>
    </details>
  </section>
{/if}
{#if branch}
  <section class="d-panel">
    <h2>Order trace</h2>
    <label>
      Policy branch<select bind:value={branchId}>
        {#each branches as entry, index}<option value={index}>{branchName(entry)}</option>{/each}
      </select>
    </label>
    {#if chart}<div class="d-stack">
        <svg viewBox="0 0 600 140" role="img" aria-label="Pool price and workload reference over each order">
          <path d="M24 16V118H576" fill="none" stroke="currentColor" opacity=".22" /><polyline
            points={chart.reference}
            fill="none"
            stroke="#946245"
            stroke-dasharray="5 5"
            stroke-width="2"
          /><polyline points={chart.spot} fill="none" stroke="var(--desk-green)" stroke-width="2.5" /><text
            x="24"
            y="136"
            fill="currentColor"
            font-size="10"
          >
            Open
          </text><text x="530" y="136" fill="currentColor" font-size="10">Last order</text>
        </svg><small>
          Solid line · pool price · Dashed line · workload reference · {amount(chart.low)}–{amount(
            chart.high,
          )} quote per asset
        </small>
      </div>{/if}
    <div class="d-scroll">
      <table>
        <thead>
          <tr><th>Request</th><th>Amount</th><th>Management</th><th>Trade result</th><th>Output</th></tr>
        </thead><tbody>
          {#each branch.steps as item}<tr>
              <th scope="row">{item.order.index + 1}</th><td>{amount(item.order.amount)}</td><td>
                {pretty(item.management.decision)}
              </td><td>{pretty(item.trade.status)}</td><td>{amount(item.trade.outputRaw)}</td>
            </tr>{/each}
        </tbody>
      </table>
    </div>
    <details>
      <summary>Receipts and restored state</summary>
      <pre>{JSON.stringify({ receipts: branch.receipts, restoredState: branch.restoredState }, null, 2)}</pre>
    </details>
  </section>
{/if}
