<script>
  import { amount, api, download, raw, short } from './client.js';

  let { marketId, assetSymbol = 'asset', quoteSymbol = 'dUSD', bearer, registered } = $props();
  let direction = $state('asset_to_quote');
  let size = $state(''), floor = $state(''), wallet = $state(''), block = $state('');
  const side = $derived(registered?.direction ?? direction);
  let observation = $state(null), baseline = $state(null), busy = $state(false), error = $state('');
  let firstBlock = $state(), lastBlock = $state(), samples = $state(4), period = $state(null);
  const input = $derived(side === 'asset_to_quote' ? assetSymbol : quoteSymbol);
  const output = $derived(side === 'asset_to_quote' ? quoteSymbol : assetSymbol);
  const reasons = {
    FULL_INPUT: 'The full order met the minimum.',
    BELOW_MINIMUM: 'The full order returned less than the minimum.',
    PARTIAL_INPUT: 'The pool filled only part of the requested size.',
    OUTFLOW_LIMIT: 'The swap would exceed the issuer’s remaining outflow allowance.',
    NO_LIQUIDITY: 'No executable liquidity was available for this order.',
    PAUSED: 'The pool was paused.', EXPIRED: 'The issuer’s mandate had expired.',
    UNINITIALIZED: 'The market had yet to open.', WALLET_BALANCE: 'The holder lacked the required input balance.',
    WALLET_ALLOWANCE: 'The holder had insufficient router approval.',
    BLOCK_UNAVAILABLE: 'The requested block could not be confirmed on this chain.',
    SIMULATION_UNAVAILABLE: 'The chain could not establish the result for this state.',
  };
  const scale = $derived(observation?.amount_out == null ? 0n :
    [BigInt(observation.amount_out), BigInt(observation.minimum_out)].reduce((a, b) => a > b ? a : b));
  const width = (n) => scale ? Number(BigInt(n) * 10000n / scale) / 100 : 0;

  async function check(event) {
    event.preventDefault();
    busy = true;
    observation = null;
    period = null;
    error = '';
    try {
      const body = { id: marketId, direction: side, amount: registered?.trade_size ?? raw(size, true),
        minimum_out: registered?.minimum_out ?? raw(floor, true) };
      if (wallet.trim()) body.wallet = wallet.trim();
      if (block.trim()) body.block_hash = block.trim();
      const observe = (body) => api(bearer ? 'supplier-service-check' : 'service-check', { body, bearer });
      if (event.submitter?.value === 'window') {
        delete body.block_hash;
        body.window = { first: firstBlock, last: lastBlock, count: samples };
        period = await observe(body);
        return;
      }
      if (baseline) baseline = await observe({ ...body, block_hash: baseline.requested_block_hash ?? baseline.block_hash });
      observation = await observe(body);
    } catch (cause) {
      error = cause.message;
    } finally {
      busy = false;
    }
  }
</script>

