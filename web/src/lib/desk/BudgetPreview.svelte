<script>
  import { amount, api, download, raw } from './client.js';
  let { asset, quote, deployBps, budget, fee = 3000, apply } = $props();
  let limits = $state(''), tape = $state('sell 5 4.75\nsell 5 4.75\nsell 5 4.75\nbuy 1 0.9');
  let busy = $state(false), error = $state(''), report = $state(null), verifiedInputs = $state('');
  const identity = $derived(JSON.stringify([asset, quote, deployBps, budget, fee, limits, tape]));
  const shown = $derived(identity === verifiedInputs ? report : null);
  async function compare() {
    if (busy) return;
    busy = true; error = ''; report = null;
    const version = identity;
    try {
      const base = BigInt(raw(String(budget)));
      const caps = limits.trim() ? limits.split(',').map(x => raw(x)) :
        [...new Set([base / 2n, base, base * 2n, ...(base < 2n ? [2n] : [])].map(String))];
      const orders = tape.trim().split(/\r?\n/).map(line => {
        const [side, input, floor, extra] = line.trim().split(/\s+/);
        if (!input || !floor || extra) throw Error('Use one order per line with side, input and minimum proceeds.');
        return { side, amount: raw(input, true), minimum: raw(floor) };
      });
      report = await api('budget-preview', { body: { asset: raw(String(asset), true), quote: raw(String(quote), true),
        deploy_bps: Number(deployBps), fee_ppm:fee, caps, orders } });
      verifiedInputs = version;
    } catch (cause) { error = cause.message; }
    finally { busy = false; }
  }
</script>
<details class="budget d-wide"><summary>Compare spending limits before funding</summary>
  <p>Replay a sequence of holder orders on a private v4 pool with your inventory and deployment limit. The scenario opens at 1 dUSD per asset with a {fee} ppm fee and one range from tick −6000 to 6000.</p>
  <label>Limits to compare · dUSD<input bind:value={limits} placeholder="Half, current and double the proposed limit" /></label>
  <label>Holder orders · side, input, minimum proceeds<textarea rows="4" bind:value={tape}></textarea></label>
  <button type="button" class="d-secondary" onclick={compare} disabled={busy}>{busy ? 'Replaying holder orders…' : 'Compare budgets'}</button>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if shown}
    <div class="arms" aria-live="polite">{#each shown.arms as arm}
      <section>
        <b>{amount(arm.cap)} dUSD cap</b>
        <p>{arm.orders.filter(o => o.result === 'filled').length} of {arm.orders.length} full orders</p>
        <div class="marks">{#each arm.orders as order, i}<span data-filled={order.result === 'filled'} title={'Order ' + (i + 1) + ' · ' + order.result}>{order.result === 'filled' ? '✓' : '×'}</span>{/each}</div>
        <small>Recovered {amount(arm.quote)} dUSD and {amount(arm.asset)} asset</small>
        {#if apply}<button type="button" class="d-secondary" onclick={() => apply(amount(arm.cap, false))}>Use this limit</button>{/if}
      </section>
    {/each}</div>
    <button type="button" class="d-secondary" onclick={() => download('treasury-budget-comparison.json', shown)}>Download orders and proceeds</button>
  {/if}
</details>
<style>
  .budget {padding:.7rem 0}.budget label {margin:.65rem 0}.arms {display:flex;gap:1rem;flex-wrap:wrap;margin:1rem 0}.arms section {flex:1;min-width:10rem;border-top:2px solid #a65327;padding-top:.6rem}.marks {display:flex;flex-wrap:wrap;gap:.2rem}.marks span {font-weight:700;color:#943e19}.marks span[data-filled="true"] {color:#35634b}.arms small {display:block;margin:.5rem 0}
</style>
