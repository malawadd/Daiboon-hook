<script>
  let { rows } = $props();
</script>

<dl class="d-pairs">
  {#each rows as [name, value]}
    <div>
      <dt>{name}</dt>
      <dd>{value ?? '—'}</dd>
    </div>
  {/each}
</dl>
