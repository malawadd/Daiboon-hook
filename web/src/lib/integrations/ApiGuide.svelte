<article class="content release-guide">
  <h1>Connect a launcher or an operator</h1>
  <p class="lead">
    Use the issuer API to create a market request and retain its complete operating record. Use a supplier
    invitation for an operator that signs with its own wallet.
  </p>
  <nav class="roles" aria-label="Developer reference sections">
    <a href="#example">Runnable example</a><a href="#issuer">Issuer contract</a><a href="#supplier">
      Supplier contract
    </a><a href="#evidence">Measurements</a>
  </nav>
  <section id="example">
    <h2>Submit your first request</h2>
    <p>
      Start the commissioning platform and copy the issuer desk origin printed in the terminal. The example
      uses its default port. The client needs only Python 3.10 or later. Download it or find <code>
        operator-desk/product-review/issuer_client.py
      </code> in the package.
    </p>
    <p><a href="/issuer_client.py" download="issuer_client.py">Download the issuer client</a></p>
    <pre><code
        >python issuer_client.py draft request.json --title "Studio second launch"
python issuer_client.py --desk http://127.0.0.1:5173 issue request.json
python issuer_client.py --desk http://127.0.0.1:5173 portfolio</code
      ></pre>
    <p>
      For a separate capital owner, use <code>
        python issuer_client.py register-owner "Studio treasury" --token studio-treasury-001
      </code>, then add <code>--issuer ROLE</code> when drafting. The <code>owners</code> command lists
      registered addresses and roles. Edit the draft before submission. It contains a stable command token. A
      network timeout can be retried with the exact saved request. Keep its returned <code>id</code> for subsequent
      reads. After the issuer and provider act in the desk, use that ID for a fresh record.
    </p>
    <pre><code
        >python issuer_client.py --desk http://127.0.0.1:5173 show REQUEST_ID
