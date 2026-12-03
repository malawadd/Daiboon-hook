import type { Case, Movement } from './atlas-model';

type ExactAmount = { logIndex: number; amountRaw: string };
type Transfer = ExactAmount & { recipient: string };

export type OutputSplit = {
  asset: string;
  symbol: string | null;
  decimals: number | null;
  gross: ExactAmount;
  fee: Transfer;
  net: Transfer;
};

type Charge = Movement & { decimals?: number | null };

function address(value: unknown) {
  return typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value) ? value.toLowerCase() : null;
}

function integer(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
  return null;
}

export function deriveOutputSplit(receipt: Case, charge: Charge): OutputSplit | null {
  if (charge.stage !== 'charge' || charge.proofStatus !== 'receipt-reconciled' ||
      (charge.caseId && charge.caseId !== receipt.id)) return null;

  const asset = address(charge.asset);
  const payer = address(charge.payer);
  const feeRecipient = address(charge.recipient);
  const amountCharged = integer(charge.amountRaw);
  const poolId = charge.poolId;
  if (!asset || !payer || !feeRecipient || amountCharged == null || amountCharged <= 0n ||
      !poolId || !/^0x[0-9a-f]{64}$/i.test(poolId)) return null;

  const indices = charge.logIndexes || charge.logIndices;
  if (!indices?.length || new Set(indices).size !== indices.length) return null;
  const assigned = (receipt.logs || []).filter((log) => indices.includes(log.logIndex));
  if (assigned.length !== indices.length || new Set(assigned.map((log) => log.logIndex)).size !== indices.length) return null;

  const swaps = assigned.filter((log) => log.event === 'PoolManager.Swap');
  const transfers = assigned.filter((log) => log.event === 'ERC-20 Transfer');
  if (swaps.length !== 1 || transfers.length !== 2) return null;

  const [swap] = swaps;
  const swapPool = swap.decoded?.poolId;
  const amount0 = integer(swap.decoded?.amount0);
  const amount1 = integer(swap.decoded?.amount1);
  if (address(swap.address) !== payer || typeof swapPool !== 'string' || swapPool.toLowerCase() !== poolId.toLowerCase() ||
      amount0 == null || amount1 == null) return null;

  const gross = amount0 > 0n && amount1 < 0n ? amount0 : amount1 > 0n && amount0 < 0n ? amount1 : null;
  const outputCurrency = amount0 > 0n ? swap.decoded?.currency0 : swap.decoded?.currency1;
  if (gross == null || (outputCurrency != null && address(outputCurrency) !== asset)) return null;
  const [first, second] = transfers.map((log) => ({
    log, recipient: address(log.decoded?.to), amount: integer(log.decoded?.amountRaw),
  }));
  const [fee, net] = first.recipient === feeRecipient ? [first, second] : [second, first];
  if (fee.recipient !== feeRecipient || fee.amount !== amountCharged || !net.recipient || net.recipient === feeRecipient ||
      net.amount == null || net.amount <= 0n || gross !== amountCharged + net.amount ||
      transfers.some((log) => log.logIndex <= swap.logIndex || address(log.address) !== asset || address(log.decoded?.from) !== payer)) return null;

  const decimals = typeof charge.decimals === 'number' && Number.isInteger(charge.decimals) &&
    charge.decimals >= 0 && charge.decimals <= 255 ? charge.decimals : null;
  return {
    asset,
    symbol: charge.assetSymbol || null,
    decimals,
    gross: { logIndex: swap.logIndex, amountRaw: gross.toString() },
    fee: { logIndex: fee.log.logIndex, amountRaw: amountCharged.toString(), recipient: feeRecipient },
    net: { logIndex: net.log.logIndex, amountRaw: net.amount.toString(), recipient: net.recipient },
  };
}

export function decimalAmount(raw: string, decimals: number) {
  if (!decimals) return raw;
  const padded = raw.padStart(decimals + 1, '0');
  const fraction = padded.slice(-decimals).replace(/0+$/, '');
  return fraction ? padded.slice(0, -decimals) + '.' + fraction : padded.slice(0, -decimals);
}
