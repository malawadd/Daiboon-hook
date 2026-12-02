<script>
  import {reviewFeeStudy, displayFees} from './fee-study.mjs';
  import examples from './fee-examples.json';
  let { terms, setTerms } = $props();
  const defaults = {minimum:500, opening:3000, maximum:10000};
  let imported = $state(null), index = $state(''), error = $state('');
  let study = $derived(index === 'import' ? imported : index === '' ? null : examples[Number(index)]);
  let result = $derived(study ? reviewFeeStudy(study) : null);
  let current = $derived(terms ?? defaults);
  function setFee(field, event) {
    const input = event.currentTarget;
    setTerms({...current,[field]:input.value === '' ? null : input.valueAsNumber});
  }
  async function load(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    error = '';
    try {
      if (file.size > 1000000) throw Error('Choose an observation file under 1 MB.');
      const candidate = JSON.parse(await file.text());
      reviewFeeStudy(candidate);
      imported = candidate; index = 'import';
    } catch (e) { error = e.message; index = ''; }
    finally { input.value = ''; }
  }
</script>
<details class="fee-terms d-wide">
  <summary>Set the LP fee and compare issuer income</summary>
  <p>The issuer chooses the opening fee and the limits on later changes. 100 ppm is one basis point.</p>
  <div class="fee-inputs">
    <label>Minimum fee · ppm<input aria-label="Minimum fee in ppm" type="number" step="1" min="0" max={current.opening ?? 100000} required value={current.minimum} oninput={e => setFee('minimum',e)} /></label>
    <label>Opening fee · ppm<input aria-label="Opening fee in ppm" type="number" step="1" min={current.minimum ?? 0} max={current.maximum ?? 100000} required value={current.opening} oninput={e => setFee('opening',e)} /></label>
    <label>Maximum fee · ppm<input aria-label="Maximum fee in ppm" type="number" step="1" min={current.opening ?? 0} max="100000" required value={current.maximum} oninput={e => setFee('maximum',e)} /></label>
  </div>
  <label>Compare a measured workload<select bind:value={index} onchange={() => error = ''}>
    <option value="">Choose a fork study</option>
    {#each examples as example, i}<option value={String(i)}>{example.name} · {example.chainId === 8453 ? 'Base · ' + example.baselineFee + ' ppm baseline' : 'Ethereum'}</option>{/each}
    {#if imported}<option value="import">{imported.name} · imported</option>{/if}
  </select></label>
  <label>Or import your market observations<input type="file" accept=".json,application/json" onchange={load} /></label>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if study && result}
    <section class="fee-results" aria-live="polite">
      <small>{index === 'import' ? 'Issuer-supplied observations' : 'Recorded fork comparison'} · chain {study.chainId} · block {study.blockNumber}</small>
      {#if study.comparedVenues}<p>Compared routes · {study.comparedVenues}</p>{/if}
      <h3>{result.baseline.fee} → {result.proposed.fee} ppm</h3>
      <p>Modeled gross issuer LP fees if holders choose the best measured proceeds after gas.</p>
      <p>The comparison applies to this pair at the recorded block. Use your own order sizes and competing routes when setting terms for a different market.</p>
      {#each [['Selection orders',result.baseline,result.proposed,study.trainingIds.length],['Held-out orders',result.heldBaseline,result.heldProposed,study.validationIds.length]] as [label, before, after, count]}
        <div class="fee-row"><strong>{label}</strong><span>{displayFees(before.grossFees,study.quoteDecimals)} → {displayFees(after.grossFees,study.quoteDecimals)} {study.quoteSymbol}</span><small>{before.wins} → {after.wins} of {count} orders won</small></div>
      {/each}
      {#if study.proceedsInFeeCurrency === true && result.baseline.fee !== result.proposed.fee}
        <details>
          <summary>Compare what each held-out holder receives after gas</summary>
          <table>
            <caption>At the recorded mark, in {study.quoteSymbol}</caption>
            <thead><tr><th>Order</th><th>{result.baseline.fee} ppm</th><th>{result.proposed.fee} ppm</th><th>Best measured alternative</th></tr></thead>
            <tbody>
              {#each study.validationIds as id}
                {@const before = study.validationCandidates.find(c => c.fee === result.baseline.fee).orders.find(o => o.id === id)}
                {@const after = study.validationCandidates.find(c => c.fee === result.proposed.fee).orders.find(o => o.id === id)}
                <tr><th scope="row">{id}</th><td>{before.eligible ? displayFees(before.netOut,study.quoteDecimals) : 'Refused'}</td><td>{after.eligible ? displayFees(after.netOut,study.quoteDecimals) : 'Refused'}</td><td>{after.incumbentNet === null ? 'No qualifying fill' : displayFees(after.incumbentNet,study.quoteDecimals)}</td></tr>
              {/each}
            </tbody>
          </table>
        </details>
      {/if}
      {#if result.confirmed}
        <p>The higher-income fee kept the baseline wins and earned more on the held-out orders.</p>
        <button type="button" class="d-secondary" onclick={() => setTerms({minimum:study.minFee,opening:result.proposed.fee,maximum:study.maxFee})}>Use {result.proposed.fee} ppm and the tested bounds in this request</button>
      {:else}<p>{result.proposed.fee === result.baseline.fee ? 'The selection orders support keeping the baseline.' : 'The held-out orders did not establish a repeatable income gain.'}</p>{/if}
      <details><summary>Observation file and order IDs</summary><p>Selection · {study.trainingIds.join(', ')}<br/>Held out · {study.validationIds.join(', ')}</p><code>{study.blockHash}</code>
        <button type="button" class="d-secondary" onclick={async () => (await import('./client.js')).download('fee-observations.json',study)}>Download observations</button>
      </details>
    </section>
  {/if}
</details>
<style>
  .fee-terms {padding:.7rem 0}.fee-terms label {margin:.6rem 0}.fee-inputs,.fee-row {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.75rem}
  .fee-results {border-left:3px solid #a65327;padding:.6rem 1rem;margin:.8rem 0;background:var(--surface,#faf6ef)}
  .fee-row {border-top:1px solid #d9d0c7;padding:.6rem 0;align-items:baseline;font-variant-numeric:tabular-nums}
  .fee-results code {overflow-wrap:anywhere}.fee-results button {margin:.4rem 0}
  .fee-results table {border-collapse:collapse;width:100%;margin:.5rem 0;font-variant-numeric:tabular-nums}
  .fee-results caption {text-align:left;margin:.4rem 0}.fee-results th,.fee-results td {text-align:right;padding:.45rem;overflow-wrap:anywhere;border-bottom:1px solid #d9d0c7}
  .fee-results th:first-child {text-align:left}
</style>
