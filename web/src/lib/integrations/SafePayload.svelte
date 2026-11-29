<script>
  import { download } from '#lib/desk/client.js';
  let { value, label = 'Inspect response', file } = $props();
</script>

{#if value != null}
  <details>
    <summary>{label}</summary>
    {#if file}<button class="d-secondary" type="button" onclick={() => download(`${file}.json`, value)}>
        Download JSON
      </button>{/if}
    <pre>{JSON.stringify(value, null, 2)}</pre>
  </details>
{/if}
