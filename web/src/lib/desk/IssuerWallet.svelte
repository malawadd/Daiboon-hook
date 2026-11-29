<script>
  import { onMount } from 'svelte';
  import Pairs from './Pairs.svelte';
  import Workflow from './Workflow.svelte';
  import { amount, api, download, fields, personalSign, raw, stage, url } from './client.js';
  import { actionNames, renewalOffers } from './commission.js';
  let { params } = $props();
  let record = $state(null);
  let instruction = $state(null);
  let challenge = $state(null);
  let consent = $state(null);
  let confirmed = $state(null);
  let executing = $state(false);
  let action = $state('');
  let busy = $state(false);
  let message = $state('');
  let bad = $state(false);
  const id = $derived(params.get('id') || params.get('commission'));
  const incident = $derived(params.get('case'));
  const stages = [
    { label: 'Prepare instruction' }, { label: 'Sign exact terms' },
    { label: 'Execute decision' }, { label: 'Private-chain result' },
  ];
  const allowed = $derived(
    (record?.allowed_actions || []).filter((entry) =>
      ['provision', 'replace', 'renew'].includes(entry.action),
    ),
  );
  const choices = $derived(record ? renewalOffers(record) : []);

  async function run(task, success = '') {
    if (busy) return;
    busy = true;
    bad = false;
    message = '';
    try {
      await task();
      message = success;
    } catch (err) {
      bad = true;
      message = err.message;
    } finally {
      busy = false;
    }
  }
  function clear() {
    instruction = null;
    challenge = null;
    consent = null;
  }
  async function load() {
    if (!id) throw new Error('Open the issuer signer from a commissioning record.');
    record = await api('commission', { params: { id } });
    action =
      allowed.find((entry) => entry.action === params.get('action'))?.action || allowed[0]?.action || '';
    clear();
  }
  onMount(() => run(load));
  function prepare(event) {
    const data = fields(event);
    run(async () => {
      confirmed = null;
      const identity = allowed.find((entry) => entry.action === action);
      instruction = {
        id,
        revision: record.revision,
        action,
        role: identity.role,
        token: crypto.randomUUID(),
      };
      if (action === 'renew')
        Object.assign(instruction, {
          offer_id: data.offer_id,
          term_seconds: Number(data.term_seconds),
          service_budget: raw(data.service_budget),
        });
      consent = null;
      challenge = await api('issuer-challenge', { body: instruction });
    }, 'Review the exact instruction before signing.');
  }
  async function verify(signature) {
    consent = await api('issuer-signature', { body: { consent_id: challenge.id, signature } });
  }
  function execute() {
    return run(async () => {
      executing = true;
      try {
        record = await api('commission-action', { body: { ...instruction, consent_id: consent.consent_id } });
        confirmed = record.history.find((entry) => entry.requestId === id + ':' + instruction.token);
        action = allowed[0]?.action || '';
        clear();
      } finally {
        executing = false;
      }
    }, 'Signed issuer decision recorded on the private chain.');
  }
</script>

<header class="d-head">
  <div>

    <h1>Approve an issuer decision</h1>
    <p>
      Use the registered wallet to sign the funding, standby activation, or renewal terms for this commission.
    </p>
  </div>
  <a class="d-btn d-secondary" href={url('commission', { id, op: params.get('action'), case: incident })}>Back to commission</a>
</header>
{#if message}<p class="d-notice" data-error={bad} role={bad ? 'alert' : 'status'}>{message}</p>{/if}
{#if record}
  <Workflow title="Issuer decision" {stages} current={confirmed ? 4 : consent ? 2 : challenge ? 1 : 0}
    owner={executing ? 'Private-chain relay' : 'Registered issuer'}
    next={executing ? 'The local runtime is applying the verified issuer decision.' : confirmed
      ? 'Inspect the commission’s resulting state or its receipts.' : consent
        ? 'The signature is verified. Execute the decision to apply the terms.' : challenge
          ? 'Sign the exact instruction with the registered issuer wallet.' : 'Choose an available issuer action.'} />
  <section class="d-panel">
    <h2>{record.request.title}</h2>
    <Pairs
      rows={[
        ['Signing wallet', record.request.issuer_wallet || 'Local test authority'],
        ['Commission revision', record.revision],
        ['Market status', stage(record.status)],
      ]}
    /><a href={url('activity', { id })}>Open issuer activity</a>
  </section>
  {#if confirmed}<section class="d-panel">
    <h2>{actionNames[confirmed.action]} recorded</h2>
    <Pairs rows={[['Confirmed revision', confirmed.revision], ['Private-chain block', confirmed.block]]} />
    {#each confirmed.receipts?.filter((entry) => entry.transactionHash && !entry.ephemeral) || [] as receipt}
      <a href={url('activity', { id, tx: receipt.transactionHash })}>Inspect receipt {receipt.transactionHash.slice(0, 12)}…</a>
    {/each}
  </section>{/if}
  {#if record.request.issuer_wallet && allowed.length}
    <section class="d-panel">
      <h2>Prepare an instruction</h2>
      <form onsubmit={prepare} oninput={clear} inert={busy}>
        <label>
          Issuer action<select bind:value={action}>
            {#each allowed as entry}<option value={entry.action}>{actionNames[entry.action]}</option>{/each}
          </select>
        </label>
        {#if action === 'renew'}<div class="d-fields">
            <label class="d-wide">
              Provider for the next term<select name="offer_id" required>
                {#each choices as entry}<option value={entry.id}>{entry.name}</option>{/each}
              </select>
            </label><label>
              Duration · seconds<input
                name="term_seconds"
                type="number"
                min="600"
                max="2592000"
                value={record.term?.term_seconds}
                required
              />
            </label><label>
              Service budget · dUSD<input
                name="service_budget"
                inputmode="decimal"
                value={amount(record.term?.service_budget, false)}
                required
              />
            </label>
          </div>{/if}
        <button disabled={busy || !action || (action === 'renew' && !choices.length)}>
          Prepare issuer message
        </button>
      </form>
    </section>
  {:else}<p class="d-empty">
      {record.request.issuer_wallet
        ? 'No issuer decision is available to sign at this stage.'
        : 'This request uses the local issuer account. Set an issuer wallet when creating a request to require its signature.'}
    </p>{/if}
  {#if challenge}<section class="d-panel">
      <h2>Exact message to sign</h2>
      <pre>{challenge.message}</pre>
      <div class="d-row">
        <button
          disabled={busy}
          onclick={() =>
            run(
              async () => verify(await personalSign(challenge.message, challenge.issuer_wallet)),
              'Issuer signature verified.',
            )}
        >
          Sign with browser wallet
        </button><button
          class="d-secondary"
          onclick={() => download('issuer-decision.txt', challenge.message, 'text/plain;charset=utf-8')}
        >
          Download message
        </button>
      </div>
      <form
        onsubmit={(event) => {
          const { signature } = fields(event);
          run(() => verify(signature.trim()), 'Issuer signature verified.');
        }}
      >
        <label>
          Personal-sign signature<input
            name="signature"
            required
            spellcheck="false"
            pattern={'0x[0-9a-fA-F]{130}'}
          />
        </label><button class="d-secondary" disabled={busy}>Verify signature</button>
      </form>
      {#if consent}<div class="d-row">
          <span class="d-pill" data-tone="active">Verified</span><button
            disabled={busy}
            onclick={execute}
          >
            Execute signed decision
          </button>
        </div>{/if}
    </section>{/if}
{/if}
