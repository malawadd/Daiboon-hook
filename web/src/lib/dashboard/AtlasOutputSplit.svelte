<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import { decimalAmount, type OutputSplit } from './gross-output-split';

  let { split, receiptHref, hookRecipient }: {
    split: OutputSplit;
    receiptHref: (logIndex: number) => string;
    hookRecipient: boolean;
  } = $props();

  const numbers = new Intl.NumberFormat('en-US');
  const rawAmount = (value: string) => numbers.format(BigInt(value));
</script>

{#snippet amount(raw: string)}
  {#if split.symbol && split.decimals != null}
    <strong>{decimalAmount(raw, split.decimals)} <span>{split.symbol}</span></strong>
    <span class="raw-amount">{rawAmount(raw)} raw units</span>
  {:else}
    <strong>{rawAmount(raw)} <span>raw units</span></strong>
  {/if}
{/snippet}

<div class="split-frame">
  <div class="split" role="group" aria-label="Gross output split">
    <a class="leg gross" href={receiptHref(split.gross.logIndex)}>
      <span class="leg-title">Gross swap output</span>
      {@render amount(split.gross.amountRaw)}
      <span class="proof">PoolManager Swap · Log #{split.gross.logIndex} <ArrowUpRight size={14} aria-hidden="true" /></span>
    </a>
    <ol class="branches" aria-label="Gross output transfers">
      <li>
        <a class="leg fee" href={receiptHref(split.fee.logIndex)}>
          <span class="leg-title">{hookRecipient ? 'Hook transfer' : 'Fee transfer'}</span>
          {@render amount(split.fee.amountRaw)}
          <span class="recipient">To <code>{split.fee.recipient}</code></span>
          <span class="proof">Log #{split.fee.logIndex} <ArrowUpRight size={14} aria-hidden="true" /></span>
        </a>
      </li>
      <li>
        <a class="leg net" href={receiptHref(split.net.logIndex)}>
          <span class="leg-title">Net output transfer</span>
          {@render amount(split.net.amountRaw)}
          <span class="recipient">To <code>{split.net.recipient}</code></span>
          <span class="proof">Log #{split.net.logIndex} <ArrowUpRight size={14} aria-hidden="true" /></span>
        </a>
      </li>
    </ol>
  </div>
</div>

<style>
  .split-frame { container-type: inline-size; margin-block: 8px 10px; }
  .split { display: grid; grid-template-columns: minmax(0, .85fr) minmax(0, 1.15fr); align-items: center; gap: 30px; }
  .leg {
    min-width: 0; min-height: 44px; display: grid; align-content: center; gap: 2px; padding: 8px 10px;
    border: 1px solid #dca9c3; border-radius: 5px; color: var(--ha-ink); background: #fff0f8;
    overflow-wrap: anywhere; text-decoration: none;
  }
  .leg:hover { border-color: var(--ha-accent); background: #fce3f0; }
  .leg:focus-visible { outline: 2px solid var(--ha-accent); outline-offset: 2px; }
  .leg-title { font-size: .84rem; font-weight: 730; }
  .leg strong { font: 650 .92rem/1.35 var(--ha-mono); }
  .leg strong span { font-size: .87em; }
  .raw-amount, .recipient, .recipient :global(code) { color: var(--ha-muted); font: .75rem/1.35 var(--ha-mono); }
  .proof { color: var(--ha-accent); font-size: .77rem; font-weight: 670; text-decoration: underline; text-underline-offset: 2px; }
  .proof :global(svg) { vertical-align: -.19em; }
  .branches { --branch-gap: 6px; list-style: none; display: grid; grid-auto-rows: 1fr; gap: var(--branch-gap); margin: 0; padding: 0; position: relative; }
  .branches .leg { height: 100%; }
  .branches::before, .branches li::before { content: ''; position: absolute; border-color: var(--ha-accent); pointer-events: none; }
  .branches::before { inset-block: calc((100% - var(--branch-gap)) / 4); left: -17px; border-left: 2px solid var(--ha-accent); }
  .branches li { min-width: 0; position: relative; }
  .branches li::before { width: 17px; top: 50%; left: -17px; border-top: 2px solid var(--ha-accent); }
  .branches li::after {
    content: ''; position: absolute; left: -6px; top: calc(50% - 3px); width: 6px; height: 6px;
    border-top: 2px solid var(--ha-accent); border-right: 2px solid var(--ha-accent); transform: rotate(45deg);
    pointer-events: none;
  }
  .gross { position: relative; background: #fce3f0; }
  .gross::after {
    content: ''; position: absolute; top: 50%; left: 100%; width: 14px;
    border-top: 2px solid var(--ha-accent); pointer-events: none;
  }
  .net { background: #fff9fc; }
  @container (max-width: 425px) {
    .split { grid-template-columns: minmax(0, 1fr); gap: 10px; }
    .branches { margin-left: 18px; }
    .branches::before { top: -10px; left: -8px; }
    .branches li::before { left: -8px; width: 8px; }
    .gross::after { top: 100%; left: 9px; width: 0; height: 11px; border-top: 0; border-left: 2px solid var(--ha-accent); }
  }
</style>
