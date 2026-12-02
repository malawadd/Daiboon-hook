<script>
  import { afterNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import { onMount, tick } from 'svelte';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import Check from '@lucide/svelte/icons/check';
  import Compass from '@lucide/svelte/icons/compass';
  import Crosshair from '@lucide/svelte/icons/crosshair';
  import List from '@lucide/svelte/icons/list';
  import X from '@lucide/svelte/icons/x';
  import { canFocusTarget, chapters, findStep, markerFor, matchesStep, stepDestination, tourQuery, withoutMarker } from './steps.mjs';

  let { mode = 'desk', surface = 'issuer', origins, tradeMarket = null } = $props();

  const storageKey = 'daiboon.tour.v1';
  let initialized = $state(false);
  let intro = $state(false);
  let introSeen = false;
  let open = $state(false);
  let choosing = $state(false);
  let tucked = $state(false);
  let chapterFinished = $state('');
  let marker = $state('');
  let saved = $state('');
  let address = $state.raw(null);
  let active = $derived(findStep(marker));
  let rule = $derived(active?.step[mode]);
  let aligned = $derived(address && matchesStep(address, mode, surface, rule));
  let target = $state.raw(null);
  let bounds = $state.raw(null);
  let placement = $state.raw(null);
  let loadingTarget = $state(false);
  let actionDone = $state(false);
  let advancing = $state(false);
  let error = $state('');
  let launcher = $state();
  let launchButton = $state();
  let panel = $state();
  let heading = $state();
  let previousFocus;

  function save() {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ introSeen, saved }));
    } catch {
      // The in-memory tour works when browser storage is unavailable.
    }
  }

  function accept(markerInUrl) {
    if (!findStep(markerInUrl)) return false;
    if (marker !== markerInUrl || !open) {
      choosing = false;
      tucked = false;
      chapterFinished = '';
    }
    introSeen = true;
    intro = false;
    marker = saved = markerInUrl;
    open = true;
    save();
    return true;
  }

  onMount(() => {
    try {
      const stored = JSON.parse(sessionStorage.getItem(storageKey) || '{}');
      introSeen = stored?.introSeen === true;
      if (findStep(stored?.saved)) saved = stored.saved;
    } catch {
      // A new tour can start without storage.
    }
    address = new URL(location.href);
    if (!accept(address.searchParams.get(tourQuery))) intro = mode === 'demo' && !introSeen;
    else void focusHeading();
    initialized = true;

    const placement = mode === 'demo' && document.getElementById('demo-tour-entry');
    if (placement && launcher) placement.append(launcher);
    function explore(event) {
      if (intro && event.target instanceof Element && !launcher?.contains(event.target)
          && event.target.closest('#demo-main button, #demo-main select, .demo-bar button, .identity button')) {
        introSeen = true;
        intro = false;
        save();
      }
    }
    document.addEventListener('click', explore, true);
    return () => document.removeEventListener('click', explore, true);
  });

  afterNavigate(({ type }) => {
    if (!initialized) return;
    address = new URL(location.href);
    if (accept(address.searchParams.get(tourQuery))) return;
    if (type === 'popstate') {
      open = false;
      choosing = false;
    }
  });

  function dismissIntro() {
    introSeen = true;
    intro = false;
    save();
    launchButton?.focus();
  }

  async function focusHeading() {
    await tick();
    if (panel) panel.scrollTop = 0;
    heading?.focus({ preventScroll: true });
  }

  async function go(markerToOpen, { replace = false } = {}) {
    const selected = findStep(markerToOpen);
    if (!selected || advancing) return;
    const current = new URL(location.href);
    const next = stepDestination(current, mode, surface, origins, selected.step[mode], markerToOpen, tradeMarket);
    error = '';
    accept(markerToOpen);
    if (next.origin !== current.origin) {
      location.assign(next.href);
      return;
    }
    const shallow = withoutMarker(next).href === withoutMarker(current).href;
    advancing = true;
    try {
      if (next.href !== current.href) await goto(next, {
        shallow, replace, state: shallow ? page.state : undefined,
      });
      address = new URL(location.href);
      await focusHeading();
    } catch {
      error = 'This workspace could not open. Return to this step to try again.';
    } finally {
      advancing = false;
    }
  }

  function takeTour() {
    if (open) {
      void focusHeading();
      return;
    }
    previousFocus = document.activeElement;
    void go(saved || markerFor(chapters[0]));
  }

  async function clearMarker() {
    const current = new URL(location.href);
    if (current.searchParams.has(tourQuery)) {
      try {
        await goto(withoutMarker(current), { shallow: true, replace: true, state: page.state });
      } catch {
        // The tour still closes when address updates are interrupted.
      }
    }
  }

  function pause() {
    if (advancing) return;
    open = false;
    choosing = false;
    tucked = false;
    void clearMarker();
    const restore = previousFocus?.isConnected ? previousFocus : launchButton;
    restore?.focus({ preventScroll: true });
  }

  function showChapters() {
    choosing = true;
    void focusHeading();
  }

  function start(chapter) {
    choosing = false;
    chapterFinished = '';
    void go(markerFor(chapter));
  }

  function navigateStep(direction) {
    if (!active || advancing) return;
    const next = active.index + direction;
    if (next < 0) return;
    if (next < active.chapter.steps.length) {
      void go(markerFor(active.chapter, next));
    } else {
      chapterFinished = active.chapter.label;
      saved = '';
      save();
      showChapters();
      void clearMarker();
    }
  }

  function focusTarget() {
    if (!canFocusTarget(target)) return;
    if (placement?.[2] || innerHeight < 560) tucked = true;
    if (!target.matches('a[href], button, input, select, textarea, summary, [tabindex]')) target.tabIndex = -1;
    target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    target.focus({ preventScroll: true });
  }

  function trackWorkspaceLink(event) {
    if (!open || !marker || event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !(event.target instanceof Element)) return;
    const link = event.target.closest('a[href]');
    if (!link || panel?.contains(link) || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
    const destination = new URL(link.href);
    if (destination.origin === location.origin || !Object.values(origins).includes(destination.origin) ||
        destination.hash || !destination.pathname.startsWith('/desk/')) return;
    destination.searchParams.set(tourQuery, marker);
    const original = link.getAttribute('href');
    link.href = destination.href;
    setTimeout(() => {
      if (link.href === destination.href && original !== null) link.setAttribute('href', original);
    }, 0);
  }

  function onKey(event) {
    if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    if (open && tucked) {
      tucked = false;
      void focusHeading();
    } else if (open) pause();
    else if (intro) dismissIntro();
  }

  function positionCard(rect, card) {
    if (!card || !rect) return null;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight;
    const { width } = card.getBoundingClientRect();
    const margin = 14;
    const gap = 16;
    const height = Math.min(card.scrollHeight + 2, viewportHeight - 2 * margin);
    const clampX = (x) => Math.max(margin, Math.min(x, viewportWidth - width - margin));
    const clampY = (y) => Math.max(margin, Math.min(y, viewportHeight - height - margin));
    const candidates = [
      [rect.right + gap, clampY(rect.top)],
      [rect.left - width - gap, clampY(rect.top)],
      [clampX(rect.left), rect.bottom + gap],
      [clampX(rect.left), rect.top - height - gap],
    ];
    const point = candidates.find(([x, y]) => x >= margin && y >= margin &&
      x + width <= viewportWidth - margin && y + height <= viewportHeight - margin);
    if (point) return [...point.map(Math.round), 0];
    const above = Math.floor(rect.top - gap - margin);
    const below = Math.floor(viewportHeight - margin - rect.bottom - gap);
    const room = Math.max(above, below);
    if (room >= 142) {
      const top = above >= below ? margin : Math.ceil(rect.bottom + gap);
      return [Math.round(clampX(viewportWidth - width - margin)), top, room];
    }
    const bottom = viewportHeight - height - margin;
    return [Math.round(clampX(viewportWidth - width - margin)), rect.top + rect.height / 2 > viewportHeight / 2 ? margin : Math.round(bottom), 0];
  }

  function visibleBounds(element) {
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    let left = Math.max(0, rect.left);
    let top = Math.max(0, rect.top);
    let right = Math.min(innerWidth, rect.right);
    let bottom = Math.min(innerHeight, rect.bottom);
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(parent);
      if (overflowX === 'visible' && overflowY === 'visible') continue;
      const area = parent.getBoundingClientRect();
      if (overflowX !== 'visible') {
        left = Math.max(left, area.left + parent.clientLeft);
        right = Math.min(right, area.left + parent.clientLeft + parent.clientWidth);
      }
      if (overflowY !== 'visible') {
        top = Math.max(top, area.top + parent.clientTop);
        bottom = Math.min(bottom, area.top + parent.clientTop + parent.clientHeight);
      }
    }
    return right > left && bottom > top ? { left, top, right, bottom, width: right - left, height: bottom - top } : null;
  }

  $effect(() => {
    const selector = open && !choosing && aligned && rule?.target ? `[data-tour="${rule.target}"]` : null;
    const preferred = rule?.preferred;
    const success = rule?.done;
    const card = panel;
    // Recheck the destination after a market or environment change on the same step.
    const currentAddress = address?.href;
    if (!initialized || !selector || !card || !currentAddress) {
      target = bounds = placement = null;
      actionDone = false;
      return;
    }

    target = bounds = placement = null;
    loadingTarget = true;
    let frame = 0;
    let lastTarget = null;
    let lastBounds = '';
    let lastPlacement = '';
    const resize = new ResizeObserver(schedule);
    resize.observe(card);
    const observer = new MutationObserver((changes) => {
      if (changes.some(({ target: changed }) => !card.contains(changed) &&
          !(changed instanceof Element && changed.closest('.tour-spotlight')))) schedule();
    });
    const timer = setTimeout(() => { loadingTarget = false; }, 900);

    function scan() {
      const targetFor = (query) => [...document.querySelectorAll(query)].find(canFocusTarget);
      const element = (preferred && targetFor(preferred)) || targetFor(selector) || null;
      const panelHeading = element?.dataset.tour.endsWith('-panel') && element.querySelector('h2, h3');
      const selected = canFocusTarget(panelHeading) ? panelHeading : element;
      if (success) actionDone = [...document.querySelectorAll(success)].some(canFocusTarget);
      if (selected !== lastTarget) {
        if (lastTarget) resize.unobserve(lastTarget);
        lastTarget = target = selected;
        if (selected) resize.observe(selected);
      }
      const visible = visibleBounds(selected);
      if (visible) {
        const position = positionCard(visible, card);
        const geometry = [visible.left, visible.top, visible.width, visible.height].join(',');
        if (geometry !== lastBounds) bounds = visible;
        if (position?.join(',') !== lastPlacement) placement = position;
        lastBounds = geometry;
        lastPlacement = position?.join(',');
      } else if (lastBounds) {
        bounds = placement = null;
        lastBounds = lastPlacement = '';
      }
    }

    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(scan);
    }

    scan();
    observer.observe(document.body, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['aria-hidden', 'aria-disabled', 'aria-pressed', 'class', 'data-tour', 'disabled', 'hidden', 'inert', 'open', 'style'] });
    window.addEventListener('scroll', schedule, { passive: true, capture: true });
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      observer.disconnect();
      resize.disconnect();
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
    };
  });
