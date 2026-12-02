import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { JsonRpcProvider, Transaction, Wallet } from '../commissioning-runtime/vendor/ethers-6.16.0.mjs';

const origin = new URL(process.env.DAIBOON_DEMO_URL || 'http://127.0.0.1:5283').origin;
const cookieName = 'daiboon_meeting';
const transactionHash = /^0x[\da-f]{64}$/i;
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const localChain = chainId => Number.isSafeInteger(chainId) && chainId >= 0x44410000 && chainId < 0x44420000;

function message(body) {
  const error = body?.error ?? body?.message;
  return typeof error === 'string' ? error.replace(/0x[\da-f]{64,}|[\da-f]{64,}/gi, '[identifier]').slice(0, 500) : 'Unexpected response';
}

function browserSession(savedCookie = '') {
  let cookie = savedCookie;
  return {
    refresh: () => browserSession(cookie),
    async post(action, body = {}, { expected = 200 } = {}) {
      const headers = { origin, 'content-type': 'application/json' };
      if (cookie) headers.cookie = cookie;
      const response = await fetch(new URL(`/api/demo/${action}`, origin), {
        method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(90_000),
      });
      if (!cookie) {
        const entry = response.headers.getSetCookie().find(value => value.startsWith(`${cookieName}=`));
        assert.ok(Boolean(entry && /;\s*HttpOnly/i.test(entry) && /;\s*SameSite=Strict/i.test(entry)), 'Meeting session uses an HttpOnly, strict cookie');
        cookie = entry.split(';')[0];
      }
      const data = await response.json().catch(() => ({}));
      assert.equal(response.status, expected, `${action} response. ${message(data)}`);
      return data;
    },
  };
}

async function createFork(session, options) {
  const { job } = await session.post('create-fork', options);
  assert.ok(Boolean(job), 'Fork preparation returned a job');
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const status = await session.post('job', { job });
    if (status.status === 'ready') {
      assert.equal(status.result.mode, 'fork');
      assert.ok(localChain(status.result.chainId), 'The fork has its own local signing chain ID');
      return status.result;
    }
    assert.equal(status.status, 'working', `Fork preparation. ${message(status)}`);
    await delay(1000);
  }
  assert.fail('The local fork did not finish preparing in three minutes.');
}

function forkWallet(rpcPath, chainId) {
  assert.ok(localChain(chainId), 'Wallet writes require a reserved local fork chain ID');
  assert.ok(/^\/wallet-rpc\/[\da-f]{64}$/.test(rpcPath), 'Wallet writes require this host’s fork capability endpoint');
  const url = new URL(rpcPath, origin).href;
  const rpc = new JsonRpcProvider(url, chainId, { staticNetwork: true, batchMaxCount: 1, cacheTimeout: -1, pollingInterval: 100 });
  const wallet = Wallet.createRandom().connect(rpc);
  return {
    address: wallet.address,
    close: () => rpc.destroy(),
    async wrongChainRejected(otherChainId) {
      assert.ok(localChain(otherChainId) && otherChainId !== chainId, 'Wrong-chain probe stays inside the reserved fork range');
      const raw = await wallet.signTransaction({ to: wallet.address, chainId: otherChainId, nonce: 0, type: 0, gasLimit: 21_000, gasPrice: 1 });
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [raw] }), signal: AbortSignal.timeout(20_000) });
      const result = await response.json();
      assert.ok(/sign for this fork/i.test(result.error?.message ?? ''), 'Wallet RPC rejects the transaction from the other fork');
    },
    async request({ method, params = [] }) {
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [wallet.address];
      if (method !== 'eth_sendTransaction') return rpc.send(method, params);
      const [{ from, chainId: requestedChain, to, data, value }] = params;
      assert.ok(same(from, wallet.address), 'The review selected the connected wallet');
      assert.equal(Number(requestedChain), chainId, 'The review selected the wallet’s fork');
      assert.equal(Number(await rpc.send('eth_chainId', [])), chainId, 'The RPC still serves the isolated fork');
      const tx = await wallet.populateTransaction({ to, data, value, chainId });
      const signed = await wallet.signTransaction(tx);
      assert.equal(Number(Transaction.from(signed).chainId), chainId, 'The guest signed only the isolated fork transaction');
      try {
        return await rpc.send('eth_sendRawTransaction', [signed]);
      } catch (cause) {
        assert.fail(`The guest wallet could not send its fork transaction. ${message({ message: cause.shortMessage })}`);
      }
    },
  };
}

