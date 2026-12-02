<script>
  import EvidencePath from './EvidencePath.svelte';
  import Record from './Record.svelte';
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { pretty, textDate, url } from '#lib/desk/client.js';
  import { api } from './http.js';
  import { observationPaths } from './integration-evidence.mjs';
  import { observations } from '../../../../runtime-v14/evidence/read-connectors.json';
  const venues = ['Maple', 'Curve', 'Arc', 'Uniswap'];
  const examples = { Maple: 'primary-sample', Curve: 'incumbent-sample', Arc: 'arc-sample' };
  const sources = { archived: 'Recorded read', live: 'Live read', unavailable: 'Provider evidence unavailable' };
  const archivedArc = observations.find(({ kind }) => kind === 'arc_incumbent_quote');
  let venue = $state('Maple'),
    amount = $state('1000'),
    cash = $state('1000'),
    holder = $state(''),
    swapper = $state(''),
    direction = $state('share_to_cash'),
    mode = $state('standard');
  let busy = $state(false),
    problem = $state(''),
    result = $state(null),
    source = $state(''),
    archiveSelected = $state('');
  let ready = $state(false);
  onMount(() => {
    const requested = page.url.searchParams.get('venue');
    if (venues.includes(requested)) venue = requested;
    const archive = page.url.searchParams.get('archive');
    if ((archive && archive === examples[venue]) || (venue === 'Curve' && archive === 'incumbent-adjacent'))
      void observe(archive);
    ready = true;
  });
  let payload = $derived(result?.payload ?? result);
  const observedAt = $derived(payload?.observed_utc || payload?.observed_at_utc || payload?.observed_at);
  function base(value) {
    if (!/^\d{1,18}(\.\d{1,6})?$/.test(value))
      throw Error('Enter a positive amount with up to six decimal places.');
    const [whole, fraction = ''] = value.split('.');
    const n = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
    if (n === 0n) throw Error('Enter an amount greater than zero.');
    return n.toString();
  }
  function switchVenue(v) {
    venue = v;
    source = '';
    archiveSelected = '';
    result = null;
    problem = '';
  }
  async function observe(sample = '') {
    busy = true;
    problem = '';
    result = null;
    source = '';
    archiveSelected = '';
    try {
      if (sample) {
        result = sample === 'arc-sample' ? archivedArc : await api(sample);
        source = 'archived';
        archiveSelected = sample;
      } else {
        let path, body;
        if (venue === 'Maple') {
          path = 'primary';
          body = { shares: base(amount), ...(holder.trim() ? { holder: holder.trim() } : {}) };
        }
        if (venue === 'Curve') {
          path = 'incumbent';
          body = { share_amount_in: base(amount), cash_amount_in: base(cash) };
        }
        if (venue === 'Arc') {
          path = 'arc-quote';
          body = { direction, amount_in: base(amount) };
        }
        if (venue === 'Uniswap') {
          path = 'hosted';
          body = { direction, amount_in: base(amount), mode, swapper: swapper.trim() };
        }
        result = await api(path, body);
        const observed = result.payload ?? result;
        source = venue === 'Uniswap' && ![observed.lookup, observed.routing].some((leg) => leg?.transport === 'ok')
          ? 'unavailable'
          : 'live';
      }
    } catch (e) {
      problem = e.message;
      source = 'unavailable';
    } finally {
      busy = false;
    }
  }
  function units(v) {
    if (v == null) return 'Unknown';
    const raw = String(v);
    if (!/^\d+$/.test(raw)) return raw;
    const n = BigInt(raw);
    return String(n / 1000000n) + '.' + String(n % 1000000n).padStart(6, '0');
  }
</script>

