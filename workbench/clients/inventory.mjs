// A different reference supplier: range and fee depend on observed state.
// Its heuristic is intentionally disclosed; it is not a claimed alpha model.
export function decide(market) {
  const c=market.config, p=market.policy || {}, spacing=60;
  const tick=Number(market.pool?.tick || 0);
  const budget=BigInt(p.budget ?? c.flowBudget ?? '1');
  const remaining=BigInt(p.remainingAllowance ?? c.flowBudget ?? '0');
  const headroom=budget>0n?Number((remaining>budget?budget:remaining)*10000n/budget):0;
  const lowCapacity=headroom<3500;
  const halfWidth=lowCapacity?5400:2400;
  const center=Math.round(tick/spacing)*spacing;
  const min=Number(c.minTick ?? -12000),max=Number(c.maxTick ?? 12000);
  let lower=Math.max(min,center-halfWidth),upper=Math.min(max,center+halfWidth);
  lower=Math.ceil(lower/spacing)*spacing;upper=Math.floor(upper/spacing)*spacing;
  if(lower>=upper) throw new Error('The observed price has left the configured operating band; this supplier refuses a new range.');
  const base=Number(c.initialFee ?? 3000);
  const fee=Math.max(Number(c.minFee),Math.min(Number(c.maxFee),base+(lowCapacity?2500:Math.abs(tick)>600?1000:0)));
  return {
    parameters:{lower,upper,fee,deployBps:lowCapacity?7000:9000},
    rationale:lowCapacity?'Quote-outflow headroom is below 35%. Widen the range, retain more idle inventory and raise the fee within the mandate. This can sacrifice execution quality and will be measured.':'Place liquidity around the observed v4 price, retaining an idle buffer. This uses current state only and may lose to the passive strategy.',
    inputs:{observedTick:tick,policyBudget:budget.toString(),remainingAllowance:remaining.toString(),headroomBps:headroom,lowCapacity,observedBlock:market.blockNumber},
    implementation:'inventory.mjs/1',
  };
}
