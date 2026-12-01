import { MIN_SQRT, MAX_SQRT, describeError } from './artifacts.mjs';
import { keccak256, toUtf8Bytes } from './vendor/ethers-6.16.0.mjs';

// Block samples and the exact order form one reproducible evidence document.
// An attestor can use its digest when reviewing a service window.
export async function serviceWindow(ctx, meta, contracts, request) {
  const { first, last, count } = request.window;
  const head = await ctx.provider.getBlock('latest');
  if (last > head.number) throw new Error('The sample period extends past the committed chain head');
  const samples = [];
  for (let i = 0; i < count; i++) {
    const number = first + Math.floor(i * (last - first) / (count - 1));
    const header = await ctx.provider.getBlock(number);
    // Reuse the same scope and jurisdiction even when a historical header is unavailable.
    const check = await serviceCheck(ctx, meta, contracts, { ...request, block_hash: header?.hash ?? '0x' + '00'.repeat(32) });
    const { operator, block_hash, timestamp, amount_in, amount_out, status, code, remaining_outflow } = check;
    samples.push({ block: number, block_hash, timestamp, operator, remaining_outflow, status, code, amount_in, amount_out });
  }
  const sell = request.direction === 'asset_to_quote';
  const evidence = {
    schema: 'daiboon.holder-window.v1', network: ctx.network.identityHash, pool_id: meta.poolId,
    router: contracts.router.target, wallet: request.wallet ?? ctx.roles.trader, direction: request.direction,
    token_in: (sell ? contracts.asset : contracts.quote).target, token_out: (sell ? contracts.quote : contracts.asset).target,
    requested_in: request.amount, minimum_out: request.minimum_out, first, last, samples,
  };
  // JSON.stringify keeps the schema's field order; the exported preimage lets other clients verify the digest.
  const preimage = JSON.stringify(evidence);
  return { ...evidence, preimage, digest: keccak256(toUtf8Bytes(preimage)) };
}

// All reads use one historical state. The commissioning read lock also fences
// local restores/writes for the duration of the operation.
export async function serviceCheck(ctx, meta, contracts, request) {
  const sell = request.direction === 'asset_to_quote';
  const input = sell ? contracts.asset : contracts.quote;
  const output = sell ? contracts.quote : contracts.asset;
  const wallet = request.wallet ?? ctx.roles.trader;
  const base = {
    route: 'direct_pool', network: ctx.network.identityHash, pool_id: meta.poolId,
    router: contracts.router.target, wallet, direction: request.direction,
    token_in: input.target, token_out: output.target,
    requested_in: request.amount, minimum_out: request.minimum_out,
    requested_block_hash: request.block_hash ?? null,
    block: null, block_hash: null, timestamp: null, operator: null,
    remaining_outflow: null, amount_in: null, amount_out: null,
  };
  const result = (status, code) => ({ ...base, status, code });
  const block = await ctx.provider.getBlock(request.block_hash ?? 'latest');
  if (!block || (await ctx.provider.getBlock(block.number))?.hash !== block.hash)
    return result('unknown', 'BLOCK_UNAVAILABLE');
  Object.assign(base, { block: block.number, block_hash: block.hash, timestamp: block.timestamp });
  const at = { blockTag: block.number };
  try {
    const [policy, remaining, operator] = await Promise.all([
      contracts.hook.policies(meta.poolId, at), contracts.hook.remainingAllowance(meta.poolId, at),
      contracts.vault.operator(at),
    ]);
    Object.assign(base, { remaining_outflow: String(remaining), operator });
    if (!policy.initialized) return result('missed', 'UNINITIALIZED');
    if (policy.paused) return result('missed', 'PAUSED');
    if (BigInt(block.timestamp) >= policy.validUntil) return result('missed', 'EXPIRED');
    // Zero liquidity at the current tick alone does not rule out a fill across a gap.
    if (await contracts.vault.totalLiquidity(at) === 0n) return result('missed', 'NO_LIQUIDITY');

    const amount = BigInt(request.amount);
    const zeroForOne = input.target.toLowerCase() === meta.poolKey[0].toLowerCase();
    const params = [zeroForOne, -amount, zeroForOne ? MIN_SQRT : MAX_SQRT];
    // The local demo router pays the caller. Simulating with a zero output
    // floor lets us measure the actual shortfall at this block.
    const router = contracts.router.connect(ctx.provider);
    let packed;
    try {
      packed = await router.swap.staticCall(meta.poolKey, params, amount, 0n, block.timestamp, { ...at, from: wallet });
    } catch (error) {
      if (describeError(error).startsWith('BudgetExceeded(')) return result('missed', 'OUTFLOW_LIMIT');
      if (error.code !== 'CALL_EXCEPTION') return result('unknown', 'SIMULATION_UNAVAILABLE');
      const [balance, allowance] = await Promise.all([
        input.balanceOf(wallet, at), input.allowance(wallet, router.target, at),
      ]);
      if (balance < amount) return result('missed', 'WALLET_BALANCE');
      if (allowance < amount) return result('missed', 'WALLET_ALLOWANCE');
      return result('unknown', 'SIMULATION_UNAVAILABLE');
    }
    const d0 = BigInt.asIntN(128, packed >> 128n), d1 = BigInt.asIntN(128, packed);
    const debit = -(zeroForOne ? d0 : d1), credit = zeroForOne ? d1 : d0;
    if (debit < 0n || debit > amount || credit < 0n) return result('unknown', 'SIMULATION_UNAVAILABLE');
    Object.assign(base, { amount_in: String(debit), amount_out: String(credit) });
    if (debit === 0n && credit === 0n) return result('missed', 'NO_LIQUIDITY');
    if (debit !== amount) return result('missed', 'PARTIAL_INPUT');
    if (credit < BigInt(request.minimum_out)) return result('missed', 'BELOW_MINIMUM');
    return result('met', 'FULL_INPUT');
  } catch {
    // Historical state may be pruned even when the block header still exists.
    return result('unknown', 'SIMULATION_UNAVAILABLE');
  }
}
