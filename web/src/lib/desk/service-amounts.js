// The V14 quote contract uses six decimal places. Keep ledger values exact.
export function serviceAmount(raw) {
  const value = BigInt(raw);
  const digits = (value < 0n ? -value : value).toString().padStart(7, '0');
  return (value < 0n ? '−' : '') + BigInt(digits.slice(0, -6)).toLocaleString('en-US') + '.' + digits.slice(-6);
}

export function share(raw, total) {
  return BigInt(total) > 0n ? Number(BigInt(raw) * 10000n / BigInt(total)) / 100 : 0;
}

export function paymentStatus(agreement) {
  if (agreement.payment_verification === 'no_payout' || (BigInt(agreement.paid_raw) === 0n && !agreement.transfers.length)) return 'No payout recorded';
  return agreement.receipt_matches && agreement.transfers.length ? 'Transfer verified' : 'Payment needs review';
}
