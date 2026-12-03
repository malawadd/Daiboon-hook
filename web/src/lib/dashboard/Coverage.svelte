<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import { block, number, safeLink, statusOf, timestamp, urlFor, words, type Chain, type CoverageDomain, type DashboardData, type Location } from './model';

  let { chains, location, run, asOf, updating, projection, feeCoverage, onRefresh }: {
    chains: Chain[]; location: Location; run?: DashboardData['run']; asOf?: DashboardData['asOf']; updating?: boolean; projection?: DashboardData['projection']; feeCoverage?: DashboardData['feeCoverage']; onRefresh: () => void;
  } = $props();
  let displayed = $derived([...chains].sort((left, right) => left.name.localeCompare(right.name)));
  let feeLimit = $state(8);
  const phases: Record<string,string> = {pieces:'Indexing pool declarations and activity', poolProofs:'Checking pool declarations', facts:'Indexing fee evidence', rewinding:'Reconciling replaced blocks', live:'Applying collected records'};
</script>

{#snippet domain(label: string, coverage: CoverageDomain)}
  {@const status = statusOf(coverage)}
  <section class="coverage-domain" aria-label={label}>
    <div class="coverage-domain-head"><h4>{label}</h4><span class="coverage-status" data-tone={status.tone}><i aria-hidden="true"></i>{status.label}</span></div>
    <dl class="coverage-metrics">
      <div><dt>Contiguous through</dt><dd>{block(coverage.throughBlock)}</dd></div>
      <div><dt>Latest observed</dt><dd>{block(coverage.latestObservedBlock)}</dd></div>
      <div><dt>Observed blocks</dt><dd>{number(coverage.observedBlocks)}</dd></div>
      <div><dt>Cross-checked ranges</dt><dd>{number(coverage.independentlyCheckedRanges)} of {number(coverage.rangeCount)}</dd></div>
    </dl>
    {#if coverage.sources?.length || coverage.intervals?.length || coverage.gaps?.length}
      <details class="dash-data-values coverage-details">
        <summary>Ranges and sources</summary>
        {#if coverage.sources?.length}<p>Data from {coverage.sources.join(', ')}</p>{/if}
        {#if coverage.intervals?.length}
          <ul>{#each coverage.intervals as span (`${span.fromBlock}:${span.toBlock}`)}<li>Indexed {block(span.fromBlock)} through {block(span.toBlock)}</li>{/each}</ul>
        {/if}
        {#if coverage.gaps?.length}
          <ul>{#each coverage.gaps as gap (`${gap.fromBlock}:${gap.toBlock}`)}<li>Missing {block(gap.fromBlock)} through {block(gap.toBlock)}</li>{/each}</ul>
        {/if}
      </details>
    {/if}
  </section>
{/snippet}

<section class="dash-panel" aria-label="Collector progress">
  <div class="dash-panel-head"><div><p class="dash-kicker">INDEXER</p><h2>Collector status</h2></div>
    <button class="dash-icon-button" aria-label="Refresh indexing coverage" title="Refresh indexing coverage" type="button" onclick={onRefresh}><RefreshCw size={16} aria-hidden="true" /></button>
  </div>
  {#if run?.stage}
    <dl class="coverage-metrics coverage-run">
      <div><dt>Progress</dt><dd>{words(run.stage)}</dd></div>
      {#if asOf}<div><dt>Coverage snapshot</dt><dd>{timestamp(asOf)}{updating ? ' · Refreshing ranges' : ''}</dd></div>{/if}
      {#if projection && !projection.ready}<div><dt>Saved evidence</dt><dd>{phases[projection.phase] || 'Updating index'}</dd></div>{/if}
      <div><dt>Target UTC day</dt><dd>{run.targetDay || '—'}</dd></div>
      <div><dt>Last completed pass</dt><dd>{timestamp(run.lastPass)}</dd></div>
      <div><dt>Ranges added in pass</dt><dd>{number(run.addedRanges)}</dd></div>
    </dl>
    {#if run.message}<p class="dash-empty">{run.message}</p>{/if}
  {:else}<p class="dash-empty">Collector update unavailable.</p>{/if}
</section>

<section class="dash-panel" aria-label="Indexing coverage by chain">
  <div class="dash-panel-head"><div><p class="dash-kicker">DATA LINEAGE</p><h2>Chain coverage</h2></div></div>
  {#if displayed.length}
    <ul class="coverage-list">
      {#each displayed as chain (`${chain.chainId}/${chain.manager || ''}`)}
        {@const status = statusOf(chain)}
        {@const explorer = safeLink(chain.explorerUrl)}
        <li class="coverage-row">
          <div class="coverage-title">
            <div><h3>{chain.name}</h3><span class="dash-mono">Chain {chain.chainId}</span></div>
            <span class="coverage-status" data-tone={status.tone}><i aria-hidden="true"></i>{status.label}</span>
          </div>
          <dl class="coverage-metrics">
            <div><dt>From block</dt><dd>{block(chain.fromBlock)}</dd></div>
            <div><dt>Finalized block at last collector check</dt><dd>{block(chain.finalizedBlock)}</dd></div>
            <div><dt>Last update</dt><dd>{timestamp(chain.updatedAt)}</dd></div>
          </dl>
          <div class="coverage-domains">
            {@render domain('Pool discovery', chain.discovery || chain)}
            {@render domain('Swap and liquidity activity', chain.activity || {})}
          </div>
          {#if chain.manager || chain.source || chain.issue || chain.gaps?.length}
            <details class="dash-data-values coverage-details">
              <summary>Sources and gaps</summary>
              <dl>
                {#if chain.manager}<div><dt>PoolManager</dt><dd>{#if explorer}<a href={explorer} rel="noreferrer">{chain.manager}</a>{:else}{chain.manager}{/if}</dd></div>{/if}
                {#if chain.source}<div><dt>Index source</dt><dd>{chain.source}</dd></div>{/if}
                {#if chain.issue}<div><dt>Index status</dt><dd>{chain.issue}</dd></div>{/if}
              </dl>
              {#if chain.gaps?.length && !chain.discovery}
                <ul>{#each chain.gaps as gap (`${gap.fromBlock}:${gap.toBlock}`)}<li>Blocks {block(gap.fromBlock)} through {block(gap.toBlock)}</li>{/each}</ul>
              {/if}
            </details>
          {/if}
          {#if chain.discovery?.latestObservedBlock != null || chain.throughBlock != null}
            <a class="dash-text-button coverage-link" href={urlFor(location, { view: 'directory', chain: chain.chainId, cursor: null, q: null })}>Browse {chain.name} hooks <ArrowUpRight size={14} /></a>
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    <p class="dash-empty">Coverage records are unavailable.</p>
  {/if}
</section>

<section id="fee-coverage" class="dash-panel" aria-label="Fee and earnings coverage">
  <div class="dash-panel-head"><div><p class="dash-kicker">ECONOMIC EVIDENCE</p><h2>Fee and earnings coverage</h2></div></div>
  {#if feeCoverage?.length}
    <ul class="coverage-list">
      {#each feeCoverage.slice(0,feeLimit) as record, index (`${record.chainId}:${record.mode}:${index}`)}
        {@const chain = displayed.find((item) => item.chainId === record.chainId)?.name || `Chain ${record.chainId}`}
        {@const priceCoverage = record.mode === 'price-coverage'}
        {@const priceTotal = (record.pricedFacts ?? 0) + (record.unpricedFacts ?? 0)}
        <li class="coverage-row">
          <div class="coverage-title">
            <h3>{chain}{record.stream ? ` · ${words(record.stream)}` : priceCoverage ? ' · Price coverage' : ''}</h3>
            {#if record.status}<span class="coverage-status" data-tone="partial"><i aria-hidden="true"></i>{words(record.status)}</span>{/if}
          </div>
          <dl class="coverage-metrics">
            {#if !priceCoverage}<div><dt>Collection method</dt><dd>{words(record.mode)}</dd></div>{/if}
            {#if record.day}<div><dt>UTC collection day</dt><dd>{record.day}</dd></div>{/if}
            {#if priceCoverage}
              <div><dt>Priced records</dt><dd>{number(record.pricedFacts)}</dd></div>
              <div><dt>Unpriced records</dt><dd>{number(record.unpricedFacts)}</dd></div>
              {#if priceTotal > 0}<div><dt>Share of observed records priced</dt><dd>{number(record.pricedFacts)} / {number(priceTotal)} · {((record.pricedFacts ?? 0) / priceTotal * 100).toFixed(1)}%</dd></div>{/if}
            {/if}
            {#if record.fetchedTransactions != null || record.selectedTransactions != null || record.matchingTransactions != null}
              <div><dt>{record.fetchedTransactions != null ? 'Fetched receipts' : 'Selected receipts'}{record.matchingTransactions != null ? ' of matching transactions' : ''}</dt><dd>{number(record.fetchedTransactions ?? record.selectedTransactions)}{record.matchingTransactions != null ? ` / ${number(record.matchingTransactions)}` : ''}</dd></div>
            {/if}
            {#if record.fromBlock != null && record.toBlock != null}<div><dt>Block window</dt><dd>{block(record.fromBlock)} to {block(record.toBlock)}</dd></div>{/if}
          </dl>
        </li>
      {/each}
    </ul>
    {#if feeCoverage.length > feeLimit}<button class="dash-small-button" type="button" onclick={() => feeLimit += 8}>Show more coverage records ({number(feeCoverage.length - feeLimit)} remaining)</button>{/if}
  {:else}<p class="dash-empty">Fee and earnings coverage is unavailable.</p>{/if}
</section>
