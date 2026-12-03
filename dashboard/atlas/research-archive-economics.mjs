import { AbiCoder, Interface, keccak256 } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { addressWord, decodeWords, topic } from '../economics/events.mjs';
import { eventTopics } from '../indexer/events.mjs';
import { contentHash } from './edition-capture.mjs';
import { adjusted, coreSwap, eventCase, transfer, validateReceipt } from './research-cases.mjs';

const zero='0x'+'0'.repeat(40);
const coder=AbiCoder.defaultAbiCoder();
const keyType='tuple(address,address,uint24,int24,address)';
const titles={
  dynamic:'DynamicFee swap charge and treasury claim', spot:'Aegis v2 input charge and liquidity-manager claim',
  sentry:'Sentry WETH fee split and LP custody', quotron:'Quotron USDG charge and held pot allocations',
  chimera:'Chimera WETH fee and vault receipt', ethereal:'Ethereal ETH fee claim and internal split',
  launch:'LaunchHook fee and hook-owned claim', sats:'SatsHook kBTC claim and pending split',
  robin:'RobinVista claim and unsplit accrual', litepsm:'LitePSM exchange principal and hook settlement',
  pangea:'Pangea BNB swap fee and hook-owned claim',
  creator:'Zero creator fee on the sampled native-ETH output leg',
};
const contracts={
  dynamic:['130:0x9e820255bf3e9cc4c583935844b0b61a9a8b40c4'],
  spot:['130:0xa0b0d2d00fd544d8e0887f1a3cedd6e24baf10cc'],
  sentry:['57073:0x68ad7d7e2905656b7d89e56a43a6872f8487b0cc'],
  quotron:['57073:0x8bb4516059f9149bc3b89018fc7537f1f14a30cc'],
  chimera:['57073:0x2eebd90bf253a27961624762f73eee1409c52dcc'],
  ethereal:['1:0xe86e44a89f547946b622b9607d55a3912cec20cc'],
  launch:['1:0xafed2c6e0d906520ca17143a8918ce6d54b128cc','1:0x322dcec4958c14e021a9f1cd49df11b9457968cc'],
  pangea:['56:0x8e1bf182a2a1fedf9850379127d4535f18ea68cc'],
  sats:['57073:0x937270e122eebcb21c9b4833ca7203c67ceceacc'],
  robin:['1:0xc2988a37d611779ad34b561231ee33603d15a0cc'],
  litepsm:['1:0x958a0904940f744f8c6b72c043ceee3ea34ae888','1:0x958942af77dcd973b815b2a16bd88a5134c46888'],
  creator:['1:0x841e27ca3bc090ecf297cefa6dfbdf57e010a145','1:0x172f50d3b1c19a17010be86dc3d69cd9754ee145',
    '1:0xff58e8c4c6057fb11a61f8d0d4fbc927515d2145','1:0xe3cb39bccc35f57d06f3067bd6afe351c8aee145'],
};
const abi=new Interface([
  'event Fee(address indexed token,bool isBuy,uint256 ethVolume,uint256 fee,uint256 toCreator,uint256 toPlatform)',
  'event Trade(bytes32 indexed poolId,address indexed trader,address indexed referrer,bool isBuy,uint256 amountIn,uint256 amountOut,uint256 feeAmount,bytes32 comment)',
  'event FeeBooked(uint256 stakers,uint256 creator)',
  'event FeeTaken(address indexed launchToken,address indexed baseToken,uint256 amount)',
  'event FeeTaken(bytes32 indexed id,address currency,uint256 amount)',
  'event Registered(bytes32 indexed id,address splitter,uint16 feeBps,bool quoteIsCurrency0,int24 edgeTick)',
  'event FeeTaken(bytes32 indexed poolId,uint16 feeBps,uint256 total,uint256 toTerminal,uint256 toLp)',
  'event FeeCollected(bytes32 indexed pool,uint256 amount,uint256 lpAmount)',
  'event CreatorFeeTaken(address indexed creator,uint256 amount)',
  'event HookSwap(bytes32 indexed poolId,address indexed sender,int256 amount0,int256 amount1,uint24 fee)',
  'event AppFeePaid(address indexed token,address indexed creator,bool isBuy,uint256 creatorCut,uint256 treasuryCut)',
  'event ReflectionPaid(address indexed token,address indexed base,uint256 amount)',
  'event LpFeeAccrued(bytes32 indexed poolId,uint256 amount)',
  'event HookFeeReinvested(bytes32 indexed poolId,address indexed sender,uint128 fee0,uint128 fee1)',
  'function treasury() view returns(address)',
  'function feeConfig((address,address,uint24,int24,address)) view returns(uint24,uint24,uint24,uint24,uint24,uint24,uint40)',
  'event TreasuryUpdated(address oldTreasury,address newTreasury)',
  'event FeeConfigUpdated((address,address,uint24,int24,address),uint24,uint24,uint24,uint24,uint24)',
]);
const normalized=address=>address?.toLowerCase();
const monetary=(amount,stage,role,asset,scope,logIndexes,other={})=>({amountRaw:String(amount),stage,role,asset,scope,
  logIndexes,proofStatus:'receipt-reconciled',...other});
