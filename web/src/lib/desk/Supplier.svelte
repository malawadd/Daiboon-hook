<script>
  import { getContext, onMount, tick } from 'svelte';
  import { workspaceNavigationKey } from '#lib/workspace-navigation.mjs';
  import Pairs from './Pairs.svelte';
  import ServiceCheck from './ServiceCheck.svelte';
  import Workflow from './Workflow.svelte';
  import { amount, api, download, fields, personalSign, pretty, raw, short, stage, textDate, url } from './client.js';
  import { defaultSupplierFee, termPairs } from './commission.js';
  let bearer = $state('');
  let record = $state(null);
  let archivedMarket = $state(null);
  let challenge = $state(null);
  let step = $state('');
  let busy = $state(false);
  let message = $state('');
  let bad = $state(false);
  let receipt = $state(null);
  let receiptHash = $state('');
  let receiptAction = $state('');
  let receiptPending = $state(false);
  let receiptError = $state('');
  let receiptDialog;
  let receiptBody;
  let receiptLookup;
  let receiptTrigger;
  let receiptScroll;
  let invitationChecked = $state(false);
  let feeOverride = $state(undefined);
  let deploymentBps = $state(8000);
  let ceilingBps = $state(9000);
  let rawTransaction = $state('');
  let relaying = $state(false);
  let pending;
  const navigation = getContext(workspaceNavigationKey);
  const stepNames = {
    accept_agreement: 'Accept service agreement',
    accept_mandate: 'Accept operating mandate',
    operate: 'Propose and execute a liquidity position',
    claim: 'Claim earned service pay',
  };
  const steps = $derived([...new Set((record?.allowed_provider_steps || []).map((entry) => entry.step))]);
  const prepared = $derived(record?.provider_transaction);
  const unsigned = $derived(prepared?.unsignedTransaction && !prepared.transactionHash && !prepared.receipt);
  const externallyOperated = $derived(record?.market?.vault?.operator?.toLowerCase() === record?.provider_wallet?.toLowerCase());
  const newestOffer = $derived(record?.own_offers?.find((offer) => offer.id === record.selection?.offer_id) || record?.own_offers?.[0]);
  const verifiedPayment = $derived.by(() => {
    const contracts = record?.market?.contracts;
    const escrow = contracts?.escrow?.address.toLowerCase();
    const quote = contracts?.quote?.address.toLowerCase();
    const payee = record?.provider_wallet?.toLowerCase();
    if (receipt?.receipt?.status !== '0x1' || !escrow || !quote || !payee) return null;
    const events = receipt.events || [];
    const claims = events.filter((event) => event.name === 'Claimed' && event.address.toLowerCase() === escrow &&
      event.fields?.to === payee && event.fields.unit === 'quote' && event.fields.amount_raw != null);
    if (claims.length !== 1) return null;
    const claim = claims[0].fields;
    const transfers = events.filter((event) => event.name === 'Transfer' && event.address.toLowerCase() === quote &&
      event.fields?.unit === claim.unit && event.fields.from === escrow && event.fields.to === payee &&
      event.fields.amount_raw === claim.amount_raw);
    return transfers.length === 1 ? claim : null;
  });
  const mandateStages = [
    { label: 'Signed offer' }, { label: 'Curator review and issuer funding' },
    { label: 'Agreement and mandate' }, { label: 'Operate' }, { label: 'Earned pay' },
  ];
  const authority = $derived.by(() => {
    if (!record || (record.status === 'requested' && !newestOffer))
      return [0, 'Supplier', 'Prepare and sign terms for the invited wallet.'];
    if (record.status === 'requested' && newestOffer.review?.decision === 'reject')
      return [0, 'Supplier', 'Review the curator’s rationale before proposing new terms.'];
    if (record.status === 'requested') return [1, newestOffer.review?.decision === 'approve' ? 'Issuer' : 'Curator',
      newestOffer.review?.decision === 'approve' ? 'The issuer selects a reviewed offer and funds the term.' : 'The curator reviews the signed offer revision.'];
    if (!record.selection && !record.service.agreements.length)
      return [-1, 'Issuer', 'This wallet has no appointment for the current market.'];
    if (record.status === 'selected')
      return [1, 'Issuer', 'The issuer funds the inventory and service escrow.'];
    if (steps.includes('accept_agreement')) return [2, 'Supplier', 'Accept the funded service agreement with the invited wallet.'];
    if (steps.includes('accept_mandate')) return [2, 'Supplier', 'Accept the proposed operating mandate with the same wallet.'];
    if (['ready', 'awaiting_acceptance'].includes(record.status))
      return [2, 'Issuer and appointed providers', 'Once all acceptances are recorded, the issuer opens the market.'];
    if (record.status === 'active' && externallyOperated)
      return [3, 'Active supplier', steps.includes('operate')
        ? 'Operate within the deployment ceiling. Claim earned pay when available.'
        : 'This wallet is recorded as the vault operator. Operating actions are unavailable at the current block.'];
    if (record.status === 'active' && record.service.agreements.length && record.service.agreements.every((agreement) => agreement.cancelled))
      return [4, 'Former supplier', steps.includes('claim')
        ? 'Operating authority has passed to another operator. Claim the amount vested on this agreement.'
        : 'Operating authority has passed to another operator. Review the ended agreement and any paid service claims.'];
    if (record.status === 'active' && record.market?.vault?.fallback?.toLowerCase() === record.provider_wallet.toLowerCase() &&
        record.service.agreements.some((agreement) => agreement.accepted && agreement.covers && !agreement.cancelled))
      return [2, 'Standby supplier', 'This wallet has accepted standby coverage. The issuer must activate it before it can operate.'];
    if (steps.includes('claim')) return [4, 'Supplier payee', 'Claim the amount vested on this agreement.'];
    if (record.status === 'active') return [4, 'Supplier', 'Track this wallet’s service agreement and earned pay. The active vault operator is listed below.'];
    return [4, 'Supplier payee', 'Inspect the final agreement and any paid service claims.'];
  });
  const txStages = [{ label: 'Prepare' }, { label: 'Sign offline' }, { label: 'Relay' }, { label: 'Private receipt' }];
  const readyToRelay = $derived(/^0x(?:[0-9a-fA-F]{2}){1,32000}$/.test(rawTransaction.trim()));
  const policyFields = [
    ['lower', 'Lower tick', -2400],
    ['upper', 'Upper tick', 2400],
    ['fee', 'Swap fee · millionths', 3000],
    ['deployBps', 'Deploy · bps', 8000],
  ];
  const policy = (data) => Object.fromEntries(policyFields.map(([key]) => [key, Number(data[key])]));
  const send = (endpoint, body, params) => api(endpoint, { body, params, bearer });

  async function command(endpoint, fields) {
    const fingerprint = JSON.stringify([endpoint, fields]);
    if (pending?.fingerprint !== fingerprint) pending = { fingerprint, token: crypto.randomUUID() };
    const data = await send(endpoint, { ...fields, token: pending.token });
    pending = null;
    return data;
  }

  async function run(task, success = '') {
    if (busy) return;
    busy = true;
    bad = false;
    message = '';
    try {
      await task();
      message = success;
    } catch (err) {
      message = err.message;
      bad = true;
      if (/revision changed/i.test(message) && bearer) {
        try {
          apply(await send('supplier-request'));
          message = 'The market advanced. Review revision ' + record.revision + ' and prepare the action again.';
        } catch { /* Keep the original error and the explicit Refresh action. */ }
      }
    } finally {
      busy = false;
    }
  }
  function apply(data) {
    archivedMarket = null;
    if (record?.id !== data.id || record?.revision !== data.revision || record?.market?.blockHash !== data.market?.blockHash) {
      feeOverride = undefined;
    }
    record = data;
    navigation?.setSupplierMarket(record.id);
    if (!steps.includes(step)) step = steps[0] || '';
  }
  async function load() {
    navigation?.setSupplierMarket(null);
    if (!bearer) return;
    try {
      apply(await send('supplier-request'));
    } catch (error) {
      if (error.status !== 404) throw error;
      const { markets } = await send('market-history');
      if (markets.length !== 1 || markets[0].nativeDesk || markets[0].status !== 'archived') throw error;
      record = null;
      archivedMarket = markets[0];
      navigation?.setSupplierMarket(archivedMarket.id);
    }
  }
  onMount(() => {
    const fragment = location.hash.slice(1);
    if (/^[A-Za-z0-9_-]{43}$/.test(fragment)) {
      bearer = fragment;
      sessionStorage.setItem('daiboon.supplier.invitation', bearer);
      history.replaceState(history.state, '', location.pathname + location.search);
    } else bearer = sessionStorage.getItem('daiboon.supplier.invitation') || '';
    invitationChecked = true;
    run(async () => {
      await load();
      const hash = new URLSearchParams(location.search).get('receipt');
      if (record && /^0x[0-9a-f]{64}$/i.test(hash || '')) await inspectReceipt(hash, null);
    });
    return () => {
      receiptLookup?.abort();
      navigation?.setSupplierMarket(null);
    };
  });
  function createChallenge(event) {
    const data = fields(event);
    return run(async () => {
      const offer = {
        id: data.offer_id.trim(),
        name: data.name.trim(),
        author: data.author.trim(),
        policy: data.policy.trim(),
        daily_price: raw(data.price),
        max_deploy_bps: Number(data.maxDeployment),
        fee_claim: data.feeClaim,
        parameters: policy(data),
      };
      challenge = await command('provider-offer-challenge', {
        id: record.id,
        revision: record.revision,
        role: data.role,
        provider_wallet: record.provider_wallet,
        execution_mode: data.mode,
        offer,
      });
    }, 'Review the exact offer before signing.');
  }
  async function submitOffer(signature) {
    apply(await send('provider-offer-submit', { challenge_id: challenge.challenge_id, signature }));
    challenge = null;
  }
  function prepare(event) {
    const data = fields(event);
    return run(async () => {
      const body = {
        id: record.id,
        revision: record.revision,
        provider_wallet: record.provider_wallet,
        step,
      };
      if (step === 'operate')
        Object.assign(body, { parameters: policy(data), rationale: data.rationale.trim() });
      if (step === 'claim' && data.agreement) body.agreement_id = data.agreement;
      apply(await command('commission/provider-prepare', body));
      rawTransaction = '';
    }, 'Unsigned supplier transaction prepared.');
  }
  async function inspectReceipt(hash, trigger, action = '') {
    if (receiptDialog?.open) return;
    receiptLookup?.abort();
    const lookup = new AbortController();
    receiptLookup = lookup;
    receiptTrigger = trigger;
    receiptScroll = [window.scrollX, window.scrollY];
    receiptHash = hash;
    receiptAction = action;
    receipt = null;
    receiptPending = true;
    receiptError = '';
    await tick();
    if (lookup.signal.aborted) return;
    receiptDialog.showModal();
    receiptBody.scrollTop = 0;
    try {
      const data = await api('supplier-receipt', { params: { hash }, bearer, signal: lookup.signal });
      if (!lookup.signal.aborted) receipt = data;
    } catch (error) {
      if (!lookup.signal.aborted) receiptError = error.message;
    } finally {
      if (!lookup.signal.aborted) receiptPending = false;
    }
  }
  function verifyReceipt(event) {
    const trigger = event.currentTarget.contains(document.activeElement) ? document.activeElement : event.submitter;
    inspectReceipt(fields(event).hash.trim(), trigger);
  }
  function returnToReceipts() {
    if (receiptDialog.open || !receiptLookup) return;
    receiptLookup?.abort();
    receiptLookup = null;
    receiptTrigger?.focus({ preventScroll: true });
    if (receiptScroll) window.scrollTo(...receiptScroll);
    receiptTrigger = null;
    receiptScroll = null;
  }
  function closeReceipt(event) {
    event?.preventDefault();
    receiptDialog.close();
    returnToReceipts();
  }
  function relay(event) {
    const data = fields(event);
    return run(async () => {
      relaying = true;
      try {
        apply(await command('commission/provider-submit', {
            id: record.id,
            revision: record.revision,
            provider_wallet: record.provider_wallet,
            intent_id: prepared.intentId,
            raw_transaction: data.raw.trim(),
          }));
        rawTransaction = '';
      } finally {
        relaying = false;
      }
    }, 'Supplier transaction confirmed on the private chain.');
  }
