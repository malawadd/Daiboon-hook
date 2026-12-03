<script lang="ts">
  import { page } from '$app/state';
  import type { CreatorArchivePage, CreatorFeeArchive } from './model';

  let { archive, selection }: {archive:CreatorFeeArchive;selection?:CreatorArchivePage}=$props();
  const number=(value:number)=>value.toLocaleString('en-US');
  const span=(item:{first:number;last:number})=>`${number(item.first)} through ${number(item.last)}`;
  const names:Record<string,string>={sell:'ETH-output swap',buy:'ETH-input swap',removal:'Liquidity removal',addition:'Liquidity addition'};
  const receipts='creator-receipts',fees='creator-fees';
  let active=$derived(Number(page.url.searchParams.get('creatorPage')??0));

  function link(collection:string,index=0,id?:string){
    const url=new URL(page.url.href);
    url.searchParams.set('creatorCollection',collection);
    url.searchParams.set('creatorPage',String(index));
    if(id)url.searchParams.set('creatorLog',id);else url.searchParams.delete('creatorLog');
    url.hash=id?'creator-original-receipt':'creator-fee-evidence';
    return url.pathname+url.search+url.hash;
  }
</script>

<section id="creator-fee-evidence" aria-label="Archived creator fee evidence" class="ha-section creator-archive">
  <div class="ha-section-heading">
    <div>
      <h2>Creator fee evidence</h2>
      {#if archive.history.count}
        <p>{number(archive.zeroClaims)} of {number(archive.history.count)} retained CreatorFeeTaken logs emitted a zero wei creator fee.</p>
      {:else}
        <p>The range queries reached provider limits. The retained receipts cover the sampled swaps.</p>
      {/if}
    </div>
  </div>
  {#if archive.recipients.length===1}<p>Indexed creator address across the retained fee logs <code>{archive.recipients[0]}</code></p>{/if}
  <p>Each sampled receipt block returned a configured creator rate of 0 bps. The original receipts show whether the hook emitted a fee event on each leg.</p>
  <p>Sampled receipts include {number(archive.totals.sells)} ETH-output swaps, {number(archive.totals.buys)} ETH-input swaps, {number(archive.totals.additions)} liquidity additions and {number(archive.totals.removals)} removals.</p>
  <details>
    <summary>Scan coverage</summary>
    {#each [['CreatorFeeTaken','feeCoverage'],['PoolManager liquidity events','liquidityCoverage']] as [name,key]}
      {@const scan=key==='feeCoverage'?archive.feeCoverage:archive.liquidityCoverage}
      <h3>{name}</h3>
      <p>Requested Ethereum blocks {span(scan)}. Successful queries covered {number(scan.covered)} of {number(scan.blocks)} blocks and returned {number(scan.total)} logs.</p>
      {#if scan.removalCount!=null&&scan.covered>0}<p>{number(scan.removalCount)} of those position events reduced liquidity.</p>{/if}
      {#if scan.gaps.length}
        <ul aria-label={name+' coverage gaps'}>{#each scan.gaps as gap}<li>Uncovered blocks {span(gap)}</li>{/each}</ul>
      {:else}
        <p>The retained queries cover the requested block range.</p>
      {/if}
      {#if scan.spans.length}
        <details>
          <summary>Successful request ranges</summary>
          <ul>{#each scan.spans as row}<li>Blocks {span(row)} · {number(row.count)} logs · <code>{row.source}</code></li>{/each}</ul>
        </details>
      {/if}
    {/each}
  </details>
  <nav aria-label="Creator fee archives">
    {#if archive.history.count}<a href={link(fees)} aria-current={selection?.collection===fees?'page':undefined}>Browse creator fee logs</a>{/if}
    {#if archive.receipts.count}<a href={link(receipts)} aria-current={selection?.collection===receipts?'page':undefined}>Browse sampled receipts</a>{/if}
  </nav>
  {#if selection}
    <h3>{selection.collection===fees?'Original creator fee logs':'Sampled transaction receipts'} · {number(selection.count)}</h3>
    {#each selection.events as item (item.id)}
      <details open={selection.original?.id===item.id}>
        <summary><strong>{item.kind?names[item.kind]:'CreatorFeeTaken'}</strong> · Block {number(item.blockNumber)} · Log {item.logIndex}</summary>
        <p>Transaction <code>{item.transactionHash}</code></p>
        <p>Block hash <code>{item.blockHash}</code></p>
        {#if item.poolId}<p>Pool <code>{item.poolId}</code></p>{/if}
        {#if item.creator}<p>Creator address <code>{item.creator}</code></p>{/if}
        {#if item.amountRaw!=null}<p>Emitted creator fee <code>{item.amountRaw} wei</code></p>
        {:else if item.receiptHash}<p>The full receipt contains no CreatorFeeTaken event from this hook.</p>{/if}
        {#if item.rateBps!=null}<p>Configured creator rate <code>{item.rateBps} bps</code></p>{/if}
        {#if item.liquidityDelta!=null}<p>Position liquidity change <code>{item.liquidityDelta}</code></p>{/if}
        <details><summary>Original log</summary><pre>{JSON.stringify(item.original,null,2)}</pre></details>
        {#if item.receiptHash}
          {#if selection.original?.id===item.id && selection.original.receipt}
            <section id="creator-original-receipt" aria-label="Original full receipt">
              <h4>Verified full local receipt</h4>
              <p>{selection.original.receipt.logs.length} logs · {selection.original.source}</p>
              <details><summary>Read the complete receipt</summary><pre>{JSON.stringify(selection.original.receipt,null,2)}</pre></details>
            </section>
          {:else}<a href={link(selection.collection,active,item.id)}>Open full local receipt</a>{/if}
        {/if}
      </details>
    {/each}
    <nav aria-label="Creator evidence pages">
      {#if active>0}<a href={link(selection.collection,active-1)}>Later entries</a>{/if}
      {#if selection.next!==null}<a href={link(selection.collection,selection.next)}>Earlier entries</a>{/if}
    </nav>
  {/if}
</section>

<style>
  .creator-archive{margin-top:20px;scroll-margin-top:20px}
  .creator-archive details{padding:.65rem 0;border-top:1px solid #e6d7e0}
  .creator-archive summary{cursor:pointer}
  .creator-archive nav{display:flex;flex-wrap:wrap;gap:1rem;margin:.85rem 0}
  .creator-archive a{color:#90134f;font-weight:640}
  .creator-archive code,.creator-archive pre{overflow-wrap:anywhere;white-space:pre-wrap;font-size:.85rem}
</style>
