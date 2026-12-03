<script lang="ts">
  import { number, registryTime, type DashboardData } from './model';

  let { registry, source, provenance = false }: {
    registry?: DashboardData['registry']; source?: DashboardData['external']; provenance?: boolean;
  } = $props();
</script>

<dl class="fee-totals">
  <div><dt>UniHooks reported total</dt><dd>{number(source?.reportedTotal)}</dd></div>
  {#if registry}
    <div><dt>Rows saved in this edition</dt><dd>{number(registry.snapshotted)}</dd></div>
    <div><dt>Also in the Atlas cohort</dt><dd>{number(registry.overlap)}</dd></div>
    <div><dt>Registry-only rows</dt><dd>{number(registry.externalOnly)}</dd></div>
    <div><dt>Difference from reported total</dt><dd>{number(registry.remaining)}</dd></div>
  {/if}
</dl>
<div class="registry-provenance">
  {#if source?.reportedTotalAt}<p>UniHooks total checked {registryTime(source.reportedTotalAt)}.</p>{/if}
  {#if source?.collected != null}
    <p>The collector checkpoint recorded {number(source.collected)} entries as of {registryTime(source.fetchedAt)}.</p>
  {/if}
  {#if registry && provenance}
    <p>The Atlas cohort contains {number(registry.primary)} deployments. This queue retains the saved UniHooks row versions dated through {registryTime(registry.cutoff)}.</p>
    {#if registry.excludedLaterVersions}<p>{number(registry.excludedLaterVersions)} stored rows carried later observations when the queue was recovered. Earlier versions of those rows are unavailable.</p>{/if}
    {#if registry.excludedUndatedVersions}<p>{number(registry.excludedUndatedVersions)} stored rows lacked an observation time.</p>{/if}
    <details>
      <summary>Queue capture and checksum</summary>
      <p>{number(registry.localRowsRead)} local rows read from {registryTime(registry.startedAt)} through {registryTime(registry.finishedAt)}.</p>
      {#if registry.sourceContextAt}<p>Source checkpoint captured {registryTime(registry.sourceContextAt)}.</p>{/if}
      <p>SHA-256 <code>{registry.digest}</code></p>
    </details>
  {/if}
</div>
