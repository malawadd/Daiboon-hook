<script>
  let {overview, params} = $props();
  let market = $state(''), arm = $state(''), sample = $state('');
  const records = $derived(overview.runs.flatMap(run => run.rows.map(row => ({...row, source:run.source, pin:run.pin}))));
  const markets = $derived([...new Set(records.map(row => row.pair))]);
  const requestedMarket = $derived(market || params.get('market'));
  const selected = $derived(markets.includes(requestedMarket) ? requestedMarket : markets[0]);
  const options = $derived(records.filter(row => row.pair === selected));
  const sampleKey = row => (row.source === 'vitadao-depth' ? row.cohort : row.size) + '/' + row.side;
  const samples = $derived([...new Set(options.map(sampleKey))]);
  const requestedSample = $derived(sample || params.get('order') || 'ordinary/sell');
  const selectedSample = $derived(samples.includes(requestedSample) ? requestedSample : samples[0]);
  const choices = $derived(options.filter(row => sampleKey(row) === selectedSample));
  const row = $derived(choices.find(item => item.arm === (arm || params.get('arm') || 'banded-refreshed-085')) || choices[0]);
  const tokens = $derived(selected?.split('/') || []);
  const quote = $derived(tokens[1]);
  const input = $derived(row?.side === 'sell' ? tokens[0] : quote);
  const output = $derived(row?.side === 'sell' ? quote : tokens[0]);
  const titles = {'stock-fixed-100':'V14 · pre-funding price · 1%', 'stock-refreshed-100':'V14 · refreshed price · 1%',
    'banded-refreshed-100':'Guarded launch · 1%', 'banded-refreshed-085':'Guarded launch · 0.85%',
    'banded-refreshed-030':'Guarded launch · 0.30%'};
  const sizes = {ordinary:'1% of funded inventory', 'near-cap':'Near the spending cap', 'observed-size':'Historical trade size',
    baselineDepth:'Depth trial · 5 VITA funded', expandedDepth:'Depth trial · 250 VITA funded'};
  const comparisons = $derived(row ? [{name:'Incumbent V3', route:row.v3}, {name:'Daiboon V4', route:row.v4}] : []);
  const scale = $derived.by(() => {
    const values = [0n, ...comparisons.filter(c => c.route.net != null).map(c => BigInt(c.route.net))];
    const low = values.reduce((a,b) => a < b ? a : b);
    const high = values.reduce((a,b) => a > b ? a : b);
    return value => high === low ? 0 : Number((BigInt(value) - low) * 10000n / (high - low)) / 100;
  });
  const delta = $derived(row?.v3.outcome === 'settled' && row?.v4.outcome === 'settled'
    ? BigInt(row.v4.net) - BigInt(row.v3.net) : null);
  const proof = $derived(row ? '/api/launch-routing?' + new URLSearchParams({profile:row.source, pair:row.pair,
    cohort:row.cohort, arm:row.arm, order:String(row.index)}) : '');
  function fmt(raw) {
    if (raw == null) return 'Unavailable';
    const n = BigInt(raw), abs = n < 0n ? -n : n;
    const digits = abs.toString().padStart(19, '0');
    const whole = digits.slice(0,-18);
    const decimals = digits.slice(-18).replace(/0+$/, '');
    const first = decimals.search(/[1-9]/);
    const shown = decimals.slice(0, Math.min(18, Math.max(6, first + 4))).replace(/0+$/, '');
    return (n < 0n ? '−' : '') + whole + (shown ? '.' + shown : '');
  }
</script>

<header class="d-head"><div><a class="back" href="/desk/trials">← Buyer trials</a>
  <h1>Where did the trade settle?</h1><p>Compare the same holder order on two pools from a common Ethereum fork checkpoint.</p>
