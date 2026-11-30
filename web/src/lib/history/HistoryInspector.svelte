<script lang="ts">
  import { tick } from 'svelte';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import FileText from '@lucide/svelte/icons/file-text';
  import Link2 from '@lucide/svelte/icons/link-2';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import IndexedProof from './IndexedProof.svelte';
  import {
    coverageLabel, coverageStatus, displayAmount, displayNumber, labelOf, rangeLabel, stamp,
    type HistoryEvent, type Market, type ReceiptProof, type Window,
  } from './model';

  let {
    market, window, gap, records, selected, selectedKey, loading, error, more, moreLoading, onMore, onSelect, onClose,
    onRetry, onRelate, marketHref, activityHref, decorateHref, allowProof, proofOpen, proofLog, loadProof, onProof, onCloseProof,
  }: {
    market?: Market;
    window: Window | null;
    gap: string;
    records: HistoryEvent[];
    selected: HistoryEvent | null;
    selectedKey: string;
    loading: boolean;
    error: string;
    more: boolean;
    moreLoading: boolean;
    onMore: () => void;
    onSelect: (record: HistoryEvent) => void;
    onClose: () => void;
    onRetry: () => void;
    onRelate: (id: string) => void;
    marketHref: string;
    activityHref: (record: HistoryEvent, logIndex?: number | null) => string;
    decorateHref: (href: string) => string;
    allowProof: boolean;
    proofOpen: boolean;
    proofLog: number | null;
    loadProof: (record: HistoryEvent, logIndex: number | null, signal: AbortSignal) => Promise<ReceiptProof>;
    onProof: (logIndex: number | null) => void;
    onCloseProof: () => void;
  } = $props();

  let list = $state<HTMLOListElement>();
  let detailHeading = $state<HTMLHeadingElement>();
  let pendingDetail = $state('');
  let pendingReturn = $state('');

  function inspect(record: HistoryEvent) {
    pendingDetail = record.key;
    onSelect(record);
  }

  function back() {
    pendingReturn = selectedKey;
    pendingDetail = '';
    onClose();
  }

  $effect(() => {
    if (!selected || selected.key !== pendingDetail || !detailHeading) return;
    pendingDetail = '';
    detailHeading.focus({ preventScroll: true });
  });

  $effect(() => {
    if (selectedKey || !list || !pendingReturn) return;
    const key = pendingReturn;
    pendingReturn = '';
    void tick().then(() => list?.querySelector<HTMLButtonElement>(`[data-record="${CSS.escape(key)}"]`)?.focus({ preventScroll: true }));
  });

  function safeHref(value?: string) {
    if (!value || !(value.startsWith('/') || value.startsWith('https://'))) return '';
    return value.startsWith('//') || value.includes('\\') ? '' : value;
  }

  function recordStatus(value?: string) {
    if (!value) return '';
    if (value === 'canonical' && market?.coverage?.source === 'Generated local workload') return 'Canonical fixture status';
    return ({ canonical: 'Verified onchain', stored: 'Retained receipt', unavailable: 'Verification unavailable', unverified: 'Verification unavailable',
      mismatch: 'Receipt mismatch', journal: 'Desk journal' })[value] ?? value.replaceAll('_', ' ');
  }

  function recordDescription(record: HistoryEvent) {
    if (market?.coverage?.source !== 'Generated local workload') return record.description;
    if (record.status === 'mismatch') return 'This generated receipt is marked as mismatched in the study.';
    if (record.status === 'unavailable' || record.status === 'unverified') return 'The study marks this generated receipt as unverified.';
    return record.description;
  }

  function emptyPeriod(gap: string) {
    if (gap === 'Outside recorded history') return 'This period is outside the market’s recorded history.';
    if (gap === 'Unverified receipt') return 'Receipt verification is unavailable for this period.';
    return 'Coverage is incomplete for this period. No matching records are available.';
  }
</script>

