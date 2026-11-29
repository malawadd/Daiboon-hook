<script>
  import ArrowDownRight from '@lucide/svelte/icons/arrow-down-right';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Copy from '@lucide/svelte/icons/copy';
  import Fingerprint from '@lucide/svelte/icons/fingerprint';
  import X from '@lucide/svelte/icons/x';
  import { actionLabel, displayAmount, edgeTone, nodeType, shortAddress } from './graph.js';

  let { graph, focus, onSelect, onClear, onPayments, onMore, loadingMore, receiptLink } = $props();
  let copied = $state('');
  let evidenceHeading = $state();
  const identifiers = {
    networkIdentity: 'Network identity',
    manager: 'PoolManager',
    poolId: 'Pool ID',
    agreementId: 'Agreement ID',
    positionId: 'Position ID',
    escrow: 'Escrow address',
    vault: 'Vault address',
    address: 'Address',
  };
  const records = $derived(new Map(graph.nodes.map((record) => [record.id, record])));
  const node = $derived(graph.nodes.find(({ id }) => id === focus));
  const edge = $derived(graph.edges.find(({ id }) => id === focus));
  const group = $derived(focus === 'payments' || focus === 'swaps' ? focus : null);
  const type = $derived(node && nodeType(node));
  const outgoing = $derived(node ? graph.edges.filter(({ source }) => source === node.id) : []);
  const incoming = $derived(node ? graph.edges.filter(({ target }) => target === node.id) : []);
  const evidence = $derived(edge?.evidence || node?.evidence || []);
  const moment = $derived(edge?.time || (node && evidence[0] && { ...evidence[0], kind: evidence[0].timeKind }));
  const momentLabel = $derived(moment?.kind === 'event' ? 'Event at' : moment?.kind === 'decision' ? 'Decision at' :
    moment?.kind === 'historical' ? 'Historical observation at' : 'Snapshot at');
  const identity = $derived(identityFields(node?.identity || edge?.identity));
  const association = $derived(identityFields(edge?.association));
  const groupEdges = $derived(group
    ? graph.edges.filter((link) => group === 'payments' ? ['payment', 'obligation'].includes(link.kind) : link.kind === 'swap')
    : []);

  function name(id) {
    return records.get(id)?.label || id;
  }

  function accessibleName(id) {
    const record = records.get(id);
    return record?.address ? `${record.label}, ${record.address}` : name(id);
  }

  function identityFields(value) {
    return Object.entries(value || {})
      .filter(([key, entry]) => key !== 'kind' && entry != null)
      .map(([key, entry]) => [identifiers[key] || actionLabel(key.replace(/([a-z])([A-Z])/g, '$1 $2')), String(entry)]);
  }

  async function copy(value) {
    try {
      await navigator.clipboard.writeText(value);
      copied = value;
    } catch {
      copied = '';
    }
  }
</script>