</div></header>
  {#if overview.missing.length}<p class="d-notice">Archived fork results unavailable for {overview.missing.join(', ')}.</p>{/if}
  {#if row}
    <div class="filters">
      <label>Market<select value={selected} onchange={event => market = event.currentTarget.value}>
        {#each markets as item}<option value={item}>{item}</option>{/each}
      </select></label>
      <label>Holder order<select value={selectedSample} onchange={event => sample = event.currentTarget.value}>{#each samples as key}
        <option value={key}>{key.endsWith('/sell') ? 'Sell' : 'Buy'} · {sizes[key.split('/')[0]]}</option>
      {/each}</select></label>
      <label>Daiboon opening terms<select value={row.arm} onchange={event => arm = event.currentTarget.value}>{#each choices as choice}
        <option value={choice.arm}>{titles[choice.arm] || choice.arm}</option>
      {/each}</select></label>
    </div>
    <section class="result" aria-live="polite">
      <div class="eyebrow">Holder outcome after swap gas</div>
      <h2>{#if delta === null}{row.v3.outcome === 'settled' ? 'Only the incumbent filled this order' : row.v4.outcome === 'settled' ? 'Only Daiboon filled this order' : 'Neither pool filled this order'}
        {:else if delta === 0n}Both pools delivered equal value
        {:else}{delta > 0n ? 'Daiboon' : 'The incumbent'} delivered {fmt(delta > 0n ? delta : -delta)} {quote} more{/if}</h2>
      <p>Input <b>{fmt(row.amount)} {input}</b> · Holder minimum <b>{fmt(row.floor)} {output}</b> · Issuer spending cap <b>{fmt(row.budget)} {quote}</b></p>
      {#if row.v3.outcome === 'settled' && row.v4.outcome === 'settled' && BigInt(row.v3.net) < 0n && BigInt(row.v4.net) < 0n}
        <p><b>Gas cost exceeded the entire output on both paths at this order size.</b></p>
      {/if}
      {#if row.breakEvenWei != null}
        <p>With these fills and prices, Daiboon’s extra output covers its extra gas up to
          <b>{Number(row.breakEvenWei)/1e9} gwei</b>. The fork used {Number(row.gasPriceWei)/1e9} gwei.</p>
      {/if}
    </section>
    <figure>
      <figcaption>Value after swap gas <span>· {quote}</span></figcaption>
      {#each comparisons as c}
        {#if c.route.net != null}
          <div class="plot-row">
            <span>{c.name}</span>
            <div class="track" aria-hidden="true">
              <i class="zero" style:left={scale(0n) + '%'}></i>
              <i class="bar" class:loss={BigInt(c.route.net) < 0n}
                style:left={Math.min(scale(0n),scale(c.route.net)) + '%'}
                style:width={Math.abs(scale(c.route.net) - scale(0n)) + '%'}></i>
            </div>
            <b>{fmt(c.route.net)}</b>
          </div>
        {/if}
      {/each}
    </figure>
    <div class="outcomes">
      {#each comparisons as c}
        <section><h3>{c.name}</h3><p>{c.route.outcome === 'settled' ? 'Settled' : 'Refused'}</p>
          {#if c.route.reason}<p>{c.route.reason}</p>{/if}
          <dl><dt>Wallet received</dt><dd>{fmt(c.route.credit)} {output}</dd>
            <dt>Swap gas in {quote}</dt><dd>{fmt(c.route.gas)}</dd>
            <dt>Value after gas</dt><dd>{fmt(c.route.net)} {quote}</dd>
            <dt>Including fresh approvals</dt><dd>{fmt(c.route.allIn)} {quote}</dd></dl>
        </section>
      {/each}
    </div>
    <section class="routing"><h3>What the routing SDK chose</h3>
      <p>{row.sdk.venue || 'No executable route recorded'} · {row.sdk.outcome}</p>
      {#if row.sdk.reason}<p>{row.sdk.reason}</p>{/if}
      <p>Both pools were supplied to the SDK. Customer-hosted routing has separate discovery and eligibility requirements.</p>
      {#if row.firstParty}
        <h3>What a protocol controlling its own route chose</h3>
        <p>{row.firstParty === 'v3' ? 'Incumbent V3' : row.firstParty === 'v4' ? 'Daiboon V4' : row.firstParty}.
          {#if row.firstPartyDelta === '0'}Both selections delivered the same value after gas.
          {:else if row.firstPartyDelta != null}The difference from the SDK settlement was {fmt(row.firstPartyDelta)} {quote} after gas.{/if}</p>
      {/if}
      <p>The treasury funded {fmt(row.capital)} {quote} on the quote side. At the opening reference, this order represented {(Number(row.capMarkBps)/100).toLocaleString(undefined,{maximumFractionDigits:2})}% of its spending cap.</p>
      <a href={proof} target="_blank" rel="noreferrer">Inspect signed transactions, wallet balances and swap logs ↗</a>
      <a class="permalink" href={'/desk/trials?' + new URLSearchParams({view:'routing',market:selected,arm:row.arm,order:selectedSample})}>Link to this comparison</a>
    </section>
    <footer>Local rehearsal · Ethereum source block {row.pin.toLocaleString()} · Buy outputs valued at the reference spot. Gas uses the pinned block’s base fee and median priority fee. Each path starts with the same allowances.</footer>
  {/if}
<style>
  .back{display:inline-flex;align-items:center;min-height:2.6rem}
  .filters,.outcomes{display:grid;gap:1.1rem}.filters{grid-template-columns:repeat(auto-fit,minmax(210px,1fr));margin:1.5rem 0}
  .filters label{display:grid;gap:.35rem;font-weight:600}.result{padding:1.5rem 2rem;background:#302922;color:#fff7e9;border-radius:.6rem}
  .result h2{font-size:clamp(1.7rem,3vw,3rem);color:inherit;margin:.45rem 0}.result p{color:inherit}.eyebrow{color:#ffb180}
  figure{margin:0;font-variant-numeric:tabular-nums}figcaption{font-weight:700;margin-bottom:.6rem}figcaption span{font-weight:400}
  .plot-row{display:grid;grid-template-columns:7.5rem minmax(5rem,1fr) minmax(7rem,auto);align-items:center;gap:.75rem;margin:.45rem 0}.plot-row b{text-align:right}
  .track{position:relative;height:1.2rem;background:#efe8dd}.bar,.zero{position:absolute;display:block}
  .bar{height:.6rem;top:.3rem;background:#526b55}.bar.loss{background:repeating-linear-gradient(125deg,#964e32 0 3px,#ca8767 3px 5px)}.zero{top:-.1rem;bottom:-.1rem;border-left:1px solid #53483e;z-index:1}
  .outcomes{grid-template-columns:repeat(auto-fit,minmax(240px,1fr));margin:1.4rem 0}.outcomes section,.routing{border-top:2px solid #b87954;padding:.8rem 0}
  h3{margin:.2rem 0}.outcomes dl{display:grid;grid-template-columns:1fr auto;gap:.5rem}.outcomes dd{margin:0;font-variant-numeric:tabular-nums}
  footer{font-size:.85rem;color:#65584f;margin-top:1rem}
  .permalink{display:inline-block;margin-left:1.25rem}
</style>
