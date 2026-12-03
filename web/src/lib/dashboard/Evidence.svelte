<script lang="ts">
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import RawReceipt from './RawReceipt.svelte';
  import PoolReserves from './PoolReserves.svelte';
  import { amount, block, dynamicFeeFlag, poolFee, safeLink, timestamp, words, type ChainEvent, type Fact } from './model';

  let { evidence, id, snapshot }: { evidence: Fact | ChainEvent; id: string; snapshot?: string } = $props();
  let fact = $derived('kind' in evidence ? evidence : null);
  let event = $derived('type' in evidence ? evidence : null);
  let explorer = $derived(safeLink(evidence.explorerUrl));
  let valuation = $derived(safeLink(fact?.valuation?.sourceUrl));
  let initialize = $derived(Boolean(event && /initializ/i.test(event.type)));
  let fields = $derived([
    ['Network', `Chain ${evidence.chainId}`],
    ['Time', timestamp(evidence.timestamp ?? event?.time)],
    ['Block number', block(evidence.blockNumber)],
    ['Block hash', evidence.blockHash],
    ['Transaction', evidence.txHash],
    ['Log index', event?.logIndex],
    ['Pool', evidence.poolId],
    ['Hook', fact?.hook ?? event?.hookAddress],
    ['PoolManager', event?.manager],
    ['Currency0', event?.currency0],
    ['Currency1', event?.currency1],
    ['Currency0 raw delta', event?.amount0],
    ['Currency1 raw delta', event?.amount1],
    ['Pool fee configuration', initialize ? poolFee(event?.fee, event?.dynamicFee) : null],
    ['Dynamic fee flag', initialize && event?.fee === dynamicFeeFlag ? '0x800000' : null],
    ['Core fee (ppm)', initialize ? null : event?.fee],
    ['Active liquidity', event?.liquidity],
    ['Tick', event?.tick],
    ['Tick spacing', event?.tickSpacing],
    ['Square root price (Q64.96)', event?.sqrtPriceX96],
    ['Asset', fact?.asset],
    ['Raw amount', fact?.amountRaw],
    ['From', fact?.from],
    ['To', fact?.to],
    ['Beneficiary', fact?.beneficiary],
    ['Beneficiary role', fact?.beneficiaryRole ? words(fact.beneficiaryRole) : null],
    ['Verification', fact?.verification ? words(fact.verification) : null],
    ['Scope', fact?.scope ? words(fact.scope) : null],
    ['Stage', fact?.stage ? words(fact.stage) : null],
  ].filter(([, value]) => value != null && value !== '—'));
</script>

<section class="dash-panel evidence-panel" aria-label="Receipt details">
  <div class="dash-panel-head">
    <div><p class="dash-kicker">RECEIPT DETAILS</p><h2>{words(fact?.kind ?? event?.type)}</h2></div>
    {#if explorer}<a href={explorer} class="dash-small-button" target="_blank" rel="noreferrer">Open transaction <ArrowUpRight size={16} /></a>{/if}
  </div>
  {#if fact?.amountRaw}<p class="evidence-amount">{amount(fact)}</p>{/if}
  {#if fact?.estimatedUsdMicros}
    <div class="evidence-valuation">
      <p><strong>{amount({ amountRaw: fact.estimatedUsdMicros, decimals: 6, symbol: 'USD' })}</strong> estimated at the observed block</p>
      {#if valuation}<a class="dash-text-button" href={valuation} target="_blank" rel="noreferrer">Price source{fact.valuation?.source ? ` · ${fact.valuation.source}` : ''} <ArrowUpRight size={14} /></a>{/if}
    </div>
  {/if}
  <dl class="evidence-fields">
    {#each fields as [label, value] (label)}<div><dt>{label}</dt><dd>{value}</dd></div>{/each}
  </dl>
</section>
{#if fact?.valuation}
  <section class="dash-panel evidence-panel" aria-label="Valuation provenance">
    <div class="dash-panel-head"><div><p class="dash-kicker">VALUATION PROVENANCE</p><h2>Historical price observation</h2></div></div>
    <dl class="evidence-fields">
      {#if fact.valuation.feed}<div><dt>Oracle feed</dt><dd>{fact.valuation.feed}</dd></div>{/if}
      {#if fact.valuation.roundId}<div><dt>Oracle round</dt><dd>{fact.valuation.roundId}</dd></div>{/if}
      {#if fact.valuation.updatedAt}<div><dt>Price updated</dt><dd>{timestamp(fact.valuation.updatedAt)}</dd></div>{/if}
      {#if fact.valuation.observedAtBlock}<div><dt>Observed at block</dt><dd>{block(fact.valuation.observedAtBlock)}</dd></div>{/if}
    </dl>
  </section>
{/if}
{#if id}{#key id}
  {#if initialize}<PoolReserves {id} {snapshot} initializationBlock={event?.blockNumber} />{/if}
  <RawReceipt {id} {snapshot} />
{/key}{/if}
{#if fact?.logs?.length}
  <section class="dash-panel evidence-panel" aria-label="Supporting logs">
    <div class="dash-panel-head"><div><p class="dash-kicker">RECEIPT LOGS</p><h2>Supporting logs</h2></div></div>
    <ol class="evidence-logs">
      {#each fact.logs as log (`${log.address}:${log.logIndex}`)}
        <li>
          <strong>{log.event ? words(log.event) : 'Transaction log'}</strong>
          <dl class="evidence-fields">
            <div><dt>Log index</dt><dd>{log.logIndex}</dd></div>
            <div><dt>Emitter</dt><dd>{log.address}</dd></div>
            {#if log.topic0}<div><dt>Topic 0</dt><dd>{log.topic0}</dd></div>{/if}
          </dl>
        </li>
      {/each}
    </ol>
  </section>
{/if}
