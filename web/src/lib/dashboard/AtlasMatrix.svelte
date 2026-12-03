<script lang="ts">
  import { goto, preloadData } from '$app/navigation';
  import { page } from '$app/state';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import Check from '@lucide/svelte/icons/check';
  import Plus from '@lucide/svelte/icons/plus';
  import Search from '@lucide/svelte/icons/search';
  import X from '@lucide/svelte/icons/x';
  import { atlasURL, cell, deploymentChain, deploymentId, deploymentName, dossierURL, human, mechanisms, parts, type AtlasDirectory, type Deployment } from './atlas-model';

  let { directory, snapshot, picked = [], compact = false }: {
    directory?: AtlasDirectory; snapshot?: string | null; picked?: Deployment[]; compact?: boolean;
  } = $props();

  let rows = $derived((directory?.rows || directory?.hooks || []).map((row) => row));
  let visible = $derived(compact ? rows.slice(0, 6) : rows);
  let query = $derived(page.url.searchParams);
  // An exact address search with one result has one possible dossier. Its
  // edition is immutable, so the reader can prepare it as the result appears.
  $effect(() => {
    const result = visible.length === 1 ? visible[0] : null;
    if (!compact && snapshot && result?.address && query.get('q')?.trim().toLowerCase() === result.address.toLowerCase()) {
      void preloadData(dossierURL(result, snapshot, page.url.pathname + page.url.search)).catch(() => {});
    }
  });
  let selected = $derived([...new Set([query.get('left'), query.get('right')])].filter((id): id is string => Boolean(id && parts(id))));
  let orderedPicks = $derived(selected.flatMap((id) => picked.filter((deployment) => deploymentId(deployment) === id)));
  let initialParams = $derived(Object.fromEntries(['q','chain','category','scope','mechanism','status','cursor'].map((key) => [key, query.get(key)])));
  let chainOptions = $derived(directory?.chains?.length ? directory.chains : [...new Map(rows.map((row) => [row.chainId, { chainId: row.chainId, name: deploymentChain(row) }])).values()]);
  let comparison = $derived(atlasURL('compare', snapshot, { left: selected[0], right: selected[1] }));

  function toggled(deployment: Deployment) {
    const id = deploymentId(deployment);
    return selected.includes(id) ? selected.filter((selection) => selection !== id) : [...selected, id];
  }

  function toggle(event: SubmitEvent, deployment: Deployment) {
    event.preventDefault();
    const next = toggled(deployment);
    if (next.length > 2) return;
    return goto(atlasURL('matrix', snapshot, { ...initialParams, left: next[0], right: next[1] }), { reset: false });
  }
</script>

