// Independent calculation for the supplier's narrow, tick-aligned demonstration offer.
// sqrt(1.0001^tick) is computed as a rational number and rounded up to Q64.96.
const Q96=1n<<96n;
function sqrtFloor(number) {
  if (number<2n) return number;
  let x=1n<<BigInt(Math.ceil(number.toString(2).length/2));
  while (true) {
    const y=(x+number/x)/2n;
    if (y>=x) return x;
    x=y;
  }
}
function priceAt(tick) {
  if (!Number.isSafeInteger(tick) || Math.abs(tick)>30000 || tick%60!==0) {
    throw new Error('Supplier supports 60-tick ranges within ±30,000');
  }
  const exponent=BigInt(Math.abs(tick));
  const numerator=((tick>=0?10001n:10000n)**exponent)<<192n;
  const denominator=(tick>=0?10000n:10001n)**exponent;
  const floor=sqrtFloor(numerator/denominator);
  return floor*floor*denominator===numerator ? floor : floor+1n;
}
export function expectedChanges(m,p) {
  const budget=BigInt(p.deployBps);
  const quoteFirst=m.poolKey[0].toLowerCase()===m.contracts.quote.address.toLowerCase();
  const capital=[BigInt(m.inventory.totalAsset),BigInt(m.inventory.totalQuote)];
  if (quoteFirst) capital.reverse();
  const [amount0,amount1]=capital.map(x=>x*budget/10000n);
  const lo=priceAt(p.lower),hi=priceAt(p.upper),now=BigInt(m.pool.sqrtPriceX96);
  const from0=(a,b)=>amount0*(a*b/Q96)/(b-a);
  const from1=(a,b)=>amount1*Q96/(b-a);
  let target;
  if (now<=lo) target=from0(lo,hi);
  else if (now>=hi) target=from1(lo,hi);
  else {
    const a=from0(now,hi),b=from1(lo,now);
    target=a<b?a:b;
  }
  const changes=m.vault.positions.map(x=>[BigInt(x.lower),BigInt(x.upper),-BigInt(x.liquidity),0n,0n,0n,0n]);
  if (target>0n) changes.push([BigInt(p.lower),BigInt(p.upper),target,...capital,0n,0n]);
  return changes;
}
