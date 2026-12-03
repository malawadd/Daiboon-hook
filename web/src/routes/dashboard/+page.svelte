<script lang="ts">
  import { afterNavigate, beforeNavigate } from '$app/navigation';
  import { onMount, tick } from 'svelte';
  import { dashboardReturn } from '../../lib/dashboard/model';
  import { rememberView, restoreView } from '../../lib/dashboard/return-view';
  import type { AtlasPage } from '../../lib/dashboard/atlas-model';
  import type { ActionData, PageData } from './$types';
  import sansFont from '@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2?url';
  import serifFont from '@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2?url';
  import monoFont from '@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2?url';
  import '../../lib/dashboard/dashboard.css';
  import '../../lib/dashboard/hook-atlas.css';

  let { data, form }: { data: PageData; form: ActionData } = $props();
  let ready = $state(false);
  let returnTo: string | null = null;
  const route = (url: URL) => url.pathname + url.search;
  onMount(() => { ready = true; });

  beforeNavigate((navigation) => {
    const from = navigation.from?.url;
    const to = navigation.to?.url;
    if (!from || !to || from.pathname !== '/dashboard' || route(from) === route(to)) return;
    const source = navigation.type === 'link' && navigation.event?.target instanceof Element ? navigation.event.target : document.activeElement;
    rememberView(route(from), source);
    returnTo = to.pathname === '/dashboard' && (navigation.type === 'popstate' || route(to) === dashboardReturn(from.searchParams.get('back'))) ? route(to) : null;
  });

  afterNavigate(() => {
    if (!returnTo) return;
    const value = returnTo;
    returnTo = null;
    void tick().then(() => requestAnimationFrame(() => restoreView(value)));
  });
</script>

<svelte:head>
  <title>{data.variant === 'atlas' ? 'Hook Evidence Atlas' : 'Hook Observatory'} | Daiboon</title>
  <meta name="description" content="Explore edition-pinned Uniswap v4 deployment dossiers, receipts, and mechanism comparisons." />
  <link rel="preload" as="font" type="font/woff2" href={serifFont} crossorigin="anonymous" />
  {#if data.atlas?.view !== 'hook'}
    <link rel="preload" as="font" type="font/woff2" href={sansFont} crossorigin="anonymous" />
    <link rel="preload" as="font" type="font/woff2" href={monoFont} crossorigin="anonymous" />
  {/if}
</svelte:head>

<div data-dashboard-ready={ready}>
  {#if data.AtlasWorkspace && data.atlas}
    <data.AtlasWorkspace atlas={data.atlas as AtlasPage} retained={data.retained} actionError={form?.error} />
  {:else if data.ActivityDashboard}
    <data.ActivityDashboard initial={data.legacy} />
  {/if}
</div>
