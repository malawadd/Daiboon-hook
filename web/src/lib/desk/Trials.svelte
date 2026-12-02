<script>
  import { onMount } from 'svelte';
  import BuyerAdoption from './BuyerAdoption.svelte';
  import Pairs from './Pairs.svelte';
  import ServiceCheck from './ServiceCheck.svelte';
  import { api, command, download, fields, pretty, textDate, url } from './client.js';
  let { params } = $props();
  let catalog = $state(null);
  let requests = $state([]);
  let record = $state(null);
  let scope = $state('private_rehearsal');
  let requestId = $state('');
  let side = $state('omo');
  let digest = $state('');
  let started = $state('');
  let finished = $state('');
  let assessTrade = $state(true);
  let busy = $state(false);
  let message = $state('');
  let bad = $state(false);

  const labels = {
    provision: 'Fund and authorize',
    launch: 'Open market',
    operate: 'Deploy liquidity',
    renew: 'Fund replacement service',
    settle_predecessor: 'Pay predecessor retainer',
    trade: 'Settle customer trade',
    replace: 'Replace provider',
    close: 'Recover capital',
  };
  const decisions = {
    inconclusive: 'Evidence incomplete or unmatched',
    thresholds_met: 'Registered thresholds met',
    thresholds_missed: 'Registered thresholds missed',
  };
  const available = $derived(requests.filter((entry) => ['requested', 'selected'].includes(entry.status)));
  const remaining = $derived(
    (record?.protocol.issuers || []).filter((entry) => remainingSides(entry.request_id).length),
  );
  const nameFor = (id) =>
    requests.find((entry) => entry.id === id)?.title ||
    record?.protocol.issuers.find((entry) => entry.request_id === id)?.title ||
    id;

  function remainingSides(id) {
    return ['omo', 'incumbent'].filter(
      (value) => !record?.observations.some((entry) => entry.request_id === id && entry.side === value),
    );
  }
  function chooseCase() {
    side = remainingSides(requestId)[0] || 'omo';
    scope = 'private_rehearsal';
  }
  async function run(task, success = '') {
    if (busy) return;
    busy = true;
    bad = false;
    message = '';
    try {
      await task();
      message = success;
    } catch (err) {
      bad = true;
      message = err.message;
    } finally {
      busy = false;
    }
  }
  async function load() {
    const [trials, commissions] = await Promise.all([api('buyer-trials'), api('commissions')]);
    catalog = trials;
    requests = commissions.requests;
  }
  async function open(id) {
    record = await api('buyer-trial', { params: { id } });
    requestId = remaining[0]?.request_id || '';
    chooseCase();
    digest = '';
    started = '';
    finished = '';
  }
  onMount(() =>
    run(async () => {
      await load();
      if (params.has('id')) await open(params.get('id'));
    }),
  );
  function register(event) {
    const formData = new FormData(event.currentTarget);
    const stages = formData.getAll('stages');
    const values = fields(event);
    return run(async () => {
      if (values.issuer0 === values.issuer1)
        throw new Error('Choose two requests owned by different issuers.');
      const { buyer, observer, incumbent, currency, measurement_terms } = values;
      const body = {
        buyer,
        observer,
        incumbent,
        currency,
        measurement_terms,
        stages,
        issuers: [0, 1].map((index) => ({
          request_id: values[`issuer${index}`],
          incumbent_reference: values[`reference${index}`],
          ...(stages.includes('trade') && { delivery: {
            normal_entry: values[`entry${index}`],
            minimum_output_raw: values[`minimum${index}`],
          } }),
        })),
        thresholds: Object.fromEntries(
          ['min_minutes_saved', 'min_cost_saved_minor', 'max_waivers'].map((key) => [
            key,
            Number(values[key]),
          ]),
        ),
      };
      const trial = await command('buyer-trials', body);
      location.assign(url('trials', { id: trial.id }));
    });
  }
  function observe(event) {
    const values = fields(event);
    return run(async () => {
      const body = {
        ...values,
        id: record.id,
        revision: record.revision,
        minutes: Number(values.minutes),
        cost_minor: Number(values.cost_minor),
        started_at: new Date(values.started_at).toISOString(),
        finished_at: new Date(values.finished_at).toISOString(),
        waivers: values.waivers
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      };
      const result = await command('buyer-trial-observation', body);
      await open(result.id);
    }, 'Observation recorded.');
  }
  function reportAdoption(values) {
    return run(async () => {
      record = await command('buyer-trial-observation', {
        ...values,
        id: record.id,
        revision: record.revision,
      });
      const summary = catalog.trials.find((entry) => entry.id === record.id);
      if (summary) summary.adoption_report_count = record.adoption_evidence.length;
    }, 'Outside report recorded.');
  }
  function timeWindow() {
    const local = (value) => new Date(+value - value.getTimezoneOffset() * 60000).toISOString().slice(0, 23);
    started = local(new Date(record.registered_at));
    finished = local(new Date());
  }
  function hashFile(event) {
    const file = event.currentTarget.files[0];
    if (file)
      run(async () => {
        digest = Array.from(
          new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())),
          (value) => value.toString(16).padStart(2, '0'),
        ).join('');
      }, 'File digest calculated.');
  }
