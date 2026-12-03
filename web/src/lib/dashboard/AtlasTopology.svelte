<script lang="ts">
  import { page } from '$app/state';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import { deploymentChain, deploymentId, deploymentName, dossierURL, human, movementAmount, relatedId, when, type Case, type Deployment, type Dossier, type Movement, type Observation, type Related } from './atlas-model';

  let { dossiers, related, snapshot, active, proofHref, traceHref }: {
    dossiers: Dossier[];
    related?: Related;
    snapshot?: string | null;
    active?: string | null;
    proofHref: (kind: string, id: string, dossier: Dossier, log?: number) => string;
    traceHref: (id: string, dossier: Dossier, index: number) => string;
  } = $props();

  const track = (kind: string) => /gap|missing|blocked/i.test(kind) ? 'Coverage' : /transaction|receipt|economic|swap|fee/i.test(kind) ? 'Economics' : 'Configuration';
  const names = ['Configuration', 'Economics', 'Coverage'];
  const timeline = (dossier: Dossier): Observation[] => {
    const supplied = dossier.timeline || [];
    const extra = (dossier.cases || []).filter((entry) => !supplied.some((event) => event.caseId === entry.id));
    const gaps = supplied.some((entry) => track(entry.kind) === 'Coverage') ? [] : [
      ...new Set([...(dossier.review?.issues || []), ...(dossier.engineering?.unknowns || []), ...(dossier.economics?.evidenceGaps || [])]),
    ].map((detail, index) => ({ id: `gap-${index}`, title: 'Open coverage gap', detail, kind: 'gap' }));
    return [...supplied, ...extra.map((entry) => ({ id: entry.id, title: entry.title, detail: entry.summary, caseId: entry.id,
      kind: entry.kind || 'transaction', timestamp: entry.timestamp, blockNumber: entry.blockNumber })), ...gaps];
  };

  let single = $derived(dossiers.length === 1 ? dossiers[0] : null);
  let relationships = $derived.by(() => {
    if (!single) return [];
    const id = single.id;
    const own = single.relationships || [];
    const explicit = related?.edges?.filter((relation) => [relatedId(relation.from), relatedId(relation.to)].includes(id)) || [];
    const represented = new Set(explicit.map((relation) => relation.id));
    const local = own.filter((relation) => !represented.has(relation.id));
    const dependency = local.find((relation) => relation.type === 'depends-on');
    // Reserve room for a concrete dependency and navigable deployments in the first six paths.
    const orderedLocal = dependency ? [dependency,...local.filter((relation) => relation !== dependency)] : local;
    return [...orderedLocal.slice(0,2), ...explicit.slice(0,2), ...orderedLocal.slice(2), ...explicit.slice(2)];
  });
  const localLink = (key: string, value: string | null, anchor: string) => {
    const url = new URL(page.url.href);
    if (value) url.searchParams.set(key,value);
    else url.searchParams.delete(key);
    return url.pathname + url.search + '#' + anchor;
  };
  let expanded = $derived(page.url.searchParams.get('neighbors') === 'all');
  let visibleEdges = $derived(expanded ? relationships : relationships.slice(0,6));
  let totalEdges = $derived(relationships.length + Math.max(0,(related?.totalEdges || 0)-(related?.edges?.length || 0)));
  let nodes = $derived(new Map((related?.nodes || []).map((node) => [deploymentId(node), node])));
  let observations = $derived(dossiers.flatMap(dossier => timeline(dossier).map(event => ({dossier,event}))));
  let dated = $derived(observations.filter(({event}) => event.timestamp != null && Number.isFinite(dateValue(event.timestamp)))
    .sort((left, right) => dateValue(left.event.timestamp) - dateValue(right.event.timestamp)));
  let undated = $derived(observations.filter(({event}) => event.timestamp == null || !Number.isFinite(dateValue(event.timestamp))));
  const recordKey = (dossier: Dossier,event: Observation) => dossier.id + '/' + event.id;
  let pivot = $derived(dated.find(({event,dossier}) => recordKey(dossier,event) === page.url.searchParams.get('around')));
  let periods = $derived.by(() => {
    if (!pivot) return [];
    const time = dateValue(pivot.event.timestamp);
    return [
      {name:'Earlier evidence',rows:dated.filter(({event}) => dateValue(event.timestamp)<time)},
      {name:'At the selected time',rows:dated.filter(({event}) => dateValue(event.timestamp)===time)},
      {name:'Later evidence',rows:dated.filter(({event}) => dateValue(event.timestamp)>time)},
    ];
  });

  function dateValue(value: Observation['timestamp']) {
    if(value == null || value === '')return NaN;
    return new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value).getTime();
  }

  function destination(value: string | Deployment | undefined) {
    return typeof value === 'object' ? value : nodes.get(value || '');
  }

  function peerProof(deployment: Deployment, evidence: string, type: string) {
    const id = deploymentId(deployment);
    const url = new URL(dossierURL(deployment,snapshot,page.url.pathname+page.url.search),page.url.href);
    if (evidence.startsWith('catalog:')) {
      url.searchParams.set('catalogEvidence',evidence);
      url.searchParams.set('proof','source:'+evidence);
    } else if (evidence.startsWith('provenance:'+id+':')) {
      url.searchParams.set('proof','source:'+evidence.slice(('provenance:'+id+':').length));
    } else if (type === 'similar-accounting') {
      url.searchParams.set('proof','receipt:'+evidence);
    } else return null;
    return url.pathname+url.search+'#evidence-inspector';
  }

  function contractAddress(identity?: string) {
    const address = identity?.split(':').at(-1);
    return address && /^0x[a-f\d]{40}$/i.test(address) ? address : null;
  }

  function hit(event: Observation, dossier: Dossier) {
    return event.caseId ? proofHref('receipt', event.caseId, dossier) : event.provenanceId ? proofHref('source', event.provenanceId, dossier) : null;
  }

  function movementProof(entry: Movement, dossier: Dossier, receipt?: Case) {
    const id = entry.caseId || receipt?.id;
    const trace = entry.traceIndexes?.[0];
    if (id && trace != null) return traceHref(id, dossier, trace);
    return id ? proofHref('receipt', id, dossier, (entry.logIndexes || entry.logIndices)?.[0])
      : entry.claimId ? proofHref('claim', entry.claimId, dossier) : null;
  }


  function groupedFlows(dossier: Dossier) {
    const entries = dossier.cases?.flatMap((receipt) => (receipt.flows || []).map((flow) => ({ flow, receipt }))) || [];
    const uncovered = (dossier.economics?.rewardFlows || []).filter((flow) =>
      !entries.some((entry) => entry.receipt.id === flow.caseId && entry.flow.stage === flow.stage &&
        entry.flow.amountRaw === flow.amountRaw && entry.flow.asset === flow.asset &&
        entry.flow.payer === flow.payer && entry.flow.recipient === flow.recipient));
    const groups = new Map<string, { asset: string; receipt?: Case; movements: Movement[] }>();
    for (const { flow, receipt } of [...entries, ...uncovered.map((flow) => ({ flow, receipt: dossier.cases?.find((item) => item.id === flow.caseId) }))]) {
      const asset = flow.assetSymbol ? `${flow.assetSymbol}${flow.asset ? ` · ${flow.asset}` : ''}` : flow.asset || 'Asset unresolved';
      const scope = receipt?.id || flow.caseId || flow.scope || '';
      const key = `${flow.assetId || flow.asset || asset}\x00${scope}`;
      const group = groups.get(key) ?? { asset, receipt, movements: [] };
      group.movements.push(flow);
      groups.set(key, group);
    }
    return [...groups.values()];
  }