const payer='Swap taker on the selected pool leg';
const abs=value=>value<0n?-value:value;

function readEvent(logs, address, name, selector=()=>true) {
  const definition=abi.getEvent(name);
  const accepted=logs.flatMap(log=>{
    if (log.address!==address || log.signature!==definition.topicHash) return [];
    try {
      const decoded=abi.decodeEventLog(definition,log.data,log.topics);
      return selector(decoded,log)?[{log,values:decoded}]:[];
    } catch { return []; }
  });
  return accepted.length===1?accepted[0]:null;
}

function evidenceFor(transaction, chainId, address) {
  const { receipt, pool, witness }=transaction;
  if (contentHash(receipt)!==transaction.receiptSha256) return null;
  const saved=validateReceipt({ ...receipt, explorerUrl:pool.explorerUrl?.replace(/\/tx\/.*$/,'')+'/tx/'+witness.transactionHash },chainId);
  if (!saved || saved.txHash!==witness.transactionHash || saved.blockHash!==witness.blockHash
    || saved.blockNumber!==witness.blockNumber || saved.timestamp!==witness.timestamp || Number(receipt.receipt.status)!==1) return null;
  const init=decodeWords(pool.rawData,5);
  if (!init || pool.rawTopics?.[0]!==eventTopics.Initialize || pool.rawTopics[1]!==pool.poolId
    || addressWord(pool.rawTopics[2])!==pool.currency0 || addressWord(pool.rawTopics[3])!==pool.currency1
    || addressWord(init[2])!==address || pool.manager!==witness.manager || pool.blockNumber>saved.blockNumber) return null;
  if (BigInt(init[0])!==BigInt(pool.fee) || BigInt.asIntN(24,BigInt(init[1]))!==BigInt(pool.tickSpacing)
    || keccak256(coder.encode([keyType],[[pool.currency0,pool.currency1,pool.fee,pool.tickSpacing,address]]))!==pool.poolId) return null;
  const log=saved.logs.find(item=>item.index===witness.logIndex&&item.address===pool.manager&&item.signature===eventTopics.Swap);
  const swap=coreSwap(log);
  if (!swap || swap.poolId!==pool.poolId || log.data!==witness.rawData || log.topics.join()!==witness.rawTopics.join()) return null;
  const evidence=[adjusted(log,'PoolManager.Swap',swap)];
  const event=(name, selector)=>readEvent(saved.logs,address,name,selector);
  const show=(record,name,data)=>evidence.push(adjusted(record.log,name,data));
  const transfers=saved.logs.flatMap(log=>{
    if (![pool.currency0,pool.currency1].includes(log.address)|| log.signature!==topic.transfer||log.topics.length!==3
      || !decodeWords(log.data,1)) return [];
    const value=transfer(log);
    return value&&value.from!==zero&&value.to!==zero&&BigInt(value.amountRaw)>0n?[{log,asset:log.address,amount:BigInt(value.amountRaw),...value}]:[];
  });
  const mints=saved.logs.flatMap(log=>{
    if (log.address!==pool.manager||log.signature!==topic.claimsTransfer||log.topics.length!==4||addressWord(log.topics[1])!==zero) return [];
    const [operator,amount]=decodeWords(log.data,2)??[];
    const asset=addressWord(log.topics[3]),recipient=addressWord(log.topics[2]);
    if (addressWord(operator)!==address || !amount || BigInt(amount)<=0n || !recipient || recipient===zero || ![pool.currency0,pool.currency1].includes(asset)) return [];
    return [{log,asset,recipient,amount:BigInt(amount)}];
  });
  const showTransfer=item=>show(item,'ERC-20 Transfer',{from:item.from,to:item.to,asset:item.asset,amountRaw:String(item.amount)});
  const showMint=mint=>show(mint,'PoolManager ERC-6909 mint',{operator:address,recipient:mint.recipient,asset:mint.asset,amountRaw:String(mint.amount)});
  const amountFor=asset=>BigInt(asset===pool.currency0?swap.amount0:swap.amount1);
  return {saved,pool,swap,log,evidence,event,show,transfers,mints,showTransfer,showMint,amountFor,address};
}

