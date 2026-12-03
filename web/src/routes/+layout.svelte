<script>
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { onMount, setContext } from 'svelte';
  import PanelsTopLeft from '@lucide/svelte/icons/panels-top-left';
  import ClipboardList from '@lucide/svelte/icons/clipboard-list';
  import Activity from '@lucide/svelte/icons/activity';
  import Users from '@lucide/svelte/icons/users';
  import Library from '@lucide/svelte/icons/library';
  import WalletCards from '@lucide/svelte/icons/wallet-cards';
  import ListChecks from '@lucide/svelte/icons/list-checks';
  import FlaskConical from '@lucide/svelte/icons/flask-conical';
  import ArrowLeftRight from '@lucide/svelte/icons/arrow-left-right';
  import Layers3 from '@lucide/svelte/icons/layers-3';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import BookOpen from '@lucide/svelte/icons/book-open';
  import Landmark from '@lucide/svelte/icons/landmark';
  import Radio from '@lucide/svelte/icons/radio';
  import GitPullRequestArrow from '@lucide/svelte/icons/git-pull-request-arrow';
  import CornerUpLeft from '@lucide/svelte/icons/corner-up-left';
  import GuidedTour from '#lib/tour/GuidedTour.svelte';
  import {
    marketId,
    rememberWorkspace,
    resumeWorkspace,
    sessionWorkspaceStorage,
    sourceWorkspace,
    workspaceAt,
    workspaceHref,
    workspaceNavigationKey,
    workspaces,
  } from '#lib/workspace-navigation.mjs';
  import { url as deskUrl } from '#lib/desk/client.js';
  import '@fontsource-variable/instrument-sans';
  import '@fontsource/instrument-serif/latin-400.css';
  import '@fontsource/ibm-plex-mono/latin-400.css';
  import './desktop.css';
  let { data, children } = $props();
  let navigationReady = $state(false);
  let meetingReturn = $derived.by(() => {
    const path=page.url.pathname;
    if(!navigationReady || path==='/demo') return '/demo';
    try {const saved=sessionStorage.getItem('daiboon:meeting-return');if(saved?.startsWith('/demo?')) return saved;}catch{}
    return '/demo';
  });
  onMount(() => {
    navigationReady = true;
    if (
      data.surface !== 'issuer' || page.url.pathname.startsWith('/dashboard') ||
      data.phone ||
      matchMedia('(pointer:coarse) and (max-width:760px)').matches
    )
      return;
    const events = new EventSource('/api/workspace/live');
    events.onmessage = (event) =>
      window.dispatchEvent(new CustomEvent('daiboon:workspace', { detail: JSON.parse(event.data) }));
    return () => events.close();
  });
  const main = [
    [
      'Markets',
      [
        ['portfolio', 'Portfolio', PanelsTopLeft],
        ['history', 'Market history', GitPullRequestArrow],
        ['commission', 'Commission', ClipboardList],
        ['operations', 'Operations', Activity],
        ['providers', 'Operator directory', Users],
      ],
    ],
    [
      'Records',
      [
        ['finance', 'Finance', WalletCards],
        ['activity', 'Activity log', ListChecks],
        ['templates', 'Issuer templates', Library],
        ['queue', 'Command queue', ListChecks],
      ],
    ],
    [
      'Research & integrations',
      [
        ['evaluation', 'Policy evaluation', FlaskConical],
        ['trials', 'Buyer trials', GitPullRequestArrow],
        ['integrations', 'Integration workspaces', Layers3],
        ['rights', 'Market rights', ShieldCheck],
        ['connections', 'Market observations', Radio],
        ['resources', 'Resources', BookOpen],
      ],
    ],
  ];
  let name = $derived(page.params.section || (page.url.pathname === '/desk/history' ? 'history' : ''));
  let isDemo = $derived(page.url.pathname === '/demo');
  let visibleUrl = $derived(page.shallow?.url || page.url);
  let historyReturn = $derived.by(() => {
    const path = visibleUrl.searchParams.get('historyReturn');
    if (!path || !path.startsWith('/desk/history') || path.length > 6000) return '';
    try {
      const dest = new URL(path, visibleUrl);
      return dest.origin === visibleUrl.origin && dest.pathname === '/desk/history' ? dest.pathname + dest.search : '';
    } catch { return ''; }
  });
  let current = $derived(workspaceAt(data.surface, name));
  let source = $derived(sourceWorkspace(visibleUrl.searchParams, current));
  let supplierMarket = $state(null);
  setContext(workspaceNavigationKey, {
    setSupplierMarket(id) {
      supplierMarket = marketId(id);
    },
  });
  let selected = $derived(
    data.surface === 'issuer'
      ? data.tradeMarket
      : data.surface === 'trader'
        ? marketId(visibleUrl.searchParams.get('id'))
        : null,
  );

  function link(target) {
    const market = current === 'supplier' && target === 'issuer' ? supplierMarket : selected;
    return workspaceHref(data.origins, current, target, source, market);
  }

  const scopedSections = new Set(['market','activity','finance','commission','operations','evaluation','issuer-wallet','history']);
  function sectionHref(target) {
    if (target === 'history' && name !== 'history') return deskUrl('history', {id: marketId(visibleUrl.searchParams.get('id'))});
    if (data.surface === 'trader' && target !== name) return link(target === 'trade' ? 'trader' : 'wallet');
    if (target === name) return visibleUrl.pathname + visibleUrl.search;
    const params = visibleUrl.searchParams;
    const id = scopedSections.has(name) && scopedSections.has(target) ? marketId(params.get('id')) : null;
    const query = { id };
    if (id && name === 'market' && ['activity','finance'].includes(target)) {
      for (const key of ['revision','compare','lens','focus','scope','view'])
        query['from' + key[0].toUpperCase() + key.slice(1)] = params.get(key);
      if (target === 'finance' && params.has('revision')) {
        query.first = params.get('revision');
        query.last = params.get('revision');
      }
    }
    return deskUrl(target, query);
  }

  function capturesReturn(target) {
    return !source && workspaces[current].surface !== workspaces[target].surface;
  }

  function remember(target) {
    if (capturesReturn(target))
      rememberWorkspace(sessionWorkspaceStorage(), current, visibleUrl);
  }

  $effect(() => {
    if (data.phone || page.url.pathname.startsWith('/dashboard')) return;
    const destination = resumeWorkspace(sessionWorkspaceStorage(), current, visibleUrl);
    if (destination) void goto(destination, { replace: true });
  });

  let groups = $derived(
    data.surface === 'issuer'
      ? main
      : data.surface === 'supplier'
        ? [['Supplier', [['supplier', 'My invitation', ClipboardList],['history','Service history',GitPullRequestArrow]]]]
        : [
            [
              'Trading',
              [
                ['trade', 'Market orders', ArrowLeftRight],
                ['wallet', 'Customer wallet', WalletCards],
                ['history', 'Order history', GitPullRequestArrow],
              ],
            ],
          ],
  );
