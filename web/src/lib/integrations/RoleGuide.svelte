<article class="content release-guide">
  <h1>Work through a market</h1>
  <p class="lead">
    Follow one issuer’s capital, one trader’s order and one supplier’s pay through the same Uniswap v4 market.
    Choose the role you perform.
  </p>
  <nav class="roles" aria-label="Choose your role">
    <a href="#issuer">Issuer</a><a href="#curator">Curator</a><a href="#supplier">Supplier</a><a
      href="#trader"
    >
      Trader
    </a><a href="#finance">Finance</a><a href="#buyer">Buyer</a><a href="#builder">Integrator</a>
  </nav>
  <section id="issuer">
    <h2>Issue a mandate</h2>
    <ol>
      <li>
        Start with the portfolio. On first launch, create your own request or choose <strong>
          Create two example markets
        </strong> to inspect one closed issuer and one active issuer. Later launches reopen your saved portfolio.
      </li>
      <li>
        Choose a built-in issuer or register a named capital owner with its own private-network address. For a
        new market, declare the two inventory amounts, a typical customer order, net quote-outflow allowance,
        the reference used for measurement, permitted deployment, service budget, term, fee owner and
        withdrawal rights. Inventory and service funding are separate commitments.
      </li>
      <li>
        Review the curator’s decision on each offer. Select a qualified supplier, retain your existing
        process, or invite another. The supplier directory links previously signed bids to their wallet,
        actual mandates and past payments. Select a known wallet to invite it to a new request. A wallet
        entered when creating the request must consent to provisioning, renewal and replacement.
      </li>
      <li>
        Fund the selected terms. Primary and standby each accept before service opens. The provider still
        needs to place liquidity to serve an order. Track the pool, vault and escrow addresses in the
        commission. For the next launch, save the request terms as a template. Its version starts a separate
        procurement with fresh approvals.
      </li>
      <li>
        When coverage breaks, record the incident and inspect the available standby. Replacement changes the
        authority epoch on the same vault. Renew to start another term, or end and recall the inventory.
        Previous providers retain earned claims.
      </li>
    </ol>
    <p>
      <a href="/platform.html">Issuer portfolio</a> · <a href="/commissioning.html">Create a commission</a> ·
      <a href="/providers.html">Compare past suppliers</a>
      · <a href="/templates.html">Issuer templates</a>
    </p>
  </section>
  <section id="curator">
    <h2>Qualify an offer and resolve service incidents</h2>
    <p>
      Find the issuer and the active revision in the operations queue. Read the proposed service fee,
      deployment fraction, model of execution and the reason for each rights refusal. A provider asking for
      issuer-owned position fees must correct its terms. Record the rationale for approval or rejection. The
      issuer selects among qualified offers.
    </p>
    <p>
      When a provider stops reporting, assign the incident and record the operational evidence. Review who can
      accept, act, replace or renew using the commission’s current controls. A note about an outage is
      distinct from a mined transfer of authority. Registry qualification may affect multiple markets sharing
      the same registry.
    </p>
    <p>
      <a href="/operations.html">Operations</a> · <a href="/evaluation.html">Policy evaluation</a> ·
      <a href="/market-rights.html">Check market rights</a>
    </p>
  </section>
  <section id="supplier">
    <h2>Bid, operate and collect the retainer</h2>
    <ol>
      <li>
        Use the portable supplier kit from the release. Generate an encrypted disposable wallet and give your
        public address to the issuer. The issuer creates a wallet-specific, time-limited invitation for its
        commission.
      </li>
      <li>
        Open the invitation on its dedicated supplier connection. Inspect the full request and split of
        primary and standby fees. Submit a signed offer. Provider-owned mode makes your wallet the primary
        signer and payee. Desk-relay mode delegates those roles to the named local account.
      </li>
      <li>
        Once selected and funded, sign the agreement and mandate. After opening, inspect the proposed amount,
        position range, fee and destination before signing the operating transaction. The portal relays the
        signed bytes and returns a receipt.
      </li>
      <li>
        After replacement, inspect the earned amount and claim it with the same wallet. The normal service
        journal records the escrow claim and token transfer. Keep your wallet, passphrase and invitation
        outside exports.
      </li>
    </ol>
    <p>
      A copied localhost invitation opens the receiving computer’s loopback interface. Separate machines
      require a privately arranged supplier connection. Keep the issuer listener on its trusted host. See the
      supplier kit’s README for exact commands and supported bounds.
    </p>
  </section>
  <section id="trader">
    <h2>Get and settle a quote</h2>
    <p>
      Choose a funded commissioned market. Inspect the pair, direction, order size, quoted output and minimum
      acceptable output. Compare available sizes. If your order exceeds available liquidity or the hook’s
      outflow allowance, record the refusal. The price of a smaller order gives no guarantee about a larger
      size.
    </p>
    <p>
      Check the quote again if its time or state changes. Submit the order from the trader surface, then open
      the receipt and compare the customer’s token change with the quoted minimum. For a quick fill, use the
      shared, funded test customer. To trade from your own disposable address, open the customer-only portal,
      download the offline signer and create a wallet. Sign its private faucet request, check the balance and
      approve only the prepared amount and router. Sign the swap with your floor and deadline, then match the
      receipt to your own wallet and token movements.
    </p>
    <p>
      <a href="/trade.html">Trade a commissioned market</a> · <a href="/activity.html">Trace a receipt</a>
    </p>
  </section>
  <section id="finance">
    <h2>Reconcile capital and fees</h2>
    <p>
      Use the commission’s market, pool, token and provider identity to trace the cash. Review inventory
      returned to the issuer, fees collected by the owning position, escrow funding, outstanding service
      commitments, earned retainers and actual payouts. A payable can survive the issuer’s return of
      principal. A balance in another quote asset cannot be added directly.
    </p>
    <p>
      Compare the statement against the relevant receipt and observed block. Keep the exported record with the
      buyer’s job file. A test-token transfer is a local settlement measurement.
    </p>
    <p><a href="/finance.html">Finance and statements</a></p>
  </section>
  <section id="buyer">
    <h2>Decide whether to commission another market</h2>
    <p>
      Create two separate issuer requests. Before funding, register the service stages, incumbent, required
      savings, common currency and measurement rules. Complete the work and attach the actual person-minutes,
      all-in cost, exceptions and source digest for both routes on both cases. An incumbent run that nobody
      has observed remains pending.
    </p>
    <p>
      The shipped two-issuer comparison includes all eight operating stages and 93 private-chain receipts. It
      contains no buyer timesheet, invoice or incumbent execution. Its commercial decision is inconclusive. A
      repeat order at an agreed price is a separate observation.
    </p>
    <p>
      <a href="/buyer-trial.html">Register a buyer trial</a> ·
      <a href="/buyer-trial-private.json">Inspect the measured example</a>
    </p>
  </section>
  <section id="builder">
    <h2>Integrate an existing workflow</h2>
    <p>
      A launcher can issue requests and export evidence through the local desk API. An invited strategy
      developer uses the independent supplier protocol and keeps the execution key locally. An existing-pool
      operator checks the exact rights of its Flaunch or Doppler position before opening the pinned-fork
      workbench. That adapter retains the upstream hook and creates an issuer-owned position.
    </p>
    <p>
      <a href="/integrate.html">Developer reference</a> ·
      <a href="/integrations.html">Integration workspaces</a>
      · <a href="/resources.html">Buyer, partner and grant materials</a>
    </p>
  </section>
</article>
