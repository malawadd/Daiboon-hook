<script lang="ts">
  import { page } from '$app/state';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import GitCompareArrows from '@lucide/svelte/icons/git-compare-arrows';
  import Layers from '@lucide/svelte/icons/layers-3';
  import Radar from '@lucide/svelte/icons/radar';
  import AtlasDossier from './AtlasDossier.svelte';
  import ArchivedActivity from './ArchivedActivity.svelte';
  import CreatorFeeArchive from './CreatorFeeArchive.svelte';
  import ElysiumClaimArchive from './ElysiumClaimArchive.svelte';
  import AtlasMatrix from './AtlasMatrix.svelte';
  import AtlasOperations from './AtlasOperations.svelte';
  import HookDetail from './HookDetail.svelte';
  import SwapComparison from './SwapComparison.svelte';
  import { atlasURL, deploymentChain, deploymentId, deploymentName, human, indexURL, when, whenExact, type AtlasPage } from './atlas-model';
  import { dashboardReturn, readLocation, type DashboardData } from './model';

  let { atlas, retained, actionError }: { atlas: AtlasPage; retained?: DashboardData | null; actionError?: string } = $props();
  let edition = $derived(atlas.edition);
  let snapshot = $derived(atlas.edition?.id || page.url.searchParams.get('snapshot'));
  let deployments = $derived(atlas.directory?.rows || atlas.directory?.hooks || []);
  let dossiers = $derived(atlas.dossiers || []);
  let editions = $derived((atlas.operations?.editions || []).filter((item) =>
    item.status === 'published' || (item.status === 'draft' && item.id === snapshot)));
  let compareCandidates = $derived([...new Map([...dossiers.map((item) => item.deployment), ...deployments].map((deployment) => [deploymentId(deployment), deployment])).values()]);
  let deskLink = $derived(page.data.deskOrigin ? new URL('/desk/portfolio', page.data.deskOrigin).href : '/desk/portfolio');
  let explicitBack = $derived(dashboardReturn(page.url.searchParams.get('back')));
  let selectedParams = $derived(['chain', 'address', 'deployment', 'left', 'right', 'q', 'category', 'scope', 'mechanism', 'status']
    .map((name) => ({ name, value: page.url.searchParams.get(name) })).filter((field) => field.value));
  let legacyLocation = $derived(readLocation(new URL(atlasURL('hook', snapshot, {
    chain: retained?.hook?.chainId,
    address: retained?.hook?.address,
    range: page.url.searchParams.get('range'),
    from: page.url.searchParams.get('from'),
    to: page.url.searchParams.get('to'),
    cursor: page.url.searchParams.get('cursor'),
    factCursor: page.url.searchParams.get('factCursor'),
    back: explicitBack,
  }), page.url.origin)));

  const titles = {
    atlas: ['Hook Evidence Atlas', 'Compare how Uniswap v4 hooks are built, who earns from them and what the receipts prove.'],
    matrix: ['Discovery matrix', 'Find hooks by deployment, market behavior and the evidence behind each classification.'],
    compare: ['Compare deployments', 'Read two deployments side by side against the same edition.'],
    hook: ['Deployment dossier', 'Inspect the engineering, economic roles and supporting records for this address.'],
    operations: ['Edition operations', 'Build, preview and publish local editions of the atlas.'],
  };
  const navigation = [['atlas', 'Atlas'], ['matrix', 'Discovery matrix'], ['compare', 'Compare'], ['operations', 'Operations']] as const;
</script>