</script>

<header class="d-head">
  <div>

    <h1 data-tour="desk-trials-title">Buyer trials</h1>
    <a href="/desk/trials?view=routing">Compare launch pricing and holder proceeds →</a>
    <p>
      Register a matched comparison with an incumbent, then collect operating evidence against the agreed
      thresholds.
    </p>
  </div>
  {#if record}<a class="d-btn" href={url('trials')}>Register a trial</a>{:else}<button
      class="d-secondary"
      disabled={busy}
      onclick={() => run(load)}
    >
      Refresh eligible requests
    </button>{/if}
</header>
{#if message}<p class="d-notice" data-error={bad} role={bad ? 'alert' : 'status'}>{message}</p>{/if}
<div class="d-split">
  <div class="d-stack">
    {#if record}
      <section class="d-panel">
        <div class="d-row d-between">
          <div>
            <small>Registered {textDate(record.registered_at)}</small>
            <h2>{record.protocol.buyer} · {record.protocol.incumbent}</h2>
          </div>
          <button class="d-secondary" onclick={() => download(`buyer-trial-${record.id}.json`, record)}>
            Export trial evidence
          </button>
        </div>
        <h3>{decisions[record.decision.status] || pretty(record.decision.status)}</h3>
        <p>{record.decision.reason}</p>
        <p class="d-muted">{record.scope}</p>
        <Pairs
          rows={[
            ['Observer', record.protocol.observer],
            ['Currency', record.protocol.currency],
            ['Assessed stages', record.protocol.stages.map((key) => labels[key] || pretty(key)).join(', ')],
          ]}
        />
        {#each record.decision.gaps || [] as gap}<small>{gap}</small>{/each}
        {#each record.decision.pairs || [] as pair}<article class="d-panel">
            <h3>{nameFor(pair.request_id)}</h3>
            <Pairs
              rows={[
                ['Minutes saved', pair.minutes_saved],
                ['Cost saved · minor units', pair.cost_saved_minor],
                ['Waivers', pair.omo_waivers],
                [
                  'Thresholds met',
                  pair.thresholds_met == null ? 'Undetermined' : pair.thresholds_met ? 'Yes' : 'No',
                ],
              ]}
            />
            {#if pair.trader_delivery}
              <p>Trader received <strong>{pair.trader_delivery.credited_raw}</strong> base units.
                The incumbent observer recorded {pair.trader_delivery.incumbent_reported_raw}.
                The registered minimum was {pair.trader_delivery.minimum_raw}.</p>
            {/if}
          </article>{/each}
        <details>
          <summary>Registered protocol and digest</summary>
          <pre>{JSON.stringify({ protocol: record.protocol, sha256: record.protocol_sha256 }, null, 2)}</pre>
        </details>
      </section>
      {#key `${record.id}:${record.revision}`}
        <BuyerAdoption {record} {busy} onreport={reportAdoption} />
      {/key}
      <section class="d-panel">
        <h2>Matched issuer cases</h2>
        <div class="d-stack d-list">
          {#each record.protocol.issuers as entry (entry.request_id)}<article class="d-stack">
              <h3>{nameFor(entry.request_id)}</h3>
              <p>Incumbent case · {entry.incumbent_reference}</p>
              {#if entry.delivery}<p>
                {entry.delivery.normal_entry === 'router_selected' ? "Trader’s usual router must select the pool" : 'Trader chooses the pool directly'}
                · Minimum {entry.delivery.minimum_output_raw} {entry.terms.direction === 'asset_to_quote' ? 'quote' : 'asset'} base units.
              </p>{/if}
              <div class="d-row">
                {#each record.protocol.stages as key}<span
                    class="d-pill"
                    data-tone={record.omo_evidence?.[entry.request_id]?.stages?.[key]?.complete
                      ? 'active'
                      : ''}
                  >
                    {labels[key] || pretty(key)} · {record.omo_evidence?.[entry.request_id]?.stages?.[key]
                      ?.complete
                      ? 'Recorded'
                      : 'Pending'}
                  </span>{/each}
              </div>
              <a href={url('commission', { id: entry.request_id })}>Open commissioning record</a>
              {#if entry.delivery?.normal_entry === 'direct_pool' && requests.some((market) => market.id === entry.request_id && !['requested', 'selected'].includes(market.status))}
                <details>
                  <summary>Simulate the registered holder order</summary>
                  <ServiceCheck marketId={entry.request_id} assetSymbol={entry.terms.symbol || 'asset'}
                    registered={{ direction: entry.terms.direction, trade_size: entry.terms.trade_size, minimum_out: entry.delivery.minimum_output_raw }} />
                </details>
              {/if}
            </article>{/each}
        </div>
      </section>
      {#if remaining.length}<section class="d-panel">
          <h2>Record an observation</h2>
          <form onsubmit={observe}>
            <div class="d-fields">
              <label>
                Issuer case<select name="request_id" bind:value={requestId} onchange={chooseCase} required>
                  {#each remaining as entry}<option value={entry.request_id}>
                      {nameFor(entry.request_id)}
                    </option>{/each}
                </select>
              </label><label>
                Workflow side<select
                  name="side"
                  bind:value={side}
                  onchange={() => {
                    scope = 'private_rehearsal';
                  }}
                >
                  {#each remainingSides(requestId) as value}<option {value}>
                      {value === 'omo' ? 'Daiboon' : 'Incumbent process'}
                    </option>{/each}
                </select>
              </label>
              <label>
                Environment<select name="scope" bind:value={scope}>
                  <option value="private_rehearsal">
                    Private rehearsal
                  </option>{#if side === 'incumbent'}<option value="external_operation">
                      External operation
                    </option>{/if}
                </select>
              </label><label>
                Outcome<select name="outcome">
                  <option value="completed">Completed</option><option value="failed">Failed</option>
                </select>
              </label>
              <label>
                Observer<input name="observer" value={record.protocol.observer} required />
              </label><label>
                Active minutes<input name="minutes" type="number" min="0" required />
              </label><label>
                Window starts · local time<input
                  name="started_at"
                  type="datetime-local"
                  step="0.001"
                  bind:value={started}
                  required
                />
              </label><label>
                Window ends · local time<input
                  name="finished_at"
                  type="datetime-local"
                  step="0.001"
                  bind:value={finished}
                  required
                />
              </label><label>
                Cost · {record.protocol.currency} minor units<input
                  name="cost_minor"
                  type="number"
                  min="0"
                  required
                />
              </label>
              {#if record.schema === 'omo.buyer-trial.v2' && side === 'incumbent'}
                <label>Incumbent settlement network identity<input name="delivered_network"
                  required placeholder="Network identity from the incumbent evidence" /></label>
                <label>Incumbent output token address<input name="delivered_output_token" required
                  pattern={'0x[0-9a-fA-F]{40}'} placeholder="0x…" /></label>
                <label>Output received for the matched order · token base units
                  <input name="delivered_output_raw" required inputmode="numeric" pattern="0|[1-9][0-9]*" />
                </label>
              {/if}
              <button type="button" class="d-secondary" onclick={timeWindow}>
                Use registration time through now
              </button>
              <label class="d-wide">
                Waivers or exceptions · one per line<textarea name="waivers" rows="2"></textarea>
              </label><label>
                Evidence reference<input
                  name="evidence_reference"
                  required
                  placeholder="Document, ticket, or URL"
                />
              </label><label>
                Evidence SHA-256<input
                  name="evidence_sha256"
                  bind:value={digest}
                  required
                  pattern={'[0-9a-f]{64}'}
                  spellcheck="false"
                />
              </label><label>
                Calculate digest from a local file<input type="file" onchange={hashFile} />
              </label><label class="d-wide">
                Observation notes<textarea name="notes" rows="2"></textarea>
              </label>
            </div>
            <button disabled={busy}>Save observation</button>
          </form>
        </section>{/if}
      {#if record.observations.length}<section class="d-panel">
          <h2>Recorded observations</h2>
          {#each record.observations as entry}<details>
              <summary>
                {nameFor(entry.request_id)} · {entry.side === 'omo' ? 'Daiboon' : 'Incumbent'} · {pretty(
                  entry.outcome,
                )}
              </summary>
              <pre>{JSON.stringify(entry, null, 2)}</pre>
            </details>{/each}
        </section>{/if}
    {:else}<section class="d-panel">
        <h2>Register comparison protocol</h2>
        <p class="d-muted">Choose two eligible commissioning requests from different issuer accounts.</p>
        <form onsubmit={register}>
          <div class="d-fields">
            <label>Buyer or team<input name="buyer" required /></label><label>
              Incumbent process or provider<input name="incumbent" required />
            </label><label>Observer<input name="observer" required /></label><label>
              Cost currency code<input name="currency" value="USD" required pattern={'[A-Z]{3}'} />
            </label><label class="d-wide">
              Measurement terms<textarea
                name="measurement_terms"
                required
                placeholder="Define who times the work, what costs count, and how exceptions are recorded."
              ></textarea>
            </label>
            {#each [0, 1] as index}<label>
                Issuer request {index + 1}<select name={`issuer${index}`} required>
                  <option value="" disabled selected>
                    Choose an issuer request
                  </option>{#each available as entry (entry.id)}<option value={entry.id}>
                      {entry.title} · {pretty(entry.issuer)}
                    </option>{/each}
                </select>
              </label><label>
                Incumbent case {index + 1}<input name={`reference${index}`} required />
              </label>
              {#if assessTrade}
                <label>Trader entry for case {index + 1}<select name={`entry${index}`} required>
                  <option value="" disabled selected>Choose the customer's usual path</option>
                  <option value="direct_pool">Customer selects this market directly</option>
                  <option value="router_selected">Customer’s router must select this market</option>
                </select></label>
                <label>Minimum output for case {index + 1} · token base units
                  <input name={`minimum${index}`} required inputmode="numeric" pattern="[1-9][0-9]*" />
                </label>
              {/if}
            {/each}
            <label>
              Minimum minutes saved per case<input
                type="number"
                name="min_minutes_saved"
                min="0"
                value="1"
                required
              />
            </label><label>
              Minimum cost saved · minor units<input
                type="number"
                name="min_cost_saved_minor"
                min="0"
                value="0"
                required
              />
            </label><label>
              Maximum Daiboon waivers per case<input
                type="number"
                name="max_waivers"
                min="0"
                value="0"
                required
              />
            </label>
          </div>
          <fieldset>
            <legend>Assessed workflow stages</legend><input
              type="hidden"
              name="stages"
              value="launch"
            />{#each catalog?.stages || [] as key}<label class="d-check">
                <input type="checkbox" name="stages" value={key} checked disabled={key === 'launch'}
                  onchange={(event) => { if (key === 'trade') assessTrade = event.currentTarget.checked; }} />
                {labels[key] || pretty(key)}
              </label>{/each}
          </fieldset>
          {#if assessTrade}<p class="d-muted">For each issuer, name the usual caller and the incumbent venue in
            the measurement terms. Both must serve the same input in the same assets. A passing trade must
            meet the minimum and match or exceed the incumbent proceeds. A direct swap leaves automatic route
            selection unverified.</p>{/if}
          <button disabled={busy || available.length < 2}>Register trial</button>
        </form>
        {#if catalog && available.length < 2}<a href={url('commission')}>
            Create an eligible issuer request
          </a>{/if}
      </section>{/if}
  </div>
  <aside class="d-panel">
    <h2>Saved trials</h2>
    <div class="d-stack d-list">
      {#each catalog?.trials || [] as entry (entry.id)}<article>
          <a href={url('trials', { id: entry.id })}>{entry.buyer || entry.protocol?.buyer || entry.id}</a>
          <p><small>
            {entry.observation_count} observations
            {#if entry.adoption_report_count} · {entry.adoption_report_count} outside {entry.adoption_report_count === 1 ? 'report' : 'reports'}{/if}
          </small></p>
        </article>{:else}<p class="d-muted">No registered trials.</p>{/each}
    </div>
    {#if record}<button
        class="d-secondary"
        disabled={busy}
        onclick={() =>
          run(async () => {
            await load();
            await open(record.id);
          }, 'Trial refreshed.')}
      >
        Refresh trial
      </button>{/if}
  </aside>
</div>
