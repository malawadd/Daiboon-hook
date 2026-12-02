import {selectCompetitiveFee} from '../../../../commissioning-runtime/mandate-options.mjs';

function checkOrders(candidates, ids) {
  if (!Array.isArray(candidates) || !candidates.length || candidates.length > 32 ||
      !Array.isArray(ids) || !ids.length || ids.length > 256 || ids.some(id => typeof id !== 'string' || !id) ||
      new Set(ids).size !== ids.length) throw Error('Supply a complete, labeled order workload.');
  for (const candidate of candidates) {
    if (!Array.isArray(candidate.orders) || candidate.orders.length !== ids.length ||
        candidate.orders.some(o => !ids.includes(o.id) || o.status === 'unknown' || o.incumbentNet === undefined)) {
      throw Error('Every candidate needs an observation for each named order.');
    }
  }
}

export function reviewFeeStudy(s) {
  if (!s || typeof s.name !== 'string' || !s.name.trim() ||
      !Number.isSafeInteger(s.chainId) || s.chainId <= 0 || !Number.isSafeInteger(s.blockNumber) || s.blockNumber < 0 ||
      !/^0x[0-9a-f]{64}$/i.test(s.blockHash) || ![s.asset,s.quote].every(a => /^0x[0-9a-f]{40}$/i.test(a)) ||
      s.asset.toLowerCase() === s.quote.toLowerCase() || !/^(0|[1-9]\d?)$/.test(String(s.quoteDecimals)) ||
      Number(s.quoteDecimals) > 36 || typeof s.quoteSymbol !== 'string' || !/^[\w. -]{1,24}$/.test(s.quoteSymbol) ||
      (s.comparedVenues !== undefined && (typeof s.comparedVenues !== 'string' || s.comparedVenues.length > 280))) {
    throw Error('Include the pair, chain, block hash and the currency used to value fees.');
  }
  checkOrders(s.candidates,s.trainingIds);
  checkOrders(s.validationCandidates,s.validationIds);
  if (s.trainingIds.some(id => s.validationIds.includes(id))) throw Error('Reserve separate orders to check the chosen fee.');
  const selection = selectCompetitiveFee(s);
  const validation = selectCompetitiveFee({...s,candidates:s.validationCandidates});
  const baseline = selection.rows.find(r => r.fee === s.baselineFee);
  const proposed = selection.rows.find(r => r.fee === selection.selectedFee);
  const heldBaseline = validation.rows.find(r => r.fee === s.baselineFee);
  const heldProposed = validation.rows.find(r => r.fee === proposed.fee);
  if (!heldProposed) throw Error('The selected fee has no held-out observations.');
  const confirmed = proposed.fee !== baseline.fee && heldProposed.qualified &&
    heldProposed.grossFees > heldBaseline.grossFees;
  return {baseline,proposed,heldBaseline,heldProposed,confirmed};
}

export function displayFees(raw, decimals) {
  const scale = 10n ** BigInt(decimals), amount = BigInt(raw);
  const magnitude = amount < 0n ? -amount : amount;
  const fraction = (magnitude % scale).toString().padStart(decimals,'0').replace(/0+$/,'');
  return (amount < 0n ? '−' : '') + (magnitude / scale).toString() + (fraction ? '.'+fraction : '');
}
