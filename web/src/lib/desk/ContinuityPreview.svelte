<script>
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import Radio from '@lucide/svelte/icons/radio';
  import Repeat2 from '@lucide/svelte/icons/repeat-2';
  import CornerDownLeft from '@lucide/svelte/icons/corner-down-left';
  import Coins from '@lucide/svelte/icons/coins';
  import { url } from './client.js';

  let { market, compact = false, handovers = [], onMarket } = $props();
  let trace = $derived(market.investigation);
  const stages = [
    ['outage', 'Outage reported', 'authority', Radio],
    ['handover', 'Operator replaced', 'authority', Repeat2],
    ['recovery', 'Issuer recovery', 'capital', CornerDownLeft],
    ['payment', 'Provider paid', 'capital', Coins],
  ];
  let points = $derived(
    stages.filter(([key]) => trace[key]).sort((a, b) => trace[a[0]].revision - trace[b[0]].revision),
  );
  function destination(key, lens) {
    const revision = trace[key].revision;
    return url('market', {
      id: market.id,
      revision,
      lens,
      focus: trace[key].focus,
      compare: key === 'handover' && revision > 1 ? revision - 1 : null,
    });
  }
</script>

<section class="continuity" class:compact aria-label="Featured handover investigation">
  <div class="story">
    {#if handovers.length > 1}
      <select class="choose-market" aria-label="Handover market" value={market.id} onchange={(event) => onMarket(event.currentTarget.value)}>
        {#each handovers as item (item.id)}<option value={item.id}>{item.title}</option>{/each}
      </select>
    {:else}<span class="market-name">{market.title}</span>{/if}
    <h2>Recorded provider handover</h2>
    <a class="open" href={destination('handover', 'authority')}>Inspect handover <ArrowUpRight size={17} /></a>
  </div>
  <ol class="trace" aria-label="Recorded milestones in revision order">
    {#each points as [key, label, lens, Icon] (key)}
      <li class:handover={key === 'handover'}>
        <a href={destination(key, lens)} aria-label={label + ', revision ' + trace[key].revision}>
          <span class="number">REV {String(trace[key].revision).padStart(2, '0')}</span>
          <span class="symbol"><Icon size={22} strokeWidth={1.7} /></span>
          <strong>{label}</strong>
          {#if key === 'recovery'}
            {#if trace[key].inventoryBlocks?.length}<span class="block">{trace[key].inventoryBlocks.length === 1 ? 'Block' : 'Blocks'} {trace[key].inventoryBlocks.join(', ')}</span>{/if}
          {:else if trace[key].block != null}<span class="block">Block {trace[key].block}</span>{/if}
        </a>
      </li>
    {/each}
  </ol>
</section>

<style>
  .continuity {
    --trace-ink: #fdf4e8;
    color: var(--trace-ink);
    background: #25231f;
    display: grid;
    grid-template-columns: minmax(155px, 0.82fr) minmax(0, 2.1fr);
    gap: clamp(16px, 2.5vw, 44px);
    align-items: center;
    padding: clamp(22px, 2.9vw, 42px);
    border-radius: 14px;
    overflow: hidden;
    background-image: radial-gradient(#ffffff19 0.8px, transparent 0.8px);
    background-size: 15px 15px;
  }
  .story {
    display: flex;
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }
  .market-name {
    color: #e7cdc0;
    font-size: 0.82rem;
  }
  .choose-market { max-width:100%; min-width:0; padding:.3rem; border:1px solid #746251; border-radius:4px; background:#302d28; color:#f3dccd; font-size:.8rem; }
  .story h2 {
    font: clamp(2.15rem, 3.2vw, 3.6rem)/0.96 var(--serif);
    letter-spacing: -0.025em;
  }
  a.open {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    text-decoration: none;
    color: #ffbea1;
    font-weight: 650;
    font-size: 0.86rem;
    padding-block: 4px;
    border-bottom: 1px solid #b58a71;
  }
  .trace {
    list-style: none;
    padding: 0;
    margin: 0;
    display: flex;
    align-items: flex-start;
  }
  .trace li {
    position: relative;
    min-width: 0;
    flex: 1;
    text-align: center;
  }
  .trace li + li::before {
    content: '';
    position: absolute;
    height: 2px;
    background: #a98f78;
    top: 49px;
    right: calc(50% + 27px);
    width: calc(100% - 54px);
    pointer-events: none;
  }
  .trace a {
    position: relative;
    display: flex;
    align-items: center;
    flex-direction: column;
    gap: 7px;
    color: var(--trace-ink);
    text-decoration: none;
    border-radius: 8px;
  }
  .trace a:hover strong,
  .trace a:focus-visible strong {
    text-decoration: underline;
  }
  .symbol {
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border: 1px solid #ceac94;
    border-radius: 50%;
    background: #302d28;
    color: #f9c9b0;
  }
  .handover .symbol {
    background: #f6a16e;
    color: #342416;
    outline: 1px solid #fdbb8d;
    outline-offset: 4px;
  }
  .number,
  .block {
    font: 0.7rem/1.3 var(--mono);
    color: #d4c3b6;
  }
  .number {
    letter-spacing: 0.06em;
    margin-bottom: 7px;
  }
  strong {
    font-size: 0.85rem;
    line-height: 1.2;
    font-weight: 550;
  }
  @media (max-width: 1100px) {
    .continuity {
      grid-template-columns: minmax(0, 1fr);
      gap: 22px;
    }
    .story {
      display: grid;
      grid-template-columns: 1fr auto;
      align-items: center;
      gap: 7px;
    }
    .market-name {
      grid-column: 1/-1;
    }
  }
  .continuity.compact {background:#f2eadf; color:var(--ink); border:1px solid #d7c8b7; grid-template-columns:1fr; padding:clamp(14px,1.5vw,22px); gap:12px; border-radius:10px; --trace-ink:var(--ink)}
  .compact .story {display:grid;grid-template-columns:1fr auto;gap:4px 10px;align-items:center}
  .compact .market-name {grid-column:1/-1;color:var(--muted)}
  .compact .story h2 {font-size:clamp(1.55rem,2vw,2.1rem)}
  .compact a.open {color:var(--accent);border-color:#b78e73}
  .compact .symbol {width:31px;height:31px;background:#f7f1e8;border-color:#b7a38d;color:#76543b}
  .compact .symbol :global(svg) {width:16px;height:16px}
  .compact .handover .symbol {background:#f0bb9b;border-color:#ae542e;outline-offset:2px;outline-color:#be7752}
  .compact .trace a {gap:4px}
  .compact .trace li + li::before {top:31px;height:1px;right:calc(50% + 17px);width:calc(100% - 34px)}
  .compact .number,.compact .block {font-size:.69rem;color:#695b4b;margin:0}
  .compact .trace strong {font-size:.79rem}
</style>
