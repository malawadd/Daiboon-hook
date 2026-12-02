<script>
  import { amounts, demoRequest, display, short } from './client.js';
  let { market, view, env, actor, role, mode, roles, onPrepare, onEnvironment, onRole, onFund } = $props();
  let name = $state(''),
    symbol = $state(''),
    inventory = $state('1000'),
    cash = $state('1000'),
    service = $state('30'),
    cap = $state('200'),
    fee = $state('3000'),
    error = $state('');
  let minFee = $state(2500),
    initialFee = $state(3000),
    maxFee = $state(3500);
  const same = (a, b) => a && b && a.toLowerCase() === b.toLowerCase();
  let issuer = $derived(same(actor, market.issuer)),
    active = $derived(same(actor, market.vault.operator));
  let offered = $derived(
    same(actor, market.vault.proposedOperator) || same(actor, market.vault.proposedFallback),
  );
  let issued = $derived(!market.protected);
  let reserved = $derived(BigInt(market.service.reserved)),
    balance = $derived(BigInt(market.balances.escrow.quote));
  let openClaims = $derived(market.service.agreements.reduce((n, a) => n + BigInt(a.claimable), 0n));
  let operator = $state(''),
    standby = $state(''),
    enrolling = $state(false),
    enrollment = $state(null);
  const addressPattern = '0x[0-9a-fA-F]{40}';
  async function enroll(address) {
    enrolling = true;
    error = '';
    enrollment = null;
    try {
      enrollment = await demoRequest('approve-fork-supplier', { env, market: market.id, address });
    } catch (e) {
      error = e.message;
    } finally {
      enrolling = false;
    }
  }
  function issue() {
    try {
      error = '';
      onPrepare('issue', {
        name,
        symbol,
        minFee,
        initialFee,
        maxFee,
        ...(operator.trim() ? { operator: operator.trim() } : {}),
        ...(standby.trim() ? { standby: standby.trim() } : {}),
        assetInventory: amounts(inventory, 6),
        quoteInventory: amounts(cash, market.quoteDecimals),
        serviceBudget: amounts(service, market.quoteDecimals),
        flowBudget: cap.trim() === '0' ? '0' : amounts(cap, market.quoteDecimals),
      });
    } catch (e) {
      error = e.message;
    }
  }
</script>