{#snippet keepSelection(next: string[])}
  <input type="hidden" name="view" value="matrix" />
  {#if snapshot}<input type="hidden" name="snapshot" value={snapshot} />{/if}
  {#each Object.entries(initialParams) as [name, value] (name)}
    {#if value}<input type="hidden" {name} {value} />{/if}
  {/each}
  {#if next[0]}<input type="hidden" name="left" value={next[0]} />{/if}
  {#if next[1]}<input type="hidden" name="right" value={next[1]} />{/if}
{/snippet}

<section class="ha-section ha-matrix-panel" aria-label="Mechanism-by-deployment matrix">
  <div class="ha-section-heading">
    <div>
      <h2>{compact ? 'Explore the mechanism matrix' : 'Mechanism-by-deployment matrix'}</h2>
      <p>Filter by a mechanism or select two deployments to compare.</p>
    </div>
    {#if compact}
      <a class="ha-button ha-button-primary" href={atlasURL('matrix', snapshot)}>Open matrix <ArrowRight size={17} aria-hidden="true" /></a>
    {:else if directory?.total != null}
      <span class="ha-status">{directory.total.toLocaleString('en-US')} {directory.total === 1 ? 'deployment' : 'deployments'}</span>
    {/if}
  </div>
  {#if !compact}
    <form class="ha-filter" action="/dashboard" method="get" aria-label="Filter deployments" data-sveltekit-reset="false">
      <input type="hidden" name="view" value="matrix" />
      {#if snapshot}<input type="hidden" name="snapshot" value={snapshot} />{/if}
      {#if selected[0]}<input type="hidden" name="left" value={selected[0]} />{/if}
      {#if selected[1]}<input type="hidden" name="right" value={selected[1]} />{/if}
      {#if initialParams.mechanism}<input type="hidden" name="mechanism" value={initialParams.mechanism} />{/if}
      <label class="ha-input-label ha-filter-search">Hook name or address
        <span><Search size={17} aria-hidden="true" /><input name="q" type="search" value={initialParams.q || ''} placeholder="Find a deployment" maxlength="120" /></span>
      </label>
      <label class="ha-input-label">Network
        <select name="chain" value={initialParams.chain || ''}>
          <option value="">All networks</option>
          {#if initialParams.chain && !chainOptions.some((chain) => String(chain.chainId) === initialParams.chain)}
            <option value={initialParams.chain}>Chain {initialParams.chain}</option>
          {/if}
          {#each chainOptions as chain (chain.chainId)}<option value={String(chain.chainId)}>{chain.name}</option>{/each}
        </select>
      </label>
      <label class="ha-input-label">Pool evidence
        <select name="scope" value={initialParams.scope || ''}>
          <option value="">All deployments</option>
          <option value="attached">Pool-linked</option>
          <option value="active">Observed swapping</option>
        </select>
      </label>
      {#if directory?.categories?.length}
        <label class="ha-input-label">Category
          <select name="category" value={initialParams.category || ''}>
            <option value="">All categories</option>
            {#each directory.categories.filter((category) => category.id !== 'unclassified') as category (category.id)}<option value={category.id}>{category.label}</option>{/each}
          </select>
        </label>
      {/if}
      <label class="ha-input-label">Research status
        <select name="status" value={initialParams.status || ''}>
          <option value="">All statuses</option>
          <option value="reviewed">Reviewed</option>
          <option value="sufficient">Sufficient evidence</option>
          <option value="bounded-gap">Verified with evidence gaps</option>
          <option value="revision required">Returned for revision</option>
          <option value="mechanism">Source-backed mechanism study</option>
          <option value="economic-witness">Receipt-backed economic activity</option>
          <option value="source-path">Primary contract code paths</option>
          <option value="pending">Review pending</option>
        </select>
      </label>
      <button type="submit" class="ha-button ha-button-primary">Filter matrix</button>
      {#if ['q','chain','scope','category','mechanism','status'].some((key) => initialParams[key])}
        <a href={atlasURL('matrix', snapshot, { left: selected[0], right: selected[1] })} class="ha-text-link" data-sveltekit-reset="false">Clear filters</a>
      {/if}
    </form>
    {#if initialParams.mechanism}
      <div class="ha-active-filter">
        <span>Mechanism filter</span>
        <strong>{human(initialParams.mechanism.split(':').slice(1).join(':') || initialParams.mechanism)}</strong>
        <a href={atlasURL('matrix', snapshot, { ...initialParams, mechanism: null, cursor: null, left: selected[0], right: selected[1] })} aria-label="Remove mechanism filter" data-sveltekit-reset="false"><X size={17} aria-hidden="true" /></a>
      </div>
    {/if}
    <div class="ha-selection" aria-label="Comparison selection">
      <div>
        <span aria-live="polite">{selected.length} of 2 selected</span>
        {#each orderedPicks as deployment (deploymentId(deployment))}
          <form action="/dashboard" method="get" onsubmit={(event) => toggle(event, deployment)}>
            {@render keepSelection(toggled(deployment))}
            <button type="submit" class="ha-selection-chip" aria-label={`Remove ${deploymentName(deployment)} from comparison`}>
              {deploymentName(deployment)} <X size={14} aria-hidden="true" />
            </button>
          </form>
        {/each}
      </div>
      {#if selected.length === 2}
        <a class="ha-button ha-button-primary" href={comparison}>Compare selected <ArrowRight size={17} aria-hidden="true" /></a>
      {:else}
        <button type="button" class="ha-button" disabled>Compare selected <ArrowRight size={17} aria-hidden="true" /></button>
      {/if}
    </div>
  {/if}
  {#if visible.length}
    <div class="ha-matrix-scroll">
      <table class="ha-matrix">
        <caption class="dash-sr">Mechanisms and research status for each deployment</caption>
        <thead>
          <tr><th scope="col">Deployment</th>{#each mechanisms as field (field.key)}<th scope="col">{field.label}</th>{/each}{#if !compact}<th scope="col">Compare</th>{/if}</tr>
        </thead>
        <tbody>
          {#each visible as deployment (deploymentId(deployment))}
            {@const active = selected.includes(deploymentId(deployment))}
            <tr data-selected={active}>
              <th scope="row"><a href={dossierURL(deployment, snapshot, page.url.pathname + page.url.search)}
                onfocus={(event)=>{void preloadData(event.currentTarget.href).catch(()=>{});}}>
                <strong>{deploymentName(deployment)}</strong><span>{deploymentChain(deployment)}</span>
              </a></th>
              {#each mechanisms as field (field.key)}
                {@const values = cell(deployment, field.key)}
                <td data-label={field.label}>
                  {#if values.length}
                    {#each values as value (value)}
                      <a class="ha-matrix-value" data-mechanism={field.key} href={atlasURL('matrix', snapshot, { ...initialParams, mechanism: `${field.key}:${value}`, cursor: null, left: selected[0], right: selected[1] })} title={`Filter ${field.label.toLowerCase()} to ${human(value)}`} data-sveltekit-reset="false">{human(value)}</a>
                    {/each}
                  {:else}
                    <a class="ha-gap" href={dossierURL(deployment, snapshot, page.url.pathname + page.url.search)} title={`See ${field.label.toLowerCase()} evidence gaps for ${deploymentName(deployment)}`}>Evidence pending</a>
                  {/if}
                </td>
              {/each}
              {#if !compact}
                <td data-label="Compare">
                  <form action="/dashboard" method="get" onsubmit={(event) => toggle(event, deployment)}>
                    {@render keepSelection(toggled(deployment))}
                    <button type="submit" class="ha-pick" aria-pressed={active} aria-label={`${active ? 'Remove' : 'Select'} ${deploymentName(deployment)} on ${deploymentChain(deployment)} for comparison`} disabled={!active && selected.length === 2}>
                      {#if active}<Check size={17} aria-hidden="true" />{:else}<Plus size={17} aria-hidden="true" />{/if}<span>{active ? 'Selected' : 'Select'}</span>
                    </button>
                  </form>
                </td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    {#if !compact && (directory?.nextCursor || initialParams.cursor)}
      <nav class="ha-pages" aria-label="Matrix pages">
        {#if initialParams.cursor}<a class="ha-button" href={atlasURL('matrix', snapshot, { ...initialParams, cursor: null, left: selected[0], right: selected[1] })}>First page</a>{/if}
        {#if directory?.nextCursor}<a class="ha-button" href={atlasURL('matrix', snapshot, { ...initialParams, cursor: directory.nextCursor, left: selected[0], right: selected[1] })}>Next page <ArrowRight size={16} aria-hidden="true" /></a>{/if}
      </nav>
    {/if}
  {:else}
    <p class="ha-empty">No deployments match these filters in this edition. <a class="ha-text-link" href={atlasURL('operations', snapshot)}>Check edition coverage <ArrowUpRight size={15} aria-hidden="true" /></a></p>
  {/if}
</section>
