export const kinds = [
  'trade',
  'authority',
  'capital',
  'compensation',
  'policy',
  'lifecycle',
  'failure',
  'unknown',
] as const;
export const DAY = 86_400_000;
export const emptyCounts = () => Array<number>(kinds.length + 2).fill(0);
export function countObject(values: number[]) {
  return Object.fromEntries(kinds.map((k, i) => [k, values[i] || 0]));
}
export function timeBins(from: number, to: number) {
  const step = Math.max(1, Math.ceil((to - from + 1) / 36));
  const length = Math.ceil((to - from + 1) / step);
  return Array.from({ length }, (_, i) => ({
    from: from + i * step,
    to: Math.min(to, from + (i + 1) * step - 1),
  }));
}
export function slotFor(at: number, bins: { from: number; to: number }[]) {
  return at < bins[0].from || at > bins[bins.length - 1].to
    ? -1
    : Math.floor((at - bins[0].from) / (bins[0].to - bins[0].from + 1));
}
