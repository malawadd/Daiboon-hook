// A deliberately simple, inspectable reference supplier. No predictive model.
export function decide(market) {
  const c=market.config, min=Number(c.minTick ?? -12000), max=Number(c.maxTick ?? 12000);
  const lower=min, upper=max;
  const fee=Math.max(Number(c.minFee),Math.min(Number(c.maxFee),Number(c.initialFee ?? 3000)));
  return {
    parameters:{lower,upper,fee,deployBps:9000},
    rationale:'Keep a broad fixed band and a fixed allowed fee. Reuse the same operating interface without a forecast or frequent range adjustment.',
    inputs:{observedTick:market.pool?.tick,policyBudget:market.policy?.budget,remainingAllowance:market.policy?.remainingAllowance,rangeAnchor:0},
    implementation:'passive.mjs/1',
  };
}