</script>

<header class="d-head">
  <div>

    <h1 data-tour="desk-supplier-portal">{record?.request.title || archivedMarket?.label || 'Supplier portal'}</h1>
    <p>
      {record?.request.objective || (archivedMarket ? 'Your invitation covers the retained service records for this market.' :
        'Use the issuer’s invitation to review the market and sign with your own wallet.')}
    </p>
  </div>
  {#if archivedMarket}
    <a class="d-btn d-secondary" href={url('history', { id: archivedMarket.id })}>Open service records</a>
  {:else}
    <a class="d-btn d-secondary" href="/api/supplier-kit.zip" download>Download supplier kit</a>
  {/if}
</header>
{#if message}<p class="d-notice" data-error={bad} role={bad ? 'alert' : 'status'}>{message}</p>{/if}
{#snippet policyControls(operating)}
  {@const feePips = feeOverride ?? defaultSupplierFee(record, operating)}
  {#each policyFields as [key, label, initial]}<label>
      {label}<input name={key} type="number" value={key === 'fee' ? feePips : initial}
        min={key === 'fee' ? (record?.request?.lp_fee_terms?.minimum ?? 500) : undefined}
        max={key === 'fee' ? (record?.request?.lp_fee_terms?.maximum ?? 10000) : undefined} required oninput={(event) => {
        if (key === 'fee') feeOverride = event.currentTarget.valueAsNumber;
        if (key === 'deployBps') deploymentBps = event.currentTarget.valueAsNumber;
      }} />
      {#if key === 'fee' && Number.isFinite(feePips)}<small>{feePips / 10000}% per swap</small>
      {:else if key === 'deployBps' && Number.isFinite(deploymentBps)}<small>{deploymentBps / 100}% of available inventory</small>
      {:else if key === 'lower' || key === 'upper'}<small>{key === 'lower' ? 'Start' : 'End'} of the concentrated liquidity price range</small>{/if}
    </label>{/each}{/snippet}
{#if record}
  <Workflow title="Supplier appointment" stages={mandateStages} current={authority[0]} owner={authority[1]} next={authority[2]} />
  <section class="d-panel">
    <div class="d-row d-between">
      <h2>Invited commission</h2>
      <button class="d-secondary" disabled={busy} onclick={() => run(load, 'Supplier request refreshed.')}>
        Refresh
      </button>
    </div>
    <Pairs
      rows={[
        ['Invited wallet', record.provider_wallet],
        ['Stage', stage(record.status)],
        ['Commission revision', record.revision],
        ['Issuer’s service budget ceiling', `${amount(record.term?.service_budget ?? record.request.service_budget)} dUSD`],
        ['Funded service escrow', record.market?.config?.serviceBudget != null ? amount(record.market.config.serviceBudget) + ' dUSD at funding' : null],
        ['Service term', `${record.term?.term_seconds ?? record.request.term_seconds} seconds`],
        ['Offer execution mode', newestOffer?.provider_identity?.execution_mode === 'provider_owned' ? 'Invited wallet' : newestOffer ? 'Desk operator' : null],
        ['Active vault operator', record.market?.vault?.operator],
      ]}
    />
    {#if record.market}
      <section class="mandate-position" aria-label="Observed pool position">
        <span>Pool at block {record.market.blockNumber}</span>
        <strong>{record.market.vault.positionCount} open {record.market.vault.positionCount === 1 ? 'position' : 'positions'} · {record.market.pool.lpFee / 10000}% swap fee</strong>
        {#each record.market.vault.positions as position (position.id)}
          <small>Tick range {position.lower} to {position.upper} · {position.liquidity} liquidity units</small>
        {/each}
      </section>
    {/if}
    <details>
      <summary>Issuer request terms</summary>
      <Pairs rows={termPairs(record.request, record.term ?? record.request)} />
    </details>
  </section>
  {#if record.market}{#key record.id}<ServiceCheck marketId={record.id} assetSymbol={record.market.symbol || record.market.config?.symbol || 'asset'} {bearer} />{/key}{/if}
  {#if record.market}<a href="/api/performance-terms-guide" download>Review optional liquidity bands and performance pay · operator guide</a>{/if}
  <div class="d-split">
    <div class="d-stack">
      {#if record.status === 'requested'}<section class="d-panel">
          <h2>Submit supplier terms</h2>
          <form
            onsubmit={createChallenge}
            oninput={() => {
              challenge = null;
            }}
            inert={busy}
          >
            <div class="d-fields">
              <label>
                Offer ID<input
                  name="offer_id"
                  value="custom_supplier"
                  required
                  pattern={'custom_[a-z0-9_]{1,35}'}
                />
              </label><label>Offer name<input name="name" required /></label><label>
                Author or business name<input name="author" required />
              </label>
              <label>
                Commercial role<select name="role">
                  <option value="operator3">Inventory operator (account 3)</option><option value="operator">
                    Range operator (account 1)
                  </option>
                </select>
              <small>The commercial role identifies the offer. Choose its signer separately.</small></label><label>
                Execution authority<select name="mode">
                  <option value="provider_owned">My wallet signs market transactions</option><option
                    value="desk_relay"
                  >
                    Desk account operates the market
                  </option>
                </select>
              </label><label>
                Daily service price · dUSD<input name="price" inputmode="decimal" required value="50" />
              </label><label>
                Maximum deployment · bps<input
                  name="maxDeployment"
                  type="number"
                  min="1"
                  max="10000"
                  required
                  bind:value={ceilingBps}
                /><small>{ceilingBps / 100}% maximum share of inventory</small>
              </label><label>
                Compensation<select name="feeClaim">
                  <option value="retainer">Service retainer</option><option value="lp_fees">
                    Claim LP fees
                  </option>
                </select>
              </label>
              <label class="d-wide">
                Operating policy<textarea name="policy" required rows="2"></textarea>
              </label>{@render policyControls(false)}
            </div>
            <button data-tour="desk-supplier-offer" disabled={busy}>Prepare offer for signature</button>
          </form>
        </section>{/if}
      {#if challenge}<section class="d-panel">
          <h2>Sign the exact offer</h2>
          <pre>{challenge.message}</pre>
          <div class="d-row">
            <button
              disabled={busy}
              onclick={() =>
                run(
                  async () => submitOffer(await personalSign(challenge.message, record.provider_wallet)),
                  'Signed offer delivered for curator review.',
                )}
            >
              Sign with browser wallet
            </button><button
              class="d-secondary"
              onclick={() =>
                download('supplier-offer-message.txt', challenge.message, 'text/plain;charset=utf-8')}
            >
              Download message
            </button>
          </div>
          <form
            onsubmit={(event) => {
              const { signature } = fields(event);
              run(() => submitOffer(signature.trim()), 'Signed offer delivered for curator review.');
            }}
          >
            <label>
              Personal-sign signature<input
                name="signature"
                required
                pattern={'0x[0-9a-fA-F]{130}'}
                spellcheck="false"
              />
            </label><button class="d-secondary" disabled={busy}>Submit signed offer</button>
          </form>
        </section>{/if}
      {#if steps.length}<section class="d-panel">
          <h2>Supplier instructions</h2>
          <form onsubmit={prepare} inert={busy}>
            <label>
              Provider action<select bind:value={step}>
                {#each steps as key}<option value={key}>{stepNames[key] || pretty(key)}</option>{/each}
              </select>
            </label>
            {#if step === 'operate'}<div class="d-fields">{@render policyControls(true)}</div>
              <label>Reason for the operation<textarea name="rationale" required></textarea></label>{/if}
            {#if step === 'claim'}<label>
                Service agreement<select name="agreement" required>
                  {#each record.allowed_provider_steps.filter((entry) => entry.step === 'claim') as entry}
                    {@const agreement = record.service.agreements.find((item) => String(item.id) === String(entry.agreement_id))}
                    <option
                      value={entry.agreement_id}
                    >
                      Agreement {entry.agreement_id} · {amount(agreement?.claimable)} dUSD claimable
                    </option>{/each}
                </select>
              </label>{/if}
            <button disabled={busy}>Prepare supplier transaction</button>
          </form>
        </section>{/if}
      {#if unsigned}<section
          class="d-panel"
        >
          <h2>Prepared transaction</h2>
          <Workflow title="Supplier transaction" stages={txStages} current={relaying || readyToRelay ? 2 : 1}
            owner={relaying ? 'Private-chain relay' : 'Invited wallet'} next={relaying
              ? 'The relay is verifying the signature and checking the mined receipt.'
              : readyToRelay ? 'A signed transaction is attached for relay.' : 'Sign the exact prepared transaction with the invited wallet.'} />
          <Pairs
            rows={[
              ['Action', pretty(prepared.step)],
              ['Agreement', prepared.agreementId],
              ['Source block', prepared.sourceBlock?.number],
              ['Operating epoch', prepared.operatorEpoch],
              ['Unsigned hash', prepared.unsignedHash],
              ['Expires', textDate(prepared.expiresAt)],
            ]}
          />
          <details>
            <summary>Review complete transaction</summary>
            <pre>{JSON.stringify(prepared, null, 2)}</pre>
          </details>
          <button
            class="d-secondary"
            onclick={() => download(`supplier-${prepared.intentId}-unsigned.json`, prepared)}
          >
            Download unsigned transaction
          </button>
          <form onsubmit={relay} inert={busy}>
            <label>
              Raw signed transaction<textarea name="raw" bind:value={rawTransaction} required rows="3" spellcheck="false"></textarea>
            </label><button disabled={busy || !readyToRelay}>Relay signed transaction</button>
          </form>
        </section>{/if}
    </div>
    <aside class="d-stack">
      <section class="d-panel">
        <h2>Signed offers</h2>
        {#each record.own_offers || [] as offer (offer.id)}<details>
            <summary>
              {offer.name} · {offer.review ? pretty(offer.review.decision) : 'Awaiting review'}
            </summary>
            <Pairs rows={[
              ['Quoted retainer', `${amount(offer.total_price)} dUSD`],
              ['Deployment ceiling', offer.max_deploy_bps == null ? null : `${offer.max_deploy_bps / 100}%`],
              ['Compensation', pretty(offer.fee_claim)],
              ['Review rationale', offer.review?.rationale],
              ['Offer digest', offer.sha256],
            ]} />
          </details>{:else}<p class="d-empty">No offers from this wallet yet.</p>{/each}
      </section>
      <section class="d-panel">
        <h2>Service agreements</h2>
        {#each record.service?.agreements || [] as entry (entry.id)}<Pairs
            rows={[
              ['Agreement', entry.id],
              ['Status', entry.cancelled ? 'Ended' : entry.accepted ? 'Accepted' : 'Awaiting acceptance'],
              ['Contracted retainer', amount(entry.total) + ' dUSD'],
              ['Term ends', textDate(entry.end)],
              ['Earned · dUSD', amount(entry.earned)],
              ['Paid · dUSD', amount(entry.paid)],
              ['Claimable · dUSD', amount(entry.claimable)],
            ]}
          />{:else}<p class="d-empty">
            No funded agreements for this wallet.
          </p>{/each}{#if !steps.length}<small>
            No supplier steps are available at the current block.
          </small>{/if}
      </section>
      <section class="d-panel">
        <h2>Supplier receipts</h2>
        {#if prepared?.transactionHash || prepared?.receipt}
          <Workflow title="Supplier transaction" stages={txStages} current={4} owner="Private chain" />
          <details>
            <summary>
              Confirmed {pretty(prepared.step).toLowerCase()} · {short(
                prepared.transactionHash || prepared.receipt?.transactionHash,
              )}
            </summary>
            <Pairs rows={[
              ['Executed by', prepared.executionSigner || prepared.providerWallet],
              ['Block', prepared.receipt?.blockNumber],
              ['Transaction hash', prepared.receipt?.transactionHash || prepared.transactionHash],
              ['Rehearsal restored', prepared.rehearsal?.restoredState?.verified ? 'Verified' : null],
            ]} />
            <button class="d-secondary" onclick={() => download(`supplier-${prepared.intentId}-receipt.json`, prepared)}>Download supplier receipt</button>
          </details>{/if}
        {#each record.signed_receipts || [] as proof (proof.hash)}
          <button class="receipt-row d-secondary" disabled={busy} aria-haspopup="dialog"
            onclick={(event) => inspectReceipt(proof.hash, event.currentTarget, stepNames[proof.step] || pretty(proof.step))}>
            <span>{stepNames[proof.step] || pretty(proof.step)}</span><small>r{proof.revision} · Block {proof.block}</small>
          </button>
        {/each}
        <form onsubmit={verifyReceipt}>
          <label>
            Transaction hash<input name="hash" required pattern={'0x[0-9a-fA-F]{64}'} spellcheck="false" />
          </label><button class="d-secondary" disabled={busy} aria-haspopup="dialog">Verify receipt</button>
        </form>
      </section>
    </aside>
  </div>
{:else if invitationChecked && !bearer && !busy}
  <section class="d-panel"><h2>Open your supplier invitation</h2><p>Open the private invitation URL supplied by the issuer.</p>
    <p class="d-muted">It identifies the commission and the wallet authorized to propose terms.</p></section>
{/if}

<dialog class="supplier-receipt-dialog" aria-labelledby="supplier-receipt-title" bind:this={receiptDialog} oncancel={closeReceipt} onclose={returnToReceipts}>
  <header class="receipt-dialog-header">
    <div>
      <h2 id="supplier-receipt-title">Supplier receipt</h2>
      {#if receiptAction}<p>{receiptAction}</p>{/if}
    </div>
    <button type="button" class="d-secondary" onclick={closeReceipt}>Back to receipts</button>
  </header>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (The scrolling receipt body needs keyboard focus.) -->
  <div class="receipt-dialog-body" role="region" aria-label="Receipt details" tabindex="0" bind:this={receiptBody}>
    <p class="receipt-hash">{receiptHash}</p>
    {#if receiptPending}<p role="status">Verifying the private-chain receipt…</p>{/if}
    {#if receiptError}<p class="d-notice" data-error="true" role="alert">{receiptError}</p>{/if}
    {#if receipt}
      <section class="mandate-position receipt-proof" aria-label="Verified private-chain receipt">
        <h3>Verified private-chain receipt</h3>
        <span>Block {Number(receipt.block.number)} · {receipt.receipt.status === '0x1' ? 'Successful' : 'Reverted'}</span>
        <small>Signed by {receipt.transaction.from}</small>
        {#if verifiedPayment}
          <div class="receipt-payment">
            <strong>{amount(verifiedPayment.amount_raw)} dUSD paid to the supplier</strong>
            {#if verifiedPayment.agreement_id != null}<span>Agreement {verifiedPayment.agreement_id}</span>{/if}
            <small>The escrow claim and token transfer confirm this payment.</small>
          </div>
        {/if}
        {#each receipt.events || [] as event}
          <div><strong>Log {Number(event.logIndex)} · {event.name}</strong>
            {#if event.fields?.amount_raw != null}<small>{amount(event.fields.amount_raw)} {event.fields.unit === 'quote' ? 'dUSD' : record.market?.config?.symbol} {event.fields.to ? 'to ' + short(event.fields.to) : ''}</small>{/if}
          </div>
        {/each}
        <details><summary>Source transaction and logs</summary><pre>{JSON.stringify(receipt, null, 2)}</pre></details>
      </section>
    {/if}
  </div>
</dialog>

<style>
  .mandate-position { display:grid; gap:.45rem; padding:1rem; margin:.8rem 0; background:#f4f1e8; border-inline-start:3px solid #907648; overflow-wrap:anywhere; }
  .mandate-position > span, .mandate-position small { display:block; font-size:.8rem; color:#61574d; }
  .receipt-row { display:flex; gap:1rem; justify-content:space-between; width:100%; margin:.3rem 0; }
  :global(html):has(.supplier-receipt-dialog[open]) { overflow: hidden; scrollbar-gutter: stable; }
  .supplier-receipt-dialog {
    position: fixed;
    inset: 0;
    margin: auto;
    width: min(50rem, calc(100% - 2rem));
    max-height: calc(100dvh - 2rem);
    padding: 0;
    overflow: hidden;
    color: var(--ink);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 10px;
    box-shadow: 0 18px 54px #2d241d38;
  }
  .supplier-receipt-dialog[open] { display: flex; flex-direction: column; }
  .supplier-receipt-dialog::backdrop { background: #2d241d70; }
  .receipt-dialog-header {
    display: flex;
    flex-wrap: wrap;
    align-items: start;
    justify-content: space-between;
    gap: .75rem;
    padding: 1rem 1.25rem;
    border-bottom: 1px solid var(--line);
  }
  .receipt-dialog-header h2, .receipt-proof h3 { margin: 0; }
  .receipt-dialog-header p { margin: .25rem 0 0; color: var(--muted); }
  .receipt-dialog-body { min-height: 0; overflow: auto; overscroll-behavior: contain; padding: .75rem 1.25rem 1.25rem; }
  .receipt-hash { font: .8rem var(--mono); margin: 0; overflow-wrap: anywhere; }
  .receipt-proof pre { max-height: none; overflow: visible; }
  .receipt-payment { padding: .75rem; border: 1px solid var(--line); background: var(--surface); }
  .receipt-payment span { display: block; }
</style>
