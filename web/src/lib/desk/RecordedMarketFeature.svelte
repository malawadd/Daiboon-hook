<script lang="ts">
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { url } from './client.js';
  import { checkpointGap, displayNumber, pointLayout, rangeLabel, tickLabel, tokenDelta, type Checkpoint, type Market, type Window } from '../history/model';

  type RecordedMarket = Market & { receipts: number };
  let { markets, bins }: { markets: RecordedMarket[]; bins: Window[] } = $props();
  const address = $derived(page.shallow?.url || page.url);
  const choice = $derived(address.searchParams.get('featured'));
  function chooseMarket(id: string) {
    const next = new URL(address.href);
    next.searchParams.set('featured', id);
    void goto(next, { shallow: true, reset: false });
  }

  function compensation(market: Market) {
    const obligations = market.checkpoints.filter(p => p.metric === 'service.due');
    for (const unit of new Set(obligations.map(p => p.unit))) {
      const due = obligations.filter(p => p.unit === unit && /^\d+(?:\.\d{1,36})?$/.test(p.value))
        .sort((a, b) => a.at - b.at || (a.revision ?? 0) - (b.revision ?? 0));
      if (due.length < 2 || !due.some(p => p.value !== due[0].value && tokenDelta(due[0].value, p.value) !== '0')) continue;
      const last = due[due.length - 1];
      const peak = due.reduce((high, p) => tokenDelta(high.value, p.value)?.startsWith('+') ? p : high);
      const cleared = peak.at < last.at && /^0(?:\.0+)?$/.test(last.value);
      const paid = market.checkpoints.filter(p => p.metric === 'service.paid' && p.unit === unit
        && /^\d+(?:\.\d{1,36})?$/.test(p.value) && p.at >= due[0].at && p.at <= last.at);
      return { due, paid, unit, peak, last, cleared, period: { from: due[0].at, to: last.at } };
    }
    return null;
  }

  const options = $derived(markets.map(market => ({ market, balance: compensation(market) }))
    .filter(({ market, balance }) => balance || market.series.some(bucket => bucket.receipts && bucket.status !== 'unavailable'))
    .sort((a, b) =>
    Number(Boolean(b.balance?.paid.length)) - Number(Boolean(a.balance?.paid.length)) ||
    Number(Boolean(b.balance)) - Number(Boolean(a.balance)) || b.market.receipts - a.market.receipts || a.market.label.localeCompare(b.market.label)));
  const feature = $derived(options.find(item => item.market.id === choice) ?? options[0]);
  const market = $derived(feature?.market);
  const balance = $derived(feature?.balance);
  const peakBin = $derived.by(() => market?.series.reduce((best, bucket, i, rows) =>
    bucket.status !== 'unavailable' && (bucket.receipts ?? 0) > (rows[best]?.receipts ?? 0) ? i : best, -1) ?? -1);
  const period = $derived(balance?.period ?? bins[peakBin]);
  const activityWindow = $derived(bins.length ? { from: bins[0].from, to: bins[bins.length - 1].to } : null);
  const points = $derived(balance ? pointLayout([...balance.due, ...balance.paid], balance.period) : []);
  const high = $derived(points.length ? points.reduce((top, p) => p.y < top.y ? p : top).value : '');
  const low = $derived(points.length ? points.reduce((bottom, p) => p.y > bottom.y ? p : bottom).value : '');

  function trace(line: typeof points) {
    return line.map((p, i) => i && !checkpointGap(market.coverage, line[i - 1], p)
      ? `H${p.x * 5} V${p.y}` : `M${p.x * 5} ${p.y}`).join(' ');
  }
  function recordAt(point: Checkpoint) {
    return url('history', { id: market.id, market: market.id, start: period.from, end: period.to,
      bucketFrom: point.at, bucketTo: point.at });
  }
</script>