</script>

<svelte:window onkeydown={onKey} />
<svelte:document onclickcapture={trackWorkspaceLink} />

<div class="tour-launcher" bind:this={launcher}>
  <button class="launch-button" type="button" onclick={takeTour} bind:this={launchButton} disabled={!initialized}
    aria-expanded={open} aria-controls={open ? 'daiboon-guided-tour' : undefined}>
    <Compass size={17} aria-hidden="true" />{intro ? 'Tour' : open ? 'Guided tour' : saved ? 'Resume tour' : 'Take tour'}
  </button>
  {#if intro}
    <aside class="tour-intro" aria-label="Tour introduction">
      <strong>See how a market works</strong>
      <p>Follow the issuer, supplier and trader in a five-step, two-minute overview.</p>
      <div class="tour-actions">
        <button class="tour-primary" type="button" onclick={takeTour}>Take tour <ArrowRight size={15} /></button>
        <button class="tour-text" type="button" onclick={dismissIntro}>Explore on my own</button>
      </div>
    </aside>
  {/if}
</div>

{#if open && active}
  {#if bounds && !choosing}<div class="tour-spotlight" aria-hidden="true"
    style:top={`${bounds.top}px`} style:left={`${bounds.left}px`}
    style:width={`${bounds.width}px`} style:height={`${bounds.height}px`}></div>{/if}
  <section class="tour-panel" id="daiboon-guided-tour" aria-label="Guided tour" bind:this={panel}
    style:top={placement && !choosing && !tucked ? `${placement[1]}px` : undefined}
    style:left={placement && !choosing && !tucked ? `${placement[0]}px` : undefined}
    style:max-height={placement?.[2] && !choosing && !tucked ? `${placement[2]}px` : undefined}
    class:anchored={!!placement && !choosing && !tucked} class:tucked>
    {#if tucked}
      <button type="button" class="tour-text" aria-keyshortcuts="Escape" onclick={() => { tucked = false; void focusHeading(); }}>
        <Compass size={16} /> Return to tour {#if actionDone}<Check size={15} aria-label="Step ready" />{/if}
      </button>
    {:else}
    <div class="tour-top">
      <span><Compass size={16} aria-hidden="true" /> {choosing ? 'Daiboon tour' : active.chapter.label}</span>
      <button type="button" class="tour-icon" onclick={pause} aria-label="Pause tour" title="Pause tour" disabled={advancing}><X size={19} /></button>
    </div>
    {#if choosing}
      {#if chapterFinished}<p class="tour-complete"><Check size={15} aria-hidden="true" />{chapterFinished} complete</p>{/if}
      <h2 tabindex="-1" bind:this={heading}>Choose a chapter</h2>
      <div class="tour-chapters">
        {#each chapters as chapter (chapter.id)}
          <button type="button" onclick={() => start(chapter)}>
            <span><strong>{chapter.label}</strong><small>{chapter.summary}</small></span><ArrowRight size={15} />
          </button>
        {/each}
      </div>
      {#if !chapterFinished}<button type="button" class="tour-text" onclick={() => { choosing = false; void focusHeading(); }}><ArrowLeft size={15} /> Return to current step</button>
      {:else}<button type="button" class="tour-text" onclick={pause}>Explore on my own</button>{/if}
    {:else}
      <div class="tour-progress" aria-label={`Step ${active.index + 1} of ${active.chapter.steps.length}`}>
        <div class="tour-progress-track" aria-hidden="true">
          {#each active.chapter.steps as step, index (step.id)}<span class:progressed={index <= active.index}></span>{/each}
        </div>
        <span>{active.index + 1} / {active.chapter.steps.length}</span>
      </div>
      <h2 tabindex="-1" aria-describedby="daiboon-tour-description" bind:this={heading}>{active.step.title}</h2>
      <p class="tour-body" id="daiboon-tour-description">{active.step.body}</p>
      {#if rule.note}<p class="tour-note">{rule.note}</p>{/if}
      {#if error}<p class="tour-note" role="alert">{error}</p>{/if}
      {#if advancing}<p class="tour-note" role="status">Opening workspace…</p>
      {:else if !aligned}<button class="tour-target" type="button" onclick={() => go(marker, { replace: true })}><Compass size={15} /> Return to this step</button>
      {:else if target}
        <button class="tour-target" type="button" onclick={focusTarget}><Crosshair size={15} /> Focus {rule.label}</button>
        {#if rule.action && actionDone}<p class="tour-complete" role="status"><Check size={15} aria-hidden="true" /> {rule.completeLabel || 'Opened'}</p>{/if}
      {:else if loadingTarget}<p class="tour-note" role="status">Waiting for {rule.label}…</p>
      {:else}<p class="tour-note" role="status">{rule.fallback || `The ${rule.label} is currently unavailable.`}</p>{/if}
      {#if rule.extra}<a class="tour-extra" href={origins.issuer + rule.extra.href} target="_blank" rel="noopener noreferrer">{rule.extra.label} <ArrowUpRight size={14} /></a>{/if}
      <div class="tour-footer">
        <button class="tour-text tour-chapter-button" type="button" onclick={showChapters} disabled={advancing}><List size={15} /> Chapters</button>
        <div class="tour-actions">
          {#if active.index > 0}<button type="button" class="tour-icon" aria-label="Previous step" title="Previous step" onclick={() => navigateStep(-1)} disabled={advancing}><ArrowLeft size={18} /></button>{/if}
          <button class="tour-primary" type="button" onclick={() => navigateStep(1)} disabled={advancing}>
            {rule.action && !actionDone ? 'Skip step' : active.index === active.chapter.steps.length - 1 ? 'Finish chapter' : 'Next step'} <ArrowRight size={16} />
          </button>
        </div>
      </div>
    {/if}
    {/if}
  </section>
{/if}

<style>
  .tour-launcher { position: relative; display: flex; align-items: center; flex: none; }
  .launch-button, .tour-primary, .tour-text, .tour-target, .tour-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    min-block-size: 36px;
    border: 1px solid transparent;
    border-radius: 7px;
    font: 640 0.88rem/1.25 'Instrument Sans Variable', Arial, sans-serif;
    text-align: start;
  }
  .launch-button {
    padding: 7px 10px;
    background: var(--surface, #fffdf8);
    border-color: var(--line, #ded4c8);
    color: var(--accent, #8b3c1b);
    white-space: nowrap;
  }
  .launch-button:hover { border-color: var(--focus, #a4431b); }
  .tour-intro, .tour-panel {
    background: #312721;
    color: #fff7ed;
    border: 1px solid #604838;
    box-shadow: 0 18px 45px #25190f44, 0 2px 6px #25190f29;
    border-radius: 13px;
    font: 400 1rem/1.48 'Instrument Sans Variable', Arial, sans-serif;
    text-align: start;
    letter-spacing: normal;
  }
  .tour-intro {
    position: absolute;
    top: calc(100% + 12px);
    right: 0;
    z-index: 65;
    width: min(320px, calc(100vw - 28px));
    padding: 15px;
  }
  .tour-intro strong { display: block; font-size: 1.16rem; }
  .tour-intro p { margin: 4px 0 13px; }
  .tour-panel {
    position: fixed;
    bottom: 14px;
    right: 14px;
    z-index: 80;
    width: min(366px, calc(100% - 28px));
    max-height: calc(100dvh - 28px);
    overflow: auto;
    overscroll-behavior: contain;
    padding: 13px 16px 15px;
  }
  .tour-panel.anchored { bottom: auto; right: auto; }
  .tour-panel.tucked { width: auto; padding: 4px 7px; }
  .tour-top, .tour-progress, .tour-footer, .tour-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .tour-top, .tour-footer { justify-content: space-between; }
  .tour-actions, .tour-footer { flex-wrap: wrap; }
  .tour-top { color: #f4c5a4; font-weight: 660; font-size: 0.85rem; }
  .tour-top > span, .tour-complete { display: flex; gap: 7px; align-items: center; }
  .tour-progress { margin: 5px 0 9px; color: #f4c5a4; font: 0.72rem/1 var(--mono, monospace); }
  .tour-progress-track { flex: 1; display: flex; gap: 4px; }
  .tour-progress-track span { flex: 1; height: 3px; border-radius: 3px; background: #795d4c; }
  .tour-progress-track .progressed { background: #f4b38c; }
  .tour-panel h2 { margin: 6px 0 8px; color: #fff7ed; font: 400 1.94rem/1.04 var(--serif, Georgia, serif); }
  .tour-panel h2:focus { outline: none; }
  .tour-body { margin: 0 0 10px; color: #fae9dc; }
  .tour-note { margin: 6px 0; color: #f3c8a9; font-size: 0.86rem; }
  .tour-footer { position: sticky; bottom: -15px; background: #312721; border-top: 1px solid #71513f; padding-block: 11px 3px; margin-top: 12px; }
  .tour-primary { background: #f3c6a5; color: #322119; padding: 6px 10px; }
  .tour-primary:hover { background: #ffddc3; }
  .tour-text, .tour-target, .tour-icon { background: transparent; color: #fff7ed; padding: 6px 7px; }
  .tour-icon { min-inline-size: 36px; padding: 6px; }
  .tour-text:hover, .tour-icon:hover { background: #6a4937; }
  .tour-target { color: #ffe1cc; border-color: #9c7156; }
  .tour-target:hover { background: #5b4031; }
  .tour-extra { display: flex; align-items: center; gap: 5px; color: #ffd6b9; margin-top: 8px; font-size: 0.86rem; }
  .tour-complete { font-weight: 650; color: #cbe2af; font-size: 0.85rem; margin: 7px 0; }
  .tour-intro button:focus-visible, .tour-panel button:focus-visible, .tour-extra:focus-visible {
    outline: 2px solid #ffd7b5;
    outline-offset: 2px;
  }
  .tour-spotlight {
    position: fixed;
    z-index: 79;
    border-radius: 5px;
    box-shadow: 0 0 0 2px #f9e6d5, 0 0 0 4px #9b431f, 0 0 0 6px #f9e6d5;
    pointer-events: none;
  }
  .tour-chapters { display: grid; gap: 3px; margin: 11px 0; }
  .tour-chapters button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 11px;
    width: 100%;
    text-align: start;
    color: #fff7ed;
    background: #403129;
    border: 1px solid #6e5040;
    border-radius: 7px;
    padding: 7px 9px;
  }
  .tour-chapters button:hover { background: #5b4031; }
  .tour-chapters button strong, .tour-chapters button small { display: block; }
  .tour-chapters button small { color: #f1cdb6; font-size: 0.82rem; }
  .tour-chapters button :global(svg) { flex: none; }
  @media (max-width: 640px) {
    .tour-intro { position: fixed; top: auto; right: 14px; bottom: 14px; }
  }
</style>
