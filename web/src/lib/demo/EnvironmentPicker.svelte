<script>
  import {onMount, tick} from 'svelte';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import FlaskConical from '@lucide/svelte/icons/flask-conical';
  import Globe from '@lucide/svelte/icons/globe';
  import Plus from '@lucide/svelte/icons/plus';
  import X from '@lucide/svelte/icons/x';
  import {demoRequest} from './client.js';

  let {catalog, current, onSelect, onReload, onMarket, onClose} = $props();
  let dialog = $state();
  let form = $state();
  let heading = $state();
  let screen = $state('pick');
  let intent = $state('create');
  let target = $state(null);
  let network = $state('');
  let preset = $state('');
  let fields = $state({});
  let reviewed = $state(null);
  let busy = $state('');
  let error = $state('');
  let controller;

  let networks = $derived(catalog?.presets ?? []);
  let instances = $derived(catalog?.instances ?? []);
  let currentId = $derived(typeof current === 'string' ? current : current?.id ?? 'sepolia');
  let selectedFork = $derived(instances.find(item => item.id === currentId));
  let profile = $derived(networks.find(item => item.id === network));
  let custom = $derived(preset === 'custom');
  let request = $derived({
    ...(intent === 'add' ? {env: target} : {network}),
    ...(custom ? {baseToken: fields.baseToken, quoteToken: fields.quoteToken} : {preset}),
    ...Object.fromEntries(['label', 'name', 'openingPrice', 'assetAmount', 'quoteAmount', 'serviceBudget', 'flowBudget']
      .filter(key => fields[key]?.trim()).map(key => [key, fields[key].trim()])),
  });
  let requestKey = $derived(JSON.stringify(request));
  let preview = $derived(reviewed?.key === requestKey ? reviewed.data : null);

  const forkReady = item => item?.status === 'ready' || item?.running === true;
  const blockLabel = block => Number(block).toLocaleString('en-US');
  const tokenAddressPattern = '0x[0-9a-fA-F]{40}';

  onMount(() => {
    controller = new AbortController();
    dialog.showModal();
    return () => {
      controller.abort();
      if (dialog?.open) dialog.close();
    };
  });

  function close() {
    dialog.close();
  }

  async function showPicker() {
    error = '';
    screen = 'pick';
    await tick();
    heading.focus();
  }

  async function edit(kind, fork) {
    intent = kind;
    target = fork?.id ?? null;
    fields = {label: '', name: '', baseToken: '', quoteToken: '', openingPrice: '', assetAmount: '',
      quoteAmount: '', serviceBudget: '', flowBudget: ''};
    reviewed = null;
    error = '';
    chooseNetwork(fork?.network ?? networks[0]?.id ?? '');
    screen = 'edit';
    await tick();
    heading.focus();
  }

  function chooseNetwork(id) {
    network = id;
    preset = networks.find(item => item.id === id)?.presets[0]?.id ?? 'custom';
  }

  async function perform(label, task) {
    if (busy) return;
    busy = label;
    error = '';
    try { await task(); }
    catch (cause) {
      if (!controller.signal.aborted) error = cause.message || 'The environment could not complete this action.';
    } finally { busy = ''; }
  }

  async function jobResult(response) {
    if (!response.job) return response;
    const end = Date.now() + 5 * 60 * 1000;
    while (Date.now() < end && !controller.signal.aborted) {
      const state = await demoRequest('job', {job: response.job}, controller.signal);
      if (state.status === 'ready') return state.result;
      if (state.status === 'failed') throw new Error(state.message || 'Fork preparation failed.');
      await new Promise(resolve => setTimeout(resolve, 900));
    }
    if (!controller.signal.aborted) throw new Error('Preparation is still running. Reopen the picker to check the fork.');
  }

  async function openEnvironment(id, marketId) {
    if (controller.signal.aborted) return;
    await onSelect(id);
    if (marketId) await onMarket(marketId);
    if (!controller.signal.aborted) close();
  }

  function useFork(fork) {
    const marketId = fork.markets?.[0]?.id;
    if (forkReady(fork)) {
      return perform('Opening fork', () => openEnvironment(fork.id, marketId));
    }
    return perform('Resuming fork', async () => {
      await jobResult(await demoRequest('resume-fork', {env: fork.id}, controller.signal));
      await onReload();
      await openEnvironment(fork.id, marketId);
    });
  }

  function stopFork(fork) {
    return perform('Saving fork', async () => {
      await demoRequest('stop-fork', {env: fork.id}, controller.signal);
      if (currentId === fork.id) await onSelect('sepolia');
      await onReload();
    });
  }

  function review(event) {
    event.preventDefault();
    const key = requestKey;
    return perform('Checking token contracts and opening price', async () => {
      const data = await demoRequest('preview-market', request, controller.signal);
      reviewed = {key, data};
    });
  }

  function save() {
    if (custom && !preview || !form.reportValidity()) return;
    return perform(intent === 'add' ? 'Funding the new market' : 'Starting the fork and funding its first market', async () => {
      const action = intent === 'add' ? 'add-market' : 'create-fork';
      const result = await jobResult(await demoRequest(action, request, controller.signal));
      if (controller.signal.aborted) return;
      await onReload();
      await openEnvironment(result.id ?? target, result.marketId ?? result.markets?.at(-1)?.id);
    });
  }
