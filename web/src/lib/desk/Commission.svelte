<script>
  import { onMount, tick } from 'svelte';
  import { page } from '$app/state';
  import { rememberWorkspace, sessionWorkspaceStorage, supplierInviteHref } from '#lib/workspace-navigation.mjs';
  import Command from './Command.svelte';
  import Pairs from './Pairs.svelte';
  import Workflow from './Workflow.svelte';
  import BudgetPreview from './BudgetPreview.svelte';
  import FeeTerms from './FeeTerms.svelte';
  import {
    api,
    apiUrl,
    amount,
    command,
    download,
    fields,
    pretty,
    readDraft,
    saveDraft,
    short,
    stage,
    textDate,
    url,
  } from './client.js';
  import {
    actionNames,
    commissionProgress,
    exportTerms,
    guidance,
    importTerms,
    roleLabel,
    termPairs,
    termsDefaults,
  } from './commission.js';

  let { params } = $props();
  let record = $state(null);
  let requests = $state([]);
  let accounts = $state([]);
  let online = $state(false);
  let loaded = $state(false);
  let busy = $state(false);
  let feedback = $state('');
  let bad = $state(false);
  let template = $state(null);
  let origin = $state(null);
  let invites = $state([]);
  let invite = $state(null);
  let invitationsOpen = $state(false);
  let draftId = $state('');
  let draftRevision = $state(null);
  let pendingSubmission = $state(null);
  let step = $state(0);
  let mode = $state('guided');
  let values = $state({ ...termsDefaults });
  let starter = $state(null);
  const requestedId = $derived(params.get('id') || params.get('commission'));
  const editingTemplate = $derived(params.get('mode') === 'revise' && template);
  const currentOwner = $derived(
    record
      ? accounts.find((entry) => entry.role === record.request.issuer)?.name ||
          record.capital_owner?.name ||
          roleLabel(record.request.issuer)
      : '',
  );
  const actions = $derived(record?.allowed_actions || []);
  const progress = $derived(record ? commissionProgress(record, currentOwner) : null);
  const selected = $derived(record?.offers.find((offer) => offer.id === record.selection?.offer_id));
  const incident = $derived(params.get('case'));
  const next = $derived(
    actions.find((item) => item.action === params.get('op') &&
      (!params.get('offer') || item.offer_id === params.get('offer')) &&
      (item.action !== 'select' || item.offer_id !== record.selection?.offer_id)) ||
      actions.find((item) => record.outage ? item.action === 'replace' :
        ['provision', 'accept', 'launch', 'operate', 'close'].includes(item.action)),
  );
  const operational = $derived(
    actions.filter(
      (item) =>
        !item.offer_id &&
        (item.action !== 'provider_approval' ||
          item === actions.find((entry) => entry.action === 'provider_approval')),
    ),
  );
  const steps = ['Market brief', 'Capital and policy', 'Service and rights', 'Review request'];

  function report(message, error = true) {
    feedback = message;
    bad = error;
  }

  async function run(task, pending) {
    if (busy) return;
    busy = true;
    report(pending || '', false);
    try {
      await task();
    } catch (error) {
      report(error.message);
    } finally {
      busy = false;
    }
  }

  async function owners(select) {
    const data = await api('issuer-accounts');
    accounts = data.accounts;
    if (select && accounts.some((owner) => owner.role === select)) values.issuer = select;
  }

  async function list() {
    requests = (await api('commissions')).requests;
  }

  async function loadRecord(id) {
    record = await api('commission', { params: { id } });
    if (record.revision > (readDraft(`daiboon.commission.${id}`)?.revision ?? record.revision))
      saveDraft(`daiboon.commission.${id}`, null);
    [invites, origin] = await Promise.all([
      api('supplier-invitations', { params: { id } }).then((data) => data.invitations),
      api('issuer-template-origin', { params: { id } }).then((data) => data.origin),
    ]);
  }

  onMount(() =>
    run(async () => {
      invitationsOpen = params.get('op') === 'invite';
      const runtime = await api('commission-runtime');
      online = runtime.connected;
      await Promise.all([owners(params.get('issuer')), list()]);
      if (requestedId) await loadRecord(requestedId);
      else if (params.has('draft')) {
        const data = await api('workspace/drafts');
        const draft = data.drafts.find((item) => item.id === params.get('draft'));
        if (!draft) throw new Error('This draft is unavailable. Start a new request to continue.');
        draftId = draft.id;
        draftRevision = draft.revision ?? null;
        mode = draft.mode || 'guided';
        step = draft.values?.draftAmountsInBaseUnits ? steps.length - 1 : (draft.step ?? 0);
        values = {
          ...termsDefaults,
          ...(draft.values?.draftAmountsInBaseUnits ? importTerms(draft.values) : draft.values),
        };
        if (draft.status === 'submitted') {
          if (draft.marketId) {
            location.assign(url('commission', { id: draft.marketId }));
            return;
          }
          pendingSubmission = { commandId: draft.commandId };
        }
      } else if (params.has('template')) {
        template = await api('issuer-template', {
          params: { id: params.get('template'), version: params.get('version') },
        });
        if (editingTemplate && template.version !== template.versions[0].version)
          throw new Error('Choose the latest version to revise this template.');
        values = {
          ...termsDefaults,
          ...importTerms(template.terms),
          template_label: template.label,
          issuer_wallet: '',
        };
        mode = 'self-serve';
      } else if (params.get('mode') === 'self-serve') mode = 'self-serve';
      loaded = true;
      report('', false);
    }, 'Loading commissioning records…'),
  );

  async function save() {
    await run(async () => {
      draftId ||= crypto.randomUUID();
      const body = { id: draftId, mode, step, values: { ...values } };
      if (draftRevision != null) body.revision = draftRevision;
      const saved = await command('workspace/drafts', body);
      draftId = saved.id ?? saved.draft?.id ?? draftId;
      draftRevision = saved.revision ?? saved.draft?.revision ?? null;
      const address = new URL(location.href);
      address.searchParams.set('draft', draftId);
      history.replaceState(history.state, '', address);
      report('Draft saved. You can resume it from the portfolio.', false);
    }, 'Saving draft…');
  }

  async function submitSavedDraft(params) {
    try {
      const result = await command('workspace/drafts/submit', params);
      location.assign(url('commission', { id: result.id }));
    } catch (err) {
      if (err.data?.pending) pendingSubmission = { commandId: err.data.commandId };
      if (Number.isSafeInteger(err.data?.draftRevision)) {
        draftRevision = err.data.draftRevision;
        pendingSubmission = null;
      }
      throw err;
    }
  }

  function retrySavedDraft() {
    const saved = readDraft(`daiboon.command.workspace/drafts/submit.${draftId}`);
    if (!saved?.body) {
      location.reload();
      return;
    }
    const { token: _token, ...terms } = saved.body;
    return run(() => submitSavedDraft(terms), 'Checking the original submission…');
  }

  function nextStep(event) {
    event.preventDefault();
    if (mode === 'guided' && step < steps.length - 1) {
      step += 1;
      tick().then(() => starter?.focus());
      return;
    }
    return run(async () => {
      const terms = exportTerms(values);
      let path;
      if (template) {
        const { issuer_wallet, ...templateTerms } = terms;
        const body = { id: template.id, version: template.version, terms: templateTerms };
        if (editingTemplate) body.label = values.template_label.trim();
        else if (issuer_wallet) body.issuer_wallet = issuer_wallet;
        const result = await command(
          editingTemplate ? 'issuer-template-revise' : 'issuer-template-instantiate',
          body,
        );
        path = editingTemplate
          ? url('templates', { id: result.id, version: result.version })
          : url('commission', { id: result.request_id });
      } else if (draftId && draftRevision != null) {
        await submitSavedDraft({ id: draftId, revision: draftRevision, terms });
        return;
      } else {
        const result = await command('commissions', terms);
        path = url('commission', { id: result.id });
      }
      location.assign(path);
    }, 'Saving request and loading provider offers…');
  }

  function send(action) {
    const terms = { id: record.id, revision: record.revision, ...action };
    const pending = readDraft(`daiboon.commission.${record.id}`);
    const fieldsMatch =
      pending &&
      JSON.stringify(Object.fromEntries(Object.entries(pending).filter(([key]) => key !== 'token'))) ===
        JSON.stringify(terms);
    return execute(fieldsMatch ? pending : { ...terms, token: crypto.randomUUID() });
  }

  function execute(body) {
    if (!body) return;
    return run(async () => {
      const key = `daiboon.commission.${body.id}`;
      saveDraft(key, body);
      try {
        record = await api('commission-action', { body });
      } catch (error) {
        await loadRecord(body.id).catch(() => {});
        throw error;
      }
      saveDraft(key, null);
      await list();
      if (body.action === 'select') {
        await tick();
        document.getElementById('commission-next-action')?.focus();
      }
      report(
        `${actionNames[body.action] || pretty(body.action)} recorded. ${stage(record.status)} · revision ${record.revision}.`,
        false,
      );
    }, 'Submitting instruction…');
  }

  function addOwner(event) {
    const body = fields(event);
    return run(async () => {
      const owner = await command('issuer-accounts', body);
      await owners(owner.role);
      report(`${owner.name} is available as a capital owner.`, false);
    }, 'Registering capital owner…');
  }

  function issueInvitation(event) {
    const body = fields(event);
    return run(async () => {
      invite = await api('supplier-invitations', {
        body: { id: record.id, ...body, valid_hours: Number(body.valid_hours) },
      });
      invites = (await api('supplier-invitations', { params: { id: record.id } })).invitations;
      invitationsOpen = true;
      report('Private supplier invitation created.', false);
    }, 'Creating invitation…');
  }

  function revokeInvitation(invitationId) {
    return run(async () => {
      invites = (
        await api('supplier-invitation-revoke', { body: { id: record.id, invitation_id: invitationId } })
      ).invitations;
      if (invite?.invitation_id === invitationId) invite = null;
      report('Supplier invitation revoked.', false);
    });
  }

  async function copyInvitation() {
    try {
      await navigator.clipboard.writeText(invite.url);
      report('Invitation link copied.', false);
    } catch {
      report('Copy the private URL from the invitation link.');
    }
  }
