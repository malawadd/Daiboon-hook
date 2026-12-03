<script lang="ts">
  import { afterNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import { tick } from 'svelte';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import BookOpen from '@lucide/svelte/icons/book-open';
  import Braces from '@lucide/svelte/icons/braces';
  import Check from '@lucide/svelte/icons/check';
  import CircleDot from '@lucide/svelte/icons/circle-dot';
  import Fingerprint from '@lucide/svelte/icons/fingerprint';
  import AtlasOutputSplit from './AtlasOutputSplit.svelte';
  import AtlasTopology from './AtlasTopology.svelte';
  import { cell, deploymentChain, deploymentName, dossierURL, human, isReviewed, mechanisms, movementAmount, when, type Case, type Dossier, type Movement, type Provenance, type Related, type Relation, type SourceExcerpt } from './atlas-model';
  import { safeLink } from './model';

  let { dossiers, related, snapshot, externalEvidence, sourceExcerpt, sourceError }: {
    dossiers: Dossier[];
    related?: Related;
    snapshot?: string | null;
    externalEvidence?: Provenance;
    sourceExcerpt?: SourceExcerpt;
    sourceError?: string;
  } = $props();

  let query = $derived(page.url.searchParams);
  let activeDossier = $derived(dossiers.find((dossier) => dossier.id === query.get('proofDeployment')) || dossiers[0]);
  let otherDossier = $derived(dossiers.find((dossier) => dossier.id !== activeDossier?.id));
  let chosen = $derived(query.get('proof') || '');
  let active = $derived(chosen.slice(chosen.indexOf(':') + 1));
  let activeKind = $derived(chosen.split(':', 1)[0]);
  let activeFeature = $derived(activeDossier ? featuredProof(activeDossier) : null);
  let activeLog = $derived(query.get('log') ?? (!chosen && activeFeature?.log != null ? String(activeFeature.log) : null));
  let activeTrace = $derived(query.get('trace'));
  let claim = $derived(activeKind === 'claim' ? activeDossier?.claims?.find((entry) => entry.id === active) : undefined);
  let receipt = $derived(activeKind === 'receipt' ? activeDossier?.cases?.find((entry) => entry.id === active) : undefined);
  let source = $derived(activeKind === 'source'
    ? activeDossier?.provenance?.find((entry) => entry.id === active) || (externalEvidence?.id === active ? externalEvidence : undefined)
    : undefined);
  let selectedReceipt = $derived(receipt || (!chosen ? activeFeature?.receipt : undefined));
  let receiptLogs = $derived.by(() => {
    const logs = selectedReceipt?.logs || [];
    if (receipt || logs.length <= 6) return logs;
    const preview = logs.slice(0, 6);
    const selected = logs.find((log) => String(log.logIndex) === activeLog);
    return selected && !preview.includes(selected) ? [...preview.slice(0, 5), selected] : preview;
  });
  let selectedClaim = $derived(claim || (!chosen && !selectedReceipt && !activeFeature?.source
    ? activeDossier?.claims?.find((entry) => !['identity', 'callback-mask'].includes(entry.id)) || activeDossier?.claims?.[0]
    : undefined));
  let selectedSource = $derived(source || (!chosen && !selectedReceipt && !selectedClaim ? activeFeature?.source || activeDossier?.provenance?.[0] : undefined));
  let reviewDecision = $derived(activeDossier?.review?.decisions?.find((decision) => decision.claimId === selectedClaim?.id));
  let status = $derived(activeDossier?.review?.status || activeDossier?.dimensions?.reviewStatus || activeDossier?.deployment.classificationStatus);
  let inspector = $state<HTMLElement>();
  let allProofsHref=$derived.by(()=>{
    const target=new URL(page.url.href);
    target.searchParams.set('sources','all');
    return target.pathname+target.search+'#ha-source-index';
  });
  function findingsHref(all:boolean) {
    const url=new URL(page.url.href);
    if(all)url.searchParams.set('findings','all');else url.searchParams.delete('findings');
    return url.pathname+url.search+'#ha-assertions';
  }

  afterNavigate((navigation) => {
    const target = navigation.to?.url;
    const kind = target?.searchParams.has('trace') ? 'trace' : 'log';
    const index = target?.searchParams.get(kind);
    if (!index || !/^\d+$/.test(index)) return;
    if (target?.hash && target.hash !== `#evidence-${kind}-${index}` && target.hash !== '#evidence-inspector') return;
    void tick().then(() => requestAnimationFrame(() => {
      if (index !== (kind === 'trace' ? activeTrace : activeLog)) return;
      const summary = inspector?.querySelector<HTMLElement>(`#evidence-${kind}-${index}`);
      summary?.focus({ preventScroll: true });
      summary?.scrollIntoView({ block: 'center' });
    }));
  });

  function proofHref(kind: string, id: string, dossier: Dossier, log?: number, sourceWindow?: { sha: string; first: number; last: number }, trace?: number) {
    const next = new URLSearchParams(page.url.search);
    next.delete('sources');
    if (snapshot) next.set('snapshot', snapshot);
    next.set('proof', `${kind}:${id}`);
    if (kind === 'source' && id.startsWith('catalog:')) next.set('catalogEvidence', id);
    else next.delete('catalogEvidence');
    if (dossiers.length > 1) next.set('proofDeployment', dossier.id);
    if (log == null) next.delete('log');
    else next.set('log', String(log));
    if (trace == null) next.delete('trace');
    else next.set('trace', String(trace));
    const local = kind === 'source' ? dossier.provenance?.find((item) => item.id === id) : null;
    const code = sourceWindow || (local?.sourceSha256 && local.startLine
      ? { sha: local.sourceSha256, first: local.startLine, last: local.endLine ?? local.startLine + 59 } : null);
    if (code) {
      next.set('sourceSha', code.sha);
      next.set('sourceFirst', String(code.first));
      next.set('sourceLast', String(Math.min(code.last, code.first + 119)));
    } else for (const key of ['sourceSha', 'sourceFirst', 'sourceLast']) next.delete(key);
    const target = trace != null ? `evidence-trace-${trace}` : log != null ? `evidence-log-${log}` : 'evidence-inspector';
    return `/dashboard?${next}#${target}`;
  }

  function traceHref(id: string, dossier: Dossier, index: number) {
    return proofHref('receipt', id, dossier, undefined, undefined, index);
  }

  function details(value: unknown) {
    if (value == null) return 'Unavailable';
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  }

  function runtimeHref(dossier: Dossier, sha: string, download = false) {
    const params = new URLSearchParams({ atlas: '1', view: 'runtime', chain: String(dossier.deployment.chainId),
      address: dossier.deployment.address, sha });
    if (snapshot) params.set('snapshot', snapshot);
    if (download) params.set('download', '1');
    return '/api/dashboard?' + params;
  }

  function featuredProof(dossier: Dossier): { receipt?: Case; movement?: Movement; log?: number; creditIssuer?: string; relation?: Relation; source?: Provenance } | null {
    const moves = (dossier.cases || []).flatMap((item) => (item.flows || []).filter((flow) =>
      (flow.amountRaw != null || flow.amount != null) && (flow.logIndexes || flow.logIndices)?.length)
      .map((movement) => {
        const indexes = movement.logIndexes || movement.logIndices || [];
        const mint = movement.stage === 'accumulation' && movement.recipient?.toLowerCase() === dossier.deployment.address.toLowerCase()
          ? item.logs?.find(log => indexes.includes(log.logIndex) && log.event === 'PoolManager ERC-6909 mint' &&
            log.decoded?.recipient === movement.recipient && log.decoded?.asset === movement.asset &&
            String(log.decoded?.amountRaw) === String(movement.amountRaw)) : undefined;
        return { receipt: item, movement, log: mint?.logIndex ?? indexes[0], creditIssuer: mint?.address };
      }));
    const proofScore = (movement: Movement) => (movement.formula ? 15 : 0) +
      (movement.proofStatus === 'receipt-reconciled' ? 6 : 0) +
      (movement.payer && movement.recipient ? 3 : 0) + (movement.amountRaw && movement.amountRaw !== '0' ? 2 : 0);
    const score = (entry: typeof moves[number]) => proofScore(entry.movement) + (entry.creditIssuer ? 18 : 0);
    const lead = moves.sort((left, right) => score(right) - score(left))[0];
    if (lead) return lead;
    const relation = dossier.relationships?.find((edge) => /^(calls?|depends-on)$/.test(edge.type) &&
      edge.provenanceIds?.some((id) => dossier.provenance?.some((item) => item.id === id)));
    const source = relation && dossier.provenance?.find((item) => relation.provenanceIds?.includes(item.id));
    if (relation && source) return { relation, source };
    const receipt = dossier.cases?.find((item) => /pool/i.test(item.kind || item.title)) || dossier.cases?.[0];
    return receipt ? { receipt } : null;
  }

  function party(address: string | null | undefined, dossier: Dossier, receipt: Case, fallback: string) {
    if (!address) return fallback;
    if (address.toLowerCase() === dossier.deployment.address.toLowerCase()) return 'Hook contract';
    if (receipt.logs?.some((log) => log.address?.toLowerCase() === address.toLowerCase() && /PoolManager/.test(log.event || ''))) return 'PoolManager';
    return /^0x[\da-f]{40}$/i.test(address) ? address.slice(0, 8) + '…' + address.slice(-4) : address;
  }
  function observedAuthority(dossier:Dossier) {
    return (dossier.state?.reads||[]).filter(read=>/^(owner|admin|governor|operator|feeController|strategyManager)(\(\))?$/i.test(read.name)
      && typeof read.value==='string' && /^0x[\da-f]{40}$/i.test(read.value));
  }
</script>

{#snippet sourceCode(excerpt: SourceExcerpt)}
  <section class="ha-captured-source" aria-label="Captured source code">
    <h4>{excerpt.file}</h4>
    <p>Lines {excerpt.first}–{excerpt.last}{excerpt.totalLines ? ` of ${excerpt.totalLines}` : ''}</p>
    <pre aria-label={`Source lines ${excerpt.first} through ${excerpt.last}`}>{#each excerpt.lines as line, index}<span class="ha-source-line"><span aria-hidden="true">{excerpt.first + index}</span><code>{line}</code></span>{/each}</pre>
  </section>
{/snippet}

{#snippet runtimeOriginal(dossier: Dossier)}
  {@const original = dossier.runtimeOriginal}
  {#if original?.status === 'available'}
    <p>
      {#if original.recoveredFrom.method === 'pinned-block'}
        {#if original.reused}Reused bytes from a pinned RPC response with the same SHA-256.
        {:else}Captured from RPC at this deployment’s pinned block.{/if}
      {:else if original.recoveredFrom.method === 'later-block-digest-match'}
        Recovered at a later block. The bytes match the independently recorded historical SHA-256.
      {:else}
        Recovered from a retained artifact. The bytes match the independently recorded historical SHA-256.
      {/if}
    </p>
    <nav class="ha-source-pages" aria-label="Original runtime bytecode">
      <a class="ha-text-link" href={runtimeHref(dossier,original.sha)} data-sveltekit-reload>Inspect runtime bytecode <ArrowUpRight size={14} aria-hidden="true" /></a>
      <a class="ha-text-link" href={runtimeHref(dossier,original.sha,true)} download>Download {original.codeSize.toLocaleString()} raw bytes</a>
    </nav>
  {:else if original?.status === 'unavailable'}
    <p>{original.reason}</p>
  {/if}
{/snippet}

{#snippet fields(title: string, items: string[] | undefined, empty?: string)}
  <div class="ha-biography-field">
    <h3>{title}</h3>
    {#if items?.length}<ul>{#each items as item}<li>{item}</li>{/each}</ul>
    {:else if empty}<p>{empty}</p>{/if}
  </div>
{/snippet}

{#snippet deploymentHeading(dossier: Dossier)}
  {@const reviewStatus = dossier.review?.status || dossier.dimensions?.reviewStatus || dossier.deployment.classificationStatus}
  <div class="ha-deployment">
    <div class="ha-deployment-copy">
      <div class="ha-deployment-network"><CircleDot size={15} aria-hidden="true" />{deploymentChain(dossier.deployment)}</div>
      <h2 elementtiming="atlas-deployment">{deploymentName(dossier.deployment)}</h2>
      <code>{dossier.deployment.address}</code>
      {#if dossiers.length === 1 && dossier.engineering?.summary}
        <p class="ha-mechanism-summary" elementtiming="atlas-explanation">{dossier.engineering.summary}</p>
      {/if}
    </div>
    <div class="ha-badges">
      <span class="ha-status" data-state={reviewStatus}>{#if isReviewed(reviewStatus)}<Check size={14} aria-hidden="true" />{/if}{dossier.review?.coverage?.verdict==='bounded-gap' && isReviewed(reviewStatus) ? 'Reviewed with evidence gaps' : human(reviewStatus) || 'Review pending'}</span>
      {#if dossiers.length > 1}<a class="ha-text-link" href={dossierURL(dossier.deployment, snapshot, page.url.pathname + page.url.search)}>Open dossier <ArrowUpRight size={15} aria-hidden="true" /></a>{/if}
    </div>
  </div>
{/snippet}

{#snippet featuredEvidence(dossier: Dossier)}
  {@const highlight = featuredProof(dossier)}
  {#if highlight?.receipt && highlight.movement}
    {@const receipt = highlight.receipt}
    {@const movement = highlight.movement}
    <section class="ha-section ha-first-proof" aria-label="Observed fee and reward movement">
      <div class="ha-proof-heading"><h2>{highlight.creditIssuer ? 'Claim credited to the hook' : movement.stage === 'zero' ? 'Observed zero fee' : 'Observed fee and reward movement'}</h2><span class="ha-status">{human(movement.proofStatus) || 'Receipt observed'}</span></div>
      {#if movement.outputSplit}
        <AtlasOutputSplit split={movement.outputSplit} hookRecipient={movement.outputSplit.fee.recipient === dossier.deployment.address.toLowerCase()}
          receiptHref={(logIndex) => proofHref('receipt', receipt.id, dossier, logIndex)} />
      {:else}
        <div class="ha-proof-route">
          <div><small>{highlight.creditIssuer ? 'Credit issued by' : 'Payer'}</small><strong title={highlight.creditIssuer || movement.payer || ''}>{party(highlight.creditIssuer || movement.payer, dossier, receipt, 'Payer unresolved')}</strong></div>
          <a class="ha-route-transfer" href={proofHref('receipt', receipt.id, dossier, highlight.log)}>
            <strong>{movementAmount(movement)}</strong>
            <span><i aria-hidden="true"></i><ArrowRight size={20} aria-hidden="true" /></span>
            <small>{highlight.creditIssuer ? 'ERC-6909 mint · Log #' + highlight.log : movement.stageLabel || human(movement.stage)} <ArrowUpRight size={13} aria-hidden="true" /></small>
          </a>
          <div><small>{movement.recipient || !movement.beneficiary ? 'Recipient' : 'Beneficiary'}</small><strong title={movement.recipient || movement.beneficiary || ''}>{party(movement.recipient || movement.beneficiary, dossier, receipt, 'Recipient unresolved')}</strong></div>
        </div>
      {/if}
      {#if movement.formula}<p class="ha-first-calculation">{movement.formula}</p>{/if}
      {#if movement.asset}<p class="ha-feature-asset">Asset <code>{movement.asset}</code></p>{/if}
      <p>{dossier.economics?.summary || receipt.summary}</p>
    </section>
  {:else if highlight?.relation && highlight.source}
    <section class="ha-section ha-first-proof" aria-label="Observed dependency">
      <div class="ha-proof-heading"><h2>Observed dependency</h2></div>
      <div class="ha-proof-route">
        <div><small>Source</small><strong>{deploymentName(dossier.deployment)}</strong></div>
        <a class="ha-route-transfer" href={proofHref('source', highlight.source.id, dossier)}>
          <strong>{human(highlight.relation.type)}</strong><span><i aria-hidden="true"></i><ArrowRight size={20} aria-hidden="true" /></span>
          <small>Inspect source <ArrowUpRight size={13} aria-hidden="true" /></small>
        </a>
        <div><small>Target</small><strong>{highlight.relation.targetLabel || highlight.relation.label}</strong></div>
      </div>
      {#if highlight.relation.scope}<p>{highlight.relation.scope}</p>{/if}
    </section>
  {:else if highlight?.receipt}
    <section class="ha-section ha-first-proof" aria-label="Observed pool relationship">
      <div class="ha-proof-heading"><h2>Observed pool relationship</h2></div>
      <div class="ha-proof-route">
        <div><small>Deployment</small><strong>{deploymentName(dossier.deployment)}</strong></div>
        <a class="ha-route-transfer" href={proofHref('receipt', highlight.receipt.id, dossier)}>
          <strong>PoolManager proof</strong><span data-association="true"><i aria-hidden="true"></i></span>
          <small>Inspect receipt <ArrowUpRight size={13} aria-hidden="true" /></small>
        </a>
        <div><small>Retained record</small><strong title={highlight.receipt.poolId || ''}>{highlight.receipt.poolId ? highlight.receipt.poolId.slice(0, 14) + '…' : highlight.receipt.title}</strong></div>
      </div>
      {#if highlight.receipt.summary}<p>{highlight.receipt.summary}</p>{/if}
    </section>
  {/if}
{/snippet}

<div class="ha-dossier-layout">
  <div class="ha-dossier-main">
    <section class="ha-section ha-identity" aria-label={dossiers.length > 1 ? 'Deployment comparison' : 'Deployment dossier'}>
      <div class:ha-pair={dossiers.length > 1} class="ha-deployment-pair">
        {#each dossiers as dossier (dossier.id)}{@render deploymentHeading(dossier)}{/each}
      </div>
      {#if dossiers.length > 1}
        <dl class="ha-comparison-values">
          {#each mechanisms as field (field.key)}
            <div><dt>{field.label}</dt>
              {#each dossiers as dossier (dossier.id)}
                <dd data-hook={deploymentName(dossier.deployment)}>{cell({ ...dossier.deployment, classificationStatus: dossier.review?.status, dimensions: dossier.dimensions || dossier.deployment.dimensions }, field.key).map(human).join(' · ') || 'Evidence pending'}</dd>
              {/each}
            </div>
          {/each}
          <div><dt>Enabled callback permissions</dt>
            {#each dossiers as dossier (dossier.id)}
              <dd data-hook={deploymentName(dossier.deployment)}>{dossier.engineering?.permissions?.join(' · ') || 'No callback permission recorded'}
                {#if dossier.claims?.some(c=>c.id==='callback-mask')}<a class="ha-text-link" href={proofHref('claim','callback-mask',dossier)}>Inspect mask</a>{/if}
              </dd>
            {/each}</div>
          <div><dt>Authority observed at a block</dt>
            {#each dossiers as dossier (dossier.id)}
              <dd data-hook={deploymentName(dossier.deployment)}>{#each observedAuthority(dossier) as reading}
                <div>{reading.name} <code>{String(reading.value)}</code>{#if reading.provenanceId}<a href={proofHref('source',reading.provenanceId,dossier)}>Block {reading.blockNumber}</a>{/if}</div>
              {:else}No named authority address in the retained getter reads.{/each}</dd>
            {/each}</div>
          <div><dt>Observed use</dt>
            {#each dossiers as dossier (dossier.id)}
              <dd data-hook={deploymentName(dossier.deployment)}>{human(dossier.dimensions?.observationStatus)||'No observation status recorded'} · {dossier.cases?.length||0} retained cases</dd>
            {/each}</div>
        </dl>
      {/if}
    </section>
    {#if dossiers.length === 1}
      {@render featuredEvidence(dossiers[0])}
    {/if}
    <section class="ha-section" aria-labelledby="ha-technical-review">
      <div class="ha-section-heading"><div><h2 id="ha-technical-review">Engineering and economics</h2></div></div>
      <div class:ha-pair={dossiers.length > 1} class="ha-biographies">
        {#each dossiers as dossier (dossier.id)}
          {@const engineering = dossier.engineering}
          {@const economics = dossier.economics}
          {@const gaps = [...new Set([...(dossier.review?.issues || []), ...(engineering?.unknowns || []), ...(economics?.evidenceGaps || [])])]}
          <div>
            {#if dossiers.length > 1}<h3 class="ha-mini-title">{deploymentName(dossier.deployment)}</h3>{/if}
            {#if dossiers.length > 1 || !engineering?.summary}
              <div class="ha-biography-field"><h3>What this deployment does</h3><p>{engineering?.summary || 'The edition preserves the deployment identity. Its behavior is pending review.'}</p></div>
            {/if}
            {#if dossier.dimensions?.sourceStatus || dossier.dimensions?.observationStatus}
              <dl class="ha-evidence-axes">
                {#if dossier.dimensions?.sourceStatus}<div><dt>Source verification</dt><dd>{human(dossier.dimensions.sourceStatus)}</dd></div>{/if}
                {#if dossier.dimensions?.observationStatus}<div><dt>Deployment observation</dt><dd>{human(dossier.dimensions.observationStatus)}</dd></div>{/if}
              </dl>
            {/if}
            {#if economics?.summary}<div class="ha-biography-field"><h3>How fees and rewards work</h3><p>{economics.summary}</p></div>{/if}
            {#if economics?.routes?.length}
              <div class="ha-biography-field">
                <h3>Capital and control paths</h3>
                <p>Source design. Check configuration and receipts for each deployment.</p>
                <ul class="ha-graph ha-mechanism-routes" aria-label="Source-defined capital and control paths">
                  {#each economics.routes as route (`${route.from}-${route.to}-${route.claimId}`)}
                    {@const claim = dossier.claims?.find((entry) => entry.id === route.claimId)}
                    {@const location = claim?.provenanceIds?.find((id) => dossier.provenance?.some((item) => item.id === id && item.startLine))}
                    <li class="ha-graph-row" data-directed="true">
                      <span class="ha-graph-node"><strong>{route.from}</strong></span>
                      <span class="ha-graph-edge">
                        <span class="ha-graph-line" aria-hidden="true"><ArrowRight size={17} /></span>
                        <a href={proofHref(location ? 'source' : 'claim', location || route.claimId, dossier)} class="ha-graph-label ha-text-link"
                          aria-label={`Proof for ${route.from} to ${route.to}`}>{location ? 'Source lines' : 'Source finding'} <ArrowUpRight size={13} aria-hidden="true" /></a>
                      </span>
                      <span class="ha-graph-node"><strong>{route.to}</strong></span>
                      <p class="ha-edge-note">{route.description}</p>
                    </li>
                  {/each}
                </ul>
              </div>
            {/if}
            <details class="ha-disclosure" open={dossiers.length>1}>
              <summary>Inspect callbacks, authority and liquidity rules</summary>
              <div class="ha-facts">
                {@render fields('Callback permissions', engineering?.permissions, 'Callback evidence is pending.')}
                {@render fields('Architecture and authority', engineering?.architecture, 'Control and contract dependencies are still under review.')}
                {@render fields('Liquidity behavior', engineering?.liquidity, 'Liquidity behavior remains unresolved here.')}
                {#if engineering?.findings?.length}{@render fields('Engineering findings', engineering.findings)}{/if}
              </div>
            </details>
            {#if dossier.runtimeOriginal || dossier.state?.runtime || dossier.state?.proxy || dossier.state?.reads?.length}
              <details class="ha-disclosure">
                <summary>Captured code and configuration</summary>
                <div>
                  {#if dossier.state?.runtime}<h3>Runtime identity</h3><pre>{details(dossier.state.runtime)}</pre>{/if}
                  {@render runtimeOriginal(dossier)}
                  {#if dossier.state?.proxy}<h3>Proxy identity</h3><pre>{details(dossier.state.proxy)}</pre>{/if}
                  {#if dossier.state?.reads?.length}<dl class="ha-data-points">{#each dossier.state.reads as reading}
                    <div><dt>{reading.name}</dt><dd><code>{details(reading.value)}</code>{#if reading.blockNumber != null}<small>Block {reading.blockNumber}</small>{/if}
                      {#if reading.provenanceId}<a class="ha-text-link" href={proofHref('source', reading.provenanceId, dossier)}>Inspect configuration evidence <ArrowUpRight size={14} aria-hidden="true" /></a>{/if}
                    </dd></div>
                  {/each}</dl>{/if}
                </div>
              </details>
            {/if}
            {#if dossier.review?.roles || dossier.review?.limit}
              <details class="ha-disclosure">
                <summary>Independent review assessments</summary>
                <div class="ha-review-details">
                    {#if dossier.review.coverage}<div class="ha-biography-field"><h3>Coverage verdict · {human(dossier.review.coverage.verdict)}</h3><p>{dossier.review.coverage.reason}</p></div>{/if}
                  {#each Object.entries(dossier.review.roles || {}) as [role, record] (role)}
                    <div class="ha-biography-field">
                      <h3>{human(role)}</h3>
                      <p>{record.finding}</p>
                      <small>{record.model} · {record.effort} reasoning</small>
                    </div>
                  {/each}
                  {#if dossier.review.limit}<div class="ha-biography-field"><h3>Review scope</h3><p>{dossier.review.limit}</p></div>{/if}
                  <dl class="ha-data-points">
                    {#if dossier.review.reviewedAt}<div><dt>Reviewed (UTC)</dt><dd>{when(dossier.review.reviewedAt, true)}</dd></div>{/if}
                    {#if dossier.review.fingerprint}<div><dt>Claim digest</dt><dd><code>{dossier.review.fingerprint}</code></dd></div>{/if}
                  </dl>
                </div>
              </details>
            {/if}
            {#if gaps.length}
              <div class="ha-review-gaps">
                <h3>Open evidence gaps</h3><p>{gaps[0]}</p>
                {#if gaps.length>1}<details><summary>{gaps.length-1} more {gaps.length===2?'gap':'gaps'}</summary>
                  <ul>{#each gaps.slice(1) as gap}<li>{gap}</li>{/each}</ul>
                </details>{/if}
              </div>
            {/if}
          </div>
        {/each}
      </div>
    </section>
    <AtlasTopology {dossiers} {related} {snapshot} active={selectedReceipt?.id || selectedSource?.id || active} {proofHref} {traceHref} />
    {#if dossiers.some((dossier) => dossier.claims?.length)}
      <section class="ha-section" aria-labelledby="ha-assertions">
        <div class="ha-section-heading"><div><h2 id="ha-assertions">Cited findings</h2><p>Open a finding to inspect its scope, retained sources and receipt cases.</p></div></div>
        <div class:ha-pair={dossiers.length > 1}>
          {#each dossiers as dossier (dossier.id)}
            <div class="ha-claim-list">
              {#if dossiers.length > 1}<h3 class="ha-mini-title">{deploymentName(dossier.deployment)}</h3>{/if}
              {#snippet finding(entry: NonNullable<Dossier['claims']>[number])}
                <a href={proofHref('claim', entry.id, dossier)} class="ha-claim" aria-current={selectedClaim?.id === entry.id && activeDossier?.id === dossier.id ? 'true' : undefined}>
                  <span><strong>{entry.title}</strong><small>{human(entry.status) || 'Evidence record'}{entry.scope ? ` · ${entry.scope}` : ''}</small></span>
                  <ArrowUpRight size={17} aria-hidden="true" />
                </a>
              {/snippet}
              {#each (query.get('findings')==='all' ? dossier.claims || [] : (dossier.claims || []).slice(0,6)) as entry (entry.id)}{@render finding(entry)}
              {:else}<p class="ha-empty">Cited findings remain pending.</p>{/each}
              {#if (dossier.claims?.length || 0) > 6}
                {#if query.get('findings')==='all'}<a class="ha-text-link" href={findingsHref(false)}>Show first six findings</a>
                {:else}<a class="ha-text-link" href={findingsHref(true)}>Show {Number(dossier.claims?.length) - 6} more cited findings</a>{/if}
              {/if}
            </div>
          {/each}
        </div>
      </section>
    {/if}
  </div>

  {#if activeDossier}
    <aside class="ha-inspector" id="evidence-inspector" aria-labelledby="ha-inspector-title" tabindex="-1" bind:this={inspector}>
      <header class="ha-inspector-top">
        <div class="ha-inspector-identity"><Fingerprint size={18} aria-hidden="true" /><span>{deploymentChain(activeDossier.deployment)}</span></div>
        <h2 id="ha-inspector-title">Evidence inspector</h2>
        {#if otherDossier}<a class="ha-text-link" href={proofHref(otherDossier.claims?.length ? 'claim' : 'source', (otherDossier.claims?.[0] || otherDossier.provenance?.[0])?.id || '', otherDossier)}>Inspect {deploymentName(otherDossier.deployment)} <ArrowUpRight size={15} aria-hidden="true" /></a>{/if}
      </header>
      <div class="ha-inspector-content">
        <div aria-live="polite">
          {#if selectedClaim}
            <span class="ha-status">{human(selectedClaim.status) || 'Finding'}</span>
            <h3>{selectedClaim.title}</h3>
            <p>{selectedClaim.statement}</p>
            {#if selectedClaim.scope}<p class="ha-proof-scope">{selectedClaim.scope}</p>{/if}
          {:else if selectedReceipt}
            <span class="ha-status">Receipt case</span>
            <h3>{selectedReceipt.title}</h3>
            {#if selectedReceipt.summary}<p>{selectedReceipt.summary}</p>{/if}
          {:else if selectedSource}
            <span class="ha-status">{human(selectedSource.status || selectedSource.kind) || 'Source'}</span>
            <h3>{selectedSource.label}</h3>
            {#if typeof selectedSource.details === 'string'}<p>{selectedSource.details}</p>{/if}
          {:else if chosen && active}
            <h3>Evidence record unavailable</h3>
            <p>This edition has no retained record for the selected citation.</p>
          {:else}
            <span class="ha-status" data-state={status}>{human(status) || 'Review pending'}</span>
            <h3>Evidence still under review</h3>
            <p>{activeDossier.review?.issues?.[0] || activeDossier.engineering?.unknowns?.[0] || 'No retained evidence is linked to this dossier yet.'}</p>
          {/if}
        </div>

        {#if selectedClaim}
          {#if reviewDecision}
            <div class="ha-review-gaps ha-decision">
              <h4>{human(reviewDecision.verdict)} in review</h4>
              <p>{reviewDecision.reason}</p>
              <details><summary>Reviewer challenge</summary><p>{reviewDecision.challenge}</p></details>
            </div>
          {/if}
          <ul class="ha-proof-list">
            {#each [...new Set([...(selectedClaim.provenanceIds || []), ...(reviewDecision?.proofIds || [])])] as identifier (identifier)}
              {@const cited = activeDossier.provenance?.find((entry) => entry.id === identifier)}
              {#if cited}<li><a href={proofHref('source', identifier, activeDossier)}><BookOpen size={16} aria-hidden="true" /><span>{cited.label}</span><ArrowUpRight size={15} aria-hidden="true" /></a></li>{/if}
            {/each}
            {#each [...new Set([...(selectedClaim.caseIds || []), ...(reviewDecision?.proofIds || [])])] as identifier (identifier)}
              {@const cited = activeDossier.cases?.find((entry) => entry.id === identifier)}
              {#if cited}<li><a href={proofHref('receipt', identifier, activeDossier)}><Braces size={16} aria-hidden="true" /><span>{cited.title}</span><ArrowUpRight size={15} aria-hidden="true" /></a></li>{/if}
            {/each}
          </ul>
        {/if}

        {#if selectedReceipt}
          {@const explorer = safeLink(selectedReceipt.url)}
          <dl class="ha-data-points">
            {#if selectedReceipt.timestamp}<div><dt>UTC</dt><dd>{when(selectedReceipt.timestamp, true)}</dd></div>{/if}
            {#if selectedReceipt.blockNumber != null}<div><dt>Block number</dt><dd>{selectedReceipt.blockNumber}</dd></div>{/if}
            {#if selectedReceipt.blockHash}<div><dt>Block hash</dt><dd><code>{selectedReceipt.blockHash}</code></dd></div>{/if}
            {#if selectedReceipt.txHash}<div><dt>Transaction hash</dt><dd><code>{selectedReceipt.txHash}</code></dd></div>{/if}
          </dl>
          {#if explorer}<a class="ha-text-link" href={explorer} target="_blank" rel="noreferrer">Open transaction on explorer <ArrowUpRight size={15} aria-hidden="true" /></a>{/if}
          {#if selectedReceipt.logs?.length}
            <div class="ha-log-title"><h4>Retained receipt logs</h4><span>{selectedReceipt.logs.length}</span></div>
            {#if !chosen}
              <a href={proofHref('receipt',selectedReceipt.id,activeDossier,activeFeature?.log)} class="ha-text-link">Inspect decoded logs and original bytes <ArrowUpRight size={14} aria-hidden="true" /></a>
              {#if receiptLogs.length < selectedReceipt.logs.length}<p class="ha-proof-scope">Showing {receiptLogs.length} of {selectedReceipt.logs.length} logs.</p>{/if}
            {/if}
            {#each receiptLogs as log (log.logIndex)}
              {@const splits=(selectedReceipt.flows || []).flatMap(flow=>flow.outputSplit?[flow.outputSplit]:[])}
              {@const legs=splits.flatMap(split=>[
                {label:'Gross swap output',...split.gross,recipient:'',asset:split.asset,symbol:split.symbol},
                {label:'Transfer to the charge recipient',...split.fee,asset:split.asset,symbol:split.symbol},
                {label:'Transfer to the swap output recipient',...split.net,asset:split.asset,symbol:split.symbol},
              ].filter(leg=>leg.logIndex===log.logIndex))}
              {@const movements=selectedReceipt.flows?.filter(flow=>!flow.outputSplit&&(flow.logIndexes || flow.logIndices)?.includes(log.logIndex))}
              <details class="ha-disclosure ha-log" data-log-index={log.logIndex} open={String(log.logIndex) === activeLog || selectedReceipt.logs.length === 1}>
                <summary id={`evidence-log-${log.logIndex}`}><span class="ha-mono">#{log.logIndex}</span> {log.event || 'Receipt log'}</summary>
                <div>
                  {#if legs.length}
                    <h4>What this log records</h4>
                    {#each legs as leg}
                      <div class="ha-log-meaning"><strong>{leg.label}</strong>
                        <p><code>{leg.amountRaw}</code> raw units{leg.symbol ? ' of '+leg.symbol : ''}</p>
                        {#if leg.recipient}<p>To <code>{leg.recipient}</code></p>{/if}
                        <small>Asset <code>{leg.asset}</code></small>
                      </div>
                    {/each}
                  {/if}
                  {#if movements?.length}
                    <h4>Receipt findings that cite this log</h4>
                    {#each movements as movement}
                      {@const supporting=movement.logIndexes || movement.logIndices || []}
                      <div class="ha-log-meaning">
                        <strong>{movement.stageLabel || human(movement.stage) || 'Recorded movement'}</strong>
                        {#if movement.amountRaw != null}<p><code>{movement.amountRaw}</code> raw units{movement.assetSymbol ? ' of '+movement.assetSymbol : ''}</p>{/if}
                        {#if movement.payer && movement.recipient}<p>{party(movement.payer,activeDossier,selectedReceipt,'Payer')} → {party(movement.recipient,activeDossier,selectedReceipt,'Recipient')}</p>{/if}
                        {#if movement.asset}<small>Asset <code>{movement.asset}</code></small>{/if}
                        {#if supporting.length>1}<p class="ha-log-citations">Supporting logs
                          {#each supporting as index}<a href={proofHref('receipt', selectedReceipt.id, activeDossier, index)}>#{index}</a>{/each}
                        </p>{/if}
                      </div>
                    {/each}
                  {/if}
                  {#if log.address}<dl class="ha-data-points"><div><dt>Emitting address</dt><dd><code>{log.address}</code></dd></div></dl>{/if}
                  {#if log.decoded||log.topics?.length||log.data}<details class="ha-disclosure"><summary>Decoded fields and original bytes</summary><div>
                    {#if log.decoded}<h4>Decoded fields</h4><pre>{details(log.decoded)}</pre>{/if}
                    {#if log.topics?.length}<h4>Topics</h4><ul class="ha-topics">{#each log.topics as topic}<li><code>{topic}</code></li>{/each}</ul>{/if}
                    {#if log.data}<h4>Raw data</h4><code class="ha-log-raw">{log.data}</code>{/if}
                  </div></details>{/if}
                </div>
              </details>
            {/each}
          {/if}
          {#if selectedReceipt.traces?.length}
            <section aria-labelledby="ha-trace-title">
              <div class="ha-log-title"><h4 id="ha-trace-title">Retained call traces</h4><span>{selectedReceipt.traces.length}</span></div>
              {#each selectedReceipt.traces as trace (trace.index)}
                {@const traceSource = safeLink(trace.url)}
                <details class="ha-disclosure ha-log" open={String(trace.index) === activeTrace}>
                  <summary id={`evidence-trace-${trace.index}`}><span class="ha-mono">Operation #{trace.index}</span> · {trace.method || trace.type || 'Call'}</summary>
                  <div>
                    <dl class="ha-data-points">
                      {#if trace.type}<div><dt>Call type</dt><dd><code>{trace.type}</code></dd></div>{/if}
                      {#if trace.from}<div><dt>From</dt><dd><code>{trace.from}</code></dd></div>{/if}
                      {#if trace.to}<div><dt>To</dt><dd><code>{trace.to}</code></dd></div>{/if}
                      {#if trace.amountRaw != null}<div><dt>Value in raw native units</dt><dd><code>{trace.amountRaw}</code></dd></div>{/if}
                    </dl>
                    {#if traceSource}<a class="ha-text-link" href={traceSource} target="_blank" rel="noreferrer">Open trace source <ArrowUpRight size={15} aria-hidden="true" /></a>{/if}
                  </div>
                </details>
              {/each}
            </section>
          {/if}
        {/if}

        {#if selectedSource}
          {@const sourceLink = safeLink(selectedSource.url)}
          {#if selectedSource.chainId || selectedSource.blockNumber || selectedSource.timestamp || selectedSource.path || selectedSource.file || selectedSource.blockHash || selectedSource.txHash}
            <dl class="ha-data-points">
              {#if selectedSource.chainId}<div><dt>Network</dt><dd>Chain {selectedSource.chainId}</dd></div>{/if}
              {#if selectedSource.timestamp}<div><dt>UTC</dt><dd>{when(selectedSource.timestamp, true)}</dd></div>{/if}
              {#if selectedSource.blockNumber}<div><dt>Block number</dt><dd>{selectedSource.blockNumber}</dd></div>{/if}
              {#if selectedSource.blockHash}<div><dt>Block hash</dt><dd><code>{selectedSource.blockHash}</code></dd></div>{/if}
              {#if selectedSource.txHash}<div><dt>Transaction</dt><dd><code>{selectedSource.txHash}</code></dd></div>{/if}
              {#if selectedSource.path}<div><dt>Retained file</dt><dd><code>{selectedSource.path}</code></dd></div>{/if}
              {#if selectedSource.file}<div><dt>Source file</dt><dd><code>{selectedSource.file}</code></dd></div>{/if}
              {#if selectedSource.sourceSha256}<div><dt>Source SHA-256</dt><dd><code>{selectedSource.sourceSha256}</code></dd></div>{/if}
              {#if selectedSource.compilationId}<div><dt>Compilation ID</dt><dd><code>{selectedSource.compilationId}</code></dd></div>{/if}
              {#if selectedSource.verificationId}<div><dt>Verification record</dt><dd>{selectedSource.verificationId}</dd></div>{/if}
            </dl>
          {/if}
          {#if selectedSource.details && typeof selectedSource.details !== 'string'}<pre>{details(selectedSource.details)}</pre>{/if}
          {#if selectedSource.abiDeclarations?.length}<h4>Matched event declarations</h4><pre>{selectedSource.abiDeclarations.join('\n')}</pre>{/if}
          {#if selectedSource.publisherDocument}
            <details class="ha-disclosure">
              <summary>Retained publisher document</summary>
              <div>
                <p>{selectedSource.publisherDocument.file} · Retrieved {when(selectedSource.publisherDocument.retrievedAt,true)}</p>
                <p>SHA-256 <code>{selectedSource.publisherDocument.sha256}</code></p>
                <pre>{selectedSource.publisherDocument.text}</pre>
              </div>
            </details>
          {/if}
          {#if selectedSource.pinnedState?.length && selectedSource.entries?.length}
            <dl class="ha-data-points">
              <div><dt>Registered planter</dt><dd><code>{selectedSource.beneficiary}</code></dd></div>
              <div><dt>Credit at parent block</dt><dd><code>{selectedSource.balanceBeforeRaw}</code> wei</dd></div>
              <div><dt>Credit at end of block</dt><dd><code>{selectedSource.balanceAfterRaw}</code> wei</dd></div>
              <div><dt>Credit increase</dt><dd><code>{selectedSource.amountRaw}</code> wei</dd></div>
            </dl>
            {#each selectedSource.entries as entry (entry.txHash + ':' + entry.logIndex)}
              <details class="ha-disclosure ha-log">
                <summary><span class="ha-mono">#{entry.logIndex}</span> Scored · {entry.amountRaw} wei</summary>
                <div><p>Transaction <code>{entry.txHash}</code></p><pre>{details(entry.raw)}</pre></div>
              </details>
            {/each}
            <details class="ha-disclosure">
              <summary>Original historical RPC reads</summary>
              <div><pre>{details(selectedSource.pinnedState)}</pre></div>
            </details>
          {/if}
          {#if selectedSource.id === 'runtime' && activeDossier}{@render runtimeOriginal(activeDossier)}{/if}
          {#if sourceExcerpt}
            {@render sourceCode(sourceExcerpt)}
            {@const sha = query.get('sourceSha')}
            {#if sha}
              <nav class="ha-source-pages" aria-label="Captured source pages">
                {#if sourceExcerpt.first > 1}<a href={proofHref('source', selectedSource.id, activeDossier, undefined, { sha, first: Math.max(1, sourceExcerpt.first - 60), last: sourceExcerpt.first - 1 })} class="ha-text-link">Previous lines</a>{/if}
                {#if sourceExcerpt.totalLines && sourceExcerpt.last < sourceExcerpt.totalLines}<a href={proofHref('source', selectedSource.id, activeDossier, undefined, { sha, first: sourceExcerpt.last + 1, last: Math.min(sourceExcerpt.totalLines, sourceExcerpt.last + 60) })} class="ha-text-link">Next lines</a>{/if}
              </nav>
            {/if}
          {:else if selectedSource.sourceExcerpts?.length}
            {#each selectedSource.sourceExcerpts as excerpt}
              <details class="ha-disclosure"><summary>{excerpt.file} lines {excerpt.start}–{excerpt.end}</summary>
                <div>{@render sourceCode({ file: excerpt.file, first: excerpt.start, last: excerpt.end, lines: excerpt.lines })}</div>
              </details>
            {/each}
          {/if}
          {#if sourceError}<p class="ha-notice" role="status">{sourceError}</p>{/if}
          {#if selectedSource.callbacks?.length}
            <ul class="ha-proof-list">
              {#each selectedSource.callbacks as callback}
                <li><a href={proofHref('source', selectedSource.id, activeDossier, undefined, { sha: callback.sha256, first: callback.start, last: callback.end })}>
                  <Braces size={16} aria-hidden="true" /><span>{callback.function} · lines {callback.start}–{callback.end}</span><ArrowUpRight size={15} aria-hidden="true" />
                </a></li>
              {/each}
            </ul>
          {/if}
          {#if selectedSource.sources?.length}
            <details class="ha-disclosure"><summary>Retained original files</summary>
              <ul class="ha-proof-list">
                {#each selectedSource.sources as file (file.sha256)}
                  <li><a href={proofHref('source', selectedSource.id, activeDossier, undefined, { sha: file.sha256, first: 1, last: 60 })}>
                    <BookOpen size={16} aria-hidden="true" /><span>{file.file}</span><ArrowUpRight size={15} aria-hidden="true" />
                  </a></li>
                {/each}
              </ul>
            </details>
          {/if}
          {#if selectedSource.caseId}<a class="ha-text-link" href={proofHref('receipt', selectedSource.caseId, activeDossier)}>Inspect retained receipt <ArrowUpRight size={15} aria-hidden="true" /></a>{/if}
          {#if sourceLink}<a class="ha-text-link" href={sourceLink} target="_blank" rel="noreferrer">Open cited source <ArrowUpRight size={15} aria-hidden="true" /></a>{/if}
        {/if}
        {#if activeDossier.cases?.length || activeDossier.provenance?.length}
          {#if (activeDossier.cases?.length || 0)+(activeDossier.provenance?.length || 0)>10 && query.get('sources')!=='all'}
            <a class="ha-text-link ha-more-proof" id="ha-source-index" href={allProofsHref}>All retained sources and receipts</a>
          {:else}
          <details id="ha-source-index" class="ha-disclosure ha-more-proof" open={query.get('sources')==='all'}>
            <summary>All retained sources and receipts</summary>
            <ul class="ha-proof-list">
              {#each activeDossier.cases || [] as entry (entry.id)}<li><a href={proofHref('receipt', entry.id, activeDossier)}><Braces size={16} aria-hidden="true" /><span>{entry.title}</span><ArrowUpRight size={15} aria-hidden="true" /></a></li>{/each}
              {#each activeDossier.provenance || [] as entry (entry.id)}
                <li>
                  <a href={proofHref('source', entry.id, activeDossier)}>
                    <BookOpen size={16} aria-hidden="true" />
                    <span class="ha-proof-location">
                      <span>{entry.label}</span>
                      {#if entry.file && entry.startLine}
                        <small>{entry.file} · {entry.endLine && entry.endLine !== entry.startLine ? `Lines ${entry.startLine}–${entry.endLine}` : `Line ${entry.startLine}`}</small>
                      {/if}
                    </span>
                    <ArrowUpRight size={15} aria-hidden="true" />
                  </a>
                </li>
              {/each}
            </ul>
          </details>
          {/if}
        {/if}
      </div>
    </aside>
  {/if}
</div>