</script>

{#snippet item(event: Observation, dossier: Dossier)}
  {@const href = hit(event, dossier)}
  <div class="ha-time-entry" data-track={track(event.kind)} data-current={(event.caseId && event.caseId === active) || (event.provenanceId && event.provenanceId === active)}>
    <small class="ha-time-lane">{track(event.kind)}</small>
    {#if dossiers.length > 1}<small>{deploymentName(dossier.deployment)} · {deploymentChain(dossier.deployment)}</small>{/if}
    <strong>{#if href}<a href={href} class="ha-text-link">{event.title} <ArrowUpRight size={14} aria-hidden="true" /></a>{:else}{event.title}{/if}</strong>
    {#if event.detail}<p>{event.detail}</p>{/if}
    {#if event.blockNumber != null}<span class="ha-mono">Block {event.blockNumber}</span>{/if}
  </div>
{/snippet}

{#if single}
  <section class="ha-section" aria-labelledby="atlas-relationships">
    <div class="ha-section-heading"><div><h2 id="atlas-relationships">Relationships</h2><p>Arrows indicate a call or dependency. Dotted connections indicate shared design or other associations.</p></div></div>
    {#if relationships.length}
      <ul class="ha-graph" aria-label="Deployment relationship graph">
        {#each visibleEdges as edge, index (`${edge.id || edge.label}-${index}`)}
          {@const from = destination(edge.from) || single.deployment}
          {@const to = destination(edge.to)}
          {@const directed = /^calls?$|depend|delegate|invokes?|controls?|routes? to|uses?/i.test(edge.type)}
          {@const address = contractAddress(relatedId(edge.to) || edge.id)}
          {@const evidence = edge.provenanceIds?.find((id) => single.provenance?.some((proof) => proof.id === id)) || edge.evidenceId}
          {@const source = single.provenance?.find((entry) => entry.id === evidence)}
          {@const receiptId = edge.caseId || source?.caseId || (single.cases?.some((receipt) => receipt.id === evidence) ? evidence : null)}
          {@const localComparison = edge.type === 'same-implementation' && source && edge.sourceEvidenceId === 'provenance:'+single.id+':'+source.id}
          {@const proof = localComparison && source ? proofHref('source', source.id, single) : to && edge.evidenceId ? peerProof(to,edge.evidenceId,edge.type) :
            receiptId ? proofHref('receipt', receiptId, single) : evidence ? proofHref('source', evidence, single) : null}
          <li data-directed={directed} class="ha-graph-row">
            <span class="ha-graph-node"><strong>{deploymentName(from)}</strong><small>{deploymentChain(from)}</small></span>
            <span class="ha-graph-edge">
              <span class="ha-graph-line" aria-hidden="true">{#if directed}<ArrowRight size={19} />{/if}</span>
              {#if proof}<a href={proof} class="ha-graph-label ha-text-link" aria-current={active === evidence || active === receiptId ? 'true' : undefined}>{localComparison ? edge.label : human(edge.type)} <ArrowUpRight size={14} aria-hidden="true" /></a>
              {:else}<span class="ha-graph-label">{human(edge.type)}</span>{/if}
            </span>
            <span class="ha-graph-node">
              <strong>{#if to}<a href={dossierURL(to, snapshot, page.url.pathname+page.url.search)} class="ha-text-link">{deploymentName(to)}</a>{:else}{edge.targetLabel || edge.label || relatedId(edge.to)}{/if}</strong>
              <small>{to ? deploymentChain(to) : edge.scope || (directed ? 'Dependency' : 'Association')}</small>
              {#if directed && !to && address}<code>{address}</code>{/if}
            </span>
            {#if edge.scope && to}<p class="ha-edge-note">{edge.scope}</p>{/if}
          </li>
        {/each}
      </ul>
      {#if totalEdges > 6}
        <a class="ha-text-link ha-topology-action" href={localLink('neighbors',expanded ? null : 'all','atlas-relationships')}>{expanded ? 'Collapse neighborhood' : 'Show '+(totalEdges-6)+' more connections'}</a>
      {/if}
    {:else}
      <p class="ha-empty">No cited relationships are available for this deployment.</p>
    {/if}
  </section>
{/if}

<section class="ha-section" aria-labelledby="atlas-rewards">
  <div class="ha-section-heading"><div><h2 id="atlas-rewards">Where rewards go</h2><p>Amounts follow the recorded stage within each receipt and asset. A credit, claim and transfer can describe the same value at different stages.</p></div></div>
  <div class:ha-pair={dossiers.length > 1} class="ha-flow-panels">
    {#each dossiers as dossier (dossier.id)}
      {@const groups = groupedFlows(dossier)}
      <div>
        {#if dossiers.length > 1}<h3 class="ha-mini-title">{deploymentName(dossier.deployment)}</h3>{/if}
        {#if groups.length}
          {#each groups as group}
            <article class="ha-flow-case">
              <header>
                <strong>{group.asset}</strong>
                {#if group.receipt}<a href={proofHref('receipt', group.receipt.id, dossier)} class="ha-text-link">{group.receipt.title} <ArrowUpRight size={14} aria-hidden="true" /></a>{/if}
              </header>
              <ol class="ha-flow-list">
                {#each group.movements as movement}
                  {@const proof = movementProof(movement, dossier, group.receipt)}
                  <li>
                    <div class="ha-flow-stage">
                      <span class="ha-status">{movement.stageLabel || human(movement.stage) || 'Stage unresolved'}</span>
                      {#if proof}<a class="ha-text-link" href={proof}>{movementAmount(movement)} <ArrowUpRight size={14} aria-hidden="true" /></a>{:else}<strong>{movementAmount(movement)}</strong>{/if}
                      {#if movement.proofStatus}<small>{human(movement.proofStatus)}</small>{/if}
                    </div>
                    <dl>
                      {#if movement.payer}<div><dt>Payer</dt><dd>{movement.payer}</dd></div>{/if}
                      {#if movement.recipient}<div><dt>Recipient</dt><dd>{movement.recipient}</dd></div>{/if}
                      {#if movement.beneficiary}<div><dt>Beneficiary</dt><dd>{movement.beneficiary}</dd></div>{/if}
                      {#if movement.role}<div><dt>Role</dt><dd>{human(movement.role)}</dd></div>{/if}
                      {#if movement.amountRaw != null && movement.amount != null}<div><dt>Raw units</dt><dd>{movement.amountRaw}</dd></div>{/if}
                      {#if movement.poolId}<div><dt>Pool ID</dt><dd>{movement.poolId}</dd></div>{/if}
                      {#if (movement.logIndexes || movement.logIndices)?.length}
                        <div><dt>Receipt logs</dt><dd>
                          {#each movement.logIndexes || movement.logIndices || [] as index (index)}
                            {#if movement.caseId || group.receipt?.id}<a class="ha-text-link ha-log-link" href={proofHref('receipt', movement.caseId || group.receipt?.id || '', dossier, index)}>#{index}</a>
                            {:else}<span class="ha-log-link">#{index}</span>{/if}
                          {/each}
                        </dd></div>
                      {/if}
                      {#if movement.traceIndexes?.length && (movement.caseId || group.receipt?.id)}
                        <div><dt>Call traces</dt><dd>
                          {#each movement.traceIndexes as index (index)}
                            <a class="ha-text-link ha-log-link" href={traceHref(movement.caseId || group.receipt?.id || '', dossier, index)}>#{index}</a>
                          {/each}
                        </dd></div>
                      {/if}
                    </dl>
                    {#if movement.formula}<p class="ha-reconciliation">{movement.formula}</p>{/if}
                    {#if movement.rate}<p>{movement.rate}</p>{/if}
                    {#if movement.scope}<p>{movement.scope}</p>{/if}
                  </li>
                {/each}
              </ol>
            </article>
          {/each}
        {:else}
          <p class="ha-empty">{dossier.economics?.evidenceGaps?.[0] || 'This edition has no cited reward movements for the deployment.'}</p>
        {/if}
      </div>
    {/each}
  </div>
</section>

<section class="ha-section" aria-labelledby="atlas-timeline">
  <div class="ha-section-heading"><div><h2 id="atlas-timeline">Evidence timeline</h2><p>Configuration, economics and coverage on a shared UTC chronology.</p></div></div>
  {#if dated.length}
    {#if pivot}
      <div class="ha-period-comparison" id="atlas-period" aria-label="Compare evidence around selected observation">
        <h3>{pivot.event.title}</h3>
        <p>Retained observations before, at and after {when(pivot.event.timestamp,true)} UTC. Coverage varies between periods.</p>
        <div class="ha-periods">
          {#each periods as period (period.name)}
            <section>
              <h4>{period.name}</h4>
              {#if period.rows.length}
                <small>{when(period.rows[0].event.timestamp)} – {when(period.rows[period.rows.length-1].event.timestamp)} UTC</small>
                <ul>
                  {#each names as lane}
                    {@const observations = period.rows.filter(({event}) => track(event.kind) === lane)}
                    {#if observations.length}
                      <li><details><summary>{lane} · {observations.length}</summary>
                        <ul>{#each observations as {dossier,event}}
                          {@const href = hit(event,dossier)}<li>
                          {#if href}<a class="ha-text-link" href={href}>{event.title}</a>{:else}{event.title}{/if}
                        </li>{/each}</ul>
                      </details></li>
                    {/if}
                  {/each}
                </ul>
              {:else}<p>No dated observations retained in this interval.</p>{/if}
            </section>
          {/each}
        </div>
        <a class="ha-text-link" href={localLink('around',null,'atlas-timeline')}>Return to full timeline</a>
      </div>
    {/if}
    <div class="ha-time-grid">
      <div class="ha-time-head"><span>UTC</span>{#each names as name (name)}<span>{name}</span>{/each}</div>
      <ol class="ha-time-list">
        {#each dated as { dossier, event } (`${dossier.id}:${event.id}`)}
          <li style:--lane={names.indexOf(track(event.kind)) + 2}>
            <span class="ha-time-stamp">{when(event.timestamp, true)}
              {#if dated.length>1}<a class="ha-text-link" href={localLink('around',recordKey(dossier,event),'atlas-period')} aria-label={'Compare periods around '+event.title}>Compare periods</a>{/if}
            </span>
            {@render item(event, dossier)}
          </li>
        {/each}
      </ol>
    </div>
  {/if}
  {#if undated.length}
    <div class="ha-undated">
      <h3 class="ha-mini-title">Records without a UTC timestamp</h3>
      <ul>{#each undated as { dossier, event } (`${dossier.id}:${event.id}`)}<li><span class="ha-status">{track(event.kind)}</span>{@render item(event, dossier)}</li>{/each}</ul>
    </div>
  {:else if !dated.length}
    <p class="ha-empty">No timeline observations were captured in this edition.</p>
  {/if}
</section>