<div class="hook-dashboard ha-workspace" data-atlas-view={atlas.view}>
  <a href="#atlas-main" class="dash-skip">Skip to atlas</a>
  <header class="ha-masthead" data-context-view={atlas.view}>
    <div class="ha-grid-mark" aria-hidden="true"></div>
    <div class="ha-wrap ha-topline">
      <a href={deskLink} class="dash-logo" aria-label="Daiboon portfolio"><img src="/daiboon.svg" alt="" width="24" height="24" /><span>Daiboon</span></a>
      <nav class="ha-primary-nav" aria-label="Dashboard views">
        {#each navigation as [target, label] (target)}
          <a href={atlasURL(target, snapshot)} aria-current={atlas.view === target || (target === 'atlas' && atlas.view === 'hook') ? 'page' : undefined}>{label}</a>
        {/each}
      </nav>
      <nav class="ha-workspace-nav" aria-label="Daiboon workspaces">
        <a href={deskLink}>Desk <ArrowUpRight size={14} aria-hidden="true" /></a>
        <a href="/demo" data-sveltekit-reload>Demo <ArrowUpRight size={14} aria-hidden="true" /></a>
      </nav>
    </div>
    <div class="ha-wrap ha-heading">
      <div>
        {#if atlas.view === 'hook'}
          <a class="ha-back" href={explicitBack || atlasURL('matrix', snapshot)}><ArrowLeft size={16} aria-hidden="true" />{explicitBack ? 'Back to previous view' : 'Back to discovery matrix'}</a>
        {:else}
          <p class="ha-kicker"><Radar size={16} aria-hidden="true" /> Uniswap v4 research</p>
        {/if}
        <h1>{titles[atlas.view][0]}</h1>
        {#if atlas.view !== 'hook'}<p>{titles[atlas.view][1]}</p>{/if}
      </div>
      {#if atlas.view === 'atlas' && edition?.counts?.hooks != null}
        <dl class="ha-heading-counts">
          <div><dt>Deployments</dt><dd>{edition.counts.hooks.toLocaleString('en-US')}</dd></div>
          {#if edition.counts.attached != null}<div><dt>Pool-linked</dt><dd>{edition.counts.attached.toLocaleString('en-US')}</dd></div>{/if}
          {#if edition.counts.reviewed != null}<div><dt>Reviewed</dt><dd>{edition.counts.reviewed.toLocaleString('en-US')}</dd></div>{/if}
        </dl>
      {/if}
    </div>
  </header>

  <div class="ha-context">
    <div class="ha-wrap ha-context-inner">
      <div class="ha-edition">
        {#if atlas.view !== 'operations'}
          {#if atlas.preview && !page.url.searchParams.get('snapshot')}
            <a class="ha-edition-state ha-text-link" data-state="draft" href={atlasURL('atlas', snapshot)}><i aria-hidden="true"></i>Draft preview <ArrowUpRight size={14} aria-hidden="true" /></a>
          {:else}
            <span class="ha-edition-state" data-state={atlas.preview ? 'draft' : edition ? edition.status : 'none'}><i aria-hidden="true"></i>{atlas.preview ? 'Draft preview' : edition ? edition.id === atlas.operations?.published?.id ? 'Published edition' : human(edition.status) || 'Edition' : 'No edition selected'}</span>
          {/if}
          {#if edition?.cutoff}
            <span>Cutoff {edition.cutoff.includes('T') ? whenExact(edition.cutoff) : when(edition.cutoff)} UTC</span>
            {#if !edition.cutoff.includes('T') && edition.capturedAt}<span>Captured {whenExact(edition.capturedAt)} UTC</span>{/if}
          {/if}
          {#if editions.length}
            <form method="get" action="/dashboard" aria-label="Choose an edition" class="ha-edition-select" data-sveltekit-reset="false">
              {#if atlas.view !== 'atlas'}<input type="hidden" name="view" value={atlas.view} />{/if}
              {#each selectedParams as { name, value } (name)}<input type="hidden" {name} {value} />{/each}
              <label for="ha-edition-choice" class="dash-sr">Edition</label>
              <select id="ha-edition-choice" name="snapshot" value={snapshot ?? ''}>
                <option value="">Latest publication</option>
                {#each editions as item (item.id)}<option value={item.id}>{item.cutoff?.includes('T') ? whenExact(item.cutoff)+' UTC' : when(item.cutoff) || item.id} · {human(item.status)} {item.id.slice(-8)}{item.counts?.reviewed ? ' · '+item.counts.reviewed.toLocaleString()+' reviewed' : ''}</option>{/each}
              </select>
              <button type="submit" class="ha-button">Open edition</button>
            </form>
          {/if}
        {:else}
          <span class="ha-edition-state"><i aria-hidden="true"></i>Atlas publication</span>
        {/if}
      </div>
      <nav class="ha-index-nav" aria-label="Indexed activity views">
        <a href={indexURL('overview', snapshot)}>Ecosystem</a>
        <a href={indexURL('overview', snapshot, { lens: 'atlas' })}>Chain atlas</a>
        <a href={indexURL('directory', snapshot)}>Directory</a>
        <a href={indexURL('directory', snapshot, { scope: 'reported' })}>External registry</a>
        <a href={indexURL('coverage', snapshot)}>Coverage</a>
      </nav>
    </div>
  </div>

  <main class="ha-wrap ha-main" id="atlas-main" tabindex="-1">
    {#if atlas.view === 'operations'}
      <AtlasOperations operations={atlas.operations} error={atlas.error} {actionError} />
    {:else}
      {#if atlas.notes?.length}
        <div class="ha-notice" role="status"><CircleAlert size={18} aria-hidden="true" /><ul>{#each atlas.notes as note (note)}<li>{note}</li>{/each}</ul></div>
      {/if}
      {#if edition}
        {#if atlas.view === 'atlas'}
          {#if edition.counts?.hooks}
            <section class="ha-evidence-strip" aria-label="Coverage of this edition">
              {#each [
                {status:'reviewed',label:'Independently reviewed',count:edition.counts.reviewed},
                {status:'mechanism',label:'With a source-backed mechanism',count:edition.counts.mechanisms},
                {status:'economic-witness',label:'With receipt-backed value movement',count:edition.counts.economicWitnesses}
              ] as measure (measure.status)}
                {#if measure.count != null}
                  <a href={atlasURL('matrix',snapshot,{status:measure.status})}>
                    <span>{measure.label}<ArrowUpRight size={14} aria-hidden="true" /></span>
                    <strong>{measure.count.toLocaleString('en-US')} <small>of {edition.counts.hooks.toLocaleString('en-US')} deployments</small></strong>
                    <span class="ha-coverage-track" aria-hidden="true"><i style:width={(100*measure.count/edition.counts.hooks)+'%'}></i></span>
                  </a>
                {/if}
              {/each}
            </section>
          {/if}
          {#if dossiers.length}
            <div class="ha-lead"><div><Layers size={18} aria-hidden="true" /><span>Featured dossier</span></div><a class="ha-text-link" href={atlasURL('matrix', snapshot)}>Explore all deployments <ArrowRight size={16} aria-hidden="true" /></a></div>
            <AtlasDossier {dossiers} related={atlas.related} {snapshot} externalEvidence={atlas.externalEvidence} sourceExcerpt={atlas.sourceExcerpt} sourceError={atlas.sourceError} />
          {:else}
            <section class="ha-section ha-empty-card"><h2>No featured dossier in this edition</h2><p>Review the directory and its coverage for captured deployment records.</p><a class="ha-button ha-button-primary" href={atlasURL('matrix', snapshot)}>Open discovery matrix <ArrowRight size={16} aria-hidden="true" /></a></section>
          {/if}
          {#if deployments.length}<AtlasMatrix directory={atlas.directory} {snapshot} compact />{/if}
        {:else if atlas.view === 'matrix'}
          <AtlasMatrix directory={atlas.directory} {snapshot} picked={atlas.selection} />
        {:else if atlas.view === 'compare'}
          <section class="ha-section ha-compare-select" aria-labelledby="ha-compare">
            <div class="ha-section-heading"><div><h2 id="ha-compare"><GitCompareArrows size={22} aria-hidden="true" /> Choose two deployments</h2></div><a class="ha-text-link" href={atlasURL('matrix', snapshot, { left: page.url.searchParams.get('left'), right: page.url.searchParams.get('right') })}>Select in matrix <ArrowRight size={16} aria-hidden="true" /></a></div>
            {#if compareCandidates.length}
              <form method="get" action="/dashboard" class="ha-filter ha-compare-form">
                <input type="hidden" name="view" value="compare" />
                {#if snapshot}<input type="hidden" name="snapshot" value={snapshot} />{/if}
                {#each [['left', 'First deployment'], ['right', 'Second deployment']] as [side, label] (side)}
                  <label class="ha-input-label">{label}<select name={side} value={page.url.searchParams.get(side) || ''} required>
                    <option value="">Select a deployment</option>
                    {#each compareCandidates as candidate (deploymentId(candidate))}
                      <option value={deploymentId(candidate)}>{deploymentName(candidate)} · {deploymentChain(candidate)}</option>
                    {/each}
                  </select></label>
                {/each}
                <button type="submit" class="ha-button ha-button-primary">Compare deployments</button>
              </form>
            {/if}
          </section>
          {#if dossiers.length === 2}<AtlasDossier {dossiers} {snapshot} sourceExcerpt={atlas.sourceExcerpt} sourceError={atlas.sourceError} />
          {:else}<p class="ha-empty">{dossiers.length === 1 ? 'Select a second, distinct deployment to compare.' : 'Choose two deployments from this edition.'}</p>{/if}
        {:else if atlas.view === 'hook'}
          {#if dossiers.length}
            <AtlasDossier {dossiers} related={atlas.related} {snapshot} externalEvidence={atlas.externalEvidence} sourceExcerpt={atlas.sourceExcerpt} sourceError={atlas.sourceError} />
          {:else}
            <section class="ha-section ha-empty-card"><h2>Deployment record unavailable</h2><p>Open a deployment from this edition’s discovery matrix.</p><a class="ha-button" href={atlasURL('matrix', snapshot)}>Open matrix <ArrowRight size={16} aria-hidden="true" /></a></section>
          {/if}
          {#if retained}
            {#if retained.creatorFeeArchive}<CreatorFeeArchive archive={retained.creatorFeeArchive} selection={retained.creatorArchivePage} />{/if}
            {#if retained.elysiumClaimArchive}<ElysiumClaimArchive archive={retained.elysiumClaimArchive} selection={retained.elysiumClaimPage} />{/if}
            {#if retained.history?.count}<ArchivedActivity history={retained.history} selection={retained.archivePage} />{/if}
            <section class="ha-retained" id="pool-records" aria-label="Retained pool and fee records">
              {#if retained.hook}
              <HookDetail hook={retained.hook} pools={retained.pools || []} facts={retained.facts || retained.hook.facts || []} events={retained.recent || []} chains={retained.chains || []} location={legacyLocation} discoveryComplete={false} nextCursor={retained.nextCursor} factTotal={retained.factTotal} factNextCursor={retained.factNextCursor} />
              {#if retained.comparison || retained.hook.sourceStatus !== 'Reported by UniHooks'}<SwapComparison initial={retained.comparison} location={legacyLocation} />{/if}
              {:else}
                <h2>Pool and fee records</h2>
                <a class="ha-button" href={atlasURL('hook',snapshot,{...Object.fromEntries(page.url.searchParams),records:'1'})+'#pool-records'}>Inspect pools, fee records and swap comparisons <ArrowRight size={16} /></a>
              {/if}
            </section>
          {/if}
        {/if}
      {:else}
        <section class="ha-section ha-empty-card">
          <h2>{snapshot ? 'Edition unavailable' : 'No atlas edition available'}</h2>
          <p>{snapshot ? 'Open the edition history to see what can be read.' : 'Build an edition from the local evidence to start reviewing deployments.'}</p>
          <a href={atlasURL('operations')} class="ha-button ha-button-primary">Open operations <ArrowRight size={16} aria-hidden="true" /></a>
        </section>
      {/if}
    {/if}
  </main>
  <footer class="ha-wrap ha-footer"><strong>Daiboon · Hook Evidence Atlas</strong><a href={indexURL('coverage', snapshot)} class="ha-text-link">Index coverage <ArrowUpRight size={14} aria-hidden="true" /></a></footer>
</div>