export { evidenceFor as archiveSwapEvidence };

const one=(items,selector)=>{
  const qualifying=items.filter(selector);
  return qualifying.length===1?qualifying[0]:null;
};
const claimFlow=(mint,c,role,scope,other={})=>monetary(mint.amount,'accumulation',role,mint.asset,scope,[c.log.index,mint.log.index],
  {recipient:mint.recipient,economicPayer:payer,poolId:c.pool.poolId,...other});
const transferFlow=(item,c,role,scope,logIds,other={})=>monetary(item.amount,'transfer',role,item.asset,scope,[item.log.index,...logIds],
  {payer:item.from,recipient:item.to,economicPayer:payer,poolId:c.pool.poolId,...other});

function dynamic(c,state) {
  const {pool,mints,log,saved,transfers,address,amountFor,showMint,showTransfer}=c;
  if (!state || state.header.hash!==saved.blockHash || Number(state.header.number)!==saved.blockNumber
    || Number(state.parent.number)!==saved.blockNumber-1 || state.txHash!==saved.txHash
    || !Array.isArray(state.changes.logs) || state.changes.logs.length!==0) return null;
  const variation=['TreasuryUpdated','FeeConfigUpdated'].map(name=>abi.getEvent(name).topicHash);
  if (state.changes.topics.join()!==variation.join() || state.treasuryGetter.calldata!==abi.encodeFunctionData('treasury')
    || state.config.calldata!==abi.encodeFunctionData('feeConfig',[[pool.currency0,pool.currency1,pool.fee,pool.tickSpacing,address]])) return null;
  const treasury=normalized(abi.decodeFunctionResult('treasury',state.treasuryGetter.start)[0]);
  const start=abi.decodeFunctionResult('feeConfig',state.config.start)[3],end=abi.decodeFunctionResult('feeConfig',state.config.end)[3];
  if (start!==end || state.treasuryGetter.start!==state.treasuryGetter.end) return null;
  const mint=one(mints,m=>m.recipient===treasury&&m.log.index===log.index+1&&amountFor(m.asset)>0n&&amountFor(m.asset)*start/1_000_000n===m.amount);
  const proceeds=mint&&one(transfers,t=>t.asset===mint.asset&&t.from===pool.manager&&t.log.index>mint.log.index&&t.amount+mint.amount===amountFor(mint.asset));
  if (!proceeds) return null;
  showMint(mint);showTransfer(proceeds);
  const formula=`floor(${amountFor(mint.asset)} × ${start} / 1,000,000) = ${mint.amount} raw units. Net recipient output was ${proceeds.amount}.`;
  return {summary:`The selected swap emitted ${c.swap.feePips} total core pips. The independent ${start}-pip callback charge reduced output and minted an equal PoolManager claim to the treasury.`,
    flows:[claimFlow(mint,c,'Treasury ERC-6909 claim','Output withheld on the sampled leg. The treasury received a claim at mint.',
      {formula,logIndexes:[log.index,mint.log.index,proceeds.log.index]})]};
}

