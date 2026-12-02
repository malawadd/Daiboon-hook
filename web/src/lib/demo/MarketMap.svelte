<script>
  import Landmark from '@lucide/svelte/icons/landmark';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import Layers from '@lucide/svelte/icons/layers';
  import Wallet from '@lucide/svelte/icons/wallet';
  import Coins from '@lucide/svelte/icons/coins';
  import { short, display } from './client.js';
  let { market, onInspect } = $props();
  const zero = /^0x0{40}$/i;
  let active = $derived(market?.vault?.operator);
  let available = $derived(market?.policy?.remainingAllowance ?? market?.policy?.remaining);
  let agreements = $derived(market?.service?.agreements ?? []);
</script>

{#if market}
  <section class="map" aria-label="Market authority and capital">
    <div class="map-head">
      <h2>Who can act here?</h2>
      <span>Onchain relationships</span>
    </div>
    <div class="lanes">
      <button onclick={() => onInspect('issuer')}
        ><Landmark size={19} /><span>Issuer<small>{short(market.issuer)}</small></span></button
      >
      <div class="link"><span>owns</span><i></i></div>
      <button class="vault" onclick={() => onInspect('vault')}
        ><Wallet size={19} /><span>Issuer vault<small>Liquidity inventory</small></span></button
      >
      <div class="link"><span>provides liquidity</span><i></i></div>
      <button onclick={() => onInspect('pool')}
        ><Layers size={19} /><span>Uniswap v4 pool<small>{market.symbol} / {market.quoteSymbol}</small></span
        ></button
      >
      <div class="up" aria-hidden="true">
        {#if market.vault?.managementReady}<i></i><span>can manage</span>{/if}
      </div>
      <button class="escrow" onclick={() => onInspect('escrow')}
        ><Coins size={18} /><span>Service escrow<small>{agreements.length} agreements</small></span></button
      >
      <div class="link">
        {#if market.service?.activeCoverage}<span>funds service for</span><i></i>{/if}
      </div>
      <button onclick={() => onInspect('operator')}
        ><ShieldCheck size={19} /><span
          >{active && !zero.test(active) ? 'Active supplier' : 'Awaiting supplier'}<small
            >{active && !zero.test(active) ? short(active) : 'No active authority'}</small
          ></span
        ></button
      >
    </div>
    <p>
      {display(available, market.quoteDecimals)}
      {market.quoteSymbol} of quote outflow available · {market.vault?.positions?.length ?? 0} open positions
    </p>
  </section>
{/if}

<style>
  .map {
    border: 1px solid #d6c9b9;
    border-radius: 10px;
    background-color: #fffcf5;
    background-image: radial-gradient(#d8c9b8 0.8px, transparent 0.8px);
    background-size: 15px 15px;
    padding: 1.25rem 1.4rem;
  }
  .map-head {
    display: flex;
    justify-content: space-between;
    gap: 1rem;
    align-items: baseline;
  }
  .map-head h2 {
    font: 2rem var(--serif);
    margin: 0;
  }
  .map-head > span,
  .map p {
    color: #6f6255;
    font-size: 0.82rem;
  }
  .lanes {
    display: grid;
    grid-template-columns: minmax(105px, 1fr) minmax(48px, 0.75fr) minmax(105px, 1fr) minmax(
        74px,
        0.85fr
      ) minmax(110px, 1.05fr);
    row-gap: 1.15rem;
    align-items: center;
    margin: 2.1rem 0 1.35rem;
  }
  .lanes button {
    border: 1px solid #cbbb9e;
    background: #fffdf8;
    color: #362b24;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.65rem;
    border-radius: 8px;
    padding: 1rem 0.4rem;
    text-align: left;
    min-width: 0;
  }
  .lanes button:hover {
    border-color: #a14d26;
    background: #f9eddd;
  }
  .lanes button span {
    font-weight: 700;
    line-height: 1.25;
  }
  .lanes small {
    display: block;
    font: 0.72rem var(--mono);
    font-weight: 400;
    margin-top: 0.3rem;
    overflow-wrap: anywhere;
  }
  .lanes .vault {
    background: #312a22;
    border-color: #312a22;
    color: #fffaf0;
  }
  .lanes .vault:hover {
    background: #564432;
  }
  .link {
    display: grid;
    text-align: center;
    gap: 0.2rem;
    align-content: center;
  }
  .link span {
    font-size: 0.72rem;
    color: #87512b;
    font-weight: 650;
  }
  .link i {
    border-top: 1.5px solid #916846;
    position: relative;
  }
  .link i:after {
    content: '';
    position: absolute;
    right: 0;
    top: -4px;
    border: 3px solid transparent;
    border-left: 6px solid #916846;
  }
  .map p {
    margin: 0;
  }
  .lanes .escrow {
    border-style: dashed;
  }
  @media (max-width: 930px) {
    .lanes {
      grid-template-columns: 1fr 0.65fr 1fr 0.75fr 1fr;
    }
    .lanes button {
      flex-direction: column;
      align-items: center;
      text-align: center;
    }
    .map-head {
      flex-wrap: wrap;
    }
  }
  @media (max-width: 650px) {
    .lanes {
      grid-template-columns: 1fr;
      gap: 0.45rem;
    }
    .link i,
    .lanes > div:empty {
      display: none;
    }
    .lanes button {
      flex-direction: row;
    }
    .link span:after {
      content: ' ↓';
    }
  }

  .lanes {
    row-gap: 0;
  }
  .up {
    grid-column: 3;
    grid-row: 2;
    display: flex;
    justify-content: center;
    align-items: center;
    gap: 0.4rem;
    min-height: 2.9rem;
    font-size: 0.71rem;
    color: #81512e;
  }
  .up i {
    height: 2.65rem;
    border-left: 1.5px solid #916846;
    position: relative;
  }
  .up i:before {
    content: '';
    position: absolute;
    left: -4px;
    top: -1px;
    border: 3px solid transparent;
    border-bottom: 6px solid #916846;
  }
  .lanes .escrow {
    grid-column: 1;
    grid-row: 3;
  }
  .lanes .escrow ~ * {
    grid-row: 3;
  }
  .lanes button.vault small {
    color: #ede1d0;
  }
  .lanes button:not(.vault) small {
    color: #625547;
  }
  @media (max-width: 650px) {
    .up {
      display: none;
    }
    .lanes .escrow,
    .lanes .escrow ~ * {
      grid-column: auto;
      grid-row: auto;
    }
    .lanes {
      row-gap: 0.4rem;
    }
  }
</style>
