<script>
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { textDate, url } from '#lib/desk/client.js';
  import EvidencePath from './EvidencePath.svelte';
  import Record from './Record.svelte';
  import { actions, changeFields, policyFields, sections, workspaceActions } from './base-actions.js';
  import { api } from './http.js';
  import { externalPoolQuoteToken, tokenAmount } from './integration-evidence.mjs';
  import { RequestTracker } from './fork-requests.mjs';
  const prefix = 'lab/base/';
  let status = $state(null),
    workspace = $state(null),
    marketId = $state(''),
    section = $state('setup'),
    action = $state('prepare'),
    values = $state({}),
    message = $state(''),
    busy = $state(false),
    pending = $state(null),
    latest = $state(null);
  let tracker, active = true;
  let requestedProfile = $state('');
  let policy = $state({}),
    changes = $state([]);
  let observation = $derived(workspace?.observation?.state?.result || workspace?.observation?.state || {}),
    markets = $derived(observation.markets || []),
    market = $derived(markets.find((m) => m.id === marketId));
  let proposals = $derived(market?.proposals || []);
  const quote = $derived(externalPoolQuoteToken(market?.protocol, market?.tokens));
  const currentActor = $derived(
    ({
      'awaiting-curator': 'Curator',
      'awaiting-service': 'Issuer',
      'awaiting-operator': 'Appointed providers',
      'awaiting-start': 'Issuer',
      paused: 'Issuer',
      'service-cancelled': 'Issuer and payees',
      'service-expired': 'Issuer and payees',
      'service-unavailable': 'Issuer',
      operating: 'Active operator',
    })[market?.phase] || 'Issuer',
  );
  async function load() {
    const [s, w] = await Promise.all([api(prefix + 'status'), api(prefix + 'workspace')]);
    status = s;
    workspace = w;
    if (!marketId && markets.length) {
      marketId = requestedProfile ? (markets.find((entry) => entry.protocol === requestedProfile)?.id || '') : markets[0].id;
      choose(action);
    }
  }
  function signatureFor(id) {
    return (
      workspace?.proposals?.find((p) => p.id === id)?.signature ||
      workspace?.jobs?.map((x) => x.result?.result).find((x) => x?.proposalId === id && x.signature)
        ?.signature ||
      ''
    );
  }
  function choose(key) {
    action = key;
    const p = proposals.at(-1);
    const proposalId = p?.id || p?.planId;
    values = Object.fromEntries(
      actions[key].fields.map(([k, , initial]) => [
        k,
        k === 'proposalId'
          ? proposalId || ''
          : k === 'signature'
            ? signatureFor(proposalId)
            : Array.isArray(initial)
              ? initial[0]
              : initial,
      ]),
    );
    if (key === 'plan') {
      values.role = market?.operatorRole || 'operator';
      values.mode = market?.positions?.length ? 'rebalance' : 'open';
    }
    if (key === 'adopt' && requestedProfile) values.protocol = requestedProfile;
    policy = {};
    changes = [];
  }
  function addChange() {
    const spacing = market?.poolKey?.tickSpacing || 1;
    const tick = Math.floor((market?.pool?.tick || 0) / spacing) * spacing;
    changes.push({
      lower: tick - spacing,
      upper: tick + spacing,
      liquidityDelta: '1000000000000',
      maxSpend0: '0',
      maxSpend1: '0',
      minReceive0: '0',
      minReceive1: '0',
    });
  }
  function tab(key) {
    section = key;
    choose(sections[key][0]);
  }
  async function watch(job) {
    latest = job;
    while (active && ['queued', 'running'].includes(latest.status)) {
      await new Promise((r) => setTimeout(r, 700));
      if (!active) return;
      const record = await api(prefix + 'jobs/' + job.id);
      latest = tracker.remember(record.job);
    }
    if (!active) return;
    tracker.acknowledge(latest);
    pending = null;
    if (latest.status !== 'succeeded') message = latest.error?.message || 'This job requires review.';
    if (latest.action === 'adopt') marketId = latest.result?.result?.marketId || marketId;
    await load();
    if (latest.action === 'plan' && latest.status === 'succeeded') choose('plan');
  }
  async function run(fn) {
    if (busy) return;
    busy = true;
    message = '';
    try {
      await fn();
    } catch (e) {
      message = e.message;
    } finally {
      pending = tracker?.pending;
      busy = false;
    }
  }
  async function submit() {
    await run(async () => {
      const params = { ...values };
      for (const [k, , , type] of actions[action].fields) {
        if (type === 'boolean') params[k] = params[k] === 'true';
        else if (type === 'number') params[k] = Number(params[k]);
        else if (type === 'optional' && !params[k]?.trim()) delete params[k];
      }
      if (action === 'adopt') {
        params.policy = Object.fromEntries(
          policyFields
            .filter(([key]) => policy[key] != null && policy[key] !== '')
            .map(([key, , type]) => [key, type === 'number' ? Number(policy[key]) : policy[key].trim()]),
        );
      }
      if (action === 'plan') {
        if (params.mode === 'custom') {
          if (!changes.length) throw Error('Add at least one position change for the external strategy.');
          delete params.liquidity;
          params.strategy = 'external';
          params.changes = changes.map((change) =>
            Object.fromEntries(
              changeFields.map(([key, , type]) => [
                key,
                type === 'number' ? Number(change[key]) : change[key].trim(),
              ]),
            ),
          );
        } else if (params.mode === 'collect') delete params.liquidity;
      }
      const req = { requestId: 'desk_' + crypto.randomUUID(), action, params };
      if (!workspaceActions.has(action)) {
        if (!marketId) throw Error('Select an existing mandate first.');
        req.marketId = marketId;
      }
      const sent = await tracker.submit(req, { workspaceId: status.workspaceId, token: status.csrfToken });
      pending = tracker.pending;
      await watch(sent.job);
    });
  }
  async function recover(redeliver) {
    await run(async () => {
      const job = redeliver
        ? (await tracker.deliver({ workspaceId: status.workspaceId, token: status.csrfToken })).job
        : await tracker.lookup(status.workspaceId);
      if (!job) throw Error('This request has no retained job yet. You can deliver its original inputs.');
      await watch(job);
    });
  }
  function archivePending() {
    return run(async () => {
      tracker.archiveForDifferentWorkspace(status.workspaceId);
      message = 'The browser kept a copy of the unfinished request for its original workspace.';
    });
  }
  function startWorkspace() {
    return run(async () => {
      await api('integration-launch', { workspace: 'base' });
      while (active) {
        const { companions } = await api('integrations');
        const companion = companions.base;
        if (companion.state === 'ready') {
          await load();
          return;
        }
        if (companion.state !== 'starting') throw Error(companion.detail || 'The private fork workspace is unavailable.');
        await new Promise((resolve) => setTimeout(resolve, 850));
      }
    });
  }
  onMount(() => {
    active = true;
    const requested = page.url.searchParams.get('action');
    const profile = page.url.searchParams.get('profile');
    if (['flaunch', 'doppler'].includes(profile)) requestedProfile = profile;
    const requestedSection = Object.keys(sections).find((key) => sections[key].includes(requested));
    if (requestedSection) {
      section = requestedSection;
      choose(requested);
    }
    try {
      tracker = new RequestTracker({
        storage: localStorage,
        key: 'daiboon.base.pending',
        fetcher: (path, opts) => fetch(path.replace('/api/', '/api/lab/base/'), opts),
      });
      pending = tracker.pending;
      choose(action);
      load().catch((e) => (message = e.message));
    } catch (error) {
      message = error.message;
    }
    return () => {
      active = false;
    };
  });