function spot(c) {
  const hook=c.event('HookFeeReinvested',(a,e)=>a[0]===c.pool.poolId&&normalized(a[1])===c.swap.sender&&e.index<c.log.index);
  if (!hook) return null;
  const [fee0,fee1]=hook.values.slice(2);
  if ((fee0===0n)===(fee1===0n)) return null;
  const asset=fee0>0n?c.pool.currency0:c.pool.currency1,fee=fee0+fee1;
  const mint=one(c.mints,m=>m.asset===asset&&m.amount===fee&&m.log.index===hook.log.index-1&&c.amountFor(asset)<0n);
  if (!mint) return null;
  c.showMint(mint);c.show(hook,'HookFeeReinvested',{poolId:c.pool.poolId,fee0Raw:String(fee0),fee1Raw:String(fee1)});
  return {summary:'The same-pool hook event and preceding PoolManager mint agree in amount and input asset. The mint established custody of a claim by the liquidity manager.',
    flows:[claimFlow(mint,c,'Liquidity-manager claim for the input charge','Selected input leg. Liquidity growth and redemption require their own evidence.',{logIndexes:[c.log.index,hook.log.index,mint.log.index]})]};
}

function quotron(c) {
  const event=c.event('FeeTaken(bytes32,uint16,uint256,uint256,uint256)',a=>a[0]===c.pool.poolId);
  if (!event || c.swap.feePips!==0) return null;
  const [,bps,total,terminal,lp]=event.values;
  const asset='0xe343167631d89b6ffc58b88d6b7fb0228795491d';
  const movement=one(c.transfers,t=>t.asset===asset&&t.from===c.pool.manager&&t.to===c.address&&t.amount===total&&t.log.index===event.log.index-1);
  if (!movement || terminal+lp!==total || total<=0n || bps>=10000n) return null;
  const pre=event.log.index<c.log.index;
  const isInput=c.amountFor(asset)<0n;
  const net=abs(c.amountFor(asset)),specified=isInput?net+total:net-total;
  const base=pre?specified:net;
  const divisor=pre===isInput?10000n:10000n-bps;
  if (base*bps/divisor!==total) return null;
  c.showTransfer(movement);c.show(event,'FeeTaken',{total:String(total),terminal:String(terminal),lp:String(lp),feeBps:String(bps)});
  const logs=[c.log.index,event.log.index,movement.log.index];
  const allocations=[[terminal,'Terminal pot'],[lp,'Per-pool LP pot']].map(([amount,role])=>monetary(amount,'allocation',role,asset,
    'Internal allocation of the same USDG held by the hook.',logs,{poolId:c.pool.poolId}));
  return {summary:`The manager transferred ${total} raw USDG to the hook and the hook booked ${terminal} to the terminal pot and ${lp} to the pool’s LP pot. The selected core swap emitted zero pips.`,
    flows:[transferFlow(movement,c,'USDG charged into hook custody','Selected leg. Source requires a separate pull for each pot.',[c.log.index,event.log.index],
      {formula:`floor(${base} × ${bps} / ${divisor}) = ${total} raw USDG.`}),...allocations]};
}

