<script>
  import { onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import Layers from '@lucide/svelte/icons/layers';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import MarketMap from '#lib/demo/MarketMap.svelte';
  import EnvironmentPicker from '#lib/demo/EnvironmentPicker.svelte';
  import ActionReview from '#lib/demo/ActionReview.svelte';
  import MandatePanel from '#lib/demo/MandatePanel.svelte';
  import TradePanel from '#lib/demo/TradePanel.svelte';
  import Evidence from '#lib/demo/Evidence.svelte';
  import { demoRequest, readProviders, selectWalletNetwork, display, short } from '#lib/demo/client.js';
  import './workspace.css';
  const sections = [
    ['overview', 'Market', 'demo-overview-link'],
    ['issue', 'Commission', 'demo-issuer'],
    ['operations', 'Operations', 'demo-supplier'],
    ['trade', 'Trade', 'demo-trader'],
    ['activity', 'Receipts', 'demo-history'],
    ['finance', 'Recovery', 'demo-recovery'],
    ['integrations', 'Integrations', 'demo-integrations'],
  ];
  const personas = { issuer: 'Issuer', supplier: 'Supplier', standby: 'Standby supplier', trader: 'Trader' };
  let env = $derived(page.url.searchParams.get('env') || 'sepolia');
  let role = $derived(
    Object.hasOwn(personas, page.url.searchParams.get('role')) ? page.url.searchParams.get('role') : 'issuer',
  );
  let roleKey = $derived(role === 'supplier' ? 'operator' : role);
  let view = $derived(
    sections.some((s) => s[0] === page.url.searchParams.get('view'))
      ? page.url.searchParams.get('view')
      : 'overview',
  );
  let selected = $derived(page.url.searchParams.get('market') || '');
  let catalog = $state(null),
    data = $state(null),
    ready = $state(false),
    loading = $state(false),
    notice = $state(''),
    failure = $state(''),
    tick = $state(0);
  let networks = $state(false),
    identity = $state(false),
    providers = $state.raw([]),
    provider = $state.raw(null),
    wallet = $state(''),
    working = $state(false);
  let inspection = $state(''),
    ticket = $state(null),
    reviewError = $state('');
  let pending = $state(null);
  let market = $derived(
    data?.markets?.find((m) => m.id === selected) || (!selected ? data?.markets?.[0] : null),
  );
  let actor = $derived(data?.actor ?? ''),
    mode = $derived(wallet ? 'wallet' : 'demo');
  let context = $derived(env + '/' + role + '/' + wallet + '/' + selected),
    envLabel = $derived(data?.environment?.label ?? (env === 'sepolia' ? 'Base Sepolia' : 'Personal fork'));
  let run = 0;
  function recalled(key) {
    try {
      return JSON.parse(sessionStorage.getItem(key));
    } catch {
      return null;
    }
  }
  function remember(key, value) {
    try {
      if (value) sessionStorage.setItem(key, JSON.stringify(value));
      else sessionStorage.removeItem(key);
    } catch {}
  }
  function navigate(values) {
    const url = new URL(page.url);
    for (const [key, val] of Object.entries(values))
      if (val) url.searchParams.set(key, val);
      else url.searchParams.delete(key);
    return goto(url.pathname + url.search);
  }
  function go(view) {
    inspection = '';
    notice = '';
    return navigate({ view, tx: null });
  }
  function rememberMeeting() {
    try {
      sessionStorage.setItem('daiboon:meeting-return', location.pathname + location.search);
    } catch {}
  }
  async function reloadCatalog() {
    catalog = await demoRequest('catalog');
  }
  onMount(() => {
    let alive = true;
    const saved = recalled('daiboon:meeting-wallet');
    pending = recalled('daiboon:meeting-pending');
    const stop = readProviders((p) => {
      providers = [...providers, p];
      if (saved?.provider === p.id) {
        p.provider
          .request({ method: 'eth_accounts' })
          .then((accounts) => {
            if (
              alive &&
              !provider &&
              recalled('daiboon:meeting-wallet')?.provider === p.id &&
              accounts[0]?.toLowerCase() === saved.address.toLowerCase()
            ) {
              provider = p.provider;
              wallet = accounts[0];
            }
          })
          .catch(() => {});
      }
    });
    reloadCatalog()
      .then(() => {
        if (alive) ready = true;
      })
      .catch((e) => {
        if (alive) failure = e.message;
      });
    return () => {
      alive = false;
      stop();
    };
  });
  $effect(() => {
    const enabled = ready,
      e = env,
      r = roleKey,
      w = wallet,
      version = tick;
    if (!enabled) return;
    const controller = new AbortController(),
      n = ++run;
    untrack(() => {
      const previous = data;
      if (previous?.environment?.id !== e || !previous || previous.actor !== (w || previous.roles?.[r]))
        data = null;
    });
    loading = true;
    failure = '';
    demoRequest('state', { env: e, role: r, wallet: w || undefined }, controller.signal)
      .then((s) => {
        if (n === run) data = s;
      })
      .catch((err) => {
        if (n === run && !controller.signal.aborted) failure = err.message;
      })
      .finally(() => {
        if (n === run) loading = false;
      });
    return () => controller.abort();
  });
  $effect(() => {
    const c = context;
    untrack(() => {
      ticket = null;
      reviewError = '';
      notice = '';
      inspection = '';
    });
  });
  $effect(() => {
    const p = provider;
    if (!p?.on) return;
    const accountsChanged = (a) => {
      wallet = a?.[0] ?? '';
      if (!wallet) provider = null;
      remember(
        'daiboon:meeting-wallet',
        wallet ? { provider: providers.find((item) => item.provider === p)?.id, address: wallet } : null,
      );
    };
    const chainChanged = () => {
      ticket = null;
      reviewError = '';
    };
    p.on('accountsChanged', accountsChanged);
    p.on('chainChanged', chainChanged);
    return () => {
      p.removeListener?.('accountsChanged', accountsChanged);
      p.removeListener?.('chainChanged', chainChanged);
    };
  });
  async function connect(p) {
    try {
      failure = '';
      const a = await p.request({ method: 'eth_requestAccounts' });
      if (!a[0]) throw Error('Choose a wallet account.');
      await selectWalletNetwork(p, data.environment);
      provider = p;
      wallet = a[0];
      identity = false;
      remember('daiboon:meeting-wallet', {
        provider: providers.find((item) => item.provider === p)?.id,
        address: wallet,
      });
    } catch (e) {
      failure = e.message;
    }
  }
  async function changeRole(r) {
    identity = false;
    await navigate({
      role: r,
      view: r === 'issuer' ? 'overview' : r === 'trader' ? 'trade' : 'operations',
      tx: null,
    });
  }
  async function changeEnv(id) {
    networks = false;
    await navigate({ env: id, market: null, view: 'overview', tx: null });
    tick++;
  }
  function refresh() {
    if (ready) tick++;
    else
      reloadCatalog()
        .then(() => (ready = true))
        .catch((e) => (failure = e.message));
  }
  async function fundWallet() {
    if (working) return;
    if (env === 'sepolia') {
      await prepare('faucet');
      return;
    }
    working = true;
    try {
      await demoRequest('fund-fork', { env, market: market.id, wallet: actor });
      notice = 'Fork balances prepared for ' + short(actor) + '.';
      tick++;
    } catch (e) {
      failure = e.message;
    } finally {
      working = false;
    }
  }
  async function prepare(action, extra = {}, previous = null) {
    if (working) return;
    const at = context;
    working = true;
    failure = '';
    reviewError = '';
    try {
      if (wallet) await selectWalletNetwork(provider, data.environment);
      const req = {
        env,
        role: roleKey,
        mode,
        wallet: wallet || undefined,
        market: market.id,
        action,
        ...extra,
        previous,
      };
      const res = await demoRequest('prepare', req);
      if (at !== context) return;
      ticket = { ...res, req };
    } catch (e) {
      if (at === context) {
        if (ticket) reviewError = e.message;
        else failure = e.message;
      }
    } finally {
      working = false;
    }
  }
  async function confirm() {
    if (working || !ticket) return;
    const t = ticket,
      at = context;
    working = true;
    reviewError = '';
    try {
      let hash = t.hash;
      if (!hash && mode === 'wallet' && !t.outcome) {
        await selectWalletNetwork(provider, data.environment);
        const [account] = await provider.request({ method: 'eth_accounts' });
        if (account?.toLowerCase() !== wallet.toLowerCase())
          throw Error('Reconnect the wallet that reviewed this action.');
        if (at !== context || ticket?.id !== t.id) return;
        hash = await provider.request({ method: 'eth_sendTransaction', params: [t.prepared.transaction] });
        pending = { env, id: t.id, hash, market: t.req.market };
        remember('daiboon:meeting-pending', pending);
        if (at === context) ticket = { ...t, hash };
      }
      const outcome = await demoRequest('submit', { id: t.id, hash });
      if (pending?.id === t.id) {
        pending = null;
        remember('daiboon:meeting-pending', null);
      }
      if (at !== context) return;
      const more =
        outcome.stage === 'confirmed' &&
        !outcome.result?.market &&
        (['fund', 'accept', 'recover', 'proposeStandby', 'issue'].includes(t.req.action) ||
          t.prepared.phase === 'approve');
      ticket = { ...t, outcome, hash: outcome.hash, more };
      if (outcome.stage === 'confirmed') {
        tick++;
        if (outcome.result?.market)
          notice =
            'New market commissioned. Open ' + outcome.result.market.symbol + ' in the market selector.';
      }
    } catch (e) {
      if (at === context) reviewError = e.message;
    } finally {
      working = false;
    }
  }
  function nextStep() {
    const t = ticket;
    return prepare(t.req.action, {}, t.id);
  }
  async function retry(id, hash) {
    try {
      const res = await demoRequest('submit', { id, hash });
      if (pending?.id === id) {
        pending = null;
        remember('daiboon:meeting-pending', null);
      }
      notice = res.stage === 'confirmed' ? 'Transaction confirmed.' : 'Transaction status · ' + res.stage;
      tick++;
    } catch (e) {
      failure = e.message;
    }
  }
  function resume(row) {
    if (row.actor?.toLowerCase() !== actor?.toLowerCase()) {
      failure = 'Choose the signing wallet for this record before continuing.';
      return;
    }
    return prepare(row.action, {}, row.id);
  }
  async function showReceipt() {
    const hash = ticket.outcome.hash;
    ticket = null;
    await navigate({ view: 'activity', tx: hash });
  }
  let detail = $derived(
    market
      ? {
          issuer: ['Issuer', market.issuer, 'Owns the vault inventory and can replace the active supplier.'],
          vault: [
            'Issuer vault',
            market.contracts.vault.address,
            'Holds idle inventory and owns the market’s liquidity positions.',
          ],
          pool: [
            'Uniswap v4 pool',
            market.poolId,
            'Every swap on this pool passes through its registered hook.',
          ],
          operator: [
            'Operating wallet',
            market.vault.operator,
            'Can manage positions and the LP fee within the signed mandate.',
          ],
          escrow: [
            'Service escrow',
            market.escrow,
            'Holds provider compensation separately from the issuer’s market inventory.',
          ],
        }[inspection]
      : null,
  );
</script>

<svelte:head><title>Daiboon · Market workspace</title></svelte:head>
<div class="demo-desk">
  <header class="demo-bar">
    <a href="/demo" class="demo-brand"><span><Layers size={22} /></span>Daiboon</a><i></i><span
      class="workspace-name">Market workspace</span
    >
    <div class="toolbar">
      <a href="/desk/portfolio" onclick={rememberMeeting}>Portfolio</a>
      <a href="/dashboard">Dashboard</a>
      <div id="demo-tour-entry"></div>
      <button data-tour="demo-environment" onclick={() => (networks = true)} disabled={!catalog}
        ><b class="signal"></b>{envLabel}<ChevronDown size={14} /></button
      >
      <button aria-expanded={identity} onclick={() => (identity = !identity)}
        >{wallet ? short(wallet) : 'Prepared account'}<ChevronDown size={14} /></button
      >
    </div>
  </header>
  {#if identity}<section class="identity" aria-label="Signing account">
      <h2>Signing account</h2>
      <p>{wallet ? 'Connected wallet' : 'Host-prepared ' + personas[role].toLowerCase()} · {short(actor)}</p>
      {#if wallet}<button
          onclick={() => {
            provider = null;
            wallet = '';
            identity = false;
            remember('daiboon:meeting-wallet', null);
          }}>Use prepared account</button
        >
      {:else if providers.length}{#each providers as p}<button
            disabled={!data}
            onclick={() => connect(p.provider)}>Connect {p.name}</button
          >{/each}
      {:else}<p>
          Open this page in a desktop browser with an Ethereum wallet extension to use your own account.
        </p>{/if}
      {#if market}<button disabled={working} onclick={fundWallet}
          >{env === 'sepolia' ? 'Review test token mint' : 'Prepare fork balances'}</button
        >{/if}<button onclick={() => (identity = false)}>Close</button>
    </section>{/if}
  <main id="demo-main" tabindex="-1">
    <div class="mast">
      <div>
        <span class="eyeline"
          ><i></i>{env === 'sepolia' ? 'Live testnet' : 'Local mainnet fork'} · {envLabel}</span
        >
        <h1>{market ? market.symbol + ' / ' + market.quoteSymbol : 'Market workspace'}</h1>
        <p>{market?.name ?? 'Issuer-funded Uniswap v4 markets'}{market ? ' · ' + market.stage : ''}</p>
      </div>
      <div class="selectors">
        <label
          >Workspace role<select value={role} onchange={(e) => changeRole(e.currentTarget.value)}
            >{#each Object.entries(personas) as [id, label]}<option value={id}>{label}</option>{/each}</select
          ></label
        >
        <label
          >Market<select
            data-tour="demo-market"
            value={market?.id ?? ''}
            onchange={(e) => navigate({ market: e.currentTarget.value, tx: null })}
            >{#if !market}<option value="">Select market</option>{/if}{#each data?.markets ?? [] as m}<option
                value={m.id}>{m.symbol} / {m.quoteSymbol}</option
              >{/each}</select
          ></label
        >
      </div>
    </div>
    <nav class="sections" aria-label="Market tasks">
      {#each sections as [key, label, anchor]}<button
          data-tour={anchor}
          class:current={view === key}
          aria-current={view === key ? 'page' : undefined}
          onclick={() => go(key)}>{label}</button
        >{/each}
    </nav>
    {#if failure}<div class="message" role="alert">
        {failure} <button onclick={refresh}>Refresh</button>
      </div>{/if}
    {#if notice}<p class="message" role="status">{notice}</p>{/if}
    {#if !ticket && pending?.env === env}<div class="message">
        Your wallet submitted {short(pending.hash)}.
        <button onclick={() => retry(pending.id, pending.hash)}>Check transaction</button>
      </div>{/if}
    {#if working && !ticket}<p role="status">Preparing the next step…</p>{/if}
    {#if !market}<section class="panel">
        <h2>
          {loading || !ready
            ? 'Opening the market…'
            : selected
              ? 'Market unavailable in this environment'
              : 'Choose a market'}
        </h2>
        <p>
          {loading || !ready
            ? 'Reading the deployment and its onchain state.'
            : 'Open a prepared environment to continue.'}
        </p>
        <button onclick={() => (networks = true)} disabled={!catalog}>Choose environment</button
        >{#if selected}<button onclick={() => navigate({ market: null })}>Open first market</button>{/if}
      </section>
    {:else}
      {#if view === 'overview'}
        <div class="overview" data-tour="demo-overview">
          <div>
            <MarketMap {market} onInspect={(k) => (inspection = k)} />{#if detail}<section
                class="node-detail"
              >
                <h3>{detail[0]}</h3>
                <p>{detail[2]}</p>
                <code>{detail[1]}</code>
              </section>{/if}
          </div>
          <aside class="mandate">
            <small>Issuer mandate</small>
            <h2>How much can leave the pool?</h2>
            <strong
              >{display(market.policy.remainingAllowance, market.quoteDecimals, 4)}
              <em>{market.quoteSymbol}</em></strong
            >
            <p>Remaining quote outflow</p>
            <div class="meter">
              <i
                style:width={(BigInt(market.policy.budget) > 0n
                  ? Number((BigInt(market.policy.remainingAllowance) * 100n) / BigInt(market.policy.budget))
                  : 0) + '%'}
              ></i>
            </div>
            <dl>
              <div>
                <dt>Budget</dt>
                <dd>{display(market.policy.budget, market.quoteDecimals)}</dd>
              </div>
              <div>
                <dt>Signed net outflow</dt>
                <dd>{display(market.policy.netOutflow, market.quoteDecimals)}</dd>
              </div>
              <div>
                <dt>Active LP fee</dt>
                <dd>{market.pool.lpFee / 10000}%</dd>
              </div>
            </dl>
            <button onclick={() => go('trade')}>Price an order <ArrowUpRight size={15} /></button>
          </aside>
        </div>
        <div class="journeys">
          {#each [['issue', 'Issuer', 'Commission a market', 'Set the inventory, service terms and outflow cap.'], ['operations', 'Supplier', 'Review authority', 'Inspect an offer, manage a position or claim payment.'], ['trade', 'Trader', 'Get a quote', 'Check the proceeds and follow a trade to its receipt.']] as j}<button
              onclick={() => {
                if (j[0] === 'issue') navigate({ role: 'issuer', view: 'issue' });
                else changeRole(j[0] === 'trade' ? 'trader' : 'supplier');
              }}
              ><small>{j[1]}</small>
              <h3>{j[2]} ↗</h3>
              <p>{j[3]}</p></button
            >{/each}
        </div>
      {:else if view === 'activity'}<Evidence {data} {market} {env} onRetry={retry} onContinue={resume} />
      {:else if view === 'integrations'}<section class="panel" data-tour="demo-integrations-panel">
          <small>V14 integration evidence</small>
          <h2>Which records belong to this market?</h2>
          <p>
            The active deployment verifies its PoolManager, issuer vault, hook and escrow against the manifest
            at the recorded chain anchor.
          </p>
          <dl class="facts">
            <div>
              <dt>Registered hook</dt>
              <dd>{short(market.hook)}</dd>
            </div>
            <div>
              <dt>Network</dt>
              <dd>{envLabel} · {data.environment.chainId}</dd>
            </div>
          </dl>
          <button onclick={() => go('activity')}>Inspect deployment receipts</button>
          <hr />
          <h3>Local reference workspace</h3>
          <p>
            Explore Safe approvals, Flaunch and Doppler position rights, and external route observations in
            the archived integration record.
          </p>
          <a href="/desk/integrations" onclick={rememberMeeting}>Open integration reference ↗</a>
        </section>
      {:else}{#key context + ':' + view}{#if view === 'trade'}<TradePanel
              {market}
              {env}
              {actor}
              onPrepare={prepare}
            />{:else}<MandatePanel
              {market}
              {view}
              {env}
              {actor}
              {role}
              {mode}
              roles={data.roles}
              onPrepare={prepare}
              onEnvironment={() => (networks = true)}
              onRole={changeRole}
              onFund={fundWallet}
            />{/if}{/key}{/if}
      <footer>
        <span
          >Chain {data.environment.chainId} · Block {market.blockNumber.toLocaleString()} · {short(
            actor,
          )}</span
        ><button onclick={refresh} disabled={loading}>{loading ? 'Reading chain…' : 'Refresh state'}</button>
      </footer>
    {/if}
  </main>
  {#if networks && catalog}<EnvironmentPicker
      {catalog}
      current={env}
      onSelect={changeEnv}
      onReload={reloadCatalog}
      onMarket={(id) => navigate({ market: id })}
      onClose={() => (networks = false)}
    />{/if}
  {#if ticket}<ActionReview
      {ticket}
      {market}
      context={envLabel + ' · ' + (wallet ? 'Connected wallet' : personas[role])}
      onClose={() => (ticket = null)}
      onConfirm={confirm}
      onNext={nextStep}
      onEvidence={showReceipt}
      busy={working}
      error={reviewError}
    />{/if}
</div>
