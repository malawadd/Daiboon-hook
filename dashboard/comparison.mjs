const zero='0x'+'0'.repeat(40);
const abs=x=>x<0n?-x:x;
const coordinate=row=>'log:'+row.chainId+':'+row.transactionHash+':'+row.logIndex;
const defaults={minutes:30,sizeTolerancePercent:20,maxLiquidityMultiple:2};

// Compare event-implied prices in raw units for the exact same currencies.
// Signs establish direction without assuming a core leg was the wallet's net fill.
export function compareCoreSwaps({observations,pools,address,chainId,range}) {
  const trades=[],controls=new Map();
  for(const r of observations) {
    if(r.event!=='Swap'||r.chainId!==chainId||r.timestamp<range.from||r.timestamp>range.to)continue;
    const pool=pools.get(chainId+'/'+r.manager.toLowerCase()+'/'+r.poolId.toLowerCase());
    if(!pool||![zero,address].includes(pool.hook.toLowerCase())||!r.liquidity||!r.amount0||!r.amount1)continue;
    const a=BigInt(r.amount0),b=BigInt(r.amount1),l=BigInt(r.liquidity);
    if(a*b>=0n||l<=0n)continue;
    const key=[pool.currency0,pool.currency1,a<0n?'minus':'plus'].join('/');
    const record={key,zeroAmount:abs(a),oneAmount:abs(b),liquidity:l,r};
    if(pool.hook.toLowerCase()===address)trades.push(record);
    else {if(!controls.has(key))controls.set(key,[]);controls.get(key).push(record);}
  }
  trades.sort((a,b)=>a.r.timestamp-b.r.timestamp||coordinate(a.r).localeCompare(coordinate(b.r)));
  for(const rows of controls.values())rows.sort((a,b)=>a.r.timestamp-b.r.timestamp);
  const used=new Set(),examples=[],differences=[];
  let controlCount=0;
  for(const rows of controls.values())controlCount+=rows.length;
  for(const a of trades){
    const rows=controls.get(a.key)||[],earliest=a.r.timestamp-defaults.minutes*60;
    let lo=0,hi=rows.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(rows[mid].r.timestamp<earliest)lo=mid+1;else hi=mid;}
    let best=null,delta=Infinity;
    for(let i=lo;i<rows.length;i++){
      const b=rows[i],time=b.r.timestamp-a.r.timestamp;
      if(time>defaults.minutes*60)break;
      if(Math.abs(time)>=delta||used.has(coordinate(b.r)))continue;
      if(abs(b.zeroAmount-a.zeroAmount)*100n>a.zeroAmount*20n||a.liquidity>2n*b.liquidity||b.liquidity>2n*a.liquidity)continue;
      best=b;delta=Math.abs(time);
    }
    if(!best)continue;
    used.add(coordinate(best.r));
    const base=a.zeroAmount*best.oneAmount;
    const difference=(a.oneAmount*best.zeroAmount-base)*10000n/base;
    differences.push(difference);
    if(examples.length<5)examples.push({hookEvent:coordinate(a.r),controlEvent:coordinate(best.r),timeApartSeconds:delta,
      hookFeePpm:a.r.fee,controlFeePpm:best.r.fee,rateDifferenceBps:difference.toString()});
  }
  differences.sort((a,b)=>a<b?-1:a>b?1:0);
  return {criteria:defaults,hookSamples:trades.length,controlSamples:controlCount,matched:used.size,
    medianDifferenceBps:differences.length?((differences[(differences.length-1)>>1]+differences[differences.length>>1])/2n).toString():null,examples};
}