function sentry(c) {
  const app=c.event('AppFeePaid',a=>[c.pool.currency0,c.pool.currency1].includes(normalized(a[0])));
  const reflection=c.event('ReflectionPaid',a=>normalized(a[0])===normalized(app?.values[0]));
  const lp=c.event('LpFeeAccrued',a=>a[0]===c.pool.poolId);
  if (!app || !reflection || !lp || c.swap.feePips!==0) return null;
  const [stock,creator,buy,creatorCut,treasuryCut]=app.values;
  const asset=normalized(reflection.values[1]),ref=reflection.values[2],lpCut=lp.values[1];
  if (!buy||c.amountFor(asset)>=0n||!ref||!lpCut||!creatorCut||!treasuryCut) return null;
  const pieces=[['Creator payment',normalized(creator),creatorCut,app],['Treasury payment',null,treasuryCut,app],
    ['Reflection transfer to the stock contract',normalized(stock),ref,reflection],['LP accrual custody',c.address,lpCut,lp]];
  const results=pieces.map(([role,to,amount,event])=>({role,event,movement:one(c.transfers,t=>t.asset===asset&&t.from===c.pool.manager
    &&(!to||t.to===to)&&t.amount===amount&&t.log.index<event.log.index&&t.log.index>=event.log.index-3)}));
  if (results.some(x=>!x.movement) || new Set(results.map(x=>x.movement.log.index)).size!==results.length) return null;
  const total=creatorCut+treasuryCut+ref+lpCut,gross=-c.amountFor(asset)+total;
  const settlement=one(c.transfers,t=>t.asset===asset&&t.to===c.pool.manager&&t.amount===gross&&t.log.index>c.log.index);
  if (!settlement) return null;
  c.show(app,'AppFeePaid',{creator:normalized(creator),creatorCut:String(creatorCut),treasuryCut:String(treasuryCut)});
  c.show(reflection,'ReflectionPaid',{amountRaw:String(ref),recipient:normalized(stock)});
  c.show(lp,'LpFeeAccrued',{amountRaw:String(lpCut)});
  for (const row of results) c.showTransfer(row.movement);
  c.showTransfer(settlement);
  return {summary:`Four PoolManager transfers reconcile to ${total} raw WETH. The sum of those transfers and the ${-c.amountFor(asset)} raw core amount equals the ${gross} raw WETH settlement.`,
    flows:results.map(({role,event,movement})=>transferFlow(movement,c,role,role==='LP accrual custody'
      ?'WETH moved into hook custody. Compounding requires a later position update.':'This WETH transfer reaches the listed address in the selected buy.',
    [c.log.index,event.log.index,settlement.log.index]))};
}

function chimera(c) {
  const fee=c.event('FeeCollected',a=>a[0]===c.pool.poolId);
  if (!fee || c.swap.feePips!==0) return null;
  const [,total,lp]=fee.values;
  const asset='0x4200000000000000000000000000000000000006';
  if (total<=0n || lp!==0n) return null;
  const vault=one(c.transfers,t=>t.asset===asset&&t.from===c.pool.manager&&t.amount===total&&t.log.index<fee.log.index&&t.log.index>=fee.log.index-3);
  if (!vault) return null;
  c.show(fee,'FeeCollected',{amountRaw:String(total),lpAmountRaw:'0'});c.showTransfer(vault);
  const out=c.transfers.filter(t=>t.asset===asset&&t.from===vault.to&&t.log.index>vault.log.index&&t.log.index<fee.log.index&&t.amount<=total);
  out.forEach(c.showTransfer);
  return {summary:`The pool’s FeeCollected event and PoolManager transfer agree on ${total} raw WETH delivered to the fee vault. The event’s LP component is zero.`,
    flows:[transferFlow(vault,c,'WETH transfer to the fee vault','Selected pool leg. Later retained balances and claims need vault-specific evidence.',[fee.log.index,c.log.index]),
      ...out.map(t=>transferFlow(t,c,'WETH transferred onward by the vault','Same successful receipt. The recipient role is open.',[vault.log.index,fee.log.index]))]};
}

function allocations(c,mint,event,items) {
  return items.map(([amount,role])=>monetary(amount,'allocation',role,mint.asset,
    'Bookkeeping for the same PoolManager claim. A physical payout needs a separate receipt.',[mint.log.index,event.log.index],{poolId:c.pool.poolId}));
}

