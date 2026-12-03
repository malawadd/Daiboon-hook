<script lang="ts">
  import { page } from '$app/state';
  import type { ElysiumClaimArchive, ElysiumClaimPage } from './model';

  let { archive, selection }: { archive: ElysiumClaimArchive; selection?: ElysiumClaimPage } = $props();
  let active = $derived(Number(page.url.searchParams.get('claimsPage') ?? 0));
  const number = (value: number) => value.toLocaleString('en-US');
  const raw = (value: string) => BigInt(value).toLocaleString('en-US');

  function link(index = 0, evidence?: string) {
    const url = new URL(page.url.href);
    url.searchParams.set('claimsPage', String(index));
    if (evidence) url.searchParams.set('claimReceipt', evidence);
    else url.searchParams.delete('claimReceipt');
    url.hash = evidence ? 'elysium-original-receipt' : 'elysium-claim-archive';
    return url.pathname + url.search + url.hash;
  }
</script>

<section class="ha-section claim-archive" id="elysium-claim-archive" aria-label="Archived Elysium ERC-6909 credits">
  <h2>Elysium ERC-6909 credits</h2>
  <p>{number(archive.coverage.matched)} pool-linked credit transactions among {number(archive.coverage.checked)} checked receipts.</p>
  {#if archive.coverage.unavailable}<p>{number(archive.coverage.unavailable)} other receipt transactions touching this hook remained unavailable when this analysis was frozen.</p>{/if}
  {#if archive.coverage.matchKinds?.singleSwapOnly}
    <p>{number(archive.coverage.matchKinds.singleSwapOnly)} credit transactions are linked through the sole swap in their receipt. Their hook event attribution remains open.</p>
  {/if}
  {#if Object.keys(archive.coverage.attributionExclusions || {}).length}
    <details>
      <summary>Available receipts with unresolved attribution</summary>
      <ul>{#each Object.entries(archive.coverage.attributionExclusions || {}) as [reason,count]}<li>{reason} · {number(count)}</li>{/each}</ul>
    </details>
  {/if}
  <dl>
    {#each archive.totals as total (total.currencyId)}
      <div>
        <dt>Currency ID <code>{total.currencyId}</code></dt>
        <dd><strong>{raw(total.amountRaw)} {total.unit}</strong> across {number(total.count)} credits</dd>
        {#if total.currencyId !== '0'}<dd>Token <code>{total.asset}</code></dd>{/if}
        {#if total.creatorPendingRaw != null && total.protocolPendingRaw != null}
          <dd>Creator pending allocation {raw(total.creatorPendingRaw)} · Protocol pending allocation {raw(total.protocolPendingRaw)}</dd>
        {/if}
      </div>
    {/each}
  </dl>
  <p>These totals count units credited to the hook. The source-pool receipts link each mint to a specific swap. Separate redemption receipts are in the dossier.</p>
  {#if !selection}<a href={link()}>Browse contributing receipt logs</a>{/if}
  {#if selection}
    <h3>Original credit logs · {number(selection.count)}</h3>
    {#each selection.events as entry (entry.id)}
      <details open={selection.original?.id === entry.id}>
        <summary><strong>{raw(entry.amountRaw)} {entry.unit}</strong> · Block {number(entry.blockNumber)} · Log {entry.logIndex}</summary>
        <p>Currency ID <code>{entry.currencyId}</code></p>
        <p>Pool <code>{entry.poolId}</code></p>
        <p>Transaction <code>{entry.transactionHash}</code></p>
        <p>Block hash <code>{entry.blockHash}</code></p>
        <p>The PoolManager swap recorded {entry.coreFeePips} core fee pips.</p>
        <details>
          <summary>Original mint, swap and pool binding</summary>
          <pre>{JSON.stringify({mint:{topics:entry.rawTopics,data:entry.rawData},swap:entry.anchor,...(entry.hookMark?{accounting:entry.hookMark}:{}),initialization:entry.pool},null,2)}</pre>
        </details>
        {#if selection.original?.id === entry.id && selection.original.receipt}
          <section id="elysium-original-receipt" aria-label="Full Elysium receipt">
            <h4>Verified full local receipt</h4>
            <p>{selection.original.receipt.logs.length} logs · {selection.original.source}</p>
            <details><summary>Read complete receipt</summary><pre>{JSON.stringify(selection.original.receipt,null,2)}</pre></details>
          </section>
        {:else}
          <a href={link(active,entry.id)}>Open full local receipt</a>
        {/if}
      </details>
    {/each}
    <nav aria-label="Elysium credit archive pages">
      {#if active > 0}<a href={link(active - 1)}>Later entries</a>{/if}
      {#if selection.next !== null}<a href={link(selection.next)}>Earlier entries</a>{/if}
    </nav>
  {/if}
</section>

<style>
  .claim-archive{scroll-margin-top:20px}
  .claim-archive dl{display:grid;gap:.65rem;margin:1rem 0}
  .claim-archive dd{margin-left:0}
  .claim-archive details{padding:.65rem 0;border-top:1px solid #e6d7e0}
  .claim-archive summary{cursor:pointer}
  .claim-archive nav{display:flex;flex-wrap:wrap;gap:1rem;margin:.85rem 0}
  .claim-archive a{color:#90134f;font-weight:640}
  .claim-archive code,.claim-archive pre{overflow-wrap:anywhere;white-space:pre-wrap;font-size:.85rem}
</style>
