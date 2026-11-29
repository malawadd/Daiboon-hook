<script>
  import { onMount } from 'svelte';
  import { download, fields, pretty, raw } from '#lib/desk/client.js';
  import Pairs from '#lib/desk/Pairs.svelte';
  import EvidencePath from './EvidencePath.svelte';
  import SafePayload from './SafePayload.svelte';
  import { safeExecutionPath } from './integration-evidence.mjs';
  import { conversionUrl, runState, safePost, venues } from './safe.mjs';

  const kinds = {
    hooked_swap: 'Swap through Universal Router',
    local_hook_swap: 'Swap through local hook router',
    facility_quote: 'Quote protected facility',
    facility_swap: 'Swap through protected facility',
    withdraw_all: 'Withdraw sponsor inventory',
    fund: 'Fund sponsor inventory',
    initialize: 'Initialize pool',
    fee_claim_balance: 'Inspect recipient fee claims',
    fee_redeem: 'Redeem recipient fee claims',
  };
  const sponsorActions = ['fund', 'withdraw_all', 'initialize'];
  let { status, params } = $props();
  let state = $state({ busy: false, error: '' });
  let chain = $state(null);
  let action = $state('hooked_swap');
  let venue = $state('hook');
  let sender = $state('');
  let token = $state('');
  let plan = $state(null);
  let execution = $state(null);
  let receipt = $state(null);
  let txHash = $state('');
  let executing = $state(false);
  let planInputVersion = 0;
  let sponsorAction = $derived(sponsorActions.includes(action));
  let feeAction = $derived(action.startsWith('fee_'));
  let safe = $derived(plan?.payload.plan.sender?.toLowerCase() === status.safe_sponsor?.toLowerCase());
  let receiptBlocks = $derived(
    execution?.payload.receipts.map(({ receipt }) => Number(receipt.blockNumber)) ?? [],
  );

  const execute = (operation) => runState(state, operation);

  function setCaller() {
    const role = sponsorAction
      ? venue === 'hook'
        ? 'sponsor'
        : 'facility_sponsor'
      : feeAction
        ? 'external_fee'
        : 'customer';
    sender = chain?.deployment[role] || status.roles[role] || status.safe_sponsor;
  }

  function invalidatePlan() {
    planInputVersion += 1;
    plan = execution = null;
  }

  onMount(
    () =>
      void execute(async () => {
        chain = (await safePost('chain', {})).payload;
        const requested = params?.get('action');
        action = Object.hasOwn(kinds, requested)
          ? requested
          : chain.deployment.universal_router
            ? 'hooked_swap'
            : 'local_hook_swap';
        token = params?.get('token') || chain.deployment.currency0;
        setCaller();
        const requestedReceipt = params?.get('receipt');
        if (/^0x[0-9a-fA-F]{64}$/.test(requestedReceipt || '')) {
          txHash = requestedReceipt;
          receipt = await safePost('receipt', { tx_hash: txHash });
        }
      }),
  );

  function prepare(event) {
    const input = fields(event);
    return execute(async () => {
      invalidatePlan();
      const version = planInputVersion;
      for (const key of ['amount0', 'amount1', 'amount', 'amount_in', 'minimum_out']) {
        if (key in input) input[key] = raw(input[key]);
      }
      try {
        const prepared = await safePost('actions', { action, ...input });
        if (version === planInputVersion) plan = prepared;
      } catch (error) {
        if (version === planInputVersion) throw error;
      }
    });
  }

  function findReceipt(event) {
    event.preventDefault();
    return execute(async () => {
      receipt = await safePost('receipt', { tx_hash: txHash });
    });
  }
  function executePlan() {
    return execute(async () => {
      executing = true;
      try {
        execution = await safePost('execute-local', { plan_id: plan.id });
        txHash = execution.payload.receipts.at(-1)?.receipt.transactionHash || '';
      } finally {
        executing = false;
      }
    });
  }
</script>

