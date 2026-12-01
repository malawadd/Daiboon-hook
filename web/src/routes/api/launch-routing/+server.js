import { json } from '@sveltejs/kit';
import { desktop } from '#lib/server/host.js';
import { launchOverview, loadRun } from '#lib/server/launch-routing.js';

export async function GET({ locals, url }) {
  if (locals.surface !== 'issuer') return json({error:'Open the issuer workspace.'}, {status:403});
  const p = url.searchParams;
  const root = desktop().root;
  if (!p.has('profile')) return json(await launchOverview(root));
  const run = await loadRun(root, p.get('profile'));
  const summary = run?.summary.rows.find(row => row.cohort === p.get('cohort') && row.pair === p.get('pair')
    && row.arm === p.get('arm') && String(row.index) === p.get('order'));
  if (!summary) return json({error:'Unknown fork order.'}, {status:404});
  const pair = run.report.cohorts[summary.cohort].launches.find(row => row.label === summary.pair);
  const arm = pair.arms[summary.arm];
  return json({scope:run.report.scope, publicPin:run.report.publicPin, gasValuation:run.report.gasValuation,
    opening:arm.opening, launchReceipt:arm.launchReceipt, poolId:arm.poolId,
    order:arm.orders[summary.index]}, {headers:{'Cache-Control':'no-store'}});
}
