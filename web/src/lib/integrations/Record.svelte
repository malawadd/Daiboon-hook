<script>
  let { value, title = 'Inspect full record', open = false } = $props();
</script>

{#if value != null}<details class="result" {open}>
    <summary>{title}</summary>
    <pre>{JSON.stringify(value, null, 2)}</pre>
  </details>{/if}