</script>

<header class="d-head">
  <div>

    <h1>{record?.request.title || (editingTemplate ? 'Revise template' : 'Commission a market')}</h1>
    <p>
      {record
        ? guidance[record.status]
        : 'Set the conversion objective, issuer inventory, and terms for the provider running your market.'}
    </p>
  </div>
  {#if record}<a class="d-btn d-secondary" href={url('commission')}>New request</a>{:else}<a
      class="d-btn d-secondary"
      href={url('portfolio')}
    >
      Portfolio
    </a>{/if}
</header>

{#if feedback}<p class="d-notice d-sticky" data-error={bad} role={bad ? 'alert' : 'status'}>
    {feedback}
  </p>{/if}

{#snippet actionControl(item, focused = false)}
  <Command {record} {item} {busy} {online} submit={send} {report} owner={currentOwner} {focused} {incident} />
{/snippet}

{#if record}
  <div class="d-row d-between">
    <div class="d-row">
      <span class="d-pill" data-tone={record.status}>{stage(record.status)}</span><small>
        {currentOwner} · Revision {record.revision}
      </small>
    </div>
    <div class="d-row">
    {#if incident}<a href={url('operations', { id: record.id, view: 'cases', case: incident })}>Return to incident</a>{/if}
    <button
      class="d-secondary"
      disabled={busy}
      onclick={() => run(() => loadRecord(record.id), 'Refreshing record…')}
    >
      Reload record
    </button>
    </div>
  </div>
  <Workflow title="Commissioning progress" {...progress} />
  {#if record.status === 'requested' && !record.pending_token}
    <div class="d-row">
      {#if actions.some((action) => action.action === 'select')}<a class="d-btn" href="#offersPanel">Choose a reviewed offer</a>
      {:else}<a class="d-btn" href={url('operations', { id: record.id, view: 'offers' })}>Open offer reviews</a>{/if}
      <a href={url('commission', { id: record.id, op: 'invite' }) + '#supplierInvites'}>Invite a supplier</a>
    </div>
  {/if}
  {#if record.pending_token}
    {@const pending = readDraft(`daiboon.commission.${record.id}`)}
    <section class="d-panel" id="recoveryPanel">
      <h2>Unfinished command</h2>
      {#if pending?.token === record.pending_token}<p>
          Retry the exact saved instruction to recover its result.
        </p>
        <button disabled={busy} onclick={() => execute(pending)}>Retry the original command</button>
      {:else}<p>Reopen the browser session that submitted this instruction to recover it.</p>{/if}
    </section>
  {/if}
  <div class="d-split">
    <div class="d-stack">
      {#if next && !next.offer_id}<section class="d-panel">
          <h2 id="commission-next-action" data-tour="desk-issuer-workflow" tabindex="-1">Next action</h2>
          {@render actionControl(next, true)}
        </section>{/if}
      {#if record.status === 'awaiting_acceptance' && record.pending_roles?.some((role) => role.startsWith('external_'))}
        <section class="d-panel">
          <h2>Supplier signature required</h2>
          <p>The appointed wallet accepts its agreement and operating mandate in the private supplier workspace.</p>
          <a href={url('commission', { id: record.id, op: 'invite' }) + '#supplierInvites'}>
            Manage supplier invitations
          </a>
        </section>
      {/if}
      <section class="d-panel">
        <div class="d-row d-between">
          <h2>Commission terms</h2>
          <a href={url('templates', { source: record.id, revision: record.revision })}>Save as template</a>
        </div>
        <p>{record.request.objective}</p>
        <Pairs rows={termPairs(record.request, record.term || record.request)} />
        {#if selected}<div class="d-note">
          <h3>Selected operating offer</h3>
          <Pairs rows={[
            ['Provider', selected.name],
            ['Operating authority', selected.authority],
            ['Primary retainer', `${amount(selected.primary_price)} dUSD`],
            ['Standby retainer', `${amount(selected.standby_price)} dUSD`],
            ['Compensation', pretty(selected.fee_claim)],
            ['Commercial signer', selected.provider_identity?.provider_wallet],
          ]} />
        </div>{/if}
        {#if origin}<a href={url('templates', { id: origin.template_id, version: origin.version })}>
            Created from {origin.label} · version {origin.version}
          </a>{/if}
        <div class="d-row">
          <a href={apiUrl('commission', { id: record.id })} download={`commission-${record.id}.json`}>
            Download commission record
          </a>
          {#if record.market}<a href={apiUrl('market-handoff', { id: record.id })} download>
              Download market handoff
            </a><a href={url('finance', { id: record.id })}>Finance</a>{/if}
          <a href={url('activity', { id: record.id })}>Activity</a>
        </div>
      </section>
      <section class="d-panel" id="offersPanel">
        <div class="d-row d-between">
          <h2>Provider offers</h2>
          <a href={url('operations', { id: record.id, view: 'offers' })}>Curator workspace</a>
        </div>
        <div class="d-grid">
        {#each record.offers as offer (offer.id)}
            <article class="d-panel" id={'offer-' + offer.id}>
              <div class="d-row d-between">
                <h3>{offer.name}</h3>
                <span class="d-pill" data-tone={offer.eligible ? 'active' : 'outage'}>
                  {record.selection?.offer_id === offer.id
                    ? 'Selected'
                    : offer.eligible
                      ? 'Eligible'
                      : 'Outside terms'}
                </span>
              </div>
              <strong>{offer.id === 'self' ? 'No retainer' : `${amount(offer.total_price)} dUSD`}</strong>
              <Pairs
                rows={[
                  ['Primary retainer', `${amount(offer.primary_price)} dUSD`],
                  ['Standby retainer', `${amount(offer.standby_price)} dUSD`],
                  ['Fee claim', pretty(offer.fee_claim)],
                  ['Deployment cap', offer.max_deploy_bps == null ? '—' : `${offer.max_deploy_bps / 100}%`],
                ]}
              />
              {#if typeof offer.policy === 'string'}<p>{offer.policy}</p>{/if}
              {#if offer.review}<small>
                  {pretty(offer.review.decision)} by curator · {offer.review.rationale}
                </small>{:else}<small>Awaiting curator review</small>{/if}
              {#if record.status === 'requested'}<a href={url('operations', { id: record.id, view: 'offers', offer: offer.id })}>Review this offer in Operations</a>{/if}
              {#each offer.reasons || [] as reason}<small>{reason}</small>{/each}
              {#if offer.provider_identity}<details>
                  <summary>Signer and operating authority</summary><Pairs
                    rows={[
                      ['Offer signer', offer.provider_identity.provider_wallet],
                      ['Execution', pretty(offer.provider_identity.execution_mode)],
                      ['Reported organization', offer.author],
                    ]}
                  />
                </details>{/if}
              {#each actions.filter((item) => item.offer_id === offer.id && item.action !== 'assess' && !(item.action === 'select' && selected?.id === offer.id)) as item (`${item.action}.${item.role}`)}
                {@render actionControl(item, item === next || item.action === 'select')}
              {/each}
            </article>
          {/each}
        </div>
      </section>
      {#if record.comparison}
        <section class="d-panel">
          <h2>Common order comparison</h2>
          <p>
            {record.comparison.restoredState?.verified
              ? 'Original chain state restored after all branches.'
              : 'Review the chain restoration evidence.'}
          </p>
          <div class="d-grid">
            {#each record.comparison.branches as branch}<article class="d-panel">
                <h3>
                  {record.offers.find((offer) => offer.id === branch.offer_id)?.name ||
                    pretty(branch.strategy)}
                </h3>
                {#if branch.metrics}<Pairs
                    rows={[
                      ['Filled', branch.metrics.successfulTrades],
                      ['Refused', branch.metrics.refusedTrades],
                      ['Customer gas', branch.metrics.tradeGas],
                      ['Management gas', branch.metrics.managementGas],
                    ]}
                  />{:else}<p>{branch.error?.message || 'No completed measurement'}</p>{/if}
                {#each actions.filter((item) => item.action === 'assess' && item.offer_id === branch.offer_id) as item}{@render actionControl(
                    item,
                  )}{/each}
              </article>{/each}
          </div>
          {#if record.comparison.sha256}<button
              class="d-secondary"
              onclick={() =>
                run(async () =>
                  download(
                    `commission-${record.id}-comparison.json`,
                    await api('commission-comparison', {
                      params: { id: record.id, sha256: record.comparison.sha256 },
                    }),
                  ),
                )}
            >
              Download full comparison
            </button>{/if}
        </section>
      {/if}
    </div>
    <aside class="d-stack">
      <section class="d-panel">
        <h2>Saved requests</h2>
        <select
          aria-label="Saved commissioning requests"
          value={record.id}
          onchange={(event) => location.assign(url('commission', { id: event.currentTarget.value }))}
        >
          {#each requests as item (item.id)}<option value={item.id}>
              {item.title} · {stage(item.status)}
            </option>{/each}
        </select>
      </section>
      {#if operational.some((item) => item !== next)}<section class="d-panel" id="servicePanel">
          <h2>Operating instructions</h2>
          {#each operational.filter((item) => item !== next) as item (`${item.action}.${item.role}.${item.agreement_id || item.provider || ''}`)}{@render actionControl(
              item,
            )}{/each}
        </section>{/if}
      <details class="d-panel" id="supplierInvites" bind:open={invitationsOpen}>
        <summary>Supplier invitations</summary>
        <form onsubmit={issueInvitation}>
          <label>Supplier label<input name="label" required maxlength="120" /></label><label>
            Supplier wallet<input
              name="provider_wallet"
              required
              pattern={'0x[0-9a-fA-F]{40}'}
              placeholder="0x…"
              spellcheck="false"
            />
          </label>
          <label>
            Access duration · hours<input
              type="number"
              name="valid_hours"
              min="1"
              max="720"
              value="168"
              required
            />
          </label><button disabled={busy}>Create supplier invitation</button>
        </form>
        {#if invite}<div class="d-row">
            <a href={supplierInviteHref(invite.url)} target="_blank" rel="noopener noreferrer">
              Open private supplier workspace
            </a><button class="d-secondary" onclick={copyInvitation}>Copy invitation link</button>
          </div>{/if}
        <div class="d-stack d-list">
          {#each invites as item (item.invitation_id)}<div>
              <h3>{item.label}</h3>
              <small>
                {short(item.provider_wallet)} · {item.revoked
                  ? 'Revoked'
                  : item.expires * 1000 <= Date.now()
                    ? 'Expired'
                    : 'Active'} · {textDate(item.expires)}
              </small>{#if !item.revoked && item.expires * 1000 > Date.now()}<div>
                  <button class="d-link" disabled={busy} onclick={() => revokeInvitation(item.invitation_id)}>
                    Revoke invitation
                  </button>
                </div>{/if}
            </div>{/each}
        </div>
      </details>
      {#if record.market}
        <section class="d-panel">
          <h2>Capital and service</h2>
          <Pairs
            rows={[
              ['Issuer asset inventory', `${amount(record.market.inventory?.totalAsset)} ${record.market.symbol}`],
              ['Issuer quote inventory', `${amount(record.market.inventory?.totalQuote)} dUSD`],
              ['Earned service', `${amount(record.service.earned)} dUSD`],
              ['Paid service', `${amount(record.service.paid)} dUSD`],
              ['Service escrow', `${amount(record.service.escrow_balance)} dUSD`],
              ['Refundable escrow', `${amount(record.service.refundable)} dUSD`],
              ['Remaining quote outflow', `${amount(record.market.policy?.remainingAllowance)} dUSD`],
              ['Current LP fee', `${record.market.pool?.lpFee} ppm`],
              ['Authorized fee range', `${record.market.policy?.minFee}–${record.market.policy?.maxFee} ppm`],
              ['Observed block', record.market.blockNumber],
            ]}
          />
          <Pairs rows={[
            ['Issuer vault owner', record.market.vault?.owner || record.capital_owner?.address],
            ['Active operator', record.market.vault?.operator],
            ['Accepted standby', record.market.vault?.fallback],
          ]} />
          <a href={url('finance', { id: record.id })}>Open financial statement</a>
          {#if record.status === 'active'}<a href={url('trade', { id: record.id, from: 'issuer' })} data-sveltekit-reload
              onclick={() => rememberWorkspace(sessionWorkspaceStorage(), 'issuer', page.shallow?.url || page.url)}>
              Open customer trading
            </a>{/if}
        </section>
      {/if}
      {#if record.history.length}<details class="d-panel">
          <summary>Commissioning history · {record.history.length} records</summary>
          <div class="d-stack d-list">
            {#each [...record.history].reverse() as event}<details>
                <summary>{pretty(event.action)} · r{event.revision}</summary>
                <pre>{JSON.stringify(event, null, 2)}</pre>
              </details>{/each}
          </div>
        </details>{/if}
    </aside>
  </div>
{:else if pendingSubmission}
  <section class="d-panel">
    <h2>Submission queued</h2>
    <p>
      The saved draft is linked to this commissioning command. Open the queue or check whether the command has
      cleared.
    </p>
    <div class="d-row">
      <button class="d-secondary" disabled={busy} onclick={retrySavedDraft}>Check submission</button><a
        href={url('queue')}
      >
        Open command queue
      </a>
    </div>
  </section>
{:else if loaded || !requestedId}
  <div class="d-split">
    <section class="d-panel">
      {#if !template}
        <div class="d-row" aria-label="Commissioning path">
          <button
            class="d-secondary"
            aria-pressed={mode === 'guided'}
            type="button"
            onclick={() => {
              mode = 'guided';
              step = 0;
            }}
          >
            Guided
          </button>
          <button
            class="d-secondary"
            aria-pressed={mode === 'self-serve'}
            type="button"
            onclick={() => {
              mode = 'self-serve';
              step = 0;
            }}
          >
            Self-serve
          </button>
        </div>
      {:else}<p class="d-notice">{template.label} · version {template.version}</p>{/if}
      {#if mode === 'guided'}
        <div class="d-row" aria-label="Guided steps">
          {#each steps as label, index}<button
              class="d-secondary"
              aria-current={step === index ? 'true' : undefined}
              type="button"
              disabled={index > step}
              onclick={() => {
                step = index;
              }}
            >
              {label}
            </button>{/each}
        </div>
      {/if}
      <h2 tabindex="-1" bind:this={starter}>{mode === 'guided' ? steps[step] : 'Market terms'}</h2>
      <form onsubmit={nextStep} inert={busy}>
        <div class="d-fields">
          {#if editingTemplate}<label class="d-wide">
              Template label<input bind:value={values.template_label} required maxlength="100" />
            </label>{/if}
          {#if mode === 'self-serve' || step === 0}
            <label>
              Market name<input
                data-tour="desk-market-name"
                bind:value={values.title}
                required
                minlength="2"
                maxlength="80"
                placeholder="e.g. River Points / dUSD"
              />
            </label>
            <label>
              Capital owner<select bind:value={values.issuer} required>
                {#each accounts as owner (owner.role)}<option value={owner.role}>{owner.name}</option>{/each}
              </select>
            </label>
            <label class="d-wide">
              Customer conversion objective<textarea
                bind:value={values.objective}
                required
                rows="2"
                maxlength="600"
                placeholder="Describe the conversion this market should provide"></textarea>
            </label>
            <label>
              Customer direction<select bind:value={values.direction}>
                <option value="asset_to_quote">Sell asset for dUSD</option><option value="quote_to_asset">
                  Buy asset with dUSD
                </option>
              </select>
            </label>
            <label>
              Customer input · whole tokens<input
                bind:value={values.trade_size}
                required
                inputmode="decimal"
                pattern={'(0|[1-9][0-9]*)(\\.[0-9]{1,6})?'}
              />
            </label>
            <label class="d-wide">
              Reference price or source<input
                bind:value={values.reference}
                required
                maxlength="600"
                placeholder="e.g. 1 dUSD per asset for the rehearsal"
              />
            </label>
          {/if}
          {#if mode === 'self-serve' || step === 1}
            <label>
              Asset inventory · whole tokens<input
                bind:value={values.asset_inventory}
                required
                inputmode="decimal"
                pattern={'(0|[1-9][0-9]*)(\\.[0-9]{1,6})?'}
              />
            </label>
            <label>
              Quote inventory · dUSD<input
                bind:value={values.quote_inventory}
                required
                inputmode="decimal"
                pattern={'(0|[1-9][0-9]*)(\\.[0-9]{1,6})?'}
              />
            </label>
            <label>
              Net quote outflow limit · dUSD<input
                bind:value={values.flow_budget}
                required
                inputmode="decimal"
                pattern={'(0|[1-9][0-9]*)(\\.[0-9]{1,6})?'}
              />
            </label>
            <label>
              Maximum deployable inventory · bps<input
                type="number"
                bind:value={values.max_deploy_bps}
                min="1"
                max="10000"
                required
              />
            </label>
            <BudgetPreview asset={values.asset_inventory} quote={values.quote_inventory} deployBps={values.max_deploy_bps}
              budget={values.flow_budget} fee={values.lp_fee_terms?.opening ?? 3000} apply={(limit) => values.flow_budget = limit} />
            <FeeTerms terms={values.lp_fee_terms} setTerms={terms => values.lp_fee_terms = terms} />
            <a class="d-wide" href="/desk/trials?view=routing" target="_blank" rel="noreferrer">Compare historical fork fills before choosing a fee ↗</a>
            <a class="d-wide" href="/api/performance-terms-guide" download>Review optional liquidity bands and performance pay · operator guide</a>
          {/if}
          {#if mode === 'self-serve' || step === 2}
            <label>
              Service budget · dUSD<input
                bind:value={values.service_budget}
                required
                inputmode="decimal"
                pattern={'(0|[1-9][0-9]*)(\\.[0-9]{1,6})?'}
              />
            </label>
            <label>
              Service duration · seconds<input
                type="number"
                bind:value={values.term_seconds}
                min="600"
                max="2592000"
                required
              />
            </label>
            <label>
              LP fee rights<select bind:value={values.fee_rights}>
                <option value="issuer">Issuer retains LP fees</option><option value="none">
                  No LP fee entitlement requested
                </option>
              </select>
            </label>
            <label>
              Exit rights<select bind:value={values.exit_right}>
                <option value="issuer_recall">Issuer can recall capital</option><option value="locked">
                  Locked through the term
                </option>
              </select>
            </label>
            {#if !editingTemplate}<label class="d-wide">
                Issuer wallet for signed terms · optional<input
                  bind:value={values.issuer_wallet}
                  pattern={'0x[0-9a-fA-F]{40}'}
                  placeholder="0x…"
                  spellcheck="false"
                />
              </label>{/if}
          {/if}
        </div>
        {#if mode === 'guided' && step === steps.length - 1}
          <p>
            {values.title} · {accounts.find((entry) => entry.role === values.issuer)?.name ||
              roleLabel(values.issuer)}
          </p>
          <Pairs
            rows={[
              ['Objective', values.objective],
              ['Asset inventory', `${values.asset_inventory} tokens`],
              ['Quote inventory', `${values.quote_inventory} dUSD`],
              ['Outflow limit', `${values.flow_budget} dUSD`],
              ['Service budget', `${values.service_budget} dUSD`],
              ['Service term', `${values.term_seconds} seconds`],
              ['LP fees', pretty(values.fee_rights)],
              ['Opening LP fee', `${values.lp_fee_terms?.opening ?? 3000} ppm · permitted ${values.lp_fee_terms?.minimum ?? 500}–${values.lp_fee_terms?.maximum ?? 10000} ppm`],
              ['Exit rights', pretty(values.exit_right)],
            ]}
          />
        {/if}
        <div class="d-row">
          {#if mode === 'guided' && step > 0}<button
              class="d-secondary"
              type="button"
              onclick={() => {
                step -= 1;
              }}
            >
              Back
            </button>{/if}
          <button disabled={busy || !loaded}>
            {editingTemplate
              ? 'Save new template version'
              : mode === 'self-serve' || step === steps.length - 1
                ? 'Create request and compare offers'
                : 'Continue'}
          </button>
          {#if !template}<button type="button" class="d-secondary" disabled={busy} onclick={save}>
              Save draft
            </button>{/if}
        </div>
      </form>
    </section>
    <aside class="d-stack">
      <section class="d-panel">
        <h2>Launch from your wallet or Safe</h2>
        <p class="d-muted">Register your own vault and approve an opening price against a live Uniswap V3 pool.</p>
        <a href="/api/issuer-registration-guide" download>Download registration and launch guide</a>
      </section>
      <section class="d-panel">
        <h2>Capital owners</h2>
        <p class="d-muted">
          Each registered capital owner has a separate private-chain wallet for inventory, the vault, and
          service escrow.
        </p>
        {#if online}<form onsubmit={addOwner}>
            <label>
              Capital owner name<input
                name="name"
                minlength="2"
                maxlength="70"
                required
                placeholder="Issuer or launch studio"
              />
            </label><button class="d-secondary" disabled={busy}>Register capital owner</button>
          </form>{/if}
        {#if accounts.length}<div class="d-stack d-list">
            {#each accounts as owner (owner.role)}<div>
                <h3>{owner.name}</h3>
                <small>{owner.address ? short(owner.address) : 'Address assigned at first deployment'}</small>
              </div>{/each}
          </div>{/if}
      </section>
      <section class="d-panel">
        <h2>Saved requests</h2>
        {#if requests.length}<div class="d-stack d-list">
            {#each requests.slice(0, 8) as item (item.id)}<div>
                <a href={url('commission', { id: item.id })}>{item.title}</a>
                <div><small>{stage(item.status)} · revision {item.revision}</small></div>
              </div>{/each}
          </div>{:else}<p class="d-empty">No saved commissioning requests.</p>{/if}
        <a href={url('templates')}>Browse issuer templates</a>
      </section>
    </aside>
  </div>
{/if}
