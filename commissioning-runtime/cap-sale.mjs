import { MIN_SQRT, MAX_SQRT, describeError } from './artifacts.mjs';
import { AbiCoder, getAddress, keccak256, toBeHex, toQuantity } from './vendor/ethers-6.16.0.mjs';
import { BridgeError, bind, marketState } from '../contracts/scripts/network.mjs';
import { proportionalMinimum } from './mandate-options.mjs';

const coder = AbiCoder.defaultAbiCoder();

export async function capSaleQuote(ctx, meta, request) {
  const { c } = bind(ctx, meta);
  const wallet = getAddress(request.wallet ?? ctx.roles.trader);
  const requested = BigInt(request.requestedAmount ?? request.amount);
  const originalMinimum = request.originalMinimumOut ? BigInt(request.originalMinimumOut) : null;
  const floorAt = input => originalMinimum === null ? 0n : proportionalMinimum(requested, originalMinimum, input);
  const state = await marketState(ctx, meta);
  if (request.sourceBlock && request.sourceBlock !== state.blockHash)
    throw new BridgeError('STALE_QUOTE', 'The source block changed. Check the outflow allowance again.');
  const at = { blockTag: state.blockNumber };
  const [pending, balance, allowance] = await Promise.all([
    ctx.provider.send('eth_getBlockByNumber', ['pending', false]),
    c.asset.balanceOf(wallet, at), c.asset.allowance(wallet, c.router.target, at),
  ]);

  const remaining = BigInt(state.policy.remainingAllowance);
  const base = {
    network: state.networkIdentity, pool_id: meta.poolId, router: c.router.target, wallet,
    block: state.blockNumber, block_hash: state.blockHash, remaining_outflow: String(remaining),
    ...(originalMinimum === null ? {} : { original_minimum_out: String(originalMinimum) }),
  };
  const result = (status, code, reason) => ({ ...base, status, code, reason });
  if (balance < requested)
    return result('refused', 'WALLET_BALANCE', 'The wallet does not have the original input amount.');

  const miningTime = Math.max(state.blockTimestamp, Number(BigInt(pending.timestamp)), Math.floor(Date.now() / 1000));
  if (BigInt(miningTime) >= BigInt(state.policy.validUntil))
    return result('refused', 'EXPIRED', 'The market policy has expired.');
  const deadline = miningTime + 300;
  const zeroForOne = c.asset.target.toLowerCase() === meta.poolKey[0].toLowerCase();
  const priceLimit = zeroForOne ? MIN_SQRT : MAX_SQRT;

  async function probe(input) {
    const data = c.router.interface.encodeFunctionData('swap', [meta.poolKey, [zeroForOne, -input, priceLimit], input, 0n, deadline]);
    const args = [{ from: wallet, to: c.router.target, data }, toQuantity(state.blockNumber)];
    if (allowance < input && request.wallet) {
      // The verified local LaunchAsset stores the nested allowance mapping at slot 3.
      // Model only the exact approval needed for this preview. No chain state is changed.
      const ownerSlot = keccak256(coder.encode(['address', 'uint256'], [wallet, 3]));
      const spenderSlot = keccak256(coder.encode(['address', 'bytes32'], [c.router.target, ownerSlot]));
      args.push({ [c.asset.target]: { stateDiff: { [spenderSlot]: toBeHex(input, 32) } } });
    }
    try {
      const [packed] = c.router.interface.decodeFunctionResult('swap', await ctx.provider.send('eth_call', args));
      const d0 = BigInt.asIntN(128, packed >> 128n), d1 = BigInt.asIntN(128, packed);
      return { debit: -(zeroForOne ? d0 : d1), credit: zeroForOne ? d1 : d0 };
    } catch (error) {
      const reason = describeError(error);
      // RPC or settlement failures invalidate the search. Only a decoded cap revert sets its upper bound.
      if (reason.startsWith('BudgetExceeded(')) return { overCap: true };
      throw new BridgeError('QUOTE_REFUSED', reason);
    }
  }

  function option(input, output) {
    return { ...base, amount: String(input), amount_out: String(output), unfilled_amount: String(requested - input),
      requires_approval: allowance < input, ...(originalMinimum === null ? {} : { minimum_out: String(floorAt(input)) }) };
  }

  async function confirm(value) {
    if ((await ctx.provider.getBlock('latest')).hash !== state.blockHash)
      throw new BridgeError('STALE_QUOTE', 'The source block changed during quoting. Check the outflow allowance again.');
    return value;
  }

  const original = await probe(requested);
  if (!original.overCap) {
    if (request.requestedAmount)
      return confirm(result('refused', 'CAP_OPTION_UNAVAILABLE', 'The original sale no longer exceeds the outflow cap.'));
    if (original.debit !== requested || original.credit <= 0n)
      return confirm(result('refused', 'PARTIAL_INPUT', 'The pool cannot fill the exact input.'));
    if (original.credit < floorAt(requested))
      return confirm(result('refused', 'BELOW_MINIMUM', 'The full sale does not meet your minimum proceeds.'));
    return confirm({ ...option(requested, original.credit), status: 'preview' });
  }

  const refusal = result('refused', 'OUTFLOW_LIMIT', 'The requested sale exceeds the remaining quote outflow allowance.');
  if (request.requestedAmount) {
    const input = BigInt(request.amount), floor = BigInt(request.minimumOut);
    if (floor < floorAt(input))
      return confirm(result('refused', 'BELOW_ORIGINAL_RATE', 'Set a minimum at or above the original order rate for this smaller sale.'));
    const selected = await probe(input);
    if (selected.overCap) return confirm(refusal);
    if (selected.debit !== input) return confirm(result('refused', 'PARTIAL_INPUT', 'The pool cannot fill the selected exact input.'));
    if (selected.credit < floor) return confirm(result('refused', 'BELOW_MINIMUM', 'The reduced sale does not meet your minimum proceeds.'));
    return confirm({ ...option(input, selected.credit), status: 'quoted', requested_amount: String(requested),
      minimum_out: String(floor), deadline, state_hash: state.stateHash });
  }

  // At the source block, increasing exact-input size cannot lower quote outflow.
  // An oversize probe or a liquidity-limited partial fill bounds the maximum full input.
  let low = 0n, high = requested, credit = 0n;
  while (remaining > 0n && high - low > 1n) {
    const input = (low + high) / 2n;
    const measured = await probe(input);
    if (measured.overCap || measured.debit < input) {
      high = input;
    } else {
      low = input;
      credit = measured.credit;
    }
  }
  if (originalMinimum !== null && low > 0n && credit < floorAt(low)) {
    // Search below the cap boundary for a candidate at the original rate.
    // Integer rounding can affect tiny orders. Only measured positive fills are eligible.
    let first = 0n, last = low;
    low = 0n;
    credit = 0n;
    while (last - first > 1n) {
      const input = (first + last) / 2n;
      const measured = await probe(input);
      if (!measured.overCap && measured.debit === input && measured.credit >= floorAt(input)) {
        low = input;
        credit = measured.credit;
        first = input;
      } else if (measured.credit === 0n) {
        first = input;
      } else {
        last = input;
      }
    }
  }
  const capOption = credit > 0n ? option(low, credit) : null;
  return confirm({ ...refusal, cap_option: capOption, ...(!capOption && originalMinimum !== null && remaining > 0n
    ? { cap_option_code: 'BELOW_ORIGINAL_RATE' } : {}) });
}