python issuer_client.py --desk http://127.0.0.1:5173 export REQUEST_ID commission.json</code
      ></pre>
    <p>
      The export includes the current terms, offers, decision history, settled receipts, service balances and
      allowed actions. The client prints the SHA-256 of the exact file it wrote. Export to a new filename when
      the market changes.
    </p>
  </section>
  <section id="issuer">
    <h2>Issuer HTTP contract</h2>
    <p>
      Use JSON over the locally launched issuer connection. This listener represents a trusted operating team.
      Its <code>role</code> parameter identifies a fixture workflow actor. It is unsuitable as internet-facing authorization.
      Treat the supplier listener as a separate interface.
    </p>
    <dl>
      <dt>POST /api/commissions</dt>
      <dd>
        Submit the draft JSON generated above. Use a capital-owner role from <code>
          GET /api/issuer-accounts
        </code>. The two built-in roles are <code>issuer</code> and <code>issuer2</code>. For a separate
        owner, submit <code>name</code> and a stable creation <code>token</code> to
        <code>POST /api/issuer-accounts</code>. Pass the returned <code>role</code> to the request. The local
        node holds this capital owner’s key. Quantity fields are decimal strings in six-decimal base units.
        One synthetic token is <code>"1000000"</code>. Rates in bps use integers, and duration is in seconds.
        The optional <code>issuer_wallet</code> binds approval of future provision, replacement and renewal
        decisions. The response includes <code>id</code>, <code>revision</code>, offers, their eligibility
        reasons and <code>allowed_actions</code>.
      </dd>
      <dt>GET /api/commission?id=REQUEST_ID</dt>
      <dd>
        Read the current revision, full request, term, offer reviews, selection, current market and history.
        Before provisioning, the market is null. After provisioning, preserve its network identity, pool ID
        and contract addresses with your record.
      </dd>
      <dt>GET /api/commission-portfolio</dt>
      <dd>
        Read all saved issuer requests and supplier obligations grouped by network, quote token and provider.
        These market observations may have different block numbers.
      </dd>
      <dt>POST /api/commission-action</dt>
      <dd>
        Send the <code>id</code>, fetched <code>revision</code>, a unique <code>token</code>, and the exact
        <code>action</code>
        and <code>role</code> from the current allowed actions. Add the action’s required inputs. A curator
        review needs <code>offer_id</code>, <code>decision</code> and <code>rationale</code>. Issuer selection
        needs <code>offer_id</code>. Inspect the returned revision and history after each write. External
        provider transactions use the supplier endpoints below.
      </dd>
      <dt>POST /api/issuer-challenge then /api/issuer-signature</dt>
      <dd>
        For requests bound to an issuer wallet, obtain the challenge for the exact decision. The issuer signs
        the displayed terms. Send its <code>consent_id</code> and signature, then include the verified consent ID
        on the matching commission action. The approval expires and becomes stale when the decision revision changes.
        The local fixture executes issuer chain actions.
      </dd>
      <dt>POST /api/supplier-invitations</dt>
      <dd>
        Supply <code>id</code>, <code>provider_wallet</code> and <code>label</code>. The optional
        <code>valid_hours</code>
        ranges from 1 to 720. Pass the returned private invitation only to its intended wallet holder. List
        metadata with <code>GET /api/supplier-invitations?id=REQUEST_ID</code>. Revoke with
        <code>POST /api/supplier-invitation-revoke</code> using the commission ID and invitation ID.
      </dd>
    </dl>
    <h3>Retries and errors</h3>
    <p>
      Persist the command and token together before submitting. When a response is lost, send the same entire
      command again to retrieve its recorded outcome. A 409 means that inputs, source revision or authority
      conflict. Read the current record before preparing a new decision. A 400 reports invalid terms or a
      refused native operation. If the native outcome is uncertain, reconcile the original command token. A
      fresh token represents a different request. Never infer a mined transfer from an unsigned plan.
    </p>
  </section>
  <section id="supplier">
    <h2>Supplier HTTP contract</h2>
    <p>
      Use the exact supplier origin from the invitation. The client moves the URL fragment into an <code>
        Authorization: Bearer
      </code> header for each API request. The invitation limits the commission and wallet. Commercial and transaction
      signatures prove control of the specified EOA.
    </p>
    <dl>
      <dt>GET /api/supplier-request</dt>
      <dd>
        Read the request, own offers, selected terms where applicable, market snapshot and <code>
          allowed_provider_steps
        </code>. A displaced provider may still see a claimable agreement.
      </dd>
      <dt>POST /api/provider-offer-challenge</dt>
      <dd>
        Send <code>id</code>, revision, unique token, provider wallet, commercial role, execution mode and the
        full offer. Check the requested market, authority, prices and terms in the complete challenge before
        signing.
      </dd>
      <dt>POST /api/provider-offer-submit</dt>
      <dd>
        Send <code>challenge_id</code> and the EIP-191 message signature. Read the projected offer for this wallet.
        Curator review and issuer selection follow.
      </dd>
      <dt>POST /api/commission/provider-prepare</dt>
      <dd>
        Send <code>id</code>, revision, token, <code>provider_wallet</code> and an allowed step. Operation can specify
        its policy parameters and rationale. A prior claim specifies the agreement ID. Verify the returned unsigned
        EIP-1559 transaction’s destination, calldata, value, chain, nonce and execution constraints.
      </dd>
      <dt>POST /api/commission/provider-submit</dt>
      <dd>
        Submit <code>id</code>, revision, token, provider wallet, <code>intent_id</code> and the exact signed
        <code>raw_transaction</code>. A successful response identifies the transaction hash. Preserve its
        signed packet for an idempotent retry.
      </dd>
      <dt>GET /api/supplier-receipt?hash=HASH</dt>
      <dd>
        Check the transaction and its receipt against the matching wallet, commission target and canonical
        private block. The supplier client compares this to the locally signed packet. The private node’s
        operator supplies the chain view.
      </dd>
    </dl>
    <p>
      Download the turnkey signer from the invitation page or use <code>
        commissioning-acceptance/OMO-Supplier-Kit-v13.zip
      </code> from the platform release. It contains Node.js source, pinned dependencies and the exact policy and
      calldata checks. The software wallet stays with the supplier.
    </p>
  </section>
  <section id="workspaces">
    <h2>Connect the live operating workspaces</h2>
    <dl>
      <dt>Download a market handoff</dt>
      <dd>
        <code>GET /api/market-handoff?id=REQUEST_ID</code> downloads the funded market’s current ZIP. It
        contains the issuer terms, pool identities, individual settlements, payment records and receipts
        through a single revision. Extract the ZIP and run <code>python verify.py</code> to reconcile the records
        offline. Keep the archive digest separately if another participant needs to establish its provenance.
      </dd>
      <dt>Customer-owned wallet</dt>
      <dd>
        On the customer listener, post the commission <code>id</code> and public <code>wallet</code> to
        <code>/api/customer-wallet/state</code>
        to read the market descriptor and faucet message. The customer signs using the offline kit. Submit the
        wallet’s signature to <code>/api/customer-wallet/fund</code>. Send direction and raw input to
        <code>/api/customer-wallet/prepare</code>, and relay <code>intent_id</code> and
        <code>raw_transaction</code>
        to <code>/api/customer-wallet/submit</code>. If the first step approves token spending, prepare again
        for a swap. The signer checks the requested router, amount, deadline and minimum output.
      </dd>
      <dt>Repeat procurement</dt>
      <dd>
        <code>GET /api/providers</code> returns saved provider identities, per-request offers and decisions, funded
        mandates, mined operations, matched transfers and independently grouped network/token balances. Only records
        with a commercial_wallet identify a verified bidder. Read the agreement recipient to determine who actually
        received payment. Use the invitation endpoint for an open request when bringing a supplier back.
      </dd>
      <dt>Customer orders</dt>
      <dd>
        <code>GET /api/trader-markets</code> lists funded markets and whether they currently serve orders.
        Send the deployment <code>network</code>, contract addresses <code>token_in</code> and
        <code>token_out</code>, and raw string <code>amount</code> to <code>POST /api/trader-quote</code>.
        If several open markets match, select one and resubmit its <code>quote_request</code>.
        A protocol can also open <code>/desk/wallet</code> on the trading origin with the same network
        and token pair in the query string. Check the quote’s status, pool ID, observed block, output and expiry.
        For the desk-funded test trader, submit the ticket’s <code>quote_id</code> and raw
        <code>minimum_out</code>
        to <code>POST /api/trader-order</code>. Retrying the same quote and floor returns its recorded
        outcome. A fill includes the verified token debit and credit and transaction hash. A refusal carries a
        reason.
      </dd>
      <dt>Curator and incident work</dt>
      <dd>
        <code>GET /api/operations</code> lists coverage, offers and open cases. Read the history of one
        commission with <code>GET /api/operations-history?id=ID</code>. Create a case through
        <code>POST /api/operations-case</code>
        with action <code>create</code>, token, commission_id, title, severity, actor and note. Further
        actions use the case_id and its own current revision. Assigning a case only records responsibility. An
        outage or registry decision has its own action and evidence.
      </dd>
      <dt>Matched policy evaluations</dt>
      <dd>
        <code>GET /api/evaluations</code> lists eligible markets, candidate offers, frozen workloads and the
        current manifest digest. Run <code>POST /api/evaluations</code> with id, revision, offer_id, workload,
        token and manifest_sha256. Retrieve the report with <code>GET /api/evaluation?id=REPORT_DIGEST</code>.
        Keep each candidate’s starting block, filled and refused orders, restoration result and gas
        attribution with the report.
      </dd>
      <dt>Capital and service statements</dt>
      <dd>
        <code>GET /api/finance-markets</code> returns funded markets and available revisions. Request
        <code>GET /api/finance-statement?id=ID</code>, optionally specifying <code>first</code>,
        <code>last</code>
        and a payee <code>provider</code>. Revisions are inclusive. Link the recorded pool, contract
        identities and closing block before joining the statement to a trade or issuer export.
      </dd>
      <dt>Compare two issuer jobs</dt>
      <dd>
        <code>POST /api/buyer-trials</code> freezes the two issuer jobs and their baseline terms before
        funding. <code>POST /api/buyer-trial-observation</code> records one issuer/side observation with its
        source-file digest. Use <code>GET /api/buyer-trial?id=ID</code> for the protocol, reported staffing and
        costs, linked stages, missing observations and decision.
      </dd>
    </dl>
  </section>
  <section id="evidence">
    <h2>Reuse and review the evidence</h2>
    <p>
      For market economics, request a finance statement for the issuer and transparent measurement period. Use
      the policy evaluation page for matched alternatives and retain its report, input workload and
      restoration checks. The buyer comparison records the original protocol, attached market receipts and
      separately observed human cost and effort. Each export answers a different question.
    </p>
    <p>
      The isolated existing-pool adapter runs its own fork. The conversion workbench uses a separately funded
      Safe fixture. Bind exports to their network and pool identities. An observed Arc trade, fresh actor on a
      local chain and payment from a paying customer are separate records.
    </p>
    <p>
      <a href="/finance.html">Finance</a> · <a href="/evaluation.html">Evaluation</a> ·
      <a href="/buyer-trial.html">Buyer comparison</a>
      · <a href="/resources.html">Supporting materials</a>
    </p>
  </section>
</article>
