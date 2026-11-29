<script>
  import { amount, fields, raw, url } from './client.js';
  import { actionNames, renewalOffers, roleLabel } from './commission.js';

  let { record, item, busy, online, submit, report, owner, focused = false, incident = null } = $props();
  const action = $derived(item.action);
  const title = $derived(actionNames[action] || action);
  const offer = $derived(record.offers.find((candidate) => candidate.id === item.offer_id));
  const comparisonOffers = $derived(
    record.offers.filter((entry) => entry.eligible && ['inventory', 'external'].includes(entry.strategy)),
  );
  const renewals = $derived(renewalOffers(record));
  const issuerSignature = $derived(
    record.request.issuer_wallet && ['provision', 'replace', 'renew'].includes(action),
  );
  const requiresChain = $derived(
    !['propose', 'import_offer', 'review', 'select', 'outage', 'assess'].includes(action),
  );
  const customOffer = JSON.stringify(
    {
      id: 'custom_reference',
      name: '',
      author: '',
      policy: '',
      daily_price: '50000000',
      max_deploy_bps: 9000,
      fee_claim: 'retainer',
      parameters: { lower: -2400, upper: 2400, fee: 3000, deployBps: 8000 },
    },
    null,
    2,
  );

  function handle(event) {
    const data = fields(event);
    try {
      for (const key of ['minimum_out', 'service_budget']) if (key in data) data[key] = raw(data[key]);
      if (action === 'provider_approval') {
        data.approved = data.approval === 'true';
        data.scope = 'shared_registry';
        delete data.approval;
      }
      if (action === 'assess') data.comparison_sha256 = record.comparison.sha256;
      if ('term_seconds' in data) data.term_seconds = Number(data.term_seconds);
      if ('offer' in data) {
        try {
          data.offer = JSON.parse(data.offer);
        } catch {
          throw new Error('The custom offer must be valid JSON.');
        }
      }
      submit({ ...item, ...data });
    } catch (err) {
      report(err.message);
    }
  }
</script>

{#if action === 'compare' && !comparisonOffers.length}
  <p class="d-muted">No eligible active offer is available for a policy comparison.</p>
{:else if action === 'renew' && !renewals.length}
  <p class="d-muted">Qualify a paid offer to renew operating service.</p>
{:else}
  <details class="d-panel" open={focused}>
    <summary>
      {title} · {item.role === record.request.issuer ? owner : roleLabel(item.role)}{item.agreement_id ===
      undefined
        ? ''
        : ` · agreement ${item.agreement_id}`}
    </summary>
    {#if issuerSignature}
      <p>Review this instruction with the registered issuer wallet.</p>
      <a class="d-btn" href={url('issuer-wallet', { id: record.id, action, case: incident })}>Open issuer signer</a>
    {:else}
      <form onsubmit={handle}>
        {#if action === 'review' || action === 'assess'}
          <div class="d-fields">
            <label>
              Decision<select name="decision">
                <option value="approve" disabled={!offer?.eligible}>Approve</option><option value="reject">
                  Reject
                </option>
              </select>
            </label>
            <label>Rationale<input name="rationale" maxlength="500" required /></label>
          </div>
        {:else if action === 'propose'}
          <label>
            Compensation<select name="fee_claim">
              <option value="retainer">Service retainer</option><option value="lp_fees">Claim LP fees</option>
            </select>
          </label>
        {:else if action === 'import_offer'}
          <label>
            Provider offer JSON<textarea name="offer" rows="8" required spellcheck="false" value={customOffer}
            ></textarea>
          </label>
          <small>The daily service price is recorded in six-decimal base units.</small>
        {:else if action === 'compare'}
          <label>
            Candidate offer<select name="offer_id">
              {#each comparisonOffers as candidate}<option value={candidate.id}>
                  {candidate.name}
                </option>{/each}
            </select>
          </label>
        {:else if action === 'trade'}
          <label>
            Minimum customer output<input
              name="minimum_out"
              required
              inputmode="decimal"
              value={record.last_quote?.amountOut ? amount(record.last_quote.amountOut, false) : ''}
            />
          </label>
        {:else if action === 'provider_approval'}
          <p class="d-muted">
            A revocation blocks this provider’s management across the private registry. The market’s issuer
            can activate a standby or recover inventory.
          </p>
          <div class="d-fields">
            <label>
              Provider<select name="provider">
                {#each record.allowed_actions.filter((entry) => entry.action === action) as entry}<option
                    value={entry.provider}
                  >
                    {roleLabel(entry.provider)}
                  </option>{/each}
              </select>
            </label>
            <label>
              Registry decision<select name="approval" required>
                <option value="">Choose a decision</option><option value="false">
                  Revoke approval
                </option><option value="true">Approve provider</option>
              </select>
            </label>
            <label class="d-wide">Rationale<input name="rationale" required maxlength="500" /></label>
          </div>
        {:else if action === 'outage'}
          <label>
            Reason the provider cannot continue<textarea name="rationale" rows="2" maxlength="500" required
            ></textarea>
          </label>
        {:else if action === 'renew'}
          <div class="d-fields">
            <label class="d-wide">
              Provider for the next term<select name="offer_id">
                {#each renewals as candidate}<option value={candidate.id}>{candidate.name}</option>{/each}
              </select>
            </label>
            <label>
              Renewal budget · dUSD<input
                name="service_budget"
                inputmode="decimal"
                required
                value={amount(record.term.service_budget, false)}
              />
            </label>
            <label>
              Duration · seconds<input
                name="term_seconds"
                type="number"
                min="600"
                max="2592000"
                required
                value={record.term.term_seconds}
              />
            </label>
          </div>
        {/if}
        <button disabled={busy || record.pending_token || (requiresChain && !online)}>{title}</button>
      </form>
    {/if}
  </details>
{/if}