</script>

<dialog bind:this={dialog} onclose={onClose} aria-labelledby="environment-picker-title" class="environment-picker">
  <header class="dialog-head">
    <div>
      {#if screen === 'edit'}
        <button class="text-button back" type="button" onclick={showPicker} disabled={!!busy}><ArrowLeft size={16}/> Environments</button>
      {/if}
      <h2 id="environment-picker-title" tabindex="-1" bind:this={heading}>
        {screen === 'pick' ? 'Choose an environment' : intent === 'add' ? 'Add a fork market' : 'Create a fork'}
      </h2>
    </div>
    <button class="dismiss" type="button" onclick={close} aria-label="Close environments"><X size={21}/></button>
  </header>

  <div class="dialog-body">
    {#if screen === 'pick'}
      <div class="environment-row">
        <div class="network-icon"><Globe size={21}/></div>
        <div class="environment-copy">
          <strong>Base Sepolia</strong>
          <span>Public testnet · Shared demonstration market</span>
        </div>
        {#if currentId === 'sepolia'}
          <span class="status current">Current</span>
        {:else}
          <button class="secondary" type="button" disabled={!!busy}
            onclick={() => perform('Opening Base Sepolia', () => openEnvironment('sepolia'))}>Open <ArrowRight size={16}/></button>
        {/if}
      </div>

      <section class="saved" aria-labelledby="saved-forks-title">
        <div class="section-head">
          <h3 id="saved-forks-title">Saved forks</h3>
          <button class="primary" type="button" disabled={!!busy || !networks.length} onclick={() => edit('create')}>
            <Plus size={16}/> New fork
          </button>
        </div>
        {#if !instances.length}
          <p class="empty">A Base or Unichain fork starts from a fixed public block and uses local balances and a separate wallet chain ID.</p>
        {/if}
        {#each instances as instance (instance.id)}
          <div class="environment-row">
            <div class="network-icon"><FlaskConical size={21}/></div>
            <div class="environment-copy">
              <strong>{instance.label}</strong>
              <span>{instance.name ?? (instance.network === 'base' ? 'Base' : 'Unichain')} · Block {blockLabel(instance.pin.number)} · Wallet chain {instance.chainId}</span>
            </div>
            {#if instance.id === currentId && forkReady(instance)}
              <span class="status current">Current</span>
            {:else if forkReady(instance)}
              <button class="secondary" type="button" aria-label={'Open ' + instance.label} disabled={!!busy}
                onclick={() => useFork(instance)}>Open <ArrowRight size={16}/></button>
            {:else}
              <button class="secondary" type="button" aria-label={'Resume ' + instance.label} disabled={!!busy}
                onclick={() => useFork(instance)}>Resume <ArrowRight size={16}/></button>
            {/if}
            {#if forkReady(instance)}
              <button class="text-button" type="button" aria-label={'Stop ' + instance.label} disabled={!!busy}
                onclick={() => stopFork(instance)}>Stop</button>
            {/if}
          </div>
        {/each}
      </section>

      {#if forkReady(selectedFork)}
        <section class="saved" aria-labelledby="fork-markets-title">
          <div class="section-head">
            <h3 id="fork-markets-title">Markets on {selectedFork.label}</h3>
            <button class="secondary" type="button" disabled={!!busy} onclick={() => edit('add', selectedFork)}>
              <Plus size={16}/> Add market
            </button>
          </div>
          {#each selectedFork.markets ?? [] as market (market.id)}
            <button class="market-row" type="button" disabled={!!busy}
              onclick={() => perform('Opening market', () => openEnvironment(selectedFork.id, market.id))}>
              <span>{market.name ?? `${market.symbol} / ${market.quoteSymbol}`}</span>
              <ArrowRight size={16}/>
            </button>
          {/each}
        </section>
      {/if}
    {:else}
      <form bind:this={form} onsubmit={review}>
        <fieldset disabled={!!busy}>
          {#if intent === 'create'}
            <div class="fields split">
              <label>Source network
                <select value={network} onchange={event => chooseNetwork(event.currentTarget.value)} required>
                  {#each networks as option (option.id)}
                    <option value={option.id}>{option.name}</option>
                  {/each}
                </select>
              </label>
              <label>Fork label <span class="optional">Optional</span>
                <input bind:value={fields.label} maxlength="70" placeholder={profile ? profile.name + ' rehearsal' : ''}/>
              </label>
            </div>
          {/if}

          <label>Market pair
            <select bind:value={preset} required>
              {#each profile?.presets ?? [] as option (option.id)}
                <option value={option.id}>{option.label}</option>
              {/each}
              <option value="custom">Custom ERC-20 pair</option>
            </select>
          </label>
          {#if profile}
            <p class="hint">{profile.name} · Source block {blockLabel(profile.pin.number)} · Local balances</p>
          {/if}

          {#if custom}
            <div class="fields split">
              <label>Asset contract address
                <input bind:value={fields.baseToken} pattern={tokenAddressPattern} maxlength="42" placeholder="0x…" spellcheck="false" required/>
              </label>
              <label>Quote contract address
                <input bind:value={fields.quoteToken} pattern={tokenAddressPattern} maxlength="42" placeholder="0x…" spellcheck="false" required/>
              </label>
            </div>
          {/if}

          <label>Opening price <span class="optional">Optional</span>
            <input bind:value={fields.openingPrice} inputmode="decimal" pattern="[0-9]+([.][0-9]+)?" maxlength="50"
              placeholder="Use the pinned reference quote" aria-describedby="opening-price-unit"/>
          </label>
          <p class="hint" id="opening-price-unit">Enter quote tokens per asset token when choosing an explicit price.</p>

          <details>
            <summary>Adjust market name and capital</summary>
            <label>Market name
              <input bind:value={fields.name} minlength="2" maxlength="60" placeholder="Use the pair name"/>
            </label>
            <div class="fields split">
              <label>Asset inventory <input bind:value={fields.assetAmount} inputmode="decimal" pattern="[0-9]+([.][0-9]+)?" maxlength="50" placeholder="Balance to the opening price"/></label>
              <label>Quote inventory <input bind:value={fields.quoteAmount} inputmode="decimal" pattern="[0-9]+([.][0-9]+)?" maxlength="50" placeholder="Use the pair default"/></label>
              <label>Service compensation <input bind:value={fields.serviceBudget} inputmode="decimal" pattern="[0-9]+([.][0-9]+)?" maxlength="50" placeholder="1% of quote inventory"/></label>
              <label>Quote outflow cap <input bind:value={fields.flowBudget} inputmode="decimal" pattern="[0-9]+([.][0-9]+)?" maxlength="50" placeholder="20% of quote inventory"/></label>
            </div>
          </details>
        </fieldset>

        {#if preview}
          <section class="review" aria-label="Market preview">
            <h3>{preview.name}</h3>
            <dl>
              <div><dt>Asset token</dt><dd>{preview.asset.symbol} · {preview.asset.decimals} decimals</dd></div>
              <div><dt>Quote token</dt><dd>{preview.quote.symbol} · {preview.quote.decimals} decimals</dd></div>
              <div><dt>Opening price</dt><dd>{preview.price} {preview.quote.symbol} per {preview.asset.symbol}</dd></div>
              <div><dt>Price basis</dt><dd>{preview.priceSource === 'explicit' ? 'Your explicit price' : 'Pinned venue quote'}</dd></div>
              <div><dt>Asset inventory</dt><dd>{preview.capital.asset} {preview.asset.symbol}</dd></div>
              <div><dt>Quote inventory</dt><dd>{preview.capital.quote} {preview.quote.symbol}</dd></div>
              <div><dt>Service escrow</dt><dd>{preview.capital.service} {preview.quote.symbol}</dd></div>
              <div><dt>Full quote funding</dt><dd>{preview.capital.totalQuote} {preview.quote.symbol}</dd></div>
            </dl>
            {#if preview.reference}
              <p>{preview.reference.venue} returned {preview.reference.price} {preview.quote.symbol} per {preview.asset.symbol} at block {blockLabel(preview.reference.block)}.</p>
            {:else}
              <p>No direct venue returned a quote at the source block. Launch uses the explicit price above.</p>
            {/if}
          </section>
        {/if}

        <div class="form-actions">
          <button class="secondary" type="submit" disabled={!!busy}>Preview market</button>
          <button class="primary" type="button" disabled={!!busy || (custom && !preview)} onclick={save}>
            {intent === 'add' ? 'Fund new market' : 'Create and fund fork'} <ArrowRight size={16}/>
          </button>
        </div>
      </form>
    {/if}

    {#if busy}<p class="feedback" role="status">{busy}…</p>{/if}
    {#if error}<p class="feedback error" role="alert">{error}</p>{/if}
  </div>
</dialog>

<style>
  .environment-picker {
    max-height: calc(100dvh - 3rem);
    width: min(44rem, calc(100% - 2rem));
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 12px;
    color: var(--ink);
    background: var(--surface);
    box-shadow: 0 18px 72px #2d241d33;
    overflow: auto;
  }
  .environment-picker::backdrop { background: #2d241d70; }
  .dialog-head { display: flex; justify-content: space-between; gap: 1rem; padding: 1.25rem 1.5rem 0.95rem; border-bottom: 1px solid var(--line); }
  h2, h3, p { margin: 0; }
  h2 { font: 2.35rem/1.05 var(--serif); }
  h3 { font-size: 1.04rem; font-weight: 720; }
  .dialog-body { padding: 1.3rem 1.5rem 1.5rem; }
  .dismiss, .text-button { color: var(--ink); background: transparent; border: 0; }
  .dismiss { align-self: flex-start; padding: 0.4rem; display: grid; place-items: center; border-radius: 5px; }
  .dismiss:hover, .text-button:hover { background: var(--accent-pale); }
  .text-button { border-radius: 5px; padding: 0.44rem 0.58rem; color: var(--accent); font-weight: 650; }
  .back { display: inline-flex; align-items: center; gap: 0.38rem; margin: -0.25rem 0 0.32rem -0.58rem; }
  .environment-row { display: flex; align-items: center; gap: 0.66rem; min-height: 4.1rem; min-width: 0; padding: 0.62rem; border: 1px solid var(--line); border-radius: 7px; }
  .environment-row + .environment-row { margin-top: 0.45rem; }
  .network-icon { display: grid; place-items: center; color: var(--accent); border-radius: 6px; background: var(--accent-pale); width: 2.55rem; height: 2.55rem; flex: 0 0 auto; }
  .environment-copy { display: grid; gap: 0.12rem; min-width: 0; flex: 1; overflow-wrap: anywhere; }
  .environment-copy span, .hint, .empty { color: var(--muted); font-size: 0.86rem; }
  .status { color: var(--muted); border: 1px solid var(--line); padding: 0.2rem 0.55rem; border-radius: 999px; font-size: 0.78rem; }
  .status.current { color: var(--accent); background: var(--accent-pale); border-color: transparent; }
  .saved { margin-top: 1.2rem; }
  .section-head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 0.55rem; }
  .empty { padding: 0.65rem 0; }
  .primary, .secondary, .market-row { display: inline-flex; align-items: center; justify-content: center; gap: 0.45rem; min-height: 2.25rem; padding: 0.35rem 0.6rem; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); color: var(--ink); font-weight: 650; }
  .primary { color: var(--surface); background: var(--forest); border-color: var(--forest); }
  .primary:hover:not(:disabled) { background: var(--accent); border-color: var(--accent); }
  .secondary:hover:not(:disabled), .market-row:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
  .market-row { display: flex; width: 100%; justify-content: space-between; text-align: left; margin: 0.3rem 0; }
  form, fieldset { display: grid; gap: 0.7rem; }
  fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
  label { display: block; min-width: 0; font-weight: 650; }
  input, select { width: 100%; min-height: 2.5rem; margin-top: 0.32rem; padding: 0.45rem 0.54rem; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); color: var(--ink); }
  .optional { padding-left: 0.25rem; color: var(--muted); font-size: 0.8rem; font-weight: 400; }
  .hint { margin-top: -0.5rem; }
  .fields { display: grid; gap: 0.7rem; }
  .split { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  details { border: 1px solid var(--line); border-radius: 6px; padding: 0.55rem 0.7rem; }
  summary { cursor: pointer; font-weight: 650; }
  details[open] summary, details > label { margin-bottom: 0.55rem; }
  .review { padding: 0.85rem; border: 1px solid var(--line); border-radius: 6px; background: var(--paper); }
  .review dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.6rem; margin: 0.6rem 0; }
  .review dt, .review p { color: var(--muted); font-size: 0.85rem; }
  .review dd { margin: 0; overflow-wrap: anywhere; font-weight: 650; }
  .form-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0.55rem; }
  .feedback { margin-top: 0.8rem; color: var(--muted); }
  .error { color: #982f23; }
  @media (max-width: 510px) {
    .dialog-head, .dialog-body { padding-left: 1rem; padding-right: 1rem; }
    .split { grid-template-columns: 1fr; }
    .environment-row { gap: 0.4rem; }
    .environment-row .network-icon { display: none; }
  }
</style>