<div class="d-stack">
  <h2>Transaction builder</h2>
  {#if state.error}<p class="d-notice" data-error="true" role="alert">{state.error}</p>{/if}
  {#if chain}
    <form class="d-panel" onsubmit={prepare} oninput={invalidatePlan} onchange={invalidatePlan}>
      <h3>Prepare an action</h3>
      <fieldset class="d-fields" disabled={executing}>
        <label>
          Action<select
            value={action}
            onchange={(event) => {
              action = event.currentTarget.value;
              setCaller();
            }}
          >
            {#each Object.entries(kinds).filter(([kind]) => kind !== 'local_hook_swap' || chain.deployment.quote_mode === 'local_execution_router') as [value, label]}<option
                {value}
              >
                {label}
              </option>{/each}
          </select>
        </label>
        <label>
          Caller address<input name="sender" bind:value={sender} pattern={'0x[0-9a-fA-F]{40}'} required />
        </label>
        {#if sponsorAction}
          <label>
            Venue<select
              name="venue"
              value={venue}
              onchange={(event) => {
                venue = event.currentTarget.value;
                setCaller();
              }}
            >
              {#each Object.entries(venues) as [value, label]}<option {value}>{label}</option>{/each}
            </select>
          </label>
          {#if action === 'fund'}
            <label>Shares to fund<input name="amount0" value="0" inputmode="decimal" required /></label>
            <label>Cash to fund<input name="amount1" value="0" inputmode="decimal" required /></label>
          {/if}
        {:else}
          <label>
            Token<select name={feeAction ? 'token' : 'token_in'} bind:value={token}>
              <option value={chain.deployment.currency0}>Shares</option><option
                value={chain.deployment.currency1}
              >
                Cash
              </option>
            </select>
          </label>
          {#if feeAction}
            {#if action === 'fee_redeem'}<label>
                Claims to redeem (whole tokens)<input name="amount" inputmode="decimal" required />
              </label>{/if}
          {:else}
            <label>
              Input in whole tokens<input
                name="amount_in"
                value={params?.get('amount') || '1000'}
                inputmode="decimal"
                required
              />
            </label>
            {#if action !== 'facility_quote'}<label>
                Minimum output (whole tokens)<input
                  name="minimum_out"
                  value={params?.get('minimum') || ''}
                  inputmode="decimal"
                  required
                />
              </label>{/if}
            {#if action === 'hooked_swap'}<label>
                Deadline (Unix seconds)<input
                  name="deadline"
                  value={chain.block.timestamp + 1200}
                  inputmode="numeric"
                  required
                />
              </label>{/if}
          {/if}
        {/if}
      </fieldset>
      <button type="submit" disabled={state.busy}>Check and prepare</button>
    </form>
  {/if}
  {#if plan}
    {@const preflight = plan.payload.preflight}
    <section class="d-panel">
      <h3>Prepared action</h3>
      <EvidencePath
        title={safe ? 'Sponsor authorization' : 'Transaction controls'}
        source={execution ? 'settled' : 'planned'}
        steps={safeExecutionPath(plan, execution, status.safe_sponsor)}
      />
      {#if executing}<p role="status">
        {safe ? 'The local Safe owners are authorizing the prepared calls. The relay then submits the Safe transaction.' : 'The local caller is submitting the prepared calls.'}
      </p>{/if}
      {#if preflight.blockers.length}<p class="d-notice" data-error="true">
          {preflight.blockers.join('. ')}
        </p>{:else}<p>
          {preflight.transactions.length} unsigned transactions at block {plan.payload.block.number}
        </p>{/if}
      {#if preflight.transactions.length}<ol>
          {#each preflight.transactions as tx}<li>{tx.label}</li>{/each}
        </ol>{/if}
      {#each plan.payload.plan.limitations || [] as limitation}<p class="d-muted">{limitation}</p>{/each}
      <div class="d-row">
        <button
          type="button"
          class="d-secondary"
          onclick={() => download('safe-unsigned-action.json', plan.payload)}
        >
          Export plan
        </button>
        {#if !preflight.blockers.length && preflight.transactions.length}
          {#if safe && sponsorAction}<button
              class="d-secondary"
              disabled={state.busy}
              onclick={() =>
                execute(async () =>
                  download(
                    'safe-sponsor-batch.json',
                    await safePost('safe-batch', {
                      plan_id: plan.id,
                      safe_address: plan.payload.plan.sender,
                    }),
                  ),
                )}
            >
              Export for this Safe
            </button>{/if}
          {#if !execution}<button
              disabled={state.busy}
              onclick={executePlan}
            >
              {safe ? 'Approve with two local signers and execute' : 'Execute on private chain'}
            </button>{/if}
        {/if}
      </div>
      <SafePayload value={plan.payload} label="Preflight and unsigned calldata" />
    </section>
  {/if}
  {#if execution}
    <section class="d-panel">
      <h3>Mined transactions</h3>
      {#each execution.payload.receipts as transaction}
        <Pairs rows={[
          ['Call', transaction.step], ['Block', Number(transaction.receipt.blockNumber)],
          ['Transaction hash', transaction.receipt.transactionHash],
        ]} />
        <a href={conversionUrl('actions', { action, receipt: transaction.receipt.transactionHash }) + '#safe-receipt'}>Reconcile this receipt</a>
      {/each}
      <a href={conversionUrl('observations', { observation: execution.id })}>Open execution observation</a>
      <a
        href={conversionUrl('statements', {
          first: Math.min(...receiptBlocks),
          last: Math.max(...receiptBlocks),
        })}
      >
        Review the operating interval
      </a>
      <SafePayload value={execution} label="Receipts and resulting ledger" file="safe-action-receipts" />
    </section>
  {/if}
  <form class="d-panel" id="safe-receipt" onsubmit={findReceipt}>
    <h3>Reconcile a receipt</h3>
    <label>Transaction hash<input bind:value={txHash} pattern={'0x[0-9a-fA-F]{64}'} required /></label>
    <button disabled={state.busy} type="submit">Look up receipt</button>
    {#if receipt}<p>{pretty(receipt.payload.status)}</p>
      <SafePayload value={receipt} label="Receipt and attributed events" file="safe-receipt" />{/if}
  </form>
</div>

<style>
  fieldset {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }
</style>