</script>

{#snippet phoneNotice()}<div class="phone-message">
    <img src="/daiboon.svg" alt="" width="42" height="42" />
    <h1>Daiboon</h1>
    <p>For the best experience, open Daiboon in a desktop browser.</p>
  </div>{/snippet}
{#if data.phone}
  {@render phoneNotice()}
{:else if page.url.pathname.startsWith('/dashboard')}
  <div class="compact-notice">{@render phoneNotice()}</div>
  <div class="dashboard-shell">{@render children()}</div>
{:else if isDemo}
  <div class="compact-notice">{@render phoneNotice()}</div>
  <div class="demo-shell">
    <a class="skip-link" href="#demo-main">Skip to workspace</a>
    {@render children()}
    <GuidedTour mode="demo" surface={data.surface} origins={data.origins} tradeMarket={data.tradeMarket} />
  </div>
{:else}
  <div class="compact-notice">{@render phoneNotice()}</div>
  <div class="app-shell">
    <a class="skip-link" href="#desk-main">Skip to workspace</a>
    <aside class="rail">
      <a class="brand" href={source ? '/?from=' + source : '/'}><img src="/daiboon.svg" alt="" />Daiboon</a>
      <nav aria-label="Workspace navigation">
        {#each groups as group}
          <div class="nav-group">
            {#snippet items()}
            {#each group[1] as item}
              {@const Icon = item[2]}
              <a
                class="nav-item"
                aria-current={name === item[0] || (name === 'market' && item[0] === 'portfolio') ||
                (item[0] === 'integrations' && ['base', 'conversion'].includes(name))
                  ? 'page'
                  : undefined}
                href={sectionHref(item[0])}
              >
                <Icon size={16} strokeWidth={1.7} /><span>{item[1]}</span>
              </a>
            {/each}
            {/snippet}
            {#if group[0] === 'Research & integrations'}
              <details class="nav-more" open={group[1].some(item => item[0] === name) || ['base','conversion','guide','api-guide'].includes(name)}>
                <summary>{group[0]}</summary>{@render items()}
              </details>
            {:else}<div class="nav-heading">{group[0]}</div>{@render items()}{/if}
          </div>
        {/each}
      </nav>
      <div class="rail-foot">
        <span class="status-dot"></span>
        {data.staging ? 'Private staging' : 'Local workspace'}
      </div>
    </aside>
    <div class="stage">
      <header class="context-bar">
        <div>
          <Landmark size={15} /><span>Daiboon</span><span class="delimiter">/</span><strong>
            {data.surface === 'issuer'
              ? 'Issuer desk'
              : data.surface === 'trader'
                ? 'Customer desk'
                : 'Supplier desk'}
          </strong>
        </div>
        <nav class="workspace-switch" aria-label="Switch workspace">
          {#each Object.entries(workspaces) as [target, workspace]}
            {#if target === current}
              <span aria-current="page">{workspace.label}</span>
            {:else if target === source}
              <a class="workspace-return" href={link(target)}>
                <CornerUpLeft size={14} strokeWidth={1.8} />Return to {workspace.label.toLowerCase()}
              </a>
            {:else if !navigationReady && capturesReturn(target)}
              <span class="workspace-pending" aria-disabled="true">{workspace.label}</span>
            {:else}
              <a href={link(target)} onclick={() => remember(target)}>{workspace.label}</a>
            {/if}
          {/each}
        </nav>
        <div class="context-tools">
          {#if !data.staging}<a href="/dashboard">Dashboard</a>{/if}
          <span class="env-label">Synthetic funds</span>
          {#if !data.staging && data.surface==='issuer'}<a href={meetingReturn}>Testnet &amp; forks</a>{/if}
          <GuidedTour surface={data.surface} origins={data.origins} tradeMarket={data.tradeMarket} />
        </div>
      </header>
      <main id="desk-main" tabindex="-1">
        {#if historyReturn}<a class="history-return" href={historyReturn}><CornerUpLeft size={15}/> Return to market history</a>{/if}
        {@render children()}
      </main>
    </div>
  </div>
{/if}
