<script>
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import { url, stage } from './client.js';
  let { markets, filtered, tasks = [] } = $props();
  let selected = $state('');
  let page = $state(0);
  const pageSize = 4;
  const identity = (m, p) => m.network + '/' + p.address.toLowerCase();
  const abbreviate = (address) => address.slice(0, 6) + '…' + address.slice(-4);
  function role(provider) {
    return [
      'Operating',
      'Vault operator',
      'Accepted standby',
      'Activated at handover',
      'Operated previously',
      'Agreement accepted',
      'Agreement offered',
    ].find((r) => provider?.roles.includes(r));
  }
  const people = $derived.by(() => {
    const providers = new Map();
    for (const market of markets) {
      for (const p of market.providers || []) {
        const id = identity(market, p);
        const prior = providers.get(id);
        providers.set(id, { id, address: p.address, count: (prior?.count || 0) + 1 });
      }
    }
    return [...providers.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  });
  let lastPage = $derived(Math.max(0, Math.ceil(people.length / pageSize) - 1));
  let currentPage = $derived(Math.min(page, lastPage));
  let visible = $derived(people.slice(currentPage * pageSize, (currentPage + 1) * pageSize));
  let chosen = $derived(people.find((p) => p.id === selected));
  function cyclePage(next) {
    page = next;
    selected = '';
  }
  function forMarket(market, p) {
    return (market.providers || []).find((x) => identity(market, x) === p.id);
  }
  let arrangement = $derived(
    'minmax(170px,1.6fr) ' +
      (visible.length ? 'repeat(' + visible.length + ',minmax(74px, .6fr)) ' : '') +
      'minmax(82px,.8fr)',
  );
</script>

<section class="register" aria-label="Market and provider comparison">
  <div class="legend">
    <span><i class="mark" data-role="Operating"></i> Operating</span>
    <span><i class="mark" data-role="Accepted standby"></i> Standby</span>
    <span><i class="mark" data-role="Activated at handover"></i> Historical</span>
    <span><i class="mark"></i> Agreement</span>
    {#if people.length>pageSize}
      <button aria-label="Previous providers" class="pager" disabled={currentPage===0} onclick={() => cyclePage(currentPage-1)}><ChevronLeft size={15}/></button>
      <span>Providers {currentPage*pageSize+1}–{currentPage*pageSize+visible.length} of {people.length}</span>
      <button aria-label="Next providers" class="pager" disabled={currentPage===lastPage} onclick={() => cyclePage(currentPage+1)}><ChevronRight size={15}/></button>
    {/if}
  </div>
  <div class="matrix" style:--arrangement={arrangement}>
    <div class="matrix-head">
      <span>Market / owner</span>
      {#each visible as p (p.id)}
        <button class="provider" aria-pressed={p.id === selected} title={'Highlight this provider · '+p.address}
          aria-label={'Highlight provider '+ p.address} onclick={() => selected = p.id === selected ? '' : p.id}>
          {abbreviate(p.address)}
        </button>
      {/each}
      <span class="activity-head">Recent activity</span>
    </div>
    {#each filtered as market (market.id)}
      {@const decision = tasks.find(t => t.id === market.id)}
      {@const included = !chosen || !!forMarket(market, chosen)}
      <div class="market-row" class:matched={chosen && included} class:muted={chosen && !included}>
        <div class="market-cell">
          <a class="market-title" href={url('market',{id:market.id})}>{market.title} <ArrowUpRight size={14} /></a>
          <span>{market.capital_owner_name} <b>·</b> {stage(market.status)}</span>
          {#if decision}<a class="decision-link" href={decision.link}>{stage(decision.owner)} · {decision.label} →</a>
          {/if}
          {#if market.investigation?.handover}<a class="decision-link" href={url('market',{id:market.id,revision:market.investigation.handover.revision,compare:market.investigation.handover.revision-1,lens:'authority'})}>Investigate operator change →</a>{/if}
        </div>
        {#each visible as p (p.id)}
          {@const provider = forMarket(market,p)}
          {#if provider}
            {@const mainRole = role(provider)}
            {@const atHandover = mainRole === 'Activated at handover' && market.investigation?.handover.current?.toLowerCase() === provider.address}
            <a class="role-cell" class:highlight={p.id===selected} title={p.address+' · '+provider.roles.join(' · ')}
                href={url('market',{id:market.id, revision:atHandover ? market.investigation.handover.revision : null, focus:provider.address, lens:'authority'})}>
              <i class="mark" data-role={mainRole}></i><span>{({'Accepted standby':'Standby','Activated at handover':'Handover','Operated previously':'Former operator','Agreement accepted':'Accepted','Agreement offered':'Offered'})[mainRole] || mainRole}</span>
            </a>
          {:else}<span class="absent" aria-label="No recorded relationship">·</span>{/if}
        {/each}
        <a class="activity" href={url('activity',{id:market.id})} aria-label={'Inspect latest activity for '+market.title+', revision '+market.revision}>
          <span class="bars" aria-hidden="true">{#each (market.activity || []).slice(-16) as point (point.revision)}<i data-event={point.action}></i>{/each}</span>
          <span>Rev {market.revision}</span>
        </a>
      </div>
    {/each}
  </div>
  {#if chosen}
    <div class="selection" aria-live="polite"><strong>{abbreviate(chosen.address)}</strong> has a recorded role in {chosen.count} {chosen.count === 1 ? 'market' : 'markets'}.
      <button onclick={() => selected=''}>Clear selection</button></div>
  {/if}
</section>

<style>
  .decision-link {font-size:.8rem;font-weight:550;text-decoration:none;} .decision-link:hover{text-decoration:underline}
  .register {
    min-width: 0;
  }
  .legend {
    display: flex;
    align-items: center;
    gap: 14px;
    flex-wrap: wrap;
    font-size: 0.76rem;
    color: #61594f;
    padding: 5px 0 13px;
  }
  .legend > span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  i.mark {
    display: inline-block;
    width: 9px;
    height: 9px;
    background: #76665a;
    border-radius: 1px;
  }
  i[data-role='Operating'],
  i[data-role='Vault operator'] {
    background: #a94113;
    border: 1px solid #773013;
    border-radius: 50%;
  }
  i[data-role='Accepted standby'] {
    border-radius: 50%;
    background: transparent;
    border: 2px solid #a94113;
  }
  i[data-role='Activated at handover'],
  i[data-role='Operated previously'] {
    background: #e7a5b5;
    border: 1px solid #9b5064;
    transform: rotate(45deg);
  }
  .matrix {
    overflow-x: auto;
  }
  .matrix-head,
  .market-row {
    display: grid;
    grid-template-columns: var(--arrangement);
    column-gap: 10px;
    align-items: stretch;
    min-width: min-content;
  }
  .matrix-head {
    border-block: 1px solid #bfb5a7;
    font-size: 0.73rem;
    font-weight: 650;
    color: #5e584e;
    align-items: center;
    min-height: 42px;
  }
  .matrix-head > span:first-child,
  .market-cell {
    padding-left: 8px;
  }
  button.provider,
  button.pager,
  .selection button {
    min-height: 30px;
    justify-self: center;
    display: inline-flex;
    align-items: center;
    background: transparent;
    border: 0;
    color: #615547;
    font: 0.73rem var(--mono);
    padding: 3px 6px;
  }
  button.provider:hover,
  button.provider[aria-pressed='true'],
  .selection button:hover {
    color: #8b390e;
    background: #fae4cd;
  }
  .market-row {
    border-bottom: 1px solid #d7cfc3;
    min-height: 65px;
  }
  .market-row.matched {
    background: #fae9d5;
    box-shadow: inset 3px 0 #b24c20;
  }
  .market-row.muted .market-cell,
  .market-row.muted .activity {
    color: #706a61;
  }
  .market-cell {
    align-self: center;
    padding-block: 12px;
    display: grid;
    gap: 1px;
  }
  .market-cell > span,
  .activity span:last-child {
    font-size: 0.73rem;
    color: #686254;
  }
  .market-cell b {
    font-weight: 400;
    padding-inline: 3px;
  }
  .market-cell .market-title {
    display: inline;
    color: inherit;
    font-weight: 650;
    text-decoration: none;
    line-height: 1.3;
  }
  .market-title :global(svg) {
    vertical-align: -2px;
    color: #8d6856;
  }
  .market-title:hover {
    text-decoration: underline;
  }
  .role-cell,
  .absent {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    color: #665b51;
    font-size: 0.72rem;
    text-align: center;
    text-decoration: none;
  }
  .role-cell:hover,
  .highlight {
    background: #fff3e5;
  }
  .role-cell:hover {
    text-decoration: underline;
  }
  .absent {
    color: #aaa197;
    font-size: 1.2rem;
  }
  .activity-head {
    text-align: right;
    padding-right: 6px;
  }
  .activity {
    display: flex;
    align-items: flex-end;
    justify-content: center;
    flex-direction: column;
    gap: 4px;
    text-decoration: none;
    padding-right: 6px;
  }
  .bars {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 15px;
  }
  .bars i {
    width: 4px;
    height: 7px;
    background: #9f9182;
    border-radius: 1px;
  }
  .bars [data-event='replace'],
  .bars [data-event='outage'] {
    height: 15px;
    background: #c07187;
  }
  .bars [data-event='trade'],
  .bars [data-event='claim'],
  .bars [data-event='close'] {
    height: 12px;
    background: #aa502b;
  }
  .bars [data-event='launch'],
  .bars [data-event='provision'] {
    height: 10px;
    background: #655d53;
  }
  .selection {
    font-size: 0.8rem;
    display: flex;
    gap: 6px;
    align-items: center;
    margin-top: 6px;
    flex-wrap: wrap;
  }
  .selection strong {
    font-family: var(--mono);
  }
  .selection button {
    text-decoration: underline;
  }
</style>