<aside class="mh-inspector" aria-labelledby="mh-inspector-title" aria-busy={loading}>
  <div class="mh-inspector-top">
    <div><FileText size={15} strokeWidth={1.7} /><h2 id="mh-inspector-title">{selectedKey ? 'Record detail' : 'Period records'}</h2></div>
    {#if selectedKey}<button type="button" class="mh-icon" aria-label="Back to period records" title="Back to period records" onclick={back}><ArrowLeft size={16} /></button>{/if}
  </div>
  {#if market}
    <div class="mh-inspector-context" aria-live="polite">
      <span>{market.label}</span>
      {#if window}<time datetime={new Date(window.from).toISOString()}>{rangeLabel(window)}</time>{/if}
      {#if gap}<span class="mh-inspector-gap"><TriangleAlert size={13} aria-hidden="true" /> {gap}</span>{/if}
    </div>
  {/if}

  {#if error}
    <div class="mh-inspector-empty" role="alert"><TriangleAlert size={22} /><p>{error}</p><button type="button" onclick={onRetry}>Retry</button></div>
  {:else if loading && !selected}
    <p class="mh-inspector-empty" role="status">Reading saved records…</p>
  {:else if selected}
    {@const description = recordDescription(selected)}
    <div class="mh-detail">
      <div class="mh-event-type"><i data-kind={selected.kind}></i>{labelOf(selected.kind)}</div>
      <h3 tabindex="-1" bind:this={detailHeading}>{selected.label}</h3>
      <time datetime={selected.at == null ? undefined : new Date(selected.at).toISOString()}>{stamp(selected.at, true)}{selected.at == null ? '' : ' UTC'}</time>
      {#if description}<p class="mh-detail-summary">{description}</p>{/if}
      {#if selected.amounts?.length}
        <dl class="mh-detail-facts">
          {#each selected.amounts as amount, i (i)}
            <div><dt>{amount.label}</dt><dd>{displayAmount(amount.raw, amount.decimals, amount.symbol)}
              {#if amount.assetId}
                <details class="mh-asset-detail"><summary>Asset and evidence</summary>
                  <small>Token contract</small><code>{amount.assetId.split(':token:').at(-1)}</code>
                  <small>Network identity</small><code>{amount.assetId.split(':token:')[0]}</code>
                  {#if amount.recipient}<small>Recipient</small><code>{amount.recipient}</code>{/if}
                  {#if amount.agreement}<small>Service agreement</small><code>{amount.agreement.split(':').at(-1)}</code>{/if}
                  {#if allowProof}
                    {#each amount.logIndices ?? [] as index}
                      <button type="button" class="mh-plain" onclick={() => onProof(index)}>Open log {index}</button>
                    {/each}
                  {/if}
                </details>
              {/if}
            </dd></div>
          {/each}
        </dl>
      {/if}
      {#if selected.relationships?.length}
        <section class="mh-detail-section" aria-label="Relationships">
          <h4>Relationships</h4>
          {#each selected.relationships as relation, i (i)}
            <button class="mh-relation-link" type="button" onclick={() => onRelate(relation.id)}>
              <Link2 size={13} /><span>{relation.label}{#if relation.role}<small>{relation.role}</small>{/if}</span><ChevronRight size={14} />
            </button>
          {/each}
        </section>
      {/if}
      <section class="mh-detail-section" aria-label="Evidence">
        <h4>Evidence</h4>
        <dl class="mh-detail-facts">
          {#if selected.revision != null}<div><dt>Journal revision</dt><dd>r{selected.revision}</dd></div>{/if}
          {#if selected.block != null}<div><dt>Block</dt><dd>{displayNumber(selected.block)}</dd></div>{/if}
          {#if selected.status}<div><dt>Status</dt><dd>{recordStatus(selected.status)}</dd></div>{/if}
          {#if selected.txHash}<div class="mh-detail-hash"><dt>Transaction</dt><dd title={selected.txHash}>{selected.txHash}</dd></div>{/if}
        </dl>
        {#if allowProof && selected.txHash}
          <button type="button" class="mh-proof-button" aria-expanded={proofOpen} onclick={() => proofOpen ? onCloseProof() : onProof(null)}>
            {proofOpen ? 'Hide indexed receipt' : 'View indexed receipt'} <ChevronDown size={14} />
          </button>
          {#if proofOpen}<IndexedProof record={selected} logIndex={proofLog} load={loadProof} onLog={onProof} onClose={onCloseProof} />{/if}
        {/if}
        {#each selected.evidence ?? [] as evidence, i (i)}
          {@const href = decorateHref(safeHref(evidence.href) || (evidence.logIndex != null ? activityHref(selected, evidence.logIndex) : ''))}
          {@const separate = href.startsWith('/api/') || href.startsWith('https://')}
          <div class="mh-evidence-row">
            {#if href}<a class="mh-evidence-link" {href} target={separate ? '_blank' : undefined} rel={separate ? 'noopener' : undefined}>
              {evidence.label}{#if separate}<span class="mh-sr"> (opens in a new tab)</span>{/if} <ArrowUpRight size={14} /></a>
            {:else}<span class="mh-evidence-note">{evidence.label}</span>{/if}
            {#if allowProof && selected.txHash && evidence.logIndex != null}
              <button type="button" class="mh-plain" onclick={() => onProof(evidence.logIndex ?? null)} aria-label={`View indexed log ${evidence.logIndex}`} title={`View indexed log ${evidence.logIndex}`}>Log {evidence.logIndex}</button>
            {/if}
          </div>
        {/each}
        {#if activityHref(selected) && !(selected.evidence ?? []).some((record) => record.href?.startsWith('/desk/activity'))}
          <a class="mh-evidence-link" href={activityHref(selected)}>{selected.txHash ? 'Inspect receipt and logs' : 'Open Activity record'} <ArrowUpRight size={14} /></a>
        {/if}
      </section>
    </div>
  {:else if records.length}
    <div class="mh-inspector-scroll">
      <ol class="mh-records" aria-label="Records in selected period" bind:this={list}>
        {#each records as record (record.key)}
          <li>
            <button type="button" class="mh-record" data-record={record.key} onclick={() => inspect(record)}>
              <i data-kind={record.kind}></i><span><strong>{record.label}</strong><small>{record.revision != null ? `r${record.revision} · ` : ''}{stamp(record.at, true)}</small></span><ChevronRight size={14} />
            </button>
          </li>
        {/each}
      </ol>
      {#if more}<button type="button" class="mh-record-more" onclick={onMore} disabled={moreLoading}>{moreLoading ? 'Loading…' : 'Load older records'} <ChevronDown size={14} /></button>{/if}
    </div>
  {:else}
    <div class="mh-inspector-empty">
      <FileText size={23} strokeWidth={1.4} aria-hidden="true" />
      {#if !market}<p>Select a market or a time bucket to inspect its records.</p>
      {:else if gap}<p>{emptyPeriod(gap)}</p>
      {:else if coverageStatus(market.coverage) === 'complete' || market.coverage?.firstObserved != null}<p>Quiet period. No matching records.</p>
      {:else}<p>No retained records in this period. {coverageLabel(market.coverage)}.</p>{/if}
    </div>
  {/if}

  {#if marketHref}
    <div class="mh-inspector-bottom"><a href={marketHref}>Open market investigation <ArrowUpRight size={14} /></a></div>
  {/if}
</aside>
