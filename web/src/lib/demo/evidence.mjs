const transactionHash = /^0x[\da-f]{64}$/i;
const same = (first, second) => Boolean(first && second && String(first).toLowerCase() === String(second).toLowerCase());

export function receiptHash(value) {
  return typeof value === 'string' && transactionHash.test(value) ? value.toLowerCase() : null;
}

export function receiptTimeline(data, market) {
  const entries = new Map();
  function store(row, key) {
    const usableHash = receiptHash(row.hash || row.transactionHash);
    const id = usableHash || key;
    if (!id) return;
    const prior = entries.get(id);
    entries.set(id, {
      ...prior,
      ...row,
      key: id,
      hash: usableHash,
      blockNumber: row.blockNumber ?? prior?.blockNumber ?? null,
    });
  }

  for (const row of data?.receipts ?? []) {
    const matches = row.market ? same(row.market, market?.id) : row.poolId ? same(row.poolId, market?.poolId) :
      market?.protected || data.markets?.length === 1;
    if (!market || matches) store({ ...row, stage: row.status != null && Number(row.status) === 0 ? 'reverted' : 'recorded' });
  }
  for (const row of data?.journal ?? []) {
    if (!market || !row.market || same(row.market, market.id)) store(row, row.id);
  }

  return [...entries.values()].sort((left, right) => {
    const leftBlock = left.blockNumber ?? Infinity;
    const rightBlock = right.blockNumber ?? Infinity;
    if (Number(leftBlock) !== Number(rightBlock)) return Number(rightBlock) - Number(leftBlock);
    return Number(right.created || 0) - Number(left.created || 0);
  });
}

export function receiptFacts(receipt, market) {
  const seen = new Set();
  const logs = new Map((receipt?.logs ?? []).map((log) => [Number(log.index ?? log.logIndex), log]));
  const all = [];
  for (const fact of receipt?.facts ?? []) {
    const index = fact.index == null ? NaN : Number(fact.index);
    const log = Number.isInteger(index) ? logs.get(index) : null;
    const address = log?.address || (/^0x[\da-f]{40}$/i.test(fact.source) ? fact.source : null);
    const key = Number.isInteger(index) ? `${index}:${String(address || fact.source).toLowerCase()}` : `fact:${all.length}`;
    if (seen.has(key)) continue;
    seen.add(key);
    all.push({ ...fact, args: fact.args ?? {}, address, key });
  }
  const relevant = Boolean(market?.poolId);
  const transfers = all.filter((fact) => fact.name === 'Transfer');
  const swaps = all.filter((fact) => fact.name === 'Swap').map((fact) => ({
    ...fact,
    market: relevant && same(fact.args.id ?? fact.args.poolId, market.poolId) ? market : null,
  }));
  const events = all.filter((fact) => fact.name !== 'Transfer' && fact.name !== 'Swap');
  return { transfers, swaps, events };
}

export function canContinueAction(row) {
  if (!row.id || row.stage !== 'confirmed' || row.canContinue === false) return false;
  if (row.canContinue === true) return true;
  if (row.action === 'trade') return row.phase === 'approve' || /^Approve the exact swap input/.test(row.label || '');
  return ['issue', 'fund', 'accept', 'proposeStandby', 'recover'].includes(row.action);
}

export function marketToken(market, address) {
  if (same(market?.asset, address)) return { symbol: market.symbol, decimals: market.assetDecimals };
  if (same(market?.quote, address)) return { symbol: market.quoteSymbol, decimals: market.quoteDecimals };
  return null;
}

export function isSwapRecord(row) {
  return (row.action === 'trade' && row.phase === 'swap') || /^Trader settles (buy|sell)|^Settle the exact-input/i.test(row.label || '');
}