async function settle(session, review, fork, hash) {
  assert.ok(localChain(fork.chainId), 'The suite submits no public-network actions');
  assert.equal(Number(review.prepared.transaction.chainId), fork.chainId, 'The prepared transaction belongs to the isolated fork');
  for (let attempt = 0; attempt < 10; attempt++) {
    const outcome = await session.post('submit', { id: review.id, hash });
    if (outcome.stage === 'confirmed') {
      assert.match(outcome.hash, transactionHash);
      assert.equal(outcome.result.receipt.status, 1);
      return outcome;
    }
    assert.equal(outcome.stage, 'submitted', `Transaction settlement. ${message(outcome)}`);
    await delay(250);
  }
  assert.fail('The local transaction stayed pending.');
}

async function verifyReceipt(session, env, chainId, hash, actor) {
  const receipt = await session.post('receipt', { env, hash });
  assert.equal(receipt.network, chainId);
  assert.equal(receipt.canonical, true);
  assert.equal(receipt.status, 1);
  assert.equal(receipt.hash, hash);
  assert.ok(same(receipt.from, actor), 'The confirmed receipt records the expected signing wallet');
  assert.ok(receipt.logs.length > 0);
}

test('meeting workspace isolates visitors and settles prepared and EIP-1193 guest trades on a local fork', { timeout: 520_000 }, async t => {
  const page = await fetch(new URL('/demo', origin), { redirect: 'error', signal: AbortSignal.timeout(90_000) });
  assert.equal(page.status, 200, 'The meeting workspace route is available');
  assert.match(await page.text(), /Daiboon.*Market workspace/s);
  const visiting = browserSession(), other = browserSession();
  const before = await visiting.post('catalog');
  assert.equal(before.instances.length, 0);
  assert.ok(before.presets.some(network => network.id === 'base' && network.presets.some(preset => preset.id === 'aero-usdc')));
  assert.ok(before.presets.some(network => network.id === 'unichain'));

  const publicState = await visiting.post('state', { env: 'sepolia', role: 'trader' });
  assert.equal(publicState.environment.chainId, 84532);
  assert.equal(publicState.environment.mode, 'live');
  const shared = publicState.markets.find(market => market.protected);
  assert.ok(shared && BigInt(shared.pool.activeLiquidity) > 0n, 'Base Sepolia has its prepared hooked pool and active liquidity');
  const liveReceipt = publicState.receipts.find(receipt => receipt.role === 'trader' && /settles buy/.test(receipt.label));
  assert.ok(Boolean(liveReceipt), 'The public deployment includes a trader settlement receipt');
  await verifyReceipt(visiting, 'sepolia', 84532, liveReceipt.transactionHash, publicState.roles.trader);
  const protection = await visiting.post('prepare', { env: 'sepolia', role: 'issuer', mode: 'demo', market: shared.id, action: 'recover' }, { expected: 400 });
  assert.match(message(protection), /issuer wallet|issuer-owned market/i);
  t.diagnostic('Read Base Sepolia deployment and existing swap receipt without broadcasting.');

  const label = `Meeting integration ${randomUUID().slice(0, 8)}`;
  const fork = await createFork(visiting, { network: 'base', preset: 'aero-usdc', label });
  t.after(() => visiting.post('stop-fork', {env:fork.id}));
  const foreign = await createFork(other, { network: 'base', label: `${label} separate visitor` });
  t.after(() => other.post('stop-fork', {env:foreign.id}));
  assert.notEqual(foreign.chainId, fork.chainId);
  assert.ok(!same(foreign.roles.trader, fork.roles.trader), 'Each fork has independent prepared accounts');
  const visible = await visiting.post('catalog');
  const instance = visible.instances.find(candidate => candidate.id === fork.id);
  assert.ok(Boolean(instance), 'The new fork belongs to this browser');
  assert.ok(!visible.instances.some(candidate => candidate.id === foreign.id), 'The other visitor’s fork is absent');
  assert.ok(!(await other.post('catalog')).instances.some(candidate => candidate.id === fork.id), 'The other visitor cannot list this fork');
  const denied = await other.post('state', { env: fork.id, role: 'trader' }, { expected: 400 });
  assert.match(message(denied), /unavailable in this browser/i);

  const state = await visiting.post('state', { env: fork.id, role: 'trader' });
  assert.equal(state.environment.chainId, fork.chainId);
  const market = state.markets.find(candidate => candidate.preset === 'aero-usdc');
  assert.ok(market?.stage === 'active', 'The selected real-asset preset opened a v4 position');
  const request = { env: fork.id, market: market.id, role: 'trader', mode: 'demo', action: 'trade', side: 'buy', amount: String(10n ** BigInt(market.quoteDecimals)) };
  const quote = await visiting.post('quote', request);
  assert.equal(quote.quote.status, 'quoted');
  assert.equal(quote.quote.poolId, market.poolId);
  assert.ok(BigInt(quote.quote.amountOut) > 0n, 'The v4 quote has executable proceeds');
  const wrongRole = await visiting.post('prepare', { ...request, action: 'handover' }, { expected: 400 });
  assert.match(message(wrongRole), /only the market issuer/i);
  const issue = { env: fork.id, market: market.id, role: 'issuer', mode: 'wallet', action: 'issue', wallet: Wallet.createRandom().address,
    name: 'Issuer authority review', symbol: 'dAUTH' };
  const unknown = Wallet.createRandom().address;
  const missingPrimary = await visiting.post('prepare', { ...issue, operator: unknown }, { expected: 400 });
  assert.match(message(missingPrimary), /primary operator needs approval/i);
  const missingStandby = await visiting.post('prepare', { ...issue, standby: unknown }, { expected: 400 });
  assert.match(message(missingStandby), /standby operator needs approval/i);
  const sameProvider = await visiting.post('prepare', { ...issue, operator: state.roles.operator, standby: state.roles.operator }, { expected: 400 });
  assert.match(message(sameProvider), /distinct primary operator and standby wallets/i);
  const defaultMandate = await visiting.post('prepare', issue);
  assert.ok(same(defaultMandate.prepared.draft.mandate.operator, state.roles.operator));
  assert.ok(same(defaultMandate.prepared.draft.mandate.standby, state.roles.standby));
  const enrollment = { env: fork.id, market: market.id, address: unknown };
  const foreignEnrollment = await other.post('approve-fork-supplier', enrollment, { expected: 400 });
  assert.match(message(foreignEnrollment), /unavailable in this browser/i);
  const approved = await visiting.post('approve-fork-supplier', enrollment);
  assert.ok(approved.approved && same(approved.address, unknown) && same(approved.registry, market.registry));
  await verifyReceipt(visiting, fork.id, fork.chainId, approved.receiptHash, state.roles.deployer);
  const customMandate = await visiting.post('prepare', { ...issue, operator: unknown });
  assert.ok(same(customMandate.prepared.draft.mandate.operator, unknown));
  assert.ok(same(customMandate.prepared.draft.mandate.standby, state.roles.standby));
  const order = { ...request, minOutput: quote.quote.minOutput };
  let review = await visiting.post('prepare', order);
  assert.ok(same(review.prepared.actor, state.roles.trader), 'The quote is bound to the prepared trader account');
  assert.equal(review.prepared.phase, 'approve');
  const otherIntent = await other.post('submit', { id: review.id }, { expected: 400 });
  assert.match(message(otherIntent), /unavailable in this browser/i);
  await settle(visiting, review, fork);
  const wrongContinuation = await visiting.post('prepare', { ...order, previous: review.id, role: 'operator' }, { expected: 400 });
  assert.match(message(wrongContinuation), /previous step belongs to another operation/i);
  review = await visiting.post('prepare', { ...order, previous: review.id });
  assert.equal(review.prepared.phase, 'swap');
  assert.equal(review.prepared.quote.minOutput, order.minOutput);
  const prepared = await settle(visiting, review, fork);
  assert.equal(prepared.result.settlement.amountIn, request.amount);
  assert.equal(prepared.result.settlement.reviewedMinOutput, order.minOutput);
  assert.equal(prepared.result.settlement.reconciled, true);
  assert.equal(prepared.result.settlement.minimumMet, true);
  const refreshed = visiting.refresh();
  const after = await refreshed.post('state', { env: fork.id, role: 'trader' });
  assert.ok(after.journal.some(row => row.hash === prepared.hash && row.stage === 'confirmed'), 'The confirmed hash survives a refreshed session');
  assert.ok(same(after.actor, state.roles.trader), 'The prepared trader remains selected after refresh');
  await verifyReceipt(refreshed, fork.id, fork.chainId, prepared.hash, state.roles.trader);
  const replay = await settle(refreshed, review, fork);
  assert.equal(replay.hash, prepared.hash);
  const wrongEnvironment = await other.post('receipt', { env: foreign.id, hash: prepared.hash }, { expected: 400 });
  assert.match(message(wrongEnvironment), /receipt unavailable/i);
  t.diagnostic('Prepared account quote, approval, exact settlement, receipt, and refresh passed within the first visitor’s fork.');

  const guest = forkWallet(instance.rpcPath, fork.chainId);
  t.after(() => guest.close());
  assert.equal(Number(await guest.request({ method: 'eth_chainId' })), fork.chainId);
  const accounts = await guest.request({ method: 'eth_requestAccounts' });
  assert.ok(same(accounts[0], guest.address));
  assert.ok(!Object.values(state.roles).some(account => same(account, guest.address)), 'The guest account is distinct from every prepared account');
  await guest.wrongChainRejected(foreign.chainId);
  const funding = await visiting.post('fund-fork', { env: fork.id, market: market.id, wallet: guest.address });
  assert.ok(same(funding.address, guest.address));
  assert.ok(BigInt(funding.native) > 0n);
  const guestRequest = { ...request, mode: 'wallet', wallet: guest.address };
  const guestQuote = await visiting.post('quote', guestRequest);
  const guestOrder = { ...guestRequest, minOutput: guestQuote.quote.minOutput };
  let guestReview = await visiting.post('prepare', guestOrder);
  assert.equal(guestReview.prepared.phase, 'approve');
  const wrongSender = await visiting.post('submit', { id: guestReview.id, hash: prepared.hash }, { expected: 400 });
  assert.match(message(wrongSender), /differs from the reviewed action/i);
  let hash = await guest.request({ method: 'eth_sendTransaction', params: [guestReview.prepared.transaction] });
  await settle(visiting, guestReview, fork, hash);
  guestReview = await visiting.post('prepare', { ...guestOrder, previous: guestReview.id });
  assert.equal(guestReview.prepared.phase, 'swap');
  assert.equal(guestReview.prepared.quote.minOutput, guestOrder.minOutput);
  hash = await guest.request({ method: 'eth_sendTransaction', params: [guestReview.prepared.transaction] });
  const settled = await settle(visiting, guestReview, fork, hash);
  assert.equal(settled.hash, hash);
  assert.equal(settled.result.settlement.exactInput, true);
  assert.equal(settled.result.settlement.reconciled, true);
  assert.equal(settled.result.settlement.reviewedMinOutput, guestOrder.minOutput);
  await verifyReceipt(visiting, fork.id, fork.chainId, hash, guest.address);
  const refreshedGuest = await visiting.refresh().post('state', { env: fork.id, role: 'trader', wallet: guest.address });
  assert.ok(same(refreshedGuest.actor, guest.address));
  assert.ok(refreshedGuest.journal.some(row => row.hash === hash && row.stage === 'confirmed'));
  t.diagnostic('Connected wallet used its own address and local chain ID. The server rejected the wrong signer and the wallet RPC rejected the other fork chain ID.');
});
