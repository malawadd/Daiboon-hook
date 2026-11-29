<script>
  import { onMount } from 'svelte';
  import { amount, download, fields, pretty } from '#lib/desk/client.js';
  import Pairs from '#lib/desk/Pairs.svelte';
  import SafePayload from './SafePayload.svelte';
  import { runState, safePost, safeRead, safeStatement, venues, walletList } from './safe.mjs';

  let { params } = $props();
  let state = $state({ busy: false, error: '' });
  let mandates = $state([]);
  let selected = $state('');
  let revision = $state(0);
  let revisions = $state([]);
  let wallets = $state('');
  let inception = $state(null);
  let syncEnd = $state(null);
  let startBlock = $state(null);
  let endBlock = $state(null);
  let cursor = $state(null);
  let notice = $state('');
  let windowRows = $state(null);
  let statement = $state(null);
  let restoreFile = $state(null);
  const execute = (operation) => runState(state, operation);

  async function loadRevisions() {
    const dossier = selected ? await safeRead('dossier', { id: selected }) : null;
    revisions = dossier?.revision_history?.filter(({ draft }) => draft.profile === 'A') || [];
    revision = revisions.at(-1)?.revision || 0;
  }

  async function loadCursor() {
    cursor = await safeRead(
      'ledger/status',
      walletList(wallets).map((wallet) => ['wallet', wallet]),
    );
    if (cursor.start_block != null) inception = cursor.start_block;
  }

  onMount(
    () =>
      void execute(async () => {
        mandates = await safeRead('mandates');
        selected = params.get('mandate') || mandates.find(({ draft }) => draft.profile === 'A')?.id || '';
        startBlock = Number(params.get('first')) || null;
        endBlock = Number(params.get('last')) || null;
        inception = startBlock;
        syncEnd = endBlock;
        await Promise.all([loadRevisions(), loadCursor()]);
        const sha256 = params.get('sha256');
        if (sha256) statement = await safeStatement('saved-statement', undefined, { sha256 });
      }),
  );

  function sync(event) {
    event.preventDefault();
    return execute(async () => {
      const body = { start_block: inception, wallets: walletList(wallets) };
      if (syncEnd != null) body.end_block = syncEnd;
      const synced = await safePost('ledger/sync', body);
      cursor = synced;
      startBlock ??= Math.max(1, inception);
      endBlock ??= synced.cursor?.number ?? null;
      notice = synced.cursor
        ? `Ledger synced through block ${synced.cursor.number}.`
        : 'No mined blocks in the requested interval.';
    });
  }

  function interval() {
    if (
      !Number.isSafeInteger(startBlock) ||
      !Number.isSafeInteger(endBlock) ||
      startBlock < 1 ||
      endBlock < startBlock
    )
      throw new Error('Enter an inclusive interval of mined blocks.');
    return { start_block: startBlock, end_block: endBlock, wallets: walletList(wallets) };
  }

  function review(event) {
    const input = fields(event);
    return execute(async () => {
      const body = { ...interval(), mandate_id: selected, revision, venue: input.venue };
      statement = await safeStatement('statement', JSON.stringify(body));
    });
  }

  function inspect() {
    return execute(async () => {
      const { start_block, end_block, wallets } = interval();
      windowRows = await safeRead('ledger', [
        ['start_block', start_block],
        ['end_block', end_block],
        ...wallets.map((wallet) => ['wallet', wallet]),
      ]);
    });
  }

  function restore(event) {
    event.preventDefault();
    return execute(async () => {
      if (!restoreFile) throw new Error('Choose an exported operating statement.');
      const text = await restoreFile.text();
      const envelope = JSON.parse(text);
      const saved = envelope.statement;
      if (!saved?.interval || !saved.mandate || !envelope.sha256)
        throw new Error('The selected file has no operating statement and verification digest.');
      const provenance = JSON.stringify({
        start_block: saved.interval.start_block,
        end_block: saved.interval.end_block,
        mandate_id: saved.mandate.id,
        revision: saved.mandate.revision,
        venue: saved.venue,
        wallets: saved.watched_wallets || [],
      });
      statement = await safeStatement('statement/restore', `${provenance.slice(0, -1)},"envelope":${text}}`);
      notice = 'Export verified against the connected chain and saved mandate.';
    });
  }
</script>