<aside class="inspector" aria-label="Graph inspector">
  <header>
    <span><Fingerprint size={15} strokeWidth={1.7} /> Inspector</span>
    {#if focus && (node || edge || group)}
      <button type="button" class="icon" aria-label="Clear graph selection" title="Clear graph selection" onclick={onClear}><X size={15} /></button>
    {/if}
  </header>
  <div class="body">
    {#if node || edge}
      <div class="identity">
        <span class="glyph" data-tone={edge ? edgeTone(edge) : type.tone}>
          {#if edge}<ArrowRight size={17} />{:else}<type.icon size={17} strokeWidth={1.7} />{/if}
        </span>
        <span class="kind">{edge ? actionLabel(edge.kind) : type.label}</span>
      </div>
      <h3>{node?.label || actionLabel(edge.verb)}</h3>
      {#if moment?.revision != null}
        <p class="moment">{momentLabel} r{moment.revision}{moment.block != null ? ` · Block ${moment.block.toLocaleString('en-US')}` : ''}</p>
      {/if}
      {#if (node || edge).detail}<p class="detail">{(node || edge).detail}</p>{/if}
      {#if node?.address}
        <div class="inline-record">
          <code title={node.address}>{shortAddress(node.address)}</code>
          <button type="button" class="icon" aria-label="Copy address" title="Copy address" onclick={() => copy(node.address)}><Copy size={13} /></button>
        </div>
      {/if}
      {#if edge}
        <div class="endpoints" aria-label="Relationship endpoints">
          <button type="button" aria-label={`Source: ${accessibleName(edge.source)}`} onclick={() => onSelect(edge.source)}>{name(edge.source)}</button>
          <ArrowRight size={13} aria-hidden="true" />
          <button type="button" aria-label={`Target: ${accessibleName(edge.target)}`} onclick={() => onSelect(edge.target)}>{name(edge.target)}</button>
        </div>
        {#if edge.amount}
          <dl><div><dt>Amount</dt><dd>{displayAmount(edge.amount.raw, edge.amount.decimals, edge.amount.symbol || edge.amount.unit)}</dd></div></dl>
        {/if}
      {/if}
      {#if evidence.length}
        <button type="button" class="trace" onclick={() => evidenceHeading?.focus()}>Inspect supporting records ({evidence.length}) <ArrowDownRight size={14} /></button>
      {/if}
      {#if (node || edge).facts?.length}
        <dl class="facts">
          {#each (node || edge).facts as fact}
            <div><dt>{fact.label}</dt><dd title={String(fact.value ?? '')}>{fact.value ?? 'Unavailable'}</dd></div>
          {/each}
        </dl>
      {/if}
      {#if identity.length || association.length}
        {#key focus}
          <details class="identifiers">
            <summary>Exact identifiers</summary>
            {#each [{ label: 'Identity', fields: identity }, { label: 'Related deployment', fields: association }] as detail (detail.label)}
              {#if detail.fields.length}
                <dl aria-label={detail.label}>
                  {#each detail.fields as [label, value] (label)}
                    <div>
                      <dt>{label}</dt>
                      <dd><code>{value}</code>
                        <button type="button" class="icon" aria-label={`Copy ${label}`} title={`Copy ${label}`} onclick={() => copy(value)}><Copy size={13} /></button>
                      </dd>
                    </div>
                  {/each}
                </dl>
              {/if}
            {/each}
          </details>
        {/key}
      {/if}
      {#if node}
        <h4>Relationships</h4>
        {#each [{ name: 'Outgoing', edges: outgoing, endpoint: 'target', connector: 'To' }, { name: 'Incoming', edges: incoming, endpoint: 'source', connector: 'From' }] as direction (direction.name)}
          <h5>{direction.name} <span>{direction.edges.length}</span></h5>
          {#if direction.edges.length}
            <ul class="relations" aria-label={direction.name + ' relationships'}>
              {#each direction.edges as link (link.id)}
                <li>
                  <button type="button" aria-label={`${direction.name}: ${link.verb}, ${direction.connector} ${accessibleName(link[direction.endpoint])}`}
                    onclick={() => onSelect(link.id)}>
                    <span><strong>{link.verb}</strong><small>{direction.connector} {name(link[direction.endpoint])}</small></span>
                    <ChevronRight size={13} />
                  </button>
                </li>
              {/each}
            </ul>
          {/if}
        {/each}
      {/if}
      {#if edge || evidence.length}
        <h4 tabindex="-1" bind:this={evidenceHeading}>Evidence</h4>
        {#if evidence.length}
          <ul class="receipts">
            {#each evidence as item}
              <li>
                <strong>{item.label}</strong>
                <small data-status={item.status}>{[item.status && actionLabel(item.status), item.revision != null && `r${item.revision}`, item.block != null && `Block ${item.block}`, item.logIndex != null && `Log ${item.logIndex}`].filter(Boolean).join(' · ')}</small>
                {#if item.tx}
                  <div class="inline-record">
                    <a class="receipt-link" href={receiptLink(item, edge)} title={item.tx} aria-label={`Open ${item.label}: ${item.tx}`}><code>{shortAddress(item.tx)}</code></a>
                    <button type="button" class="icon" aria-label="Copy transaction hash" title="Copy transaction hash" onclick={() => copy(item.tx)}><Copy size={13} /></button>
                  </div>
                {/if}
              </li>
            {/each}
          </ul>
        {:else}<p class="muted">This relationship has no indexed receipt at the selected revision.</p>{/if}
      {/if}
      {#if node?.id === 'escrow' && focus !== 'payments'}
        <button type="button" class="trace" onclick={onPayments}>Trace provider payments <ArrowDownRight size={14} /></button>
      {/if}
    {:else if group}
      <h3>{group === 'payments' ? 'Provider payments' : 'Customer swaps'}</h3>
      <p class="detail">Select a movement to inspect its amount and supporting receipt.</p>
      {#if groupEdges.length}
        <ul class="relations">
          {#each groupEdges as link (link.id)}
            <li>
              <button type="button" onclick={() => onSelect(link.id)}>
                <span><strong>{link.verb}</strong><small>{link.amount
                  ? displayAmount(link.amount.raw, link.amount.decimals, link.amount.symbol || link.amount.unit)
                  : name(link.target)}{link.revision ? ` · r${link.revision}` : ''}</small></span><ChevronRight size={13} />
              </button>
            </li>
          {/each}
        </ul>
      {:else}<p class="muted">No {group === 'payments' ? 'provider payments' : 'customer swaps'} recorded at this revision.</p>{/if}
    {:else}
      <h3>Relationships at r{graph.revision}</h3>
      <p class="detail">{focus ? 'The linked item is unavailable in this revision and lens.' : 'Select a node or arrow to inspect its terms, amounts and evidence.'}</p>
      <ul class="relations">
        {#each graph.nodes.filter(({ id }) => ['operator', 'pool', 'escrow', 'vault'].includes(id)) as record (record.id)}
          <li><button type="button" onclick={() => onSelect(record.id)}>
            <span><strong>{record.label}</strong><small>{nodeType(record).label}</small></span><ChevronRight size={13} />
          </button></li>
        {/each}
      </ul>
    {/if}
    {#if graph.nextCursor}
      <button type="button" class="trace" onclick={onMore} disabled={loadingMore}>{loadingMore ? 'Loading evidence…' : 'Load older evidence'} <ArrowDownRight size={14} /></button>
    {/if}
  </div>
  <span class="sr-only" aria-live="polite">{copied ? 'Copied to clipboard' : ''}</span>
</aside>

<style>
  .inspector { min-width: 0; display: flex; flex-direction: column; min-height: 0; background: var(--mi-white); }
  header { padding: 0 15px; border-bottom: 1px solid var(--mi-line); min-height: 40px; display: flex; align-items: center; justify-content: space-between; color: var(--mi-muted); }
  header > span { display: flex; align-items: center; gap: 7px; font-size: 11px; font-weight: 650; letter-spacing: .07em; text-transform: uppercase; }
  .body { min-height: 0; overflow: auto; padding: 17px 15px 14px; scrollbar-width: thin; scrollbar-color: #dac9bd transparent; }
  .identity { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
  .glyph { width: 30px; height: 30px; display: grid; place-items: center; border-radius: 6px; background: #fae6d8; color: var(--mi-orange); }
  .glyph[data-tone='capital'] { background: #f6ebd7; color: #7c522b; }
  .glyph[data-tone='policy'] { background: #eee8e1; color: #62534d; }
  .glyph:is([data-tone='settlement'], [data-tone='historical']) { background: #f5dce8; color: var(--mi-pink); }
  .kind { color: var(--mi-muted); font-size: 11px; }
  h3 { margin: 0; font: 26px/1.05 var(--serif); letter-spacing: -.02em; overflow-wrap: anywhere; }
  h4 { margin: 16px 0 5px; font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: var(--mi-muted); }
  h5 { display: flex; align-items: center; gap: 5px; margin: 5px 0 0; color: var(--mi-muted); font-size: 11px; }
  h5 span { border-radius: 4px; padding: 0 4px; background: var(--mi-tint); font: 10px/1.3 var(--mono); }
  .moment { margin: 4px 0 7px; color: var(--mi-muted); font: 10px/1.4 var(--mono); }
  .detail, .muted { margin: 6px 0 10px; color: var(--mi-muted); font-size: 12px; overflow-wrap: anywhere; }
  .inline-record { display: flex; align-items: center; gap: 5px; min-width: 0; }
  code { color: #633e2a; font: 10px/1.3 var(--mono); padding: 4px 6px; background: #f5ecdf; border-radius: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .receipt-link { border-radius: 4px; }
  .receipt-link:hover code { color: var(--mi-orange); text-decoration: underline; }
  .icon { display: grid; place-items: center; color: var(--mi-muted); width: 24px; height: 24px; border: 0; background: transparent; border-radius: 4px; }
  .icon:hover { background: var(--mi-tint); color: var(--mi-ink); }
  dl { margin: 9px 0; }
  dl > div { display: flex; gap: 9px; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid #efe6df; font-size: 11px; }
  dt { color: var(--mi-muted); }
  dd { margin: 0; font-weight: 650; text-align: right; overflow-wrap: anywhere; }
  .identifiers { border-bottom: 1px solid #efe6df; color: var(--mi-muted); padding: 4px 0 7px; font-size: 11px; }
  .identifiers summary { cursor: pointer; font-weight: 650; }
  .identifiers dl { margin: 4px 0 1px; }
  .identifiers dl > div { display: block; }
  .identifiers dd { display: flex; align-items: start; justify-content: space-between; gap: 4px; margin-top: 2px; text-align: left; }
  .identifiers dd code { white-space: normal; overflow-wrap: anywhere; }
  .identifiers dd button { flex: none; }
  .relations, .receipts { list-style: none; padding: 0; margin: 0; }
  .relations button, .receipts li { display: flex; gap: 7px; justify-content: space-between; align-items: center; width: 100%; background: transparent; color: var(--mi-ink); border: 0; border-bottom: 1px solid #efe6df; padding: 6px 2px; text-align: left; font-size: 12px; }
  .relations button:hover { color: var(--mi-orange); background: var(--mi-tint); }
  .relations small, .receipts small { color: var(--mi-muted); font-size: 10px; margin-top: 1px; }
  .receipts small:is([data-status='mismatch'], [data-status='unavailable']) { color: var(--mi-pink); font-weight: 650; }
  .relations strong, .relations small { display: block; }
  .receipts li { display: grid; justify-content: stretch; gap: 2px; }
  .trace { display: flex; gap: 5px; align-items: center; background: transparent; border: 0; padding: 5px 0; color: var(--mi-pink); font-size: 12px; font-weight: 680; margin-top: 6px; text-align: left; }
  .trace:hover { text-decoration: underline; }
  .endpoints { display: flex; align-items: center; gap: 4px; margin-block: 8px; flex-wrap: wrap; color: var(--mi-orange); }
  .endpoints button { background: #f5ecdf; color: #673a22; border: 0; border-radius: 4px; font-size: 10px; padding: 4px 6px; text-align: left; }
  .endpoints button:hover { text-decoration: underline; }
  .sr-only { position: absolute; width: 1px; height: 1px; clip-path: inset(50%); overflow: hidden; }
</style>