</script>

<div class="content">
  <header class="page-heading">
    <div>
      <a href="/desk/integrations">Integration workspaces</a>
      <h1 data-tour="desk-base-title">Existing Base pools</h1>
      <p class="intro">Commission and manage the issuer’s position inside a Flaunch or Doppler pool.</p>
    </div>
    {#if status}<a class="button-quiet" href="/api/lab/base/export" download>Export fork record</a>{/if}
  </header>
  {#if message}<p class="error" role="alert">{message}</p>{/if}
  {#if status}
    <section class="paper-panel">
      <div class="pair-grid">
        <div>
          <h2>Fork workspace</h2>
          <p>Historical Base block 61,216,337. Local transactions use synthetic funding.</p>
          <p class="mono">{status.workspaceId}</p>
        </div>
        <label class="form-field">
          Capital mandate<select
            aria-label="Capital mandate"
            value={marketId}
            onchange={(event) => {
              marketId = event.currentTarget.value;
              choose(action);
            }}
          >
            <option value="">Shared fork</option>{#each markets as m}<option value={m.id}>
                {m.name || m.id}
              </option>{/each}
          </select>
        </label>
      </div>
      {#if market}
        <EvidencePath title="Issuer position and provider rights" source="recorded"
          note={'Next actor · ' + currentActor}
          steps={[
            { id: 'issuer', label: 'Issuer', summary: market.issuerRole, detail: 'Controls funding and withdrawal of the vault’s positions.', facts: [
              ['Vault address', market.addresses?.vault], ['Pool ID', market.poolId],
            ] },
            { id: 'position', label: 'Vault-owned position', via: 'owns', summary: (market.positions?.length || 0) + ' active ranges',
              detail: 'The external pool’s hook remains in the PoolKey. The vault holds and collects on its own ranges.',
              facts: [['Existing hook', market.poolKey?.hooks], ['Collected ' + (market.tokens?.token0?.symbol || 'token 0'), tokenAmount(market.collectedFees0, market.tokens?.token0)],
                ['Collected ' + (market.tokens?.token1?.symbol || 'token 1'), tokenAmount(market.collectedFees1, market.tokens?.token1)]] },
            { id: 'operator', label: 'Accepted operating authority', via: 'delegates', summary: market.operatorRole || 'Awaiting operator',
              facts: [['Active wallet', market.operator], ['Standby wallet', market.fallbackOperator], ['Operating epoch', market.operatorEpoch]] },
            { id: 'escrow', label: 'Service escrow', via: 'pays', summary: tokenAmount(market.balances?.escrow?.reserved, quote) || 'Awaiting service',
              facts: [['Escrow address', market.addresses?.escrow], ['Unreserved', tokenAmount(market.balances?.escrow?.unreserved, quote)],
                ['Term end', market.service?.currentAgreement?.end ? textDate(market.service.currentAgreement.end) : null]] },
          ]}
        />
        <dl class="kv">
          {#each [['Service stage', market.phase?.replaceAll('-', ' ')], ['Observed block', market.observedBlock?.number], ['Observed time', market.observedBlock?.timestamp ? textDate(market.observedBlock.timestamp) : null], ['Vault quote balance', tokenAmount(market.balances?.vault?.quote, quote)]] as [k, v]}<dt>
              {k}
            </dt>
            <dd>{v ?? 'Awaiting observation'}</dd>{/each}
        </dl>
        <div class="actions-row">
          <a href={url('rights', { profile: market.protocol })}>Review this deployment’s rights</a>
          <a href={url('integrations', { profile: market.protocol }) + '#fork-records'}>Open archived fork receipts</a>
        </div>
        <Record value={market} title="Inspect positions, limits and proposals" />{/if}
    </section>
    {#if pending}<section class="paper-panel">
        <h2>Unfinished request</h2>
        <p>{pending.request.action} · <span class="mono">{pending.request.requestId}</span></p>
        <div class="actions-row">
          {#if pending.workspaceId === status.workspaceId}<button
              class="btn"
              disabled={busy}
              onclick={() => recover(false)}
            >
              Look up recorded job
            </button><button class="btn" disabled={busy} onclick={() => recover(true)}>
              Deliver original request
            </button>
          {:else}<p>This request belongs to another fork workspace.</p>
            <button class="btn" disabled={busy} onclick={archivePending}>
              Keep request for its original workspace
            </button>{/if}
        </div>
      </section>{/if}
    <nav class="tabbar" aria-label="Base fork workflow">
      {#each Object.keys(sections) as key}<button aria-pressed={section === key} onclick={() => tab(key)}>
          {{
            setup: 'Fork and adoption',
            service: 'Commissioning',
            operation: 'Operation',
            recovery: 'Recovery and settlement',
          }[key]}
        </button>{/each}
    </nav>
    <div class="pair-grid">
      <form
        class="paper-panel"
        onsubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2>Fork instruction</h2>
        <label class="form-field">
          Action<select
            aria-label="Fork action"
            value={action}
            onchange={(e) => choose(e.currentTarget.value)}
          >
            {#each sections[section] as key}<option value={key}>{actions[key].label}</option>{/each}
          </select>
        </label>
        <div class="form-grid">
          {#each actions[action].fields as [key, label, initial, type]}{#if !(key === 'liquidity' && ['custom', 'collect'].includes(values.mode)) && !(key === 'strategy' && values.mode === 'custom')}<label>
                {label}
                {#if Array.isArray(initial)}<select bind:value={values[key]}>
                    {#each initial as option}<option value={option}>{option}</option>{/each}
                  </select>
                {:else if type === 'proposal'}<select
                    required
                    value={values[key]}
                    onchange={(event) => {
                      values[key] = event.currentTarget.value;
                      if (action === 'execute') values.signature = signatureFor(values[key]);
                    }}
                  >
                    <option value="">Select a saved proposal</option>{#each proposals as proposal}<option
                        value={proposal.id}
                      >
                        {proposal.mode} · {proposal.role} · {proposal.id.slice(0, 12)}
                      </option>{/each}
                  </select>
                {:else if type === 'long'}<textarea rows="3" required bind:value={values[key]}
                  ></textarea>{:else if type === 'number'}<input
                    type="number"
                    step="1"
                    required
                    bind:value={values[key]}
                  />{:else}<input required={type !== 'optional'} bind:value={values[key]} />{/if}
              </label>{/if}{/each}
        </div>
        {#if action === 'adopt'}<details>
            <summary>Override issuer policy limits</summary>
            <p class="subtle">
              Empty fields use the reviewed profile’s defaults. Enter amounts in token or liquidity base
              units.
            </p>
            <div class="form-grid">
              {#each policyFields as [key, label, type]}
                <label>
                  {label}{#if type === 'number'}<input
                      type="number"
                      step="1"
                      bind:value={policy[key]}
                    />{:else}<input inputmode="numeric" bind:value={policy[key]} />{/if}
                </label>
              {/each}
            </div>
          </details>{/if}
        {#if action === 'plan' && values.mode === 'custom'}<fieldset>
            <legend>Position changes for the external strategy</legend>
            {#each changes as change, index}<div class="form-grid">
                {#each changeFields as [key, label, type]}
                  <label>
                    {label}{#if type === 'number'}<input
                        type="number"
                        step="1"
                        bind:value={change[key]}
                        required
                      />{:else}<input inputmode="numeric" bind:value={change[key]} required />{/if}
                  </label>
                {/each}<button type="button" class="button-quiet" onclick={() => changes.splice(index, 1)}>
                  Remove change {index + 1}
                </button>
              </div>{/each}
            <button type="button" class="button-quiet" disabled={changes.length >= 16} onclick={addChange}>
              Add position change
            </button>
          </fieldset>{/if}
        {#if action === 'setOperatorApproval'}<p class="subtle">
            This registry change affects all vaults in this private fork.
          </p>{/if}
        <button
          class="button-dark"
          disabled={busy || !!pending || (!marketId && !workspaceActions.has(action))}
        >
          {busy ? 'Waiting for fork…' : actions[action].label}
        </button>
      </form>
      <section class="paper-panel">
        <h2>Retained jobs</h2>
        {#if latest}<p role="status">{latest.action} · {latest.status}</p>
          <Record value={latest} title="Inspect current job" />{/if}{#each (workspace?.jobs || [])
          .filter((x) => !marketId || x.marketId === marketId)
          .slice(0, 15) as job}<Record value={job} title={job.action + ' · ' + job.status} />{:else}<p
            class="subtle"
          >
            Submitted jobs and verified receipts appear here.
          </p>{/each}
      </section>
    </div>
  {:else if message || busy}
    <section class="paper-panel">
      <h2>Private Base workspace</h2>
      <p>Preparing the pinned state requires a historical Base RPC. The recorded rights and receipts are available offline.</p>
      <div class="actions-row">
        <button class="button-dark" disabled={busy} onclick={startWorkspace}>{busy ? 'Starting workspace…' : 'Start private Base workspace'}</button>
        <a href={url('integrations', { profile: requestedProfile }) + '#fork-records'}>Open recorded fork operations</a>
      </div>
    </section>
  {:else}<p role="status">Connecting to the fork workspace…</p>{/if}
</div>
