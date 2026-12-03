<script lang="ts">
  import { page } from '$app/state';
  import type { DashboardData } from './model';
  let { history, selection }: { history: NonNullable<DashboardData['history']>; selection?: DashboardData['archivePage'] }=$props();
  let days=$derived(Object.keys(history.days).sort());
  let selected=$derived(page.url.searchParams.get('historyDay'));
  let peak=$derived(Math.max(1,...days.map(day=>Object.values(history.days[day]).reduce((n,v)=>n+v,0))));
  let first=$derived(Date.parse(days[0])),last=$derived(Date.parse(days.at(-1)??days[0]));
  function url(day:string|null,number=0,id?:string){
    const u=new URL(page.url.href);
    if(day)u.searchParams.set('historyDay',day);else u.searchParams.delete('historyDay');
    u.searchParams.set('historyPage',String(number));u.hash='recovered-activity';
    if(id){u.searchParams.set('historyLog',id);u.hash='archive-receipt';}else u.searchParams.delete('historyLog');
    return u.pathname+u.search+u.hash;
  }
  const eventName:Record<string,string>={Swap:'Swap executed',Initialize:'Pool initialized',ModifyLiquidity:'Position liquidity changed',Donate:'Pool donation recorded'};
</script>

<section id="recovered-activity" aria-label="Recovered pool activity" class="archive">
  <div class="heading"><div><h2>Recovered pool activity</h2><p>{history.count.toLocaleString()} individual logs across {days.length} observed UTC days.</p></div>
    <a href={url(null)}>Inspect all events →</a></div>
  {#if days.length}
    <div class="plot" role="img" aria-label="Recorded events per UTC day. Empty space indicates days without recovered events.">
      {#each days as day}
        {@const count=Object.values(history.days[day]).reduce((n,v)=>n+v,0)}
        <i style:left={(1+98*(Date.parse(day)-first)/(last-first||1))+'%'} style:height={(8+91*count/peak)+'%'} class:active={selected===day} title={day+' · '+count+' recorded events'}></i>
      {/each}
    </div>
    <div class="ticks"><span>{days[0]}</span><small>Recovered events · gaps in coverage</small><span>{days.at(-1)}</span></div>
    <form method="GET" action={page.url.pathname+'#recovered-activity'}>
      {#each [...page.url.searchParams] as [key,value]}
        {#if !['historyDay','historyPage','historyLog'].includes(key)}<input type="hidden" name={key} {value} />{/if}
      {/each}
      <input type="hidden" name="historyPage" value="0" />
      <label>Inspect a day <select name="historyDay" value={selected??days.at(-1)}>{#each days as day}<option value={day}>{day}</option>{/each}</select></label>
      <button>Show events</button>
    </form>
  {/if}
  {#if selection}
    <h3>{selected??'All observed days'} · {selection.count.toLocaleString()} logs</h3>
    {#each selection.events as event}
      <details open={selection.original?.id===event.id}><summary><strong>{eventName[event.event]??event.event}</strong> · Block {event.blockNumber.toLocaleString()} · Log {event.logIndex}</summary>
        <p>Transaction <code>{event.transactionHash}</code></p><p>Pool <code>{event.poolId}</code></p>
        {#if event.amount0!=null}<p>Currency 0 delta <code>{event.amount0}</code> raw units · Currency 1 delta <code>{event.amount1}</code> raw units</p>{/if}
        <details><summary>Original event bytes</summary><pre>{JSON.stringify({topics:event.rawTopics,data:event.rawData},null,2)}</pre></details>
        {#if event.receiptHash}<a href={url(selected,Number(page.url.searchParams.get('historyPage')||0),event.id)}>Inspect full local receipt →</a>
        {:else}<p>Full receipt unavailable in this edition.</p>{/if}
        {#if selection.original?.id===event.id}
          {@const original=selection.original}
          <section id="archive-receipt" aria-label="Original transaction receipt">
            {#if original.receipt}<h3>Verified transaction receipt</h3><p>{original.receipt.logs.length} logs · selected log {original.logIndex} · {original.source}</p>
              <p>Block hash <code>{original.receipt.blockHash}</code></p>
              <details><summary>Read the complete receipt</summary><pre>{JSON.stringify(original.receipt,null,2)}</pre></details>
            {:else}<p>{original.reason}</p>{/if}
          </section>
        {/if}
      </details>
    {/each}
    {#if selection.next!==null}<a href={url(selected,selection.next)}>Earlier events →</a>{/if}
  {/if}
</section>

<style>
  .archive{background:#fff6fb;border:1px solid #e8a7cb;padding:clamp(16px,2vw,28px);margin:20px 0;color:#40132b;border-radius:6px;scroll-margin-top:20px}
  .heading,.ticks,.archive form{display:flex;align-items:center;justify-content:space-between;gap:.75rem;flex-wrap:wrap}
  .archive h2{font-family:Georgia,serif;font-weight:500;margin:0;font-size:clamp(1.5rem,3vw,2rem)}
  .archive p{margin:.5rem 0}.archive a{font-weight:650;color:#93135f}.plot{height:70px;margin-top:1.5rem;background:repeating-linear-gradient(135deg,#fae9f3 0 1px,transparent 1px 6px);position:relative;border-bottom:1px solid #a7708c}
  .plot i{position:absolute;bottom:0;width:5px;transform:translateX(-50%);background:#ac2179;border-radius:2px 2px 0 0}.plot i.active{background:#341027}
  .ticks{font-size:.8rem;margin:.3rem 0 .9rem}.archive form{justify-content:flex-start}.archive select,.archive button{padding:.4rem .7rem;color:inherit;background:#fff;border:1px solid #a65f8b;border-radius:3px}
  .archive details{border-top:1px solid #ecd2e1;padding:.65rem 0}.archive summary{cursor:pointer}.archive code,.archive pre{font-size:.83rem;overflow-wrap:anywhere;white-space:pre-wrap}
</style>
