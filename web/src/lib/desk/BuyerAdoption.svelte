<script>
  import { fields, textDate } from './client.js';

  let { record, busy, onreport } = $props();
  let milestone = $state('');
  const stages = {
    independent_integration: 'Independent integration',
    first_purchase: 'First purchase',
    second_purchase: 'Second purchase',
  };
  const reports = $derived(record.adoption_evidence || []);
  const first = $derived(reports.find((report) => report.milestone === 'first_purchase'));
  const purchase = $derived(milestone === 'first_purchase' || milestone === 'second_purchase');
  const available = $derived(Object.keys(stages).filter((stage) =>
    (stage !== 'second_purchase' || first) && !reports.some((report) => report.milestone === stage),
  ));
  const markets = $derived(record.protocol.issuers.filter((entry) =>
    milestone !== 'second_purchase' || entry.request_id !== first?.request_id,
  ));

  function submit(event) {
    const values = fields(event);
    onreport({
      ...values,
      milestone,
      scope: 'external_operation',
      observed_at: new Date(values.observed_at).toISOString(),
      chain_id: Number(values.chain_id),
      ...(purchase ? { paid_minor: Number(values.paid_minor) } : { minutes: Number(values.minutes) }),
    });
  }
</script>

<section class="d-panel" aria-labelledby="outside-evidence-heading">
  <h2 id="outside-evidence-heading">Outside buyer evidence</h2>
  <p class="d-muted">These issuer-desk reports await independent verification. Private rehearsal evidence appears in the matched comparison.</p>
  <ul class="milestones">
    {#each Object.entries(stages) as [key, label] (key)}
      {@const report = reports.find((entry) => entry.milestone === key)}
      <li>
        {#if report}
          <details>
            <summary><strong>{label}</strong> · Reported {textDate(report.observed_at)}</summary>
            <dl>
              <dt>{key === 'independent_integration' ? 'Integrator' : 'Budget owner'}</dt><dd>{report.actor}</dd>
              <dt>Market</dt><dd>{record.protocol.issuers.find((entry) => entry.request_id === report.request_id)?.title}
                · Chain {report.market.chain_id}<br /><code>{report.market.pool_id}</code></dd>
              {#if key === 'independent_integration'}
                <dt>Active effort</dt><dd>{report.minutes} person-minutes</dd>
                <dt>Normal route</dt><dd>{report.route_reference}</dd>
              {:else}
                <dt>Reported payment</dt><dd>{report.paid_minor} {report.currency} minor units</dd>
                <dt>Budget decision</dt><dd>{report.decision_reference}</dd>
                <dt>Service terms</dt><dd>{report.terms_reference}</dd>
              {/if}
              <dt>Evidence</dt><dd>{report.evidence_reference}<br /><code>{report.evidence_sha256}</code></dd>
            </dl>
          </details>
        {:else}
          <strong>{label}</strong> · <span class="d-muted">Awaiting report</span>
        {/if}
      </li>
    {/each}
  </ul>
  {#if available.length}
    <details>
      <summary>Record an outside result</summary>
      <form class="d-stack" onsubmit={submit}>
        <div class="d-fields">
          <label>Milestone<select bind:value={milestone} required>
            <option value="" disabled>Choose a milestone</option>
            {#each available as stage (stage)}<option value={stage}>{stages[stage]}</option>{/each}
          </select></label>
          {#if milestone}
            {#key milestone}
              <label>Registered market<select name="request_id" required>
                <option value="" disabled selected>Choose a market</option>
                {#each markets as entry (entry.request_id)}<option value={entry.request_id}>{entry.title}</option>{/each}
              </select></label>
              <label>{purchase ? 'Payment date and time' : 'Execution date and time'} · local time
                <input name="observed_at" type="datetime-local" step="0.001" required />
              </label>
              <label>{purchase ? 'Budget owner' : 'Independent integrator'}<input name="actor" maxlength="160" required /></label>
              <label>External chain ID<input type="number" name="chain_id" min="1" max="9007199254740991" required /></label>
              <label>External v4 pool ID<input name="pool_id" pattern={'0x[0-9a-fA-F]{64}'} required /></label>
              {#if purchase}
                <label>Amount paid ({record.protocol.currency} minor units)<input name="paid_minor" type="number" min="1" max="1000000000000" required /></label>
                <label>Budget decision reference<input name="decision_reference" maxlength="1000" required /></label>
                <label>Agreed service terms reference<input name="terms_reference" maxlength="1000" required /></label>
              {:else}
                <label>Active person-minutes<input name="minutes" type="number" min="1" max="1000000000000" required /></label>
                <label>Normal route or caller reference<input name="route_reference" maxlength="1000" required /></label>
              {/if}
              <label>{purchase ? 'Payment evidence reference' : 'Execution evidence reference'}<input name="evidence_reference" maxlength="1000" required /></label>
              <label>Evidence SHA-256<input name="evidence_sha256" pattern={'[0-9a-f]{64}'} required /></label>
            {/key}
          {/if}
        </div>
        <button disabled={busy || !milestone}>Save outside report</button>
      </form>
    </details>
  {/if}
</section>

<style>
  .milestones { list-style: none; margin: .7rem 0; padding: 0; }
  .milestones li { border-block-end: 1px solid var(--d-line, #d9d4ca); padding: .55rem 0; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: .35rem .75rem; font-size: .9rem; }
  dd { margin: 0; overflow-wrap: anywhere; }
  form { margin-top: .7rem; }
</style>
