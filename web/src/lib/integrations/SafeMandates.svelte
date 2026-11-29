<script>
  import { onMount } from 'svelte';
  import { download, fields, pretty, textDate } from '#lib/desk/client.js';
  import Pairs from '#lib/desk/Pairs.svelte';
  import SafePayload from './SafePayload.svelte';
  import { conversionUrl, costTerms, runState, safePost, safeRead } from './safe.mjs';

  const terms = {
    owner: 'Capital owner and loss bearer',
    task: 'Recurring customer conversion',
    inventory: 'Available shares and cash',
    reference: 'Reference, observation source and valuation',
    authority: 'Funding, approval and recall authority',
    trade_size: 'Required trade size and depth',
    cash_by: 'Time to cash and customer minimum',
    risk_limits: 'Sponsor limits and refusal policy',
    replenishment: 'Inventory replenishment',
    route: 'Approved distributor or caller',
    incumbent: 'Accessible alternatives and costs',
    compensation: 'Payee, fee entitlement and operating price',
    preference_basis: 'Reason for the owner’s choice',
    evidence: 'Dated source or decision reference',
  };
  const preferences = [
    'Undecided',
    'Managed hook',
    'Protected facility',
    'Existing provider',
    'Primary conversion',
    'Declined',
  ];
  let { params } = $props();
  let state = $state({ busy: false, error: '' });
  let archive = $state(null);
  let mandates = $state([]);
  let observations = $state([]);
  let selected = $state(null);
  let dossier = $state(null);
  let revisionKey = $state(0);
  let comparison = $state(null);
  let linked = $state([]);
  let attachCosts = $state(false);
  let review = $state(null);
  let verification = $state(null);
  let signature = $state('');
  let token = $state(null);
  let pendingAttachment = true;
  const execute = (operation) => runState(state, operation);

  function pick(record) {
    selected = record;
    const index = params.get('index');
    const attachedCase = pendingAttachment && params.get('case');
    const observation = pendingAttachment && params.get('observation');
    comparison =
      attachedCase && /^\d+$/.test(index ?? '')
        ? { case: attachedCase, index: Number(index) }
        : (record?.draft.comparison ?? null);
    linked = [...new Set([...(record?.draft.observations || []), ...[observation].filter(Boolean)])];
    attachCosts = Boolean(Object.keys(record?.draft.assumptions || {}).length);
    review = verification = token = null;
    signature = '';
    revisionKey += 1;
  }

  async function loadRecord(id) {
    dossier = id ? await safeRead('dossier', { id }) : null;
    pick(dossier?.mandate || null);
  }

  onMount(
    () =>
      void execute(async () => {
        [archive, mandates, observations] = await Promise.all([
          safeRead('archive'),
          safeRead('mandates'),
          safeRead('observations'),
        ]);
        await loadRecord(params.get('mandate'));
      }),
  );

  function save(event) {
    const input = fields(event);
    return execute(async () => {
      const assumptions = {};
      for (const key of Object.keys(costTerms)) {
        if (attachCosts) assumptions[key] = input[key] || '';
        delete input[key];
      }
      const body = {
        id: selected?.id || null,
        revision: selected?.revision || 0,
        draft: { ...input, comparison, assumptions, observations: linked },
      };
      const fingerprint = JSON.stringify(body);
      if (token?.fingerprint !== fingerprint) token = { fingerprint, value: crypto.randomUUID() };
      const saved = await safePost('mandates', { ...body, token: token.value });
      pendingAttachment = false;
      mandates = await safeRead('mandates');
      await loadRecord(saved.id);
    });
  }

  function reviewRequest(recover = false) {
    return execute(async () => {
      if (recover) {
        const current = await safeRead('dossier', { id: selected.id });
        const existing = current.sponsor_reviews.find((row) => row.revision === selected.revision);
        if (!existing) throw new Error('No review was issued for this revision.');
        review = await safeRead('review-request', { id: existing.request_id });
        verification = existing.verified;
      } else {
        review = await safePost('attestation-request', { id: selected.id, revision: selected.revision });
        verification = null;
      }
      signature = '';
    });
  }

  function sign() {
    return execute(async () => {
      const provider = window.ethereum;
      if (!provider?.request) throw new Error('Open the typed data in a compatible wallet to sign it.');
      const { sponsor, typed_data } = review.challenge;
      const chain = await provider.request({ method: 'eth_chainId' });
      if (BigInt(chain) !== BigInt(typed_data.domain.chainId))
        throw new Error('The wallet is on a different chain.');
      const accounts = await provider.request({ method: 'eth_requestAccounts' });
      if (!accounts.some((address) => address.toLowerCase() === sponsor.toLowerCase()))
        throw new Error('Use the expected sponsor account or return a signature through the Safe workflow.');
      signature = await provider.request({
        method: 'eth_signTypedData_v4',
        params: [sponsor, JSON.stringify(typed_data)],
      });
    });
  }
</script>

