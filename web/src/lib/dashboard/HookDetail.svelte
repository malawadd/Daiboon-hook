<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import EventList from './EventList.svelte';
  import {
    amount, date, evidenceLink, number, observed, poolFee, safeLink, short, timestamp, urlFor, words,
    type Chain, type ChainEvent, type Fact, type HookSummary, type Location, type Pool,
  } from './model';

  let { hook, pools, facts, events, chains, location, discoveryComplete, nextCursor, factTotal, factNextCursor }: {
    hook: HookSummary; pools: Pool[]; facts: Fact[]; events: ChainEvent[]; chains: Chain[]; location: Location;
    discoveryComplete: boolean; nextCursor?: string | null; factTotal?: number | null; factNextCursor?: string | null;
  } = $props();

  let copied = $state(false);
  let copiedError = $state(false);
  let explorer = $derived(safeLink(hook.explorerUrl));
  let source = $derived(safeLink(hook.sourceUrl));
  let external = $derived(safeLink(hook.external?.url));
  let shownFacts = $state(20);

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(hook.address);
      copied = true;
    } catch {
      copiedError = true;
    }
  }
</script>

<div class="hook-detail-grid">
  <section class="dash-panel hook-identity" aria-label="Contract information">
    <div class="dash-panel-head"><div><p class="dash-kicker">ON-CHAIN IDENTITY</p><h2>Hook contract</h2></div></div>
    <code>{hook.address}</code>
    <div class="hook-identity-actions">
      <button type="button" class="dash-small-button" onclick={copyAddress}>{copied ? 'Address copied' : 'Copy address'}</button>
      {#if explorer}<a class="dash-text-button" href={explorer} target="_blank" rel="noreferrer">Open contract <ArrowUpRight size={14} /></a>{/if}
      {#if source}<a class="dash-text-button" href={source} target="_blank" rel="noreferrer">Profile source <ArrowUpRight size={14} /></a>{/if}
    </div>
    {#if copiedError}<p role="status" class="dash-muted">You can select the full address above to copy it.</p>{/if}
    <dl class="hook-metadata">
      <div><dt>First observed</dt><dd>{date(hook.firstSeen)}</dd></div>
      <div><dt>Last observed</dt><dd>{date(hook.lastSeen)}</dd></div>
      {#if hook.sourceStatus}<div><dt>Source status</dt><dd>{words(hook.sourceStatus)}</dd></div>{/if}
    </dl>
    {#if hook.description}<p class="hook-description">{hook.description}</p>{/if}
    {#if hook.permissions}
      <h3>Address permissions</h3>
      {#if hook.permissions.length}
        <ul class="dash-chips">{#each hook.permissions as flag (flag)}<li>{words(flag)}</li>{/each}</ul>
      {:else}<p class="dash-muted">No callback flags are set.</p>{/if}
    {/if}
  </section>

  <section class="dash-panel pool-section" aria-label="Connected pools">
    <div class="dash-panel-head"><div><p class="dash-kicker">POOL RELATIONSHIPS</p><h2>Connected pools</h2></div><span class="dash-count">{number(observed(hook.pools, discoveryComplete))}</span></div>
    {#if pools.length}
      <ul class="pool-list">
        {#each pools as pool (pool.poolId)}
          {@const poolLink = pool.id ? evidenceLink(location, pool.id) : safeLink(pool.explorerUrl)}
          {@const fee = poolFee(pool.fee, pool.dynamicFee)}
          <li class="pool-row">
            <i aria-hidden="true"></i>
            <div>
              {#if pool.token0 || pool.token1 || pool.token0Symbol || pool.token1Symbol}
                <strong title={[pool.token0, pool.token1].filter(Boolean).join(' / ')}>{pool.token0Symbol || short(pool.token0)} <span>/</span> {pool.token1Symbol || short(pool.token1)}</strong>
              {:else}<strong>Pool {short(pool.poolId)}</strong>{/if}
              <span class="dash-mono" title={pool.poolId}>{short(pool.poolId)}{fee ? ` · ${fee}` : ''}{pool.firstSeen ? ` · ${date(pool.firstSeen)}` : ''}</span>
            </div>
            {#if poolLink}<a class="dash-icon-button" href={poolLink} target={pool.id ? undefined : '_blank'} rel={pool.id ? undefined : 'noreferrer'} aria-label={`View initialization receipt for pool ${pool.poolId}`}><ArrowUpRight size={16} /></a>{/if}
          </li>
        {/each}
      </ul>
    {:else}<p class="dash-empty">No pool records are available for this selection.</p>{/if}
    {#if nextCursor || location.params.cursor}
      <nav class="dash-pages" aria-label="Pages of connected pools">
        {#if location.params.cursor}<a class="dash-small-button" href={urlFor(location, { cursor: null })}>First pool page</a>{/if}
        {#if nextCursor}<a class="dash-small-button" href={urlFor(location, { cursor: nextCursor })}>Next pool page <ArrowUpRight size={15} /></a>{/if}
      </nav>
    {/if}
  </section>
</div>

{#if hook.external}
  <section class="dash-panel external-index" aria-label="UniHooks external observations">
    <div class="dash-panel-head">
      <div><p class="dash-kicker">SOURCE-REPORTED DATA</p><h2>UniHooks observations</h2></div>
      {#if external}<a class="dash-text-button" href={external} target="_blank" rel="noreferrer">Open source record <ArrowUpRight size={14} /></a>{/if}
    </div>
    <dl class="fee-totals">
      <div><dt>Reported pools</dt><dd>{number(hook.external.reportedPools)}</dd></div>
      <div><dt>Reported trades · 7d</dt><dd>{number(hook.external.trades7d)}</dd></div>
      <div><dt>Reported trades · 30d</dt><dd>{number(hook.external.trades30d)}</dd></div>
      <div><dt>Source snapshot</dt><dd>{date(hook.external.asOf)}</dd></div>
    </dl>
  </section>
{/if}

<section class="dash-panel" aria-label="Recorded fee and earnings evidence">
  <div class="dash-panel-head"><div><p class="dash-kicker">TRANSACTION EVIDENCE</p><h2>Fees &amp; earnings</h2></div>{#if factTotal != null}<span class="dash-count">{number(factTotal)} records</span>{/if}</div>
  {#if facts.length}
    <ul class="fact-list">
      {#each facts.slice(0, shownFacts) as fact (fact.id)}
        <li>
          <a class="fact-row" href={evidenceLink(location, fact.id)}>
            <span><strong>{words(fact.kind)}</strong><small>{fact.beneficiaryRole ? words(fact.beneficiaryRole) : timestamp(fact.timestamp)}</small></span>
            <span><strong>{amount(fact)}</strong><small>{[fact.scope, fact.verification].filter(Boolean).map(words).join(' · ')}</small></span>
            <ArrowUpRight size={17} aria-hidden="true" />
          </a>
        </li>
      {/each}
    </ul>
    {#if facts.length > shownFacts || factNextCursor || location.params.factCursor}
      <nav class="dash-pages" aria-label="Pages of fee records">
        {#if facts.length > shownFacts}<button class="dash-small-button" type="button" onclick={() => shownFacts += 20}>Show {Math.min(20, facts.length - shownFacts)} more on this page</button>{/if}
        {#if location.params.factCursor}<a class="dash-small-button" href={urlFor(location, { factCursor: null })}>First fee page</a>{/if}
        {#if factNextCursor}<a class="dash-small-button" href={urlFor(location, { factCursor: factNextCursor })}>Next fee page <ArrowUpRight size={14} /></a>{/if}
      </nav>
    {/if}
  {:else}<p class="dash-empty">No fee or earnings records are available for this hook.</p>{/if}
</section>

<section class="dash-panel" aria-label="Recent hook events">
  <div class="dash-panel-head"><div><p class="dash-kicker">ON-CHAIN RECORDS</p><h2>Recent events</h2></div></div>
  <EventList {events} {chains} {location} />
</section>
