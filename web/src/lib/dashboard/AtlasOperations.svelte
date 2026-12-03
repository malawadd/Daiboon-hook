<script lang="ts">
  import { enhance } from '$app/forms';
  import { page } from '$app/state';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import CalendarDays from '@lucide/svelte/icons/calendar-days';
  import Database from '@lucide/svelte/icons/database';
  import { atlasURL, human, when, whenExact, type Operations } from './atlas-model';

  let { operations, error, actionError }: { operations?: Operations; error?: string; actionError?: string } = $props();
  let editions = $derived(operations?.editions || []);
  let writable = $derived(operations?.writable !== false);
  let published = $derived(operations?.published);
  let snapshot = $derived(page.url.searchParams.get('snapshot'));
  let pending = $state(false);
  let confirmation = $derived(page.url.searchParams.get('action'));

  const today = new Date().toISOString().slice(0, 10);
  const submit = () => {
    pending = true;
    return async ({ update }: { update: (options?: { reset?: boolean }) => Promise<void> }) => {
      try { await update({ reset: false }); }
      finally { pending = false; }
    };
  };
</script>

<div class="ha-ops">
  {#if actionError}<p class="ha-alert" role="alert">{actionError}</p>{/if}
  {#if error}<p class="ha-alert" role="alert">{error}</p>{/if}
  {#if !actionError && confirmation && ['build', 'review','resume', 'publish'].includes(confirmation)}
    <p class="ha-notice" role="status">{confirmation === 'publish' ? 'Published edition updated.' : 'Edition build request accepted.'}</p>
  {/if}
  <div class="ha-ops-overview">
    <section class="ha-section ha-ops-card" aria-labelledby="ha-published">
      <Database size={23} aria-hidden="true" />
      <h2 id="ha-published">Current publication</h2>
      {#if published}
        <strong>{published.cutoff?.includes('T') ? whenExact(published.cutoff)+' UTC' : when(published.cutoff) || published.id} edition</strong>
        {#if published.publishedAt}<p>Published {when(published.publishedAt, true)} UTC</p>{/if}
        <a class="ha-button ha-button-primary" href={atlasURL('atlas', published.id)}>Open publication <ArrowRight size={16} aria-hidden="true" /></a>
      {:else}
        <p>Build an edition, inspect its records and coverage gaps, then publish it.</p>
      {/if}
    </section>
    <section class="ha-section ha-ops-card" aria-labelledby="ha-next-edition">
      <CalendarDays size={23} aria-hidden="true" />
      <h2 id="ha-next-edition">Build an edition</h2>
      {#if operations?.nextRunAt}<p>Next scheduled build {when(operations.nextRunAt, true)} UTC.</p>{/if}
      {#if writable}
        <form class="ha-form-actions" method="post" action="?view=operations&/edition" use:enhance={submit}>
          <input type="hidden" name="command" value="build" />
          <label class="ha-input-label">Data cutoff (UTC)<input name="cutoff" type="date" max={today} /></label>
          <button type="submit" class="ha-button ha-button-primary" disabled={pending}>{pending ? 'Applying operation…' : 'Build snapshot'}</button>
        </form>
      {:else}
        <p>Edition actions are available from the local atlas server.</p>
      {/if}
    </section>
  </div>
  {#if operations?.gapReport}
    {@const report = operations.gapReport}
    <section class="ha-section" aria-labelledby="archive-gaps">
      <div class="ha-section-heading"><div><h2 id="archive-gaps">Archive coverage gaps</h2>
        <p>{report.edition.id} · {report.total.toLocaleString()} gaps, including {report.unscanned.toLocaleString()} unscanned ranges or missing boundaries.</p></div>
        <a class="ha-button" href={atlasURL('operations',report.edition.id)+'#edition-'+report.edition.id}>Back to editions</a></div>
      {#if report.note}<p>{report.note}</p>{/if}
      {#if report.recovery}
        <p>{report.recovery.events.toLocaleString()} original events across {report.recovery.recovered.toLocaleString()} recovered ranges.
          {report.recovery.knownEmpty.toLocaleString()} scanned ranges contained zero events.</p>
        {#if report.recovery.receiptScope}
          {@const scope=report.recovery.receiptScope}
          <h3>Which transactions have receipts?</h3>
          <p>The ranges contain {scope.spanTransactions.toLocaleString()} distinct transactions.
            {scope.spanTargets.toLocaleString()} are linked to the frozen catalog.
            Including saved deployment records, the atlas recovered {report.recovery.receipts.toLocaleString()} of {scope.targets.toLocaleString()} requested receipts.</p>
          <details><summary>Pool coverage for the other transactions</summary>
            <p>{scope.outside.hookless.toLocaleString()} touched only pools initialized without a hook.
              {scope.outside.otherHook.toLocaleString()} touched a known hook outside the catalog.
              {scope.outside.unresolvedPool.toLocaleString()} included a pool whose hook could not be established from these ranges.</p>
            <p>{scope.additionalOriginals.toLocaleString()} additional original receipts are available for these transactions. The range logs remain available for all three groups.</p>
          </details>
        {/if}
        {#if report.recovery.originals}
          <div class="ha-edition-actions">
            <a class="ha-button" href={atlasURL('operations',report.edition.id,{originals:'span'})+'#archive-originals'}>Browse recovered ranges</a>
            <a class="ha-button" href={atlasURL('operations',report.edition.id,{originals:'receipt'})+'#archive-originals'}>Browse {(report.recovery.receipts+(report.recovery.receiptScope?.additionalOriginals??0)).toLocaleString()} original receipts</a>
          </div>
        {/if}
      {/if}
      <ol class="ha-edition-history">
        {#each report.gaps as gap}
          <li class="ha-edition-row"><div class="ha-edition-id"><h3>Chain {gap.chainId} · {human(gap.kind)}</h3>
            {#if gap.fromBlock != null && gap.toBlock != null}<p>Blocks {gap.fromBlock.toLocaleString()}–{gap.toBlock.toLocaleString()}</p>{/if}
            <code>{gap.range || gap.key || gap.manager || ''}</code><p>{gap.reason}</p></div></li>
        {/each}
      </ol>
      {#if report.nextCursor}<a class="ha-button" href={atlasURL('operations', report.edition.id, {gaps:'1',cursor:report.nextCursor}) + '#archive-gaps'}>More gaps <ArrowRight size={15} /></a>{/if}
    </section>
  {/if}
  {#if operations?.originals}
    {@const listing=operations.originals}
    <section class="ha-section" aria-labelledby="archive-originals">
      <div class="ha-section-heading"><div><h2 id="archive-originals">{listing.kind==='span'?'Recovered log ranges':'Original transaction receipts'}</h2>
        <p>{listing.total.toLocaleString()} retained in this edition</p></div>
        <a class="ha-button" href={atlasURL('operations',listing.edition.id,{gaps:'1'})+'#archive-gaps'}>Back to coverage</a></div>
      <form method="get" action="/dashboard#archive-originals" class="ha-edition-actions" aria-label="Filter archived originals">
        <input type="hidden" name="view" value="operations"/><input type="hidden" name="snapshot" value={listing.edition.id}/>
        <input type="hidden" name="originals" value={listing.kind}/>
        <label>Search originals <input type="search" name="q" value={listing.q??''} placeholder={listing.kind==='span'?'Manager or block range':'Transaction or block hash'}/></label>
        <label>Network <select name="chain" value={String(listing.chain??'')}><option value="">All networks</option>
          {#each listing.chains??[] as chain}<option value={String(chain)}>Chain {chain}</option>{/each}</select></label>
        <button class="ha-button" type="submit">Filter originals</button>
      </form>
      <ol class="ha-edition-history">{#each listing.originals as item (item.key)}
        {@const coordinates=item.key.split('/')}
        <li class="ha-edition-row"><div class="ha-edition-id"><h3>Chain {coordinates[0]} · {item.kind==='span'?coordinates[2]:'Transaction receipt'}</h3>
          {#if item.kind==='span'}<p>Blocks {coordinates[3]} · {item.count?.toLocaleString()} events</p>{:else}<code>{coordinates[2]}</code>{/if}</div>
          <a class="ha-button" href={'/api/dashboard?'+new URLSearchParams({atlas:'1',view:'archive-originals',snapshot:listing.edition.id,sha:item.sha})}>Inspect original JSON</a></li>
      {/each}</ol>
      {#if listing.nextCursor}<a class="ha-button" href={atlasURL('operations',listing.edition.id,{originals:listing.kind,after:listing.nextCursor,q:listing.q,chain:listing.chain?String(listing.chain):undefined})+'#archive-originals'}>Next originals <ArrowRight size={15}/></a>{/if}
    </section>
  {/if}
  <section class="ha-section" aria-labelledby="ha-edition-history">
    <div class="ha-section-heading"><div><h2 id="ha-edition-history">Edition history</h2><p>Open an edition to inspect the same captured records later.</p></div><a class="ha-button" href={atlasURL('operations',snapshot)} data-sveltekit-reload>Refresh status</a></div>
    {#if editions.length}
      <ol class="ha-edition-history">
        {#each editions as edition (edition.id)}
          <li class="ha-edition-row" id={'edition-'+edition.id}>
            <div class="ha-edition-id">
              <h3>{edition.cutoff?.includes('T') ? whenExact(edition.cutoff)+' UTC' : when(edition.cutoff) || 'Edition'}{edition.cutoff ? ' cutoff' : ''}</h3>
              <code>{edition.id}</code>
              {#if edition.capturedAt}<p>Captured {when(edition.capturedAt, true)} UTC</p>{/if}
              {#if edition.error}<p class="ha-edition-error">{edition.error}</p>{/if}
              {#if edition.status === 'draft' && edition.publication && !edition.publication.eligible}
                <p>{edition.publication.ready ?? 0} of {edition.publication.required ?? 0} deployments have passed independent review.</p>
              {/if}
              {#if edition.publication?.citations}
                <p>{edition.publication.citations.claimLinks.toLocaleString()} claim citations checked · {edition.publication.citations.failed} dossiers with missing citations.</p>
              {/if}
            </div>
            <div class="ha-edition-metrics">
              <span class="ha-status" data-state={edition.status}>{published?.id === edition.id ? 'Current publication' : human(edition.status)}</span>
              {#if operations?.running === edition.id}
                <span>{edition.progress?.phase==='files' ? 'Saving evidence in Convex' : edition.progress?.hooks ? 'Saving dossiers' : 'Preparing edition'}</span>
                {#if edition.progress?.phase==='files'}<span>{edition.progress.files?.toLocaleString()} of {edition.progress.totalFiles?.toLocaleString()} evidence files</span>
                {:else if edition.progress?.hooks}<span>{edition.progress.hooks.toLocaleString()} dossiers saved</span>{/if}
              {/if}
              {#if edition.counts?.hooks != null}<span>{edition.counts.hooks} deployments</span>{/if}
              {#if edition.counts?.reviewed != null}<span>{edition.counts.reviewed} reviewed</span>{/if}
              {#if edition.counts?.reviewed && edition.counts.sufficient != null}
                <a href={atlasURL('matrix',edition.id,{status:'sufficient'})}>{edition.counts.sufficient} sufficient</a>
                <a href={atlasURL('matrix',edition.id,{status:'bounded-gap'})}>{edition.counts.bounded ?? 0} with bounded gaps</a>
              {/if}
              {#if edition.counts?.revisionRequired}<a href={atlasURL('matrix',edition.id,{status:'revision required'})}>{edition.counts.revisionRequired} returned for revision</a>{/if}
              {#if edition.counts?.mechanisms != null}<a href={atlasURL('matrix', edition.id, {status:'mechanism'})}>{edition.counts.mechanisms} with mechanism studies</a>{/if}
              {#if edition.counts?.economicWitnesses != null}<a href={atlasURL('matrix', edition.id, {status:'economic-witness'})}>{edition.counts.economicWitnesses} with receipt-backed value movements</a>{/if}
              {#if edition.runtimeOriginals}<span>{edition.runtimeOriginals.available.toLocaleString()} with original runtime bytes</span>{/if}
              {#if edition.gapCount != null}<span>{edition.gapCount} {edition.gapCount === 1 ? 'coverage gap' : 'coverage gaps'}</span>{/if}
            </div>
            <div class="ha-edition-actions">
              {#if ['draft', 'published'].includes(edition.status)}
                <a class="ha-button" href={atlasURL('atlas', edition.id)}>{edition.status === 'draft' ? 'Preview draft' : 'Read edition'} <ArrowRight size={15} aria-hidden="true" /></a>
                <a class="ha-button" href={atlasURL('operations',edition.id,{gaps:'1'}) + '#archive-gaps'}>Inspect archive gaps</a>
              {/if}
              {#if writable && ['draft', 'failed', 'building'].includes(edition.status)}
                {#if edition.status === 'draft'}
                  <form method="post" action="?view=operations&/edition" use:enhance={submit}>
                    <input type="hidden" name="snapshot" value={edition.id} />
                    <input type="hidden" name="command" value="review" />
                    <button type="submit" class="ha-button" disabled={pending || Boolean(operations?.running)}>Apply reviews</button>
                  </form>
                {/if}
                <form method="post" action="?view=operations&/edition" use:enhance={submit}>
                  <input type="hidden" name="snapshot" value={edition.id} />
                  <input type="hidden" name="command" value={edition.status === 'draft' ? 'publish' : 'resume'} />
                  <button type="submit" class="ha-button ha-button-primary" disabled={pending || operations?.running === edition.id || (edition.status === 'draft' && edition.publication?.eligible === false)}>{edition.status === 'draft' ? 'Publish edition' : 'Resume build'}</button>
                </form>
              {/if}
            </div>
          </li>
        {/each}
      </ol>
    {:else}
      <p class="ha-empty">No editions have been built yet.</p>
    {/if}
  </section>
</div>