<section class="d-panel service" aria-label="Holder execution check">
  <h2>Holder execution check</h2>
  <p>Could this holder trade the full amount through the market’s direct router at their minimum proceeds?</p>
  <form onsubmit={check} oninput={(event) => {
    observation = null;
    period = null;
    error = '';
    if (event.target.name !== 'block') baseline = null;
  }}>
    <fieldset disabled={busy}>
      {#if registered}
        <p>Registered order · {amount(registered.trade_size)} {input} for at least {amount(registered.minimum_out)} {output}</p>
      {:else}
      <div class="d-fields">
        <label>Side to check<select bind:value={direction}><option value="asset_to_quote">Sell {assetSymbol}</option><option value="quote_to_asset">Buy {assetSymbol}</option></select></label>
        <label>Holder order size · {input}<input bind:value={size} inputmode="decimal" required /></label>
        <label>Minimum proceeds · {output}<input bind:value={floor} inputmode="decimal" required /></label>
      </div>
      {/if}
      <details><summary>Wallet and historical block</summary>
        <label>Holder address<input bind:value={wallet} placeholder="Use the funded example wallet" spellcheck="false" /></label>
        <label>Block hash<input name="block" bind:value={block} placeholder="Use the latest committed block" spellcheck="false" /></label>
      </details>
      <button>{busy ? 'Checking the pool…' : 'Check holder execution'}</button>
      <details>
        <summary>Check this order across a period</summary>
        <div class="d-fields">
          <label>First block<input type="number" min="0" bind:value={firstBlock} /></label>
          <label>Last block<input type="number" min="1" bind:value={lastBlock} /></label>
          <label>Number of samples<input type="number" min="2" max="12" bind:value={samples} /></label>
        </div>
        <button class="d-secondary" value="window" disabled={firstBlock == null || lastBlock == null || !(firstBlock < lastBlock) || !(samples >= 2 && samples <= Math.min(12, lastBlock - firstBlock + 1))}>Sample holder coverage</button>
      </details>
    </fieldset>
  </form>
  {#if error}<p role="alert" class="d-notice">{error}</p>{/if}
  {#if period}
    <div class="observation" role="status">
      <strong>Order met at {period.samples.filter((sample) => sample.status === 'met').length} of {period.samples.length} sampled blocks</strong>
      <p>Coverage between samples is unobserved. A refusal records what happened to the order. Responsibility requires the service terms.</p>
      <ol class="samples">
        {#each period.samples as sample (sample.block)}
          <li data-state={sample.status}><b>Block {sample.block}</b> {reasons[sample.code]} {sample.amount_out == null ? '' : amount(sample.amount_out) + ' ' + output}
            <small>Operator {sample.operator ? short(sample.operator) : 'unobserved'}</small></li>
        {/each}
      </ol>
      <button class="d-secondary" onclick={() => download('holder-coverage-window.json', period)}>Download period evidence</button>
    </div>
  {/if}
  {#if observation}
    <div class="observation" role="status">
      <strong>{reasons[observation.code] || 'The result could not be established.'}</strong>
      {#if observation.block != null}<small>Block {observation.block} · direct pool simulation</small>{/if}
      {#if scale}
        <dl>
          <div><dt>Simulated proceeds</dt><dd>{amount(observation.amount_out)} {output}</dd><i aria-hidden="true" style:width={width(observation.amount_out) + '%'}></i></div>
          <div><dt>Required proceeds</dt><dd>{amount(observation.minimum_out)} {output}</dd><i aria-hidden="true" style:width={width(observation.minimum_out) + '%'}></i></div>
        </dl>
        <small>Simulated debit {amount(observation.amount_in)} of {amount(observation.requested_in)} {input}</small>
      {/if}
      <small>Holder {short(observation.wallet)} · Router {short(observation.router)}</small>
      {#if baseline}
        <p><b>Pinned observation</b> · {baseline.block == null ? short(baseline.requested_block_hash) : 'block ' + baseline.block}<br />
          {reasons[baseline.code]} {baseline.amount_out == null ? '' : amount(baseline.amount_out) + ' ' + output}</p>
        <button class="d-secondary" onclick={() => baseline = null}>Unpin comparison</button>
      {:else if observation.block_hash}
        <button class="d-secondary" onclick={() => { baseline = observation; block = ''; }}>Pin block to compare</button>
      {/if}
      <button class="d-secondary" onclick={() => download('holder-execution.json', baseline ? { pinned: baseline, observation } : observation)}>Download observation</button>
    </div>
  {/if}
</section>

<style>
  .service fieldset { margin:0; padding:0; border:0; min-width:0; }
  .service details { margin:.7rem 0; }
  .service details label { margin-top:.5rem; }
  .observation { margin-top:1rem; border-inline-start:3px solid #9f461a; padding:.65rem 1rem; background:#f6efe5; }
  .observation small { display:block; margin:.35rem 0; }
  dl { margin:.8rem 0; }
  dl div { display:grid; grid-template-columns:1fr auto; gap:.2rem .5rem; margin-block:.6rem; }
  dd { margin:0; font-variant-numeric:tabular-nums; }
  i { grid-column:1 / -1; background:#a34e28; height:.35rem; }
  dl div + div i { background:repeating-linear-gradient(90deg,#70675e 0 4px,transparent 4px 6px); }
  .samples { list-style:none; padding:0; }
  .samples li { margin:.5rem 0; padding-left:.7rem; border-left:3px dashed #756c64; }
  .samples li[data-state="met"] { border-left:3px solid #577057; }
  .samples li[data-state="missed"] { border-color:#a34e28; }
</style>
