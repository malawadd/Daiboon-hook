function units(value, label, signed = false) {
  const decimal = signed ? /^-?(0|[1-9]\d*)$/ : /^(0|[1-9]\d*)$/;
  if (!['string','number','bigint'].includes(typeof value) ||
      (typeof value === 'number' && !Number.isSafeInteger(value)) || !decimal.test(String(value))) {
    throw new Error(label + ' must use integer base units.');
  }
  return BigInt(value);
}

export function proportionalMinimum(originalInput, originalMinimum, acceptedInput) {
  const total = units(originalInput,'Original input');
  const minimum = units(originalMinimum,'Original minimum');
  const accepted = units(acceptedInput,'Accepted input');
  if (total === 0n || accepted === 0n || accepted > total) throw new Error('Choose a positive fill within the original input.');
  return (minimum * accepted + total - 1n) / total;
}

// The caller supplies a prefix-monotone capacity probe at one pinned pool state.
// Rate floors are checked separately because an extremely small output can round to zero.
export async function largestQuotedInput({maximum,probe}) {
  let low = 0n, high = units(maximum,'Maximum input');
  while (low < high) {
    const mid = low + (high - low + 1n) / 2n;
    const ok = await probe(mid);
    if (typeof ok !== 'boolean') throw new Error('The capacity quote is unavailable.');
    if (ok) low = mid;
    else high = mid - 1n;
  }
  return low;
}

function validFee(fee) {
  return Number.isInteger(fee) && fee >= 0 && fee <= 100000;
}

// Each order occurs once. Net proceeds are in that order's output units, fees in
// one shared quote currency. A null incumbent means every observed rival refused.
export function selectCompetitiveFee({baselineFee,minFee,maxFee,candidates}) {
  if (![baselineFee,minFee,maxFee].every(validFee) || minFee > baselineFee || baselineFee > maxFee) {
    throw new Error('The baseline fee must be within the issuer bounds, in parts per million.');
  }
  if (!Array.isArray(candidates) || !candidates.length) throw new Error('Supply measured fee candidates.');
  const baseline = candidates.find(c => c.fee === baselineFee);
  if (!baseline?.orders?.length || new Set(candidates.map(c => c.fee)).size !== candidates.length) {
    throw new Error('Supply one baseline and unique fee candidates.');
  }
  const reference = new Map(baseline.orders.map(o => [o.id,o]));
  if (reference.size !== baseline.orders.length) throw new Error('Order identities must be unique.');
  const measured = candidates.map(({fee,orders}) => {
    if (!validFee(fee) || fee < minFee || fee > maxFee) throw new Error('Fee outside the issuer bounds.');
    if (!Array.isArray(orders) || orders.length !== reference.size || new Set(orders.map(o => o.id)).size !== reference.size) {
      throw new Error('Every fee needs the same complete order workload.');
    }
    const won = new Set();
    let grossFees = 0n, eligible = 0;
    for (const o of orders) {
      const ref = reference.get(o.id);
      if (!ref || typeof o.id !== 'string' || !o.id.length || typeof o.eligible !== 'boolean') throw new Error('Invalid order observation.');
      const rival = o.incumbentNet === null ? null : units(o.incumbentNet,'Incumbent proceeds',true);
      if ((rival === null) !== (ref.incumbentNet === null) || (rival !== null && rival !== units(ref.incumbentNet,'Reference proceeds',true))) {
        throw new Error('Use the same incumbent comparison for every fee.');
      }
      if (!o.eligible) continue;
      const net = units(o.netOut,'Holder proceeds',true);
      const earned = units(o.issuerFee,'Issuer fee income');
      eligible++;
      if (net > 0n && (rival === null || net > rival)) {
        won.add(o.id);
        grossFees += earned;
      }
    }
    return {fee,won,grossFees,eligible};
  });
  const baselineWins = measured.find(row => row.fee === baselineFee).won;
  const rows = measured.map(({fee,won,grossFees,eligible}) => {
    const retainsBaseline = [...baselineWins].every(id => won.has(id));
    return {fee,wins:won.size,grossFees,eligible,retainsBaseline,qualified:retainsBaseline && won.size > 0};
  });
  let best = rows.find(row => row.fee === baselineFee);
  for (const row of rows) {
    if (row.qualified && (row.grossFees > best.grossFees ||
        (row.grossFees === best.grossFees && best.fee !== baselineFee && row.fee < best.fee))) best = row;
  }
  return {selectedFee:best.fee,baselineFee,rows};
}
