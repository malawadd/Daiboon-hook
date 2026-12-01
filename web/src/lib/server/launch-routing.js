import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const cache = new Map();
export const profiles = ['fluence', 'vitadao', 'vitadao-depth'];

function settlement(trial) {
  return {
    outcome: trial.outcome, reason: trial.refusal?.reason || trial.error || null,
    venue: trial.legs?.map(leg => leg.protocol).join(' + '),
    credit: trial.credit, floor: trial.minimumOut, net: trial.netProceedsInQuote,
    gas: trial.gas?.comparableQuote, allIn: trial.netProceedsWithApprovalsInQuote,
    hash: trial.row?.receipt.transactionHash, blockHash:trial.row?.receipt.blockHash,
  };
}

// With executions held fixed, value(gas units × price) equals the gross gain at this price.
function breakEvenPrice(trials, valuation) {
  if ([trials.v3, trials.v4].some(trial => trial.outcome !== 'settled')) return null;
  const gain = BigInt(trials.v4.grossProceedsInQuote) - BigInt(trials.v3.grossProceedsInQuote);
  const extraGas = BigInt(trials.v4.gas.gas) - BigInt(trials.v3.gas.gas);
  if (gain <= 0n || extraGas <= 0n) return null;
  return String(gain * BigInt(valuation.quotePerEthDenominator) / (extraGas * BigInt(valuation.quotePerEthNumerator)));
}

export function projectRun(report) {
  const rows = [];
  for (const [cohort, dataset] of Object.entries(report.cohorts)) {
    for (const pair of dataset.launches) {
      for (const [arm, result] of Object.entries(pair.arms)) {
        for (const [index, sample] of result.orders.entries()) {
          const {order, trials} = sample;
          rows.push({cohort, pair:pair.label, arm, index, opening:result.opening.number, pool:result.poolId,
            budget:result.launch.config.budget, fee:result.arm.fee, size:order.size, side:order.direction,
            amount:order.amountIn, floor:order.holderFloor, approvals:sample.approvalCosts.comparableQuote,
            capital:result.launch.quoteCapital, capMarkBps:order.allowanceMarkBps,
            firstParty:sample.preSign?.choice.selected?.id || sample.preSign?.choice.outcome,
            firstPartyDelta:sample.preSign?.netDifferenceVsSdk,
            breakEvenWei:breakEvenPrice(trials, report.gasValuation), gasPriceWei:report.gasValuation.gasPrice,
            v3:settlement(trials.v3), v4:settlement(trials.v4), sdk:settlement(trials.selected)});
        }
      }
    }
  }
  return {name:report.name, pin:report.publicPin.number, rows};
}

export async function loadRun(root, name) {
  if (!profiles.includes(name)) return null;
  const path = join(root, 'tests/adoption/treasury-upgrade/evidence', 'launch-price-' + name + '.json');
  let meta;
  try { meta = await stat(path); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const prior = cache.get(path);
  if (prior?.mtime === meta.mtimeMs && prior?.size === meta.size) return prior;
  const report = JSON.parse(await readFile(path, 'utf8'));
  const entry = {mtime:meta.mtimeMs, size:meta.size, report, summary:{...projectRun(report), source:name}};
  cache.set(path, entry);
  return entry;
}

export async function launchOverview(root) {
  const runs = await Promise.all(profiles.map(name => loadRun(root, name)));
  return {runs:runs.filter(Boolean).map(run => run.summary), missing:profiles.filter((_, i) => !runs[i])};
}