<div class="content">
  <header class="page-heading">
    <div>
      <h1>Market observations</h1>
      <p class="intro">Inspect redemption, liquidity and routing for syrupUSDC and USDC.</p>
    </div>
  </header>
  <nav class="tabbar" aria-label="Observation provider">
    {#each venues as v}<button
        disabled={busy || !ready}
        aria-pressed={v === venue}
        onclick={() => switchVenue(v)}
      >
        {v}
      </button>{/each}
  </nav>
  <div class="pair-grid observation-grid">
    <form
      class="paper-panel"
      inert={!ready}
      onsubmit={(e) => {
        e.preventDefault();
        observe();
      }}
    >
      <h2>
        {{
          Maple: 'Primary redemption',
          Curve: 'Direct pool discovery',
          Arc: 'Arc v4 pool quote',
          Uniswap: 'Hosted routing',
        }[venue]}
      </h2>
      {#if venue === 'Uniswap'}<p class="subtle">
          This request sends the address, pair and amount to Uniswap. The server needs a verified Ethereum
          profile and a Uniswap API key.
        </p>{/if}
      <div class="form-grid">
        {#if venue === 'Arc' || venue === 'Uniswap'}
          <label>
            Direction<select bind:value={direction}>
              <option value="share_to_cash">Shares to USDC</option>
              <option value="cash_to_share">USDC to shares</option>
            </select>
          </label>
        {/if}
        <label>
          {venue === 'Maple' || venue === 'Curve' || direction === 'share_to_cash' ? 'Input · syrupUSDC shares' : 'Input · USDC'}
          <input required bind:value={amount} inputmode="decimal" />
        </label>
        {#if venue === 'Maple'}
          <label>Holder address (optional)<input bind:value={holder} placeholder="0x…" /></label>
        {/if}
        {#if venue === 'Curve'}
          <label>USDC for reverse quote<input required bind:value={cash} inputmode="decimal" /></label>
        {/if}
        {#if venue === 'Uniswap'}
          <label>
            Routing mode<select bind:value={mode}>
              <option value="standard">Standard</option><option value="guidestar">Guidestar</option>
            </select>
          </label>
          <label>Swapper address<input required bind:value={swapper} placeholder="0x…" /></label>
        {/if}
      </div>
      <a data-tour="desk-observations-history" class="button-quiet" href="/desk/history?source=routes">Explore observation history</a>
      <div class="actions-row">
        <button class="button-dark" disabled={busy}>{busy ? 'Reading…' : 'Request observation'}</button>
      </div>
      {#if venue !== 'Uniswap'}<div class="actions-row">
          <button
            type="button"
            class="button-quiet"
            disabled={busy}
            onclick={() => observe(examples[venue])}
          >
            Open recorded example
          </button>{#if venue === 'Curve'}<button
              type="button"
              class="button-quiet"
              disabled={busy}
              onclick={() => observe('incumbent-adjacent')}
            >
              Inspect recorded yUSD path
            </button>{/if}
        </div>{/if}
    </form>
    <section class="paper-panel" aria-live="polite">
      <h2>Observation evidence</h2>
      {#if problem}
        <EvidencePath
          title="Provider request"
          source="unavailable"
          steps={[
            { id: 'provider', label: venue, summary: 'Read-only request' },
            { id: 'failure', via: 'returns', label: 'Evidence unavailable', unavailable: true },
          ]}
        />
        <p class="error" role="alert">{problem}</p>
      {:else if payload}
        <dl class="kv">
          <dt>Source</dt>
          <dd>{venue} · {sources[source]}</dd>
          <dt>Observation time</dt>
          <dd>{observedAt ? textDate(observedAt) : 'Unavailable from provider'}</dd>
          {#if !observedAt && result.saved}<dt>Recorded time</dt><dd>{textDate(result.saved)}</dd>{/if}
          <dt>Outcome</dt>
          <dd>{payload.routing?.status || payload.status ? pretty(payload.routing?.status || payload.status) : 'Read recorded'}</dd>
          <dt>Execution</dt>
          <dd>Read only</dd>
        </dl>
        {#each observationPaths(venue, payload, units) as path (path.title)}
          <EvidencePath title={path.title} {source} steps={path.steps} />
        {/each}
        <dl class="kv">
          <dt>Provider</dt>
          <dd>{venue}</dd>
          {#if payload.chain_id != null}<dt>Network chain ID</dt>
            <dd>{payload.chain_id}</dd>{/if}
          {#if payload.block?.number != null}<dt>Observed block</dt>
            <dd>{payload.block.number}</dd>{/if}
          {#if payload.valuation}<dt>Book value</dt>
            <dd>{units(payload.valuation.book_assets)} USDC</dd>
            <dt>Loss-adjusted exit estimate</dt>
            <dd>{units(payload.valuation.exit_assets)} USDC</dd>
            <dt>Cash received</dt>
            <dd>Unknown</dd>{/if}
          {#if payload.amount_out != null}<dt>Quoted output</dt>
            <dd>
              {units(payload.amount_out)}
              {payload.direction === 'cash_to_share' ? 'syrupUSDC' : 'USDC'}
            </dd>{/if}
          {#if payload.known_two_leg_path_via_yusd}<dt>Shares through yUSD</dt>
            <dd>{payload.known_two_leg_path_via_yusd.share_to_cash.status.replaceAll('_', ' ')}</dd>
            <dt>USDC through yUSD</dt>
            <dd>{payload.known_two_leg_path_via_yusd.cash_to_share.status.replaceAll('_', ' ')}</dd>{/if}
        </dl>
        {#if archiveSelected}<a href={url('connections', { venue, archive: archiveSelected })}>Open this recorded observation directly</a>{/if}
        <Record value={payload} title="Inspect provider evidence" />
      {:else}<p class="subtle">Results include the source and block when the provider supplies them.</p>{/if}
    </section>
  </div>
</div>

<style>
  .observation-grid {
    align-items: start;
  }
</style>