<div class="d-stack">
  <h2>Operating statements</h2>
  {#if state.error}<p class="d-notice" data-error="true" role="alert">{state.error}</p>{/if}
  {#if notice}<p class="d-notice" role="status">{notice}</p>{/if}
  <form class="d-panel" onsubmit={sync}>
    <h3>Sync the event ledger</h3>
    <p class="d-muted">Keep the first indexed block when updating the same wallet scope.</p>
    <div class="d-fields">
      <label>
        First indexed block<input
          type="number"
          min="0"
          bind:value={inception}
          readonly={cursor?.start_block != null}
          required
        />
      </label>
      <label>
        Index through block<input type="number" min="0" bind:value={syncEnd} placeholder="Latest block" />
      </label>
      <label class="d-wide">
        Additional wallets, one per line<textarea
          bind:value={wallets}
          rows="2"
          spellcheck="false"
          placeholder="0x…"></textarea>
      </label>
    </div>
    {#if cursor?.cursor}<Pairs
        rows={[
          ['First block', cursor.start_block],
          ['Indexed through', cursor.cursor.number],
          ['Closing block hash', cursor.cursor.hash],
        ]}
      />{/if}
    <div class="d-row">
      <button type="submit" disabled={state.busy}>Sync ledger</button><button
        type="button"
        class="d-secondary"
        disabled={state.busy}
        onclick={() => execute(loadCursor)}
      >
        Read saved cursor
      </button>
      <button
        type="button"
        class="d-secondary"
        disabled={state.busy}
        onclick={() =>
          execute(async () => {
            const opening = (await safePost('chain', {})).payload.block.number;
            startBlock = opening + 1;
            if (cursor?.start_block == null) inception = startBlock;
            notice = `Captured block ${opening} as the opening state for the next interval.`;
          })}
      >
        Capture opening block
      </button>
    </div>
  </form>
  <form class="d-panel" onsubmit={review}>
    <h3>Review an interval</h3>
    <div class="d-fields">
      <label>First interval block<input type="number" min="1" bind:value={startBlock} required /></label>
      <label>Last interval block<input type="number" min="1" bind:value={endBlock} required /></label>
      <label>
        Saved mandate<select
          value={selected}
          onchange={(event) => {
            selected = event.currentTarget.value;
            void execute(loadRevisions);
          }}
          required
        >
          <option value="">Choose a saved mandate</option>{#each mandates as mandate}<option
              value={mandate.id}
            >
              {mandate.draft.title}
            </option>{/each}
        </select>
      </label>
      <label>
        Saved revision<select bind:value={revision} required>
          {#each revisions as row}<option value={row.revision}>Revision {row.revision}</option>{/each}
        </select>
      </label>
      <label>
        Venue<select name="venue">
          {#each Object.entries(venues) as [value, label]}<option {value}>{label}</option>{/each}
        </select>
      </label>
    </div>
    <div class="d-row">
      <button type="submit" disabled={state.busy || !revision}>Build statement</button><button
        type="button"
        class="d-secondary"
        disabled={state.busy}
        onclick={inspect}
      >
        Inspect saved transactions
      </button>
    </div>
    {#if windowRows}<p>
        {windowRows.blocks.length} indexed blocks · {windowRows.blocks.reduce(
          (sum, block) => sum + block.transactions.length,
          0,
        )} scoped transactions
      </p>
      <SafePayload value={windowRows} label="Recorded transactions" file="safe-ledger-interval" />{/if}
  </form>
  {#if statement}
    {@const saved = statement.result.statement}
    <section class="d-panel">
      <h3>Operating statement</h3>
      <p>
        {saved.mandate.title} · revision {saved.mandate.revision} · {venues[saved.venue]} · blocks {saved
          .interval.start_block} to {saved.interval.end_block}
      </p>
      <p class="d-notice" data-error={!saved.reconciliation.fully_reconciled}>
        {saved.reconciliation.fully_reconciled
          ? 'Endpoint and gross flow checks reconciled.'
          : 'Inspect the reconciliation evidence for unresolved movements.'}
      </p>
      <div class="d-grid">
        {#each [['share', 'Shares', 'owner0'], ['cash', 'Cash', 'owner1']] as [asset, label, ledger]}
          <article class="d-panel">
            <h3>{label}</h3>
            <Pairs
              rows={[
                ['Opening sponsor holding', amount(saved.opening.ledger[ledger])],
                ['Closing sponsor holding', amount(saved.closing.ledger[ledger])],
                ['Sponsor funding', amount(saved.flows.funded[asset])],
                ['Sponsor withdrawals', amount(saved.flows.withdrawn[asset])],
                ['Customer input', amount(saved.flows.customer_input[asset])],
                ['Customer output', amount(saved.flows.customer_output[asset])],
                ['External fees allocated', amount(saved.flows.external_allocated[asset])],
                ['External fees redeemed', amount(saved.flows.external_redeemed[asset])],
                ['Gross flow residual', amount(saved.reconciliation.owner_flow_residual[asset])],
              ]}
            />
          </article>
        {/each}
      </div>
      <Pairs
        rows={[
          ['Opening sponsor mark in cash', amount(saved.valuation.opening_owner_mark_cash_raw)],
          ['Closing sponsor mark in cash', amount(saved.valuation.closing_owner_mark_cash_raw)],
          ['Statement SHA-256', statement.result.sha256],
        ]}
      />
      {#if saved.gas.by_payer.length}<details>
          <summary>Gas by payer</summary>{#each saved.gas.by_payer as row}<Pairs
              rows={[
                ['Payer', row.payer],
                ['Attribution', pretty(row.attribution)],
                ['Receipt status', row.status],
                ['Gas used', row.gas_used],
                ['Known fees (wei)', row.known_execution_fee_wei],
              ]}
            />{/each}
        </details>{/if}
      <button
        type="button"
        class="d-secondary"
        onclick={() =>
          download(
            `safe-statement-${saved.interval.start_block}-${saved.interval.end_block}.json`,
            statement.text,
          )}
      >
        Download statement JSON
      </button>
      <SafePayload value={statement.result} label="Complete statement and evidence" />
    </section>
  {/if}
  <form class="d-panel" onsubmit={restore}>
    <h3>Restore an exported statement</h3>
    <label>
      Statement file<input
        type="file"
        required
        accept="application/json,.json"
        onchange={(event) => {
          restoreFile = event.currentTarget.files[0];
        }}
      />
    </label>
    <button type="submit" disabled={state.busy}>Verify and restore</button>
  </form>
</div>
