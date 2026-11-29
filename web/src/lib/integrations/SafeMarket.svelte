<script>
  import { amount, fields, pretty, raw } from '#lib/desk/client.js';
  import Pairs from '#lib/desk/Pairs.svelte';
  import SafePayload from './SafePayload.svelte';
  import { conversionUrl, directions, runState, safePost, venues } from './safe.mjs';

  let state = $state({ busy: false, error: '' });
  let snapshot = $state(null);
  let quoted = $state(null);
  let depth = $state(null);
  let reference = $state('');
  const execute = (operation) => runState(state, operation);

  function quote(event) {
    const input = fields(event);
    return execute(async () => {
      quoted = await safePost('quote', { direction: input.direction, amount_in: raw(input.amount, true) });
      snapshot = quoted.payload;
    });
  }

  function measure(event) {
    const input = fields(event);
    return execute(async () => {
      depth = await safePost('depth', {
        direction: input.direction,
        amounts: input.sizes.split(',').map((size) => raw(size, true)),
        shortfall_bps: Number(input.bps),
      });
    });
  }

  function clock(operation) {
    return execute(async () => {
      snapshot = (await safePost('local-reference', { operation, expected_hash: snapshot.block.hash }))
        .payload.after;
      reference =
        operation === 'expire'
          ? 'Fixture reference expired. Read a new quote to check refusal.'
          : 'Fixture reference renewed.';
      quoted = null;
    });
  }
</script>

<div class="d-stack">
  <h2>Market and quotes</h2>
  {#if state.error}<p class="d-notice" data-error="true" role="alert">{state.error}</p>{/if}
  <form class="d-panel" onsubmit={quote}>
    <h3>Quote exact input</h3>
    <div class="d-fields">
      <label>
        Direction<select name="direction">
          {#each directions as [value, label]}<option {value}>{label}</option>{/each}
        </select>
      </label>
      <label>Input in whole tokens<input name="amount" inputmode="decimal" value="1000" required /></label>
    </div>
    <button type="submit" disabled={state.busy}>Compare onchain quotes</button>
    {#if quoted}
      <p class="d-muted">Exact input at block {quoted.payload.block.number} before gas</p>
      <div class="d-grid">
        {#each Object.entries( { hook: quoted.payload.quote, facility: quoted.payload.facility_quote } ) as [venue, result]}
          {#if result}<article class="d-panel">
              <h3>{venues[venue]}</h3>
              <p>
                {result.status === 'quoted'
                  ? `${amount(result.amount_out)} output`
                  : result.error || result.reason || 'Contract refused the quote'}
              </p>
              <small>{pretty(result.connector)}</small>
              {#if result.status === 'quoted'}<a
                  href={conversionUrl('actions', {
                    action: venue === 'hook' ? 'hooked_swap' : 'facility_swap',
                    token: result.token_in,
                    amount: amount(result.amount_in, false),
                    minimum: amount(((BigInt(result.amount_out) * 9950n) / 10000n).toString(), false),
                  })}
                >
                  Prepare this trade
                </a>{/if}
            </article>{/if}
        {/each}
      </div>
      <SafePayload value={quoted} label="Matched quotes and state assumptions" />
    {/if}
  </form>
  <section class="d-panel">
    <div class="d-row d-between">
      <h3>Pool state</h3>
      <button
        class="d-secondary"
        disabled={state.busy}
        onclick={() =>
          execute(async () => {
            snapshot = (await safePost('chain', {})).payload;
          })}
      >
        Read chain state
      </button>
    </div>
    {#if snapshot}
      <p>{snapshot.deployment.name} · chain {snapshot.deployment.chain_id} · block {snapshot.block.number}</p>
      <div class="d-grid">
        {#each Object.entries({ hook: snapshot.market, facility: snapshot.facility }) as [venue, market]}
          {#if market}<article class="d-panel">
              <h3>{venues[venue]}</h3>
              <Pairs
                rows={[
                  ['Sponsor shares', amount(market.ledger.owner0)],
                  ['Sponsor cash', amount(market.ledger.owner1)],
                  ['Cash floor', amount(market.policy.cash_floor)],
                  ['Share ceiling', amount(market.policy.share_ceiling)],
                  ['Reference age', `${market.reference.age_seconds} seconds`],
                  [
                    'Reference rule',
                    market.reference.accepted_by_frozen_reference_rule ? 'Accepted' : 'Refusing new trades',
                  ],
                ]}
              />
            </article>{/if}
        {/each}
      </div>
      <div class="d-row">
        <button class="d-secondary" disabled={state.busy} onclick={() => clock('expire')}>
          Expire fixture reference
        </button><button class="d-secondary" disabled={state.busy} onclick={() => clock('refresh')}>
          Renew fixture reference
        </button>
      </div>
      {#if reference}<p class="d-notice" role="status">{reference}</p>{/if}
      <SafePayload
        value={snapshot}
        label="Pool key, authority, code hashes and ledger"
        file="safe-pool-state"
      />
    {/if}
  </section>
  <form class="d-panel" onsubmit={measure}>
    <h3>Measure available depth</h3>
    <div class="d-fields">
      <label>
        Direction<select name="direction">
          {#each directions as [value, label]}<option {value}>{label}</option>{/each}
        </select>
      </label>
      <label>
        Maximum shortfall (bps)<input type="number" min="0" max="10000" name="bps" value="50" required />
      </label>
      <label class="d-wide">
        Whole token sizes, comma separated<input name="sizes" value="1000, 25000, 125000" required />
      </label>
    </div>
    <button disabled={state.busy} type="submit">Measure depth</button>
    {#if depth}
      <p>Independent quotes at block {depth.payload.block.number}</p>
      <div class="d-grid">
        {#each Object.entries(depth.payload.venues) as [venue, result]}
          <article class="d-panel">
            <h3>{venues[venue]}</h3>
            <Pairs
              rows={result.rows.map((row) => [
                `${amount(row.amount_in)} in`,
                row.quote.status === 'quoted'
                  ? `${amount(row.quote.amount_out)} out · ${row.meets_customer_threshold ? 'within limit' : 'below minimum'}`
                  : row.quote.reason || 'Refused',
              ])}
            />
          </article>
        {/each}
      </div>
      <a href={conversionUrl('mandates', { observation: depth.id })}>Attach depth observation to mandate</a>
      <SafePayload value={depth} label="Depth observation" file="safe-depth" />
    {/if}
  </form>
  <a href="/desk/connections">Maple, Curve, Arc and hosted market data</a>
</div>