function booked(c,kind) {
  const match={ethereal:'Fee',launch:'Trade',sats:'FeeBooked',robin:'FeeTaken(address,address,uint256)'}[kind];
  const event=c.event(match,a=>kind==='launch'?a[0]===c.pool.poolId:kind==='sats'||[c.pool.currency0,c.pool.currency1].includes(normalized(a[0])));
  if (!event) return null;
  const values=event.values;
  const total=kind==='ethereal'?values[3]:kind==='launch'?values[6]:kind==='sats'?values[0]+values[1]:values[2];
  const explicitAsset=kind==='ethereal'?zero:kind==='robin'?normalized(values[1]):null;
  const mint=one(c.mints,m=>m.recipient===c.address&&m.amount===total&&(!explicitAsset||m.asset===explicitAsset)
    &&m.log.index<event.log.index&&m.log.index>=event.log.index-5);
  if (!mint||total<=0n) return null;
  const split=kind==='ethereal'?[[values[4],'Creator accrual'],[values[5],'Platform accrual']]
    :kind==='sats'?[[values[0],'Staker accrual'],[values[1],'Creator accrual']]:[];
  if (split.length&&split.reduce((sum,[a])=>sum+a,0n)!==total) return null;
  if (kind==='ethereal' && (values[1] ? -c.amountFor(zero)+total!==values[2]:c.amountFor(zero)!==values[2])) return null;
  c.showMint(mint);c.show(event,match,{amountRaw:String(total),denominatorRaw:kind==='ethereal'?String(values[2]):kind==='launch'?String(values[3]?values[4]:values[5]):undefined});
  const scope={ethereal:'Fee collection as a hook-owned ETH claim and an internal beneficiary split.',
    launch:'Fee collection into a hook-owned claim. The source requires a later sweep for underlying escrow custody.',
    sats:'Hook-owned kBTC claim with separate staker and creator accrual.',robin:'Hook-owned claim and an unsplit token-level accrual. The split occurs at withdrawal.'}[kind];
  return {summary:`The matched pool emits a fee event and the PoolManager mints ${total} raw claim units to the hook. ${scope}`,
    flows:[claimFlow(mint,c,'Hook-owned fee claim',scope,{logIndexes:[c.log.index,event.log.index,mint.log.index]}),...allocations(c,mint,event,split)]};
}

function pangea(c,registration) {
  if(!registration||contentHash(registration.receipt)!==registration.receiptSha256||c.swap.feePips!==0)return null;
  const configured=validateReceipt({...registration.receipt,explorerUrl:c.pool.explorerUrl},c.saved.chainId);
  if(!configured||configured.txHash!==c.pool.transactionHash||configured.blockHash!==c.pool.blockHash
    ||configured.blockNumber!==c.pool.blockNumber||configured.timestamp!==c.pool.timestamp)return null;
  const initialize=configured.logs.find(log=>log.index===c.pool.logIndex&&log.address===c.pool.manager
    &&log.data===c.pool.rawData&&log.topics.join()===c.pool.rawTopics.join());
  const registered=readEvent(configured.logs,c.address,'Registered',(args,log)=>args[0]===c.pool.poolId&&log.index<c.pool.logIndex);
  if(!initialize||!registered)return null;
  const [,splitter,rate,quoteIsCurrency0,edgeTick]=registered.values;
  const asset=quoteIsCurrency0?c.pool.currency0:c.pool.currency1;
  if(normalized(splitter)===zero||rate<=0n||rate>=10000n||asset!==zero)return null;
  const charged=c.event('FeeTaken(bytes32,address,uint256)',args=>args[0]===c.pool.poolId&&normalized(args[1])===asset);
  const minted=charged&&one(c.mints,m=>m.recipient===c.address&&m.asset===asset
    &&m.amount===charged.values[2]&&m.log.index+1===charged.log.index);
  if(!minted||c.saved.logs.filter(log=>log.address===c.pool.manager&&log.signature===eventTopics.Swap
    &&log.topics[1]===c.pool.poolId).length!==1)return null;
  const pre=charged.log.index<c.log.index, quote=c.amountFor(asset);
  if(quote===0n||(!pre&&minted.log.index<=c.log.index))return null;
  const basis=pre?abs(quote)+(quote<0n?minted.amount:-minted.amount):abs(quote);
  const denominator=pre===(quote<0n)?10000n:10000n-rate;
  if(basis<=0n||basis*rate/denominator!==minted.amount)return null;
  c.showMint(minted);
  c.show(charged,'Pangea FeeTaken',{poolId:c.pool.poolId,asset,amountRaw:String(minted.amount)});
  const formula=`floor(${basis} × ${rate} / ${denominator}) = ${minted.amount} raw BNB units.`;
  const flow=claimFlow(minted,c,'Hook-owned BNB fee claim',
    'PoolManager credited the hook’s ERC-6909 account. The pool’s Registered event names the later redemption splitter. Cash delivery and later distribution require separate evidence.',
    {assetSymbol:'BNB',rateValue:String(rate),rateUnit:'bps',formula,logIndexes:[c.log.index,minted.log.index,charged.log.index]});
  const proof=[adjusted(registered.log,'Pangea Registered',{poolId:c.pool.poolId,splitter:normalized(splitter),
    feeBps:String(rate),quoteIsCurrency0,edgeTick:String(edgeTick)}),adjusted(initialize,'PoolManager.Initialize',{poolId:c.pool.poolId,
    currency0:c.pool.currency0,currency1:c.pool.currency1,feePips:c.pool.fee,tickSpacing:c.pool.tickSpacing,hooks:c.address})];
  return {summary:`PoolManager recorded zero core swap fee pips. Pangea’s ${rate}-bps pool setting reconciles to ${minted.amount} raw native BNB units credited as an ERC-6909 claim to the hook.`,
    flows:[flow],registration:eventCase(configured,{title:'Pangea pool fee and redemption splitter registered',
      summary:`Registration sets ${rate} bps on native BNB and names ${normalized(splitter)} as the splitter. PoolManager then initializes the same pool with a zero core fee key.`,
      proof,flows:[],sourceReferents:['source','archive-economics-source','archive-pool-'+c.pool.poolId,'archive-pangea-splitter-source']})};
}

