<script>
  import { page } from '$app/state';
</script>

<svelte:head><title>Workspace unavailable · Daiboon</title></svelte:head>
<main class="content error-page">
  <h1>Workspace unavailable</h1>
  <p>{page.error?.message ?? 'The request could not be completed.'}</p>
  <a href="/">Return to workspace</a>
</main>