{#if view === 'issue'}
  <section class="panel" data-tour="demo-issuer-panel">
    <div class="panel-title">
      <div>
        <small>Issuer</small>
        <h2>Commission a market</h2>
      </div>
    </div>
    <p>
      Issue an asset, fund its inventory and reserve compensation for the primary and standby suppliers. The
      issuer owns the vault throughout.
    </p>
    {#if env !== 'sepolia'}<button onclick={onEnvironment}>Open a fork token pair</button>{/if}
    {#if env === 'sepolia' && mode === 'demo'}<p class="callout">
        The shared market is already commissioned. Connect an issuer wallet to create an independent market
        here, or choose a fork to commission with a prepared account.
      </p>
    {:else}<form
        onsubmit={(e) => {
          e.preventDefault();
          issue();
        }}
      >
        <div class="form-grid">
          <label
            >Asset name<input
              required
              minlength="2"
              maxlength="60"
              bind:value={name}
              placeholder="Harbor reserve"
            /></label
          ><label
            >Symbol<input
              required
              pattern={'[A-Za-z][A-Za-z0-9]{1,11}'}
              bind:value={symbol}
              placeholder="HBR"
            /></label
          >
          <label>Asset inventory<input required bind:value={inventory} /></label><label
            >{market.quoteSymbol} inventory<input required bind:value={cash} /></label
          ><label>Service budget · {market.quoteSymbol}<input required bind:value={service} /></label><label
            >Net outflow cap · {market.quoteSymbol}<input required bind:value={cap} /></label
          >
        </div>
        <details>
          <summary>Supplier wallets</summary>
          <p>
            Use the prepared suppliers or enter the primary and standby wallets that will sign these
            agreements.
            {env === 'sepolia'
              ? 'Both wallets need approval from the live registry curator.'
              : 'A fork curator can enroll a guest wallet for this rehearsal.'}
          </p>
          <div class="form-grid">
            <label
              >Primary supplier<input
                bind:value={operator}
                pattern={addressPattern}
                placeholder={roles.operator}
                spellcheck="false"
              /></label
            >
            <label
              >Standby supplier<input
                bind:value={standby}
                pattern={addressPattern}
                placeholder={roles.standby}
                spellcheck="false"
              /></label
            >
          </div>
          {#if env !== 'sepolia'}<div class="action-row">
              {#if /^0x[0-9a-f]{40}$/i.test(operator)}<button
                  type="button"
                  disabled={enrolling}
                  onclick={() => enroll(operator)}>Enroll primary on this fork</button
                >{/if}
              {#if /^0x[0-9a-f]{40}$/i.test(standby)}<button
                  type="button"
                  disabled={enrolling}
                  onclick={() => enroll(standby)}>Enroll standby on this fork</button
                >{/if}
            </div>{/if}
          {#if enrollment}<p role="status">
              Eligible supplier · {short(enrollment.address)}{enrollment.receiptHash
                ? ' · Receipt ' + short(enrollment.receiptHash)
                : ''}
            </p>{/if}
        </details>
        <details>
          <summary>LP fee policy</summary>
          <p>Fees are in millionths. A value of 3,000 charges 0.30%.</p>
          <div class="form-grid">
            <label
              >Minimum fee<input required type="number" min="0" max={initialFee} bind:value={minFee} /></label
            ><label
              >Opening fee<input
                required
                type="number"
                min={minFee}
                max={maxFee}
                bind:value={initialFee}
              /></label
            ><label
              >Maximum fee<input
                required
                type="number"
                min={initialFee}
                max="100000"
                bind:value={maxFee}
              /></label
            >
          </div>
        </details>
        <button class="primary" data-tour="demo-issue">Review issuance</button>
      </form>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
    {#if issued && issuer && !market.vault.launched}<hr />
      <h3>Advance {market.symbol}</h3>
      <p>Fund the vault and escrow, have each invited supplier accept, then launch from the issuer wallet.</p>
      <button onclick={() => onPrepare('fund')}>Review next funding step</button>
      <button onclick={() => onPrepare('launch')}>Review launch</button>
      {#if mode === 'wallet' && env !== 'sepolia'}<button onclick={onFund}>Prepare fork balances</button
        >{/if}{/if}
  </section>
{:else if view === 'operations'}
  <section class="panel" data-tour="demo-supplier-panel">
    <div class="panel-title">
      <div>
        <small>Supplier operations</small>
        <h2>Operate under the mandate</h2>
      </div>
    </div>
    <dl class="facts">
      <div>
        <dt>Operating wallet</dt>
        <dd>{short(market.vault.operator)}</dd>
      </div>
      <div>
        <dt>Authority</dt>
        <dd>{market.vault.managementReady ? 'Funded and accepted' : 'Awaiting valid coverage'}</dd>
      </div>
      <div>
        <dt>Standby</dt>
        <dd>
          {market.service.standbyReady
            ? 'Ready for handover'
            : offered
              ? 'Invitation pending'
              : 'No current coverage'}
        </dd>
      </div>
      <div>
        <dt>Fee bounds</dt>
        <dd>{market.policy.minFee / 10000}% – {market.policy.maxFee / 10000}%</dd>
      </div>
    </dl>
    {#if offered}<button class="primary" onclick={() => onPrepare('accept')}>Review mandate acceptance</button
      >{/if}
    {#if active}<form
        onsubmit={(e) => {
          e.preventDefault();
          onPrepare('fee', { fee: Number(fee) });
        }}
      >
        <label
          >LP fee in millionths<input
            type="number"
            min={market.policy.minFee}
            max={market.policy.maxFee}
            required
            bind:value={fee}
          /></label
        ><button>Review fee change</button>
      </form>
      {#if issued && market.vault.launched}<button onclick={() => onPrepare('liquidity')}
          >Review liquidity placement</button
        >{/if}
    {:else if mode === 'demo' && same(market.vault.operator, roles.standby)}<button
        onclick={() => onRole('standby')}>Use active supplier account</button
      >
    {:else if mode === 'demo' && same(market.vault.operator, roles.operator)}<button
        onclick={() => onRole('supplier')}>Use active supplier account</button
      >{/if}
    {#if issuer}<div class="callout">
        <h3>Operator continuity</h3>
        <p>Handover changes the operating wallet on this pool. Inventory stays in the issuer vault.</p>
        <button onclick={() => onPrepare(market.service.standbyReady ? 'handover' : 'proposeStandby')}
          >{market.service.standbyReady ? 'Review standby handover' : 'Review standby offer'}</button
        >
      </div>{/if}
    <h3>Service agreements</h3>
    {#each market.service.agreements as a}<div class="line">
        <span
          ><b>Agreement {a.id}</b><small
            >{short(a.provider)} · {a.cancelled ? 'Ended' : a.accepted ? 'Accepted' : 'Offered'}</small
          ></span
        ><span>{display(a.claimable, market.quoteDecimals)} {market.quoteSymbol} claimable</span>
        <details>
          <summary>Terms</summary>
          <p>{new Date(a.start * 1000).toLocaleString()} – {new Date(a.end * 1000).toLocaleString()}</p>
          <p>
            {display(a.total, market.quoteDecimals)}
            {market.quoteSymbol} contracted · {display(a.earned, market.quoteDecimals)} earned · {display(
              a.paid,
              market.quoteDecimals,
            )} paid
          </p>
        </details>
        {#if same(actor, a.provider) && BigInt(a.claimable) > 0n}<button
            onclick={() => onPrepare('claim', { agreementId: a.id })}>Review claim</button
          >{/if}
      </div>{/each}
  </section>
{:else}
  <section class="panel" data-tour="demo-recovery-panel">
    <div class="panel-title">
      <div>
        <small>Issuer finance</small>
        <h2>Inventory and provider claims</h2>
      </div>
    </div>
    <dl class="facts">
      <div>
        <dt>Idle asset in vault</dt>
        <dd>{display(market.balances.vault.asset, market.assetDecimals)} {market.symbol}</dd>
      </div>
      <div>
        <dt>Idle quote in vault</dt>
        <dd>{display(market.balances.vault.quote, market.quoteDecimals)} {market.quoteSymbol}</dd>
      </div>
      <div>
        <dt>Escrow balance</dt>
        <dd>{display(balance, market.quoteDecimals)} {market.quoteSymbol}</dd>
      </div>
      <div>
        <dt>Vested and unpaid</dt>
        <dd>{display(openClaims, market.quoteDecimals)} {market.quoteSymbol}</dd>
      </div>
    </dl>
    <div
      class="fund-bar"
      role="img"
      aria-label={'Reserved share of escrow ' +
        display(reserved, market.quoteDecimals) +
        ' ' +
        market.quoteSymbol}
    >
      <i style:width={(balance ? Number((reserved * 100n) / balance) : 0) + '%'}></i>
    </div>
    <p class="muted">
      Reserved for service · {display(reserved, market.quoteDecimals)}
      {market.quoteSymbol}. Available for refund · {display(balance - reserved, market.quoteDecimals)}
      {market.quoteSymbol}.
    </p>
    {#if issued && issuer}<h3>Recover issuer inventory</h3>
      <p>
        Review each step to pause swaps, close positions and release unused capital. Providers keep their
        earned claims.
      </p>
      <div class="action-row">
        <button onclick={() => onPrepare('recover')}>Review recovery</button><button
          onclick={() => onPrepare('withdraw', { token: 'asset' })}>Withdraw idle {market.symbol}</button
        ><button onclick={() => onPrepare('withdraw', { token: 'quote' })}
          >Withdraw idle {market.quoteSymbol}</button
        ><button onclick={() => onPrepare('refund')}>Review escrow refund</button><button
          onclick={() => onPrepare(market.policy.paused ? 'resume' : 'pause')}
          >{market.policy.paused ? 'Resume' : 'Pause'} market</button
        >
      </div>
    {:else if market.protected}<p class="callout">
        The shared testnet market stays available for visitors. Open an issuer-owned market or a personal fork
        to rehearse recovery.
      </p>
      <button onclick={onEnvironment}>Choose a fork</button>{/if}
  </section>
{/if}