function litepsm(c) {
  const event=c.event('HookSwap',a=>a[0]===c.pool.poolId&&normalized(a[1])===c.swap.sender);
  if (!event || c.swap.amount0!=='0'||c.swap.amount1!=='0' || c.swap.feePips!==0 || event.values[4]!==0n) return null;
  const [, ,delta0,delta1]=event.values;
  if ((delta0>0n)===(delta1>0n)||delta0===0n||delta1===0n) return null;
  const input=delta0>0n?c.pool.currency0:c.pool.currency1,output=input===c.pool.currency0?c.pool.currency1:c.pool.currency0;
  const take=one(c.transfers,t=>t.asset===input&&t.from===c.pool.manager&&t.to===c.address&&t.amount===(delta0>0n?delta0:delta1)&&t.log.index<event.log.index);
  const settle=one(c.transfers,t=>t.asset===output&&t.from===c.address&&t.to===c.pool.manager&&t.amount===abs(delta0<0n?delta0:delta1)&&t.log.index<event.log.index);
  const venue=take&&one(c.transfers,t=>t.asset===input&&t.from===c.address&&t.to!==c.pool.manager&&t.amount<=take.amount&&t.log.index>take.log.index&&t.log.index<event.log.index);
  if (!take||!settle||!venue) return null;
  c.show(event,'HookSwap',{amount0:String(delta0),amount1:String(delta1),protocolFeePips:'0'});
  [take,venue,settle].forEach(c.showTransfer);
  const dust=take.amount-venue.amount;
  const inventory=dust>0n?[monetary(dust,'retained','Input rounding remainder',input,
    'Difference between PoolManager input and the amount sent onward by the hook. The swap event reports zero protocol rate.',[take.log.index,venue.log.index],{recipient:c.address})]:[];
  return {summary:`The hook canceled the core trade and used the external exchange route. Its own swap event gives a zero protocol rate. The selected venue leg received ${venue.amount} raw input units and the hook settled ${settle.amount} raw output units to the manager.`,
    flows:[transferFlow(take,c,'Exchange principal from the PoolManager','Input principal, excluding any onward receipt counted separately.',[event.log.index]),
      transferFlow(venue,c,'Exchange principal sent to the venue','Same input asset passed on to the configured exchange route.',[event.log.index]),
      transferFlow(settle,c,'Exchange output returned to the PoolManager','Output principal in a different currency.',[event.log.index]),...inventory]};
}

function creator(c) {
  const event=c.event('CreatorFeeTaken',(a,log)=>a[1]===0n&&log.index===c.log.index+1);
  if (!event || c.pool.currency0!==zero || c.amountFor(zero)<=0n || BigInt(c.swap.amount1)>=0n) return null;
  c.show(event,'CreatorFeeTaken',{creator:normalized(event.values[0]),amountRaw:'0'});
  return {summary:'The selected sell returned positive native ETH in the core swap. The immediately following hook event records a zero fee for the creator.',
    flows:[monetary(0n,'zero','Zero creator charge on this output leg',zero,'Selected eligible swap. Configuration or other transactions can differ.',
      [c.log.index,event.log.index],{recipient:normalized(event.values[0]),economicPayer:payer,poolId:c.pool.poolId})]};
}

