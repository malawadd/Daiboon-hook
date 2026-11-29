<script>
  import { page } from '$app/state';
  import { onMount } from 'svelte';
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
  import '@fontsource-variable/instrument-sans';
  import '@fontsource/instrument-serif/latin-400.css';
  import '@fontsource/ibm-plex-mono/latin-400.css';
  import './desktop.css';
  let { data, children } = $props();
  onMount(() => {
    if (
      data.surface !== 'issuer' ||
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
        ['commission', 'Commission', ClipboardList],
        ['operations', 'Operations', Activity],
        ['trade', 'Trading', ArrowLeftRight],
        ['finance', 'Finance', WalletCards],
        ['activity', 'Activity log', ListChecks],
      ],
    ],
    [
      'Service',
      [
        ['providers', 'Providers', Users],
        ['templates', 'Issuer templates', Library],
        ['evaluation', 'Policy evaluation', FlaskConical],
        ['trials', 'Buyer trials', GitPullRequestArrow],
        ['queue', 'Command queue', ListChecks],
      ],
    ],
    [
      'Integrations',
      [
        ['integrations', 'Integration workspaces', Layers3],
        ['rights', 'Market rights', ShieldCheck],
        ['connections', 'Market observations', Radio],
        ['resources', 'Resources', BookOpen],
      ],
    ],
  ];
  let name = $derived(page.params.section || '');
  let groups = $derived(
    data.surface === 'issuer'
      ? main
      : data.surface === 'supplier'
        ? [['Supplier', [['supplier', 'My invitation', ClipboardList]]]]
        : [
            [
              'Trading',
              [
                ['trade', 'Market orders', ArrowLeftRight],
                ['wallet', 'Customer wallet', WalletCards],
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
{:else}
  <div class="compact-notice">{@render phoneNotice()}</div>
  <div class="app-shell">
    <a class="skip-link" href="#desk-main">Skip to workspace</a>
    <aside class="rail">
      <a class="brand" href="/"><img src="/daiboon.svg" alt="" />Daiboon</a>
      <nav aria-label="Workspace navigation">
        {#each groups as group}
          <div class="nav-group">
            <div class="nav-heading">{group[0]}</div>
            {#each group[1] as item}
              {@const Icon = item[2]}
              <a
                class="nav-item"
                aria-current={name === item[0] ||
                (item[0] === 'integrations' && ['base', 'conversion'].includes(name))
                  ? 'page'
                  : undefined}
                href={(item[0] === 'trade' && data.surface === 'issuer' ? data.traderOrigin : '') +
                  '/desk/' +
                  item[0]}
              >
                <Icon size={16} strokeWidth={1.7} /><span>{item[1]}</span>
              </a>
            {/each}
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
        <span class="env-label">Synthetic funds</span>
      </header>
      <main id="desk-main" tabindex="-1">{@render children()}</main>
    </div>
  </div>
{/if}