{#if market && period}
<section class="feature" aria-label="Featured market history">
  <div class="story">
    <div class="market-choice">
      {#if options.length > 1}
        <select aria-label="Featured recorded market" value={market.id} onchange={e => chooseMarket(e.currentTarget.value)}>
          {#each options as item (item.market.id)}<option value={item.market.id}>{item.market.label}</option>{/each}
        </select>
      {:else}<strong>{market.label}</strong>{/if}
    </div>
    <h2>{balance ? (balance.cleared ? 'Provider obligations fell to zero' : 'Provider obligations changed') : 'Where activity concentrated'}</h2>
    {#if balance}
      <p>{balance.peak.label} reached <strong>{balance.peak.value} {balance.unit}</strong> on {tickLabel(balance.peak.at, period)}.
        {#if balance.cleared}The final recorded balance was zero.{:else}The last recorded balance was {balance.last.value} {balance.unit}.{/if}</p>
    {:else}
      <p>The busiest recorded interval contained <strong>{displayNumber(market.series[peakBin]?.receipts ?? 0)} receipts</strong>
        out of {displayNumber(market.receipts)} in this market.</p>
    {/if}
    <a class="action" href={url('history', { id: market.id, market: market.id, start: period.from, end: period.to })}>Explore this period <ArrowRight size={16}/></a>
  </div>
  <div class="figure">
    <header><h3>{balance ? 'Provider compensation' : 'Receipt activity'}</h3><span>{rangeLabel(balance ? period : activityWindow)}</span></header>
    {#if balance}
      {@const closing = balance.cleared ? balance.due.find(p => p.at > balance.peak.at && /^0(?:\.0+)?$/.test(p.value)) ?? balance.last : balance.last}
      <div class="key"><span><i></i>Amount owed</span>{#if balance.paid.length}<span><i class="paid"></i>Paid to date</span>{/if}</div>
      <div class="plot">
        <div class="scale"><span>{high}</span><span>{low} {balance.unit}</span></div>
        <svg role="img" aria-label={'Recorded compensation. ' + balance.peak.value + ' ' + balance.unit + ' peak obligation, ' + balance.last.value + ' at the end.'}
          viewBox="-3 -1 506 102" preserveAspectRatio="none">
          {#each [10,50,90] as y}<line x1="0" x2="500" y1={y} y2={y} class="guide"/>{/each}
          {#each ['service.due','service.paid'] as metric}
            {@const line = points.filter(p => p.metric === metric)}
            <path d={trace(line)} class:paid={metric === 'service.paid'}/>
            {#each line as p}<circle cx={p.x * 5} cy={p.y} r="2.4" class:paid={metric === 'service.paid'}/>{/each}
          {/each}
        </svg>
        <div class="dates" aria-hidden="true">
          <span>{tickLabel(period.from, period)}</span><span>{tickLabel(Math.floor((period.from+period.to)/2), period)}</span><span>{tickLabel(period.to, period)}</span>
        </div>
      </div>
      <div class="annotations">
        <a href={recordAt(balance.peak)}>Peak obligation <span>{tickLabel(balance.peak.at, period)} ↗</span></a>
        <a href={recordAt(closing)}>{balance.cleared ? 'Zero recorded' : 'Last observation'} <span>{tickLabel(closing.at, period)} ↗</span></a>
      </div>
    {:else}
      <div class="activity">
        <svg viewBox="0 0 500 88" preserveAspectRatio="none" role="img" aria-label={'Receipt counts over time, highest interval ' + (market.series[peakBin]?.receipts ?? 0)}>
          <defs><pattern id="feature-coverage-gap" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M0 5L5 0" class="hatch"/></pattern></defs>
          {#each market.series as bucket,i}
            {@const h = 79 * (bucket.receipts ?? 0) / Math.max(1, market.series[peakBin]?.receipts ?? 0)}
            {#if bucket.status === 'unavailable' || bucket.status === 'partial' || bucket.receipts == null}<rect x={i * 500 / market.series.length} y="6" width={500/market.series.length} height="79" style="fill:url(#feature-coverage-gap)"/>{/if}
            {#if h && bucket.status !== 'unavailable'}<rect x={i * 500 / market.series.length} y={85-h} width={Math.max(1,500/market.series.length-2)} height={h} class:peak={i === peakBin}/>{/if}
          {/each}
        </svg>
      </div>
      <div class="annotations"><span>Busiest interval</span><strong>{rangeLabel(period)}</strong></div>
    {/if}
  </div>
</section>
{/if}

<style>
  .feature {display:grid;grid-template-columns:minmax(0,.88fr) minmax(0,1.25fr);border:1px solid #d9cdbd;border-radius:12px;overflow:hidden;background:#f1eade;color:var(--ink)}
  .story {min-width:0;background:#282923;color:#fff7ec;display:flex;align-items:flex-start;flex-direction:column;gap:10px;padding:clamp(18px,1.8vw,28px)}
  .market-choice {max-width:100%;color:#f0c6a6;font-weight:600;font-size:.84rem}
  .market-choice select {max-width:100%;color:inherit;font:inherit;background:#36372e;border:1px solid #636054;border-radius:5px;padding:4px 9px}
  .story h2 {margin:0;font:clamp(1.75rem,2.6vw,3.1rem)/1 var(--serif);letter-spacing:-.015em;color:inherit}
  .story p {color:#dddbcd;font-size:.87rem;line-height:1.45;max-width:48ch;margin:0}
  .story p strong {color:#f6e6cc;font-weight:600;font-variant-numeric:tabular-nums}
  .story a {display:inline-flex;align-items:center;gap:8px;color:#ffc29c;font-weight:650;font-size:.86rem;margin-top:auto;padding-top:5px;text-underline-offset:4px}
  .figure {padding:clamp(16px,1.7vw,26px);min-width:0;display:flex;flex-direction:column;justify-content:center;gap:7px}
  .figure header,.key,.annotations {display:flex;align-items:baseline;justify-content:space-between;gap:6px 14px;flex-wrap:wrap}
  .figure h3 {font:1.55rem/1.05 var(--serif);margin:0}
  .figure header span,.scale,.annotations {font-size:.76rem;font-variant-numeric:tabular-nums;color:#66594b}
  .key {justify-content:flex-start;font-size:.75rem;color:#574d40}
  .key span {display:inline-flex;align-items:center;gap:5px}
  .key i {width:17px;border-top:2px solid #a34719}
  .key .paid {border-top:2px dashed #316b64}
  .plot {display:grid;grid-template-columns:auto minmax(0,1fr);gap:9px;align-items:stretch}
  .scale {display:flex;flex-direction:column;justify-content:space-between;align-items:flex-end;padding:6px 0;font-size:.7rem}
  .dates {grid-column:2;display:flex;justify-content:space-between;font-size:.7rem;line-height:1;color:#66594b;font-variant-numeric:tabular-nums}
  .plot svg,.activity svg {width:100%;height:76px;overflow:visible}
  path,.guide {fill:none;vector-effect:non-scaling-stroke}
  .guide {stroke:#d7cabb;stroke-dasharray:2 4}
  path.hatch {stroke:#bdad98;stroke-width:1}
  path {stroke:#a34719;stroke-width:2}
  path.paid {stroke:#316b64;stroke-dasharray:5 4}
  circle {fill:#a34719} circle.paid {fill:#316b64}
  .annotations {border-top:1px solid #d9ccbb;padding-top:7px}
  .annotations a {color:#554739;text-decoration:none} .annotations a span {color:#863d1a;font-weight:650;text-decoration:underline;text-underline-offset:3px}
  rect {fill:#bca58b} rect.peak {fill:#a34719}
  @media(max-width:900px){.feature{grid-template-columns:1fr}.figure,.story{padding:17px}.plot svg{height:85px}}
</style>
