<script lang="ts">
  import { tick } from 'svelte';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import X from '@lucide/svelte/icons/x';
  import { displayAmount, displayNumber, stamp, type HistoryEvent, type ReceiptProof } from './model';

  let { record, logIndex, load, onLog, onClose }: {
    record: HistoryEvent;
    logIndex: number | null;
    load: (record: HistoryEvent, logIndex: number | null, signal: AbortSignal) => Promise<ReceiptProof>;
    onLog: (logIndex: number | null) => void;
    onClose: () => void;
  } = $props();

  const verificationLabels = { canonical: 'Verified onchain', unverified: 'Verification unavailable', mismatch: 'Receipt mismatch' };
  let proof = $state<ReceiptProof | null>(null);
  let error = $state('');
  let loading = $state(false);
  let retry = $state(0);
  let section = $state<HTMLElement>();
  // keccak256("FeeChanged(bytes32,uint24)") from MandateHook. Only decode logs the projector attributes to the hook.
  const feeSignature = '0x2ce0896bba13fc594fa30e41dedc3bb56ebd5b65df34262760240d5e8afe6194';
  const selectedFee = $derived.by(() => {
    const log = proof?.selectedLog;
    if (!log || log.topics.length !== 2 || log.topics[0].toLowerCase() !== feeSignature ||
      !/^0x0{58}[a-f0-9]{6}$/i.test(log.data) ||
      !record.evidence.some(item => item.label === 'FeeChanged' && item.logIndex === log.logIndex)) return null;
    return BigInt(log.data).toString();
  });

  $effect(() => {
    retry;
    const target = record;
    const index = logIndex;
    const controller = new AbortController();
    loading = true;
    error = '';
    proof = null;
    void load(target, index, controller.signal).then((result) => {
      if (!controller.signal.aborted) proof = result;
    }).catch((cause) => {
      if (!controller.signal.aborted) error = cause instanceof Error ? cause.message : 'Indexed evidence is unavailable.';
    }).finally(() => {
      if (!controller.signal.aborted) loading = false;
    });
    return () => controller.abort();
  });

  $effect(() => {
    if (section) void tick().then(() => section?.scrollIntoView({ block: 'nearest' }));
  });
</script>

<section class="mh-indexed-proof" aria-labelledby="mh-proof-title" aria-busy={loading} bind:this={section}>
  <header><h4 id="mh-proof-title">Indexed receipt</h4><button type="button" class="mh-icon" aria-label="Close indexed receipt" onclick={onClose}><X size={14} /></button></header>
  {#if loading}<p role="status">Reading the receipt index…</p>
  {:else if error}<p role="alert">{error} <button type="button" class="mh-plain" onclick={() => retry += 1}>Retry</button></p>
  {:else if proof}
    <dl class="mh-proof-facts">
      <div><dt>Verification</dt><dd data-verification={proof.verification}>{proof.verification === 'canonical' && proof.source === 'Generated local workload'
        ? 'Canonical fixture status' : verificationLabels[proof.verification] ?? 'Verification unavailable'}</dd></div>
      {#if proof.source}<div><dt>Source</dt><dd>{proof.source}</dd></div>{/if}
      <div><dt>Block</dt><dd>{displayNumber(proof.block)}</dd></div>
      <div><dt>Block hash</dt><dd><code>{proof.blockHash}</code></dd></div>
      <div><dt>Indexed at</dt><dd>{stamp(proof.observedAt, true)} UTC</dd></div>
    </dl>
    {#if proof.logs.length}
      <div class="mh-indexed-logs" aria-label="Receipt logs" role="group">
        {#each proof.logs as log (log.logIndex)}
          <button type="button" aria-expanded={log.logIndex === logIndex} onclick={() => onLog(log.logIndex === logIndex ? null : log.logIndex)}>
            Log {log.logIndex}<ChevronDown size={13} />
          </button>
          {#if log.logIndex === logIndex && proof.selectedLog}
            <dl class="mh-proof-facts mh-proof-raw">
              {#if selectedFee !== null}
                <div><dt>Pool swap fee at this log</dt><dd>{displayAmount(selectedFee,4)}% · {selectedFee} millionths</dd></div>
              {/if}
              <div><dt>Emitting address</dt><dd><code>{proof.selectedLog.address}</code></dd></div>
              {#each proof.selectedLog.topics as topic, index (index)}<div><dt>Topic {index}</dt><dd><code>{topic}</code></dd></div>{/each}
              <div><dt>Data</dt><dd><code>{proof.selectedLog.data}</code></dd></div>
            </dl>
          {/if}
        {/each}
      </div>
    {:else}<p>No receipt logs are visible for this record in the current scope.</p>{/if}
  {/if}
</section>