<div class="d-stack">
  <h2>Sponsor mandates</h2>
  {#if state.error}<p class="d-notice" data-error="true" role="alert">{state.error}</p>{/if}
  {#if archive}
    <div class="d-panel">
      <label>
        Saved mandate<select
          value={selected?.id || ''}
          disabled={state.busy}
          onchange={(event) => {
            const id = event.currentTarget.value;
            void execute(() => loadRecord(id));
          }}
        >
          <option value="">New draft</option>{#each mandates as mandate}<option value={mandate.id}>
              {mandate.draft.title} · revision {mandate.revision}
            </option>{/each}
        </select>
      </label>
    </div>
    <form class="d-panel" onsubmit={save}>
      <div class="d-row d-between">
        <h3>Mandate terms</h3>
        <span class="d-pill">{selected ? `Revision ${selected.revision}` : 'New draft'}</span>
      </div>
      {#key revisionKey}
        <div class="d-fields">
          <label>
            Mandate title<input name="title" value={selected?.draft.title ?? ''} maxlength="100" required />
          </label>
          <label>
            Offer family<select name="profile" value={selected?.draft.profile ?? 'A'}>
              {#each archive.mandate_profiles as profile}<option value={profile.id}>
                  {profile.offer}
                </option>{/each}
            </select>
          </label>
          {#each Object.entries(terms) as [key, label]}<label>
              {label}<textarea name={key} value={selected?.draft[key] ?? ''} maxlength="2400" rows="2"
              ></textarea>
            </label>{/each}
          <label>
            Owner’s recorded preference<select
              name="preference"
              value={selected?.draft.preference ?? 'Undecided'}
            >
              {#each preferences as preference}<option value={preference}>{preference}</option>{/each}
            </select>
          </label>
        </div>
        <details open={Boolean(comparison || linked.length)}>
          <summary>Attached evidence and assumptions</summary>
          {#if comparison}<p>{comparison.case} · request {comparison.index + 1}</p>
            <button
              type="button"
              class="d-secondary"
              onclick={() => {
                comparison = null;
              }}
            >
              Remove comparison
            </button>
          {:else}<p><a href={conversionUrl('archive')}>Choose a recorded comparison</a></p>{/if}
          <label class="d-check">
            <input type="checkbox" bind:checked={attachCosts} /> Include operating cost assumptions
          </label>
          {#if attachCosts}<div class="d-fields">
              {#each Object.entries(costTerms) as [name, label]}
                <label>
                  {label}<input
                    {name}
                    inputmode="decimal"
                    value={selected?.draft.assumptions[name] ?? ''}
                    placeholder="Unknown"
                  />
                </label>
              {/each}
            </div>{/if}
          {#each observations as observation (observation.id)}
            <label class="d-check">
              <input type="checkbox" value={observation.id} bind:group={linked} />
              {pretty(observation.kind)} · {textDate(observation.saved)}
            </label>
          {/each}
        </details>
      {/key}
      <div class="d-row">
        <button type="submit" disabled={state.busy}>Save revision</button>
        {#if selected}<button
            type="button"
            class="d-secondary"
            disabled={state.busy}
            onclick={() =>
              execute(async () =>
                download(
                  `safe-mandate-r${selected.revision}.json`,
                  await safeRead('dossier', { id: selected.id }),
                ),
              )}
          >
            Export dossier
          </button>{/if}
        {#if selected?.draft.profile === 'A'}<a href={conversionUrl('customer', { mandate: selected.id })}>
            Prepare a customer market card
          </a>{/if}
      </div>
      {#if selected}<p class="d-muted">
          {selected.assessment.status}{selected.assessment.missing.length
            ? ` · Open terms include ${selected.assessment.missing.map((key) => terms[key]).join(', ')}.`
            : ''}
        </p>{/if}
    </form>
    {#if dossier?.operating_statements?.length}
      <section class="d-panel">
        <h3>Saved operating statements</h3>
        {#each dossier.operating_statements as statement}<a
            href={conversionUrl('statements', { sha256: statement.sha256 })}
          >
            Revision {statement.revision} · {textDate(statement.saved)}
          </a>{/each}
      </section>
    {/if}
    {#if selected?.draft.profile === 'A'}
      <section class="d-panel">
        <h3>Sponsor review</h3>
        <p>
          Ask the sponsor to attest to the saved revision and route choice. The signature authorizes zero
          transfers.
        </p>
        <div class="d-row">
          <button disabled={state.busy} onclick={() => reviewRequest()}>
            Create 24-hour review request
          </button><button class="d-secondary" disabled={state.busy} onclick={() => reviewRequest(true)}>
            Open saved request
          </button>
        </div>
        {#if review}
          <Pairs
            rows={[
              ['Expected sponsor', review.challenge.sponsor],
              ['Revision', review.revision],
              ['Expires', textDate(review.expiry)],
              ['EIP-712 digest', review.challenge.digest],
              ['Owner preference', review.dossier.mandate.draft.preference],
            ]}
          />
          <div class="d-row">
            <button class="d-secondary" onclick={() => download('safe-sponsor-review.json', review)}>
              Download dossier and challenge
            </button>
            <button
              class="d-secondary"
              onclick={() => download('safe-review-typed-data.json', review.challenge.typed_data)}
            >
              Download wallet typed data
            </button>
            <button class="d-secondary" disabled={state.busy} onclick={sign}>
              Sign with connected wallet
            </button>
          </div>
          <SafePayload value={review.challenge.typed_data.message} label="Terms shown to the signer" />
          <form
            onsubmit={(event) => {
              event.preventDefault();
              void execute(async () => {
                verification = await safePost('attestation-verify', {
                  request_id: review.request_id,
                  signature: signature.trim(),
                });
              });
            }}
          >
            <label>
              Returned signature<textarea bind:value={signature} required rows="2" spellcheck="false"
              ></textarea>
            </label>
            <button type="submit" disabled={state.busy}>Verify against sponsor address</button>
          </form>
          {#if verification}<p class="d-notice" data-error={!verification.verified}>
              {verification.verified
                ? 'Sponsor signature verified.'
                : 'Signature did not verify for this sponsor.'}
            </p>
            <SafePayload value={verification} label="Signature verification evidence" />{/if}
        {/if}
      </section>
    {/if}
  {/if}
</div>
