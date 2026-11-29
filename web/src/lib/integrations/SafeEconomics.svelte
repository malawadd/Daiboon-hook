<script>
  import { fields } from '#lib/desk/client.js';
  import Pairs from '#lib/desk/Pairs.svelte';
  import { costTerms, runState, safePost } from './safe.mjs';

  let state = $state({ busy: false, error: '' });
  let result = $state(null);
  function calculate(event) {
    const assumptions = fields(event);
    return runState(state, async () => {
      result = await safePost('economics', assumptions);
    });
  }
</script>

<form class="d-panel" onsubmit={calculate}>
  <h2>Operating economics</h2>
  <p class="d-muted">
    Use one cash currency for the whole period. Blank inputs remain unknown. Enter zero to record a known
    zero.
  </p>
  <div class="d-fields">
    {#each Object.entries(costTerms) as [name, label]}
      <label>{label}<input {name} inputmode="decimal" placeholder="Unknown" /></label>
    {/each}
  </div>
  <button type="submit" disabled={state.busy}>Calculate scenario</button>
  {#if state.error}<p class="d-notice" data-error="true" role="alert">{state.error}</p>{/if}
  {#if result}
    <Pairs
      rows={[
        ['Operator share of collected fees', result.operator_fee_entitlement],
        ['Total operator revenue', result.operator_revenue],
        ['Operator-paid gas cost', result.operator_gas_cost],
        ['Operator margin after costs', result.operator_margin],
        ['Sponsor cost of capital', result.sponsor_capital_carry],
      ]}
    />
    {#if result.unknown.length}<p class="d-muted">
        Missing inputs include {result.unknown.map((key) => costTerms[key]).join(', ')}.
      </p>{/if}
  {/if}
</form>