const decode={dynamic,spot,sentry,quotron,chimera,litepsm,creator,pangea,ethereal:c=>booked(c,'ethereal'),
  launch:c=>booked(c,'launch'),sats:c=>booked(c,'sats'),robin:c=>booked(c,'robin')};

export function archiveEconomicCases(id,packet,codeIndex) {
  const [chain,address]=id.split(':'),kind=Object.keys(contracts).find(key=>contracts[key].includes(id));
  const deployment=packet?.deployments?.[id];
  if (!kind||deployment?.kind!==kind) return null;
  const compilationId=codeIndex ? codeIndex.byDeployment?.[id] : deployment.source.compilationId;
  const source={...deployment.source,compilationId};
  if (codeIndex && !codeIndex.byCompilation?.[compilationId]?.sources?.some(item=>item.file===source.file&&item.sha256===source.sha256)) return null;
  const provenance=[],pools=new Set(),registrations=new Map();
  const cases=deployment.transactions.flatMap(item=>{
    try {
      const checked=evidenceFor(item,Number(chain),address);
      const result=checked&&decode[kind](checked,kind==='pangea'?deployment.registration:item.state);
      if (!result) return [];
      const ref='archive-economics-source';
      const poolSource='archive-pool-'+item.pool.poolId;
      const sourceReferents=['source',ref,poolSource];
      if (!pools.has(poolSource)) {
        const { manager, poolId, currency0, currency1, fee, tickSpacing, transactionHash, blockNumber, blockHash, timestamp,
          logIndex, rawTopics, rawData, explorerUrl }=item.pool;
        provenance.push({id:poolSource,kind:'pool-log',status:'observed',label:'Canonical pool initialization',
          details:'The PoolManager Initialize witness binds this fee case to the hook and exact pool currencies.',
          url:explorerUrl,manager,poolId,currency0,currency1,fee,tickSpacing,txHash:transactionHash,blockNumber,blockHash,timestamp,
          logIndex,rawTopics,rawData});
        pools.add(poolSource);
      }
      if (kind==='dynamic') {
        const state='archive-dynamic-state-'+item.witness.logIndex+'-'+item.witness.blockNumber;
        sourceReferents.push(state);
        provenance.push({id:state,kind:'rpc-state',status:'observed',label:'Historical treasury and callback rate',details:'Parent and receipt-block calls agree. The provider reports zero config updates in the block.',
          url:item.state.url,blockNumber:item.witness.blockNumber,blockHash:item.witness.blockHash,timestamp:item.witness.timestamp,readings:item.state});
      }
      if(result.registration)sourceReferents.push('archive-pangea-splitter-source');
      if(result.registration)registrations.set(result.registration.id,{...result.registration,poolId:item.pool.poolId,kind:'initialization'});
      return [{...eventCase(checked.saved,{title:titles[kind],summary:result.summary,proof:checked.evidence.sort((a,b)=>a.logIndex-b.logIndex),
        flows:result.flows,sourceReferents}),poolId:item.pool.poolId,...(result.registration?{relatedCaseIds:[result.registration.id]}:{})}];
    } catch { return []; }
  });
  if (!cases.length) return null;
  provenance.push({id:'archive-economics-source',kind:'verified-source',status:'source-derived',label:'Source for the observed receipt path',
    details:source.file+' lines '+source.startLine+'–'+source.endLine,url:source.url,file:source.file,sourceSha256:source.sha256,
    startLine:source.startLine,endLine:source.endLine,compilationId:source.compilationId,chainId:Number(chain),address});
  if(registrations.size)provenance.push({id:'archive-pangea-splitter-source',kind:'verified-source',status:'source-derived',
    label:'Pangea pool registration and later redemption',details:'Registration fixes the fee, quote currency and splitter. The redemption path sends underlying assets to that splitter.',
    url:source.url,file:source.file,sourceSha256:source.sha256,startLine:315,endLine:365,compilationId:source.compilationId,chainId:Number(chain),address});
  return {cases:[...cases,...registrations.values()],provenance,source,economics:cases[0].summary,gaps:deployment.gaps};
}
