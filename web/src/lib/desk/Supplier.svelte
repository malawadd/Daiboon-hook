<script>
  import { getContext, onMount } from 'svelte';
  import { workspaceNavigationKey } from '#lib/workspace-navigation.mjs';
  import Pairs from './Pairs.svelte';
  import { amount, api, download, fields, personalSign, pretty, raw, short, stage } from './client.js';
  let bearer = $state('');
  let record = $state(null);
  let challenge = $state(null);
  let step = $state('');
  let busy = $state(false);
  let message = $state('');
  let bad = $state(false);
  let receipt = $state(null);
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
    } finally {
      busy = false;
    }
  }
  function apply(data) {
    record = data;
    navigation?.setSupplierMarket(record.id);
    if (!steps.includes(step)) step = steps[0] || '';
  }
  async function load() {
    navigation?.setSupplierMarket(null);
    if (!bearer) throw new Error('Open the private invitation URL supplied by the issuer.');
    apply(await send('supplier-request'));
  }
  onMount(() => {
    const fragment = location.hash.slice(1);
    if (/^[A-Za-z0-9_-]{43}$/.test(fragment)) {
      bearer = fragment;
      sessionStorage.setItem('daiboon.supplier.invitation', bearer);
      history.replaceState(history.state, '', location.pathname + location.search);
    } else bearer = sessionStorage.getItem('daiboon.supplier.invitation') || '';
    run(load);
    return () => navigation?.setSupplierMarket(null);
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
    }, 'Unsigned supplier transaction prepared.');
  }
  function relay(event) {
    const data = fields(event);
    return run(
      async () =>
        apply(
          await command('commission/provider-submit', {
            id: record.id,
            revision: record.revision,
            provider_wallet: record.provider_wallet,
            intent_id: prepared.intentId,
            raw_transaction: data.raw.trim(),
          }),
        ),
      'Signed transaction relayed. Inspect the settlement evidence.',
    );
  }
</script>

<header class="d-head">
  <div>

    <h1>{record?.request.title || 'Supplier portal'}</h1>
    <p>
      {record?.request.objective ||
        'Use the issuer’s invitation to review the market and sign with your own wallet.'}
    </p>
  </div>
  <a class="d-btn d-secondary" href="/api/supplier-kit.zip" download>Download supplier kit</a>
</header>
{#if message}<p class="d-notice" data-error={bad} role={bad ? 'alert' : 'status'}>{message}</p>{/if}
{#snippet policyControls()}{#each policyFields as [key, label, initial]}<label>
      {label}<input name={key} type="number" value={initial} required />
    </label>{/each}{/snippet}
{#if record}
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
        ['Service budget', `${amount(record.term?.service_budget ?? record.request.service_budget)} dUSD`],
        ['Service term', `${record.term?.term_seconds ?? record.request.term_seconds} seconds`],
      ]}
    />
    <details>
      <summary>Issuer request terms</summary>
      <pre>{JSON.stringify(record.request, null, 2)}</pre>
    </details>
  </section>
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
                  <option value="operator3">Operator account 3</option><option value="operator">
                    Operator account 1
                  </option>
                </select>
              </label><label>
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
                  value="9000"
                />
              </label><label>
                Compensation<select name="feeClaim">
                  <option value="retainer">Service retainer</option><option value="lp_fees">
                    Claim LP fees
                  </option>
                </select>
              </label>
              <label class="d-wide">
                Operating policy<textarea name="policy" required rows="2"></textarea>
              </label>{@render policyControls()}
            </div>
            <button disabled={busy}>Prepare offer for signature</button>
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
          <form onsubmit={prepare}>
            <label>
              Provider action<select bind:value={step}>
                {#each steps as key}<option value={key}>{stepNames[key] || pretty(key)}</option>{/each}
              </select>
            </label>
            {#if step === 'operate'}<div class="d-fields">{@render policyControls()}</div>
              <label>Reason for the operation<textarea name="rationale" required></textarea></label>{/if}
            {#if step === 'claim'}<label>
                Service agreement<select name="agreement" required>
                  {#each record.allowed_provider_steps.filter((entry) => entry.step === 'claim') as entry}<option
                      value={entry.agreement_id}
                    >
                      Agreement {entry.agreement_id}
                    </option>{/each}
                </select>
              </label>{/if}
            <button disabled={busy}>Prepare supplier transaction</button>
          </form>
        </section>{/if}
      {#if prepared?.unsignedTransaction && !prepared.transactionHash && !prepared.receipt}<section
          class="d-panel"
        >
          <h2>Prepared transaction</h2>
          <Pairs
            rows={[
              ['Action', pretty(prepared.step)],
              ['Unsigned hash', prepared.unsignedHash],
              ['Expires', prepared.expiresAt],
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
          <form onsubmit={relay}>
            <label>
              Raw signed transaction<textarea name="raw" required rows="3" spellcheck="false"></textarea>
            </label><button disabled={busy}>Relay signed transaction</button>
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
            <pre>{JSON.stringify(offer, null, 2)}</pre>
          </details>{:else}<p class="d-empty">No offers from this wallet yet.</p>{/each}
      </section>
      <section class="d-panel">
        <h2>Service agreements</h2>
        {#each record.service?.agreements || [] as entry (entry.id)}<Pairs
            rows={[
              ['Agreement', entry.id],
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
        {#if prepared?.transactionHash || prepared?.receipt}<details>
            <summary>
              Last submitted transaction · {short(
                prepared.transactionHash || prepared.receipt?.transactionHash,
              )}
            </summary>
            <pre>{JSON.stringify(prepared, null, 2)}</pre>
          </details>{/if}
        <form
          onsubmit={(event) => {
            const data = fields(event);
            run(async () => {
              receipt = await send('supplier-receipt', undefined, { hash: data.hash });
            });
          }}
        >
          <label>
            Transaction hash<input name="hash" required pattern={'0x[0-9a-fA-F]{64}'} spellcheck="false" />
          </label><button class="d-secondary" disabled={busy}>Verify receipt</button>
        </form>
        {#if receipt}<details open>
            <summary>Verified private-chain receipt</summary>
            <pre>{JSON.stringify(receipt, null, 2)}</pre>
          </details>{/if}
      </section>
    </aside>
  </div>
{/if}
