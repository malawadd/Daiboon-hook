<script>
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import { page } from '$app/state';
  import { rememberWorkspace, sessionWorkspaceStorage } from '../workspace-navigation.mjs';
  import { url } from './client.js';
  let { marketId, revision, pinned, status, focus = '', lens = 'authority' } = $props();
  const origin = $derived(page.shallow?.url || page.url);
  const links = $derived.by(() => {
    const selected = String(focus || '');
    const activity = {
      id: marketId,
      fromRevision: revision,
      fromCompare: origin.searchParams.get('compare'),
      fromLens: lens,
      fromFocus: focus,
      fromScope: origin.searchParams.get('scope'),
      fromView: origin.searchParams.get('view'),
    };
    const finance = { ...activity, first: revision, last: revision };
    const links = [
      ['Commission', url('commission', { id: marketId })],
      ['Operations', url('operations', { id: marketId, view: /outage|incident/.test(selected) ? 'cases' : null })],
      ['Activity', url('activity', activity)],
    ];
    if (lens === 'capital' || /escrow|claim|payment|vault/.test(selected))
      links.unshift(['Finance at r' + revision, url('finance', finance)]);
    if (/vault|recall|recovery/.test(selected))
      links.push(['Recovery controls', url('commission', { id: marketId, op: 'close' })]);
    if (/hook|rule|policy/.test(selected) || (status === 'active' && !pinned))
      links.push(['Policy evaluation', url('evaluation', { id: marketId })]);
    if (status === 'active' && !pinned)
      links.push(['Trade this market', url('trade', { id: marketId, from: 'issuer' })]);
    return links;
  });
</script>

<nav class="market-actions" aria-label="Related market workflows">
  <span>Market workflows</span>
  {#each links as [label, href] (label)}
    <a {href} data-sveltekit-reload={label === 'Trade this market'}
      onclick={() => { if (label === 'Trade this market') rememberWorkspace(sessionWorkspaceStorage(), 'issuer', origin); }}>
      {label} <ArrowUpRight size={13}/>
    </a>
  {/each}
</nav>

<style>
  .market-actions {
    display: flex;
    align-items: center;
    gap: 8px 20px;
    flex-wrap: wrap;
    padding: 15px 0;
    border-bottom: 1px solid var(--mi-line);
  }
  span {
    font-weight: 650;
    color: var(--mi-muted);
    font-size: 0.82rem;
  }
  a {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    text-decoration: none;
    color: var(--mi-orange);
    font-size: 0.86rem;
  }
  a:hover {
    text-decoration: underline;
  }
</style>
