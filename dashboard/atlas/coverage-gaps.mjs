// Complements refer to the edition's saved scan intervals. A zero-event scan
// occupies its block range just like a scan which found events.
export function censusGaps(managers, boundaries) {
  const heads = new Map(boundaries.map(head => [head.chainId, head]));
  const rows = [];
  for (const manager of managers) {
    const address = manager.address ?? manager.manager;
    const head = heads.get(manager.chainId);
    const start = manager.startBlock ?? manager.fromBlock;
    const observed = head?.status === 'finalized' && Number.isSafeInteger(head.number);
    if (!observed || !Number.isSafeInteger(start)) {
      rows.push({ chainId: manager.chainId, manager: address, kind: 'boundary',
        reason: !observed ? 'Finalized block and hash unavailable at the edition cutoff.' : 'Manager deployment block unavailable.' });
      continue;
    }
    for (const [kind, scan] of [['initialize', manager.discovery], ['activity', manager.activity]]) {
      let next = start;
      const gap = (fromBlock, toBlock) => rows.push({ chainId: manager.chainId, manager: address, kind,
        fromBlock, toBlock, reason: 'No saved scan covers these blocks.' });
      const intervals = [...(scan?.intervals ?? [])].sort((a, b) => a.fromBlock - b.fromBlock);
      for (const interval of intervals) {
        if (!Number.isSafeInteger(interval.fromBlock) || !Number.isSafeInteger(interval.toBlock) || interval.toBlock < next) continue;
        if (interval.fromBlock > head.number) break;
        if (interval.fromBlock > next) gap(next, interval.fromBlock - 1);
        next = Math.max(next, interval.toBlock + 1);
      }
      if (next <= head.number) gap(next, head.number);
    }
  }
  return rows;
}
