import { createHash } from 'node:crypto';
import { addressWord,decodeWords,topic } from '../economics/events.mjs';
import { Interface } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { archiveSwapEvidence } from './research-archive-economics.mjs';
import { adjusted,eventCase,transfer,validateReceipt } from './research-cases.mjs';
import { buildMontraPendingState } from './research-elysium-montra-state.mjs';

const chainId=99901;
const native='0x'+'0'.repeat(40);
const manager='0xe2e105d3f7209a9da11f83ccf3e7398a753823f1';
const explorer='https://elyscan.live/tx/';
const shared='0x6b1216a40b65c83e9c9e18a562c446697b8cf8ec';
const alternate='0xe0def4221b9840a610d4e7d55812a79a6431a8ec';
const wrapped='0xba876237b0f021a6c6d852d6c26e107997cc5e81';
const escrowFactory='0x63f6a8a8d0257c0363251a50cde8a8b1046e4d19';
const matchedAscendMint='0xbfa603533fc6d51bb752033b174c1f8b01b1b7cbc7c98b6be76f4e3ae10b7bfa';
const matchedAscendBurn='0xf8225b007a34c7fea1f6498b4e367191c5b9a8441847b4487a847f948f4382e8';
const matcher={
  [shared]:'0x15730ea868812d088dd2b9d6e2b8b49c155ac9c26e899e6041cd67fbfb9806b8',
  [alternate]:'0x365f10e9e7ce45d7acfd986c42e0b666f8af282e440e6dafc78c1f2b2f786760',
};
export const elysiumTypedCreditHooks=Object.keys(matcher);
const denominator=10000n;
const montra=new Interface([
  'event FeesSwept(bytes32 indexed poolId,address indexed caller,uint256 creatorAmount,uint256 protocolAmount)',
  'event CreatorFeesClaimed(bytes32 indexed poolId,address indexed to,uint256 amount)',
]);
const ascend=new Interface([
  'event Collected(bytes32 indexed poolId,uint256 tokenFees,uint256 quoteFees,uint256 tokensBurned,uint256 flywheelQuote)',
  'event BidFunded(bytes32 indexed poolId,address indexed funder,uint256 amount)',
  'function poolCreator(bytes32) view returns (address)',
  'function escrowOf(bytes32) view returns (address)',
  'function currentFee(bytes32) view returns (uint24)',
  'function poolTokenIs0(bytes32) view returns (bool)',
]);
const tokenAbi=new Interface(['function symbol() view returns (string)','function decimals() view returns (uint8)']);

export const elysiumPublisherSources={
  montra:{file:'elysium-montra-events-original.json',url:'https://montramarkets.xyz/docs/abis/events.json',
    sha256:'7df8ffa19c5bb25ab42da77f234365670218887858d41431b91e3e83c6c71c3c',retrievedAt:'2026-12-02T21:27:45.876Z'},
  ascend:{file:'elysium-ascend-abis-and-events.md',url:'https://ascendlaunch.gitbook.io/docs/developers/abis-and-events.md',
    sha256:'3fe0da4d7b93faf307c50ab751b272ef40772ba4df653d55155865627c8f15f4',retrievedAt:'2026-12-02T21:31:44.140Z'},
  ascendDeployment:{file:'elysium-ascend-mainnet-contracts.md',url:'https://ascendlaunch.gitbook.io/docs/developers/mainnet-contracts.md',
    sha256:'a3810148b25db7ffe397ec8ab83aba238cedb53fc3b8d004b4c1568b5513e5c3',retrievedAt:'2026-12-02T21:31:44.128Z'},
};

function publisherProof(key,capture){
  const reference=elysiumPublisherSources[key];
  if(typeof capture?.text!=='string'||createHash('sha256').update(capture.text).digest('hex')!==reference.sha256
    ||!Object.entries(reference).every(([field,value])=>capture[field]===value))return null;
  if(key==='ascendDeployment')return capture.text.toLowerCase().includes(escrowFactory)&&capture.text.toLowerCase().includes(alternate)?{publisherDocument:capture}:null;
  const expected=key==='montra'?{FeeAccrued:matcher[shared],FeesSwept:montra.getEvent('FeesSwept').topicHash,
    CreatorFeesClaimed:montra.getEvent('CreatorFeesClaimed').topicHash}:{HookSwap:matcher[alternate],Collected:ascend.getEvent('Collected').topicHash,
    BidFunded:ascend.getEvent('BidFunded').topicHash};
  const lines=capture.text.split(/\r?\n/);
  const excerpt=key==='montra'?JSON.parse(capture.text).filter(fragment=>fragment.type==='event'&&Object.hasOwn(expected,fragment.name)):
    lines.filter(line=>Object.keys(expected).some(name=>line.startsWith('event '+name+'(')));
  const published=new Interface(excerpt);
  if(!Object.entries(expected).every(([name,hash])=>published.getEvent(name)?.topicHash===hash))return null;
  return {publisherDocument:capture,abiDeclarations:Object.keys(expected).map(name=>published.getEvent(name).format('minimal'))};
}

function ascendState(proof,publication,cases,redemptions){
  const paired=proof?.ascendPairedBlocks;
  const mint=cases.find(row=>row.txHash===matchedAscendMint),burn=redemptions.find(row=>row.txHash===matchedAscendBurn);
  if(proof?.provider!=='https://rpc.elyscan.live'||!paired||!publication||!mint||!burn||mint.poolId!==paired.pool||burn.poolId!==paired.pool)return null;
  const ids=['poolCreator','escrowOf','currentFee','poolTokenIs0'];
  const stages=[['mint',mint],['redemption',burn]];
  const values=stages.map(([stage,record])=>{
    const scoped=paired.compared.filter(read=>read.stage===stage);
    const header=scoped.find(row=>row.method==='canonicalBlock');
    const canonical=header?.response?.result;
    if(scoped.length!==5||header?.call?.method!=='eth_getBlockByHash'||header.call.id!==header.response.id
      ||header.call.params?.[0]!==record.blockHash||header.call.params?.[1]!==false||canonical.hash!==record.blockHash
      ||Number(canonical.number)!==record.blockNumber||Number(canonical.timestamp)!==record.timestamp||!canonical.transactions?.includes(record.txHash))return null;
    return ids.map(name=>{
      const read=scoped.find(row=>row.method===name),[request,tag]=read?.call?.params??[];
      const to=name==='escrowOf'?escrowFactory:alternate;
      if(read?.call?.method!=='eth_call'||read.call.id!==read.response?.id||request?.to!==to
        ||tag?.blockHash!==record.blockHash||tag.requireCanonical!==true||request.data!==ascend.encodeFunctionData(name,[paired.pool])
        ||!/^0x[a-f\d]{64}$/.test(read.response.result??''))return null;
      return String(ascend.decodeFunctionResult(name,read.response.result)[0]).toLowerCase();
    });
  });
  if(values.some(rows=>!rows||rows.some(value=>value==null)))return null;
  const [[creator,escrow,rate,tokenIs0],[earlierCreator,earlierEscrow,earlierRate,earlierTokenIs0]]=values;
  const forwarded=burn.flows.find(flow=>flow.role==='Same WHYPE forwarded by the hook');
  if(!creator||creator===native||creator!==escrow||creator!==earlierCreator||creator!==earlierEscrow||rate!=='10000'
    ||earlierRate!==rate||tokenIs0!=='true'||earlierTokenIs0!==tokenIs0||forwarded?.recipient!==escrow)return null;
  const point={id:'elysium-ascend-escrow-state',kind:'rpc-state',status:'observed',label:'Ascend pool creator pointer and escrow at two receipt blocks',
    details:{pool:paired.pool,configuredHookFeePips:rate,creatorPointer:creator,escrow,raw:paired.compared},poolId:paired.pool,
    blockNumber:mint.blockNumber,blockHash:mint.blockHash,timestamp:mint.timestamp,url:proof.provider};
  const claim={id:point.id+'-finding',title:'Ascend WHYPE forwarded to the pool escrow',status:'state-and-event-reconciled',
    statement:`The hook’s poolCreator and the factory’s escrowOf each returned ${escrow} at both receipt blocks. The earlier redeemed ${forwarded.amountRaw} raw WHYPE units were forwarded to that same contract. The hook’s currentFee getter returned ${rate} pips at both blocks.`,
    scope:'The paired reads identify a contract intermediary and a configured hook fee. The core fee and later execution are separate. The earlier debit does not rely on the later mint.',
    caseIds:[burn.id,mint.id],provenanceIds:[point.id,'elysium-ascend-deployment','proof-'+burn.id,'proof-'+mint.id]};
  return {point,claim};
}

const currencyUnit=asset=>asset===native?'raw HYPE units':asset===wrapped?'raw WHYPE units':'raw token units';

export function elysiumSelfMint(log){
  if(log?.address!==manager||log.topics?.length!==4||log.topics[0]!==topic.claimsTransfer||addressWord(log.topics[1])!==native||log.data?.length!==130)return null;
  const [operator,amount]=decodeWords(log.data,2)??[];
  const recipient=addressWord(log.topics[2]),asset=addressWord(log.topics[3]);
  if(recipient===native||!recipient||!asset||recipient!==addressWord(operator)||!amount||BigInt(amount)<=0n)return null;
  return {recipient,asset,amountRaw:String(BigInt(amount)),logIndex:log.index??Number(log.logIndex)};
}

export function elysiumAssetMetadata(packet){
  const accepted=new Map();
  if(packet?.endpoint!=='https://rpc.elysium.kinetiq.xyz'||!Array.isArray(packet.calls))return accepted;
  const groups=Map.groupBy(packet.calls,row=>row.coin+'/'+row.blockHash);
  for(const rows of groups.values()){
    const first=rows[0];
    if(rows.length!==2||first.chainId!==chainId||!/^0x[a-f\d]{40}$/.test(first.coin)||!/^0x[a-f\d]{64}$/.test(first.blockHash))continue;
    try{
      const values=['symbol','decimals'].map(name=>{
        const row=rows.find(item=>item.name===name),[query,block]=row?.request?.params??[];
        if(row?.request?.method!=='eth_call'||row.request.id!==row.answer?.id||query?.to!==first.coin
          ||block?.blockHash!==first.blockHash||block.requireCanonical!==true||row.blockNumber!==first.blockNumber
          ||query.data!==tokenAbi.encodeFunctionData(name,[]))return null;
        const value=String(tokenAbi.decodeFunctionResult(name,row.answer.result)[0]);
        return value===row.value?value:null;
      });
      const [symbol,decimals]=values;
      if(!/^[A-Za-z0-9 ._-]{1,20}$/.test(symbol??'')||!/^\d+$/.test(decimals??''))continue;
      accepted.set(first.coin,{symbol,decimals:Number(decimals),blockNumber:first.blockNumber,blockHash:first.blockHash,rows});
    }catch { continue; }
  }
  return accepted;
}

function matchingRate(basis,amount){
  if(basis<denominator||amount<=0n)return null;
  const smallest=amount*denominator/basis;
  const rates=[smallest,smallest+1n].flatMap(rate=>{
    const scaled=basis*rate;
    if(scaled/denominator===amount)return [{rate,rounding:scaled%denominator===0n?'exact':'floor'}];
    if((scaled+denominator-1n)/denominator===amount)return [{rate,rounding:'ceil'}];
    return [];
  });
  return rates.length===1?rates[0]:null;
}

function outputSettlement(core,mint,after){
  const net=core.amountFor(mint.asset)-mint.amount;
  if(net<=0n)return null;
  const matches=core.transfers.filter(transfer=>transfer.asset===mint.asset&&transfer.from===manager
    &&transfer.to===core.swap.sender&&transfer.amount===net&&transfer.log.index>after);
  return {net,movement:matches.length===1?matches[0]:null};
}

function sharedEvidence(core,mark,mint,words){
  const quote=core.amountFor(mint.asset);
  const other=core.amountFor(mint.asset===core.pool.currency0?core.pool.currency1:core.pool.currency0);
  const direction=BigInt(words[0]);
  const signedWord=BigInt.asIntN(256,BigInt(words[1]));
  const protocol=BigInt(words[3]);
  if(direction!==(BigInt(core.swap.amount0)<0n?1n:0n)||BigInt(words[2])!==mint.amount||protocol>mint.amount)return null;
  const split={signedWord,protocol,creator:mint.amount-protocol,zeroForOne:direction===1n};
  if(quote>0n&&other<0n&&signedWord===other&&core.log.index<mark.index&&mark.index<mint.log.index){
    const settlement=outputSettlement(core,mint,mint.log.index);
    return {basis:quote,path:mint.asset===native?'native output':'quote output',split,...settlement};
  }
  if(quote<0n&&other>0n&&signedWord===quote-mint.amount&&mark.index<mint.log.index&&mint.log.index<core.log.index)
    return {basis:-signedWord,path:mint.asset===native?'native input':'quote input',split};
  return null;
}

function alternateEvidence(core,mark,mint,words){
  const out=core.amountFor(mint.asset);
  const side=mint.asset===core.pool.currency0?0:1;
  if(out<=0n||core.log.index>=mint.log.index||mint.log.index>=mark.index||mark.topics.length!==3
    ||addressWord(mark.topics[2])!==core.swap.sender||BigInt(words[side+2])!==mint.amount||BigInt(words[side])!==mint.amount)return null;
  const settlement=outputSettlement(core,mint,mark.index);
  return settlement?{basis:out,path:'gross core output',...settlement}:null;
}

function unnamedHookEvidence(core,mint,marks){
  const swaps=core.saved.logs.filter(log=>log.address===manager&&log.signature===core.log.signature);
  const mints=core.saved.logs.map(elysiumSelfMint).filter(row=>row?.recipient===core.address);
  if(swaps.length!==1||mints.length!==1)return null;
  const matching=marks.flatMap(mark=>{
    const words=decodeWords(mark.data,(mark.data.length-2)/64)??[];
    const matchingWords=words.flatMap((word,index)=>BigInt(word)===mint.amount?[index]:[]);
    return matchingWords.length?[{mark,words,matchingWords}]:[];
  });
  return {path:'single witnessed swap',...(matching.length===1?matching[0]:{}),ambiguousMarkers:matching.length>1?matching.length:0};
}

function incomingSettlement(core,mint){
  const input=core.amountFor(mint.asset);
  if(input>=0n||mint.asset===native)return null;
  const desired=(-input)+mint.amount;
  const exact=core.transfers.filter(row=>row.asset===mint.asset&&row.to===manager&&row.amount===desired);
  if(exact.length!==1)return null;
  return {...exact[0],coreDebit:-input,credit:mint.amount};
}

function montraSweep(saved,burn,amount,proof,flows){
  const next=saved.logs.find(log=>log.index===burn.index+1&&log.address===shared&&log.signature===montra.getEvent('FeesSwept').topicHash);
  if(!next)return null;
  const swept=montra.decodeEventLog('FeesSwept',next.data,next.topics);
  if(swept.creatorAmount+swept.protocolAmount!==BigInt(amount))return null;
  const poolId=swept.poolId;
  proof.push(adjusted(next,'Montra FeesSwept',{poolId,caller:swept.caller.toLowerCase(),creatorRaw:String(swept.creatorAmount),protocolRaw:String(swept.protocolAmount)}));
  for(const [role,share] of [['Creator amount booked to the tab',swept.creatorAmount],['Protocol amount booked to the currency tab',swept.protocolAmount]]){
    flows.push({stage:'allocation',role,asset:native,assetSymbol:'Native',amountRaw:String(share),poolId,logIndexes:[burn.index,next.index],
      scope:'Publisher-defined FeesSwept names the pool and splits the amount of the same burned claims.',proofStatus:'receipt-reconciled'});
  }
  const nextBurn=saved.logs.find(log=>log.index>burn.index&&log.address===manager&&log.signature===topic.claimsTransfer
    &&addressWord(log.topics[1])===shared&&addressWord(log.topics[2])===native)?.index??Infinity;
  const payout=saved.logs.filter(log=>log.index>next.index&&log.index<nextBurn&&log.address===shared
    &&log.signature===montra.getEvent('CreatorFeesClaimed').topicHash&&log.topics[1]===poolId);
  if(payout.length!==1)return {poolId};
  const [paid]=payout;
  const claimed=montra.decodeEventLog('CreatorFeesClaimed',paid.data,paid.topics);
  const recipient=claimed.to.toLowerCase();
  if(recipient===native||claimed.amount<=0n)return {poolId};
  proof.push(adjusted(paid,'Montra CreatorFeesClaimed',{poolId,recipient,amountRaw:String(claimed.amount)}));
  flows.push({stage:'claim',stageLabel:'Creator claim event',role:'Native amount named in the creator claim event',asset:native,assetSymbol:'Native',
    amountRaw:String(claimed.amount),recipient,poolId,logIndexes:[paid.index],proofStatus:'event-reported',
    scope:'The publisher-defined event identifies the claim recipient and amount. Native delivery requires independent call evidence.'});
  return {poolId,claimed:{recipient,amountRaw:String(claimed.amount)}};
}

export function elysiumCreditCase(id,item){
  const [chain,address]=id.split(':');
  if(Number(chain)!==chainId||!/^0x[a-f\d]{40}$/.test(address)||address===native||item.pool.manager!==manager)return null;
  const core=archiveSwapEvidence(item,chainId,address);
  if(!core)return null;
  const typed=Object.hasOwn(matcher,address);
  const marks=core.saved.logs.filter(log=>log.address===address&&log.topics[1]===core.pool.poolId&&(!typed||log.signature===matcher[address]));
  const mints=core.mints.filter(mint=>mint.recipient===address);
  if(mints.length!==1||typed&&(marks.length!==1||marks[0].data.length!==258))return null;
  const [mint]=mints,typedWords=typed?decodeWords(marks[0].data,4):null;
  if(typed&&!typedWords)return null;
  const sample=address===shared?sharedEvidence(core,marks[0],mint,typedWords):address===alternate?alternateEvidence(core,marks[0],mint,typedWords):unnamedHookEvidence(core,mint,marks);
  if(!sample)return null;
  const mark=typed?marks[0]:sample.mark,words=typed?typedWords:sample.words;
  const rate=sample.basis!=null?matchingRate(sample.basis,mint.amount):null;
  const formula=rate?`${rate.rounding==='exact'?'':rate.rounding+'('}${sample.basis} × ${rate.rate} ÷ 10,000${rate.rounding==='exact'?'':')'} = ${mint.amount} raw units.`:null;
  const assetLabel=mint.asset===native?'native currency':mint.asset;
  const indexes=[core.log.index,mint.log.index,...(mark?[mark.index]:[])];
  const markFields={poolId:core.pool.poolId,words,amountMatchingMint:String(mint.amount)};
  if(sample.split)Object.assign(markFields,{zeroForOne:sample.split.zeroForOne,amountSpecified:String(sample.split.signedWord),
    feeRaw:String(mint.amount),protocolPartRaw:String(sample.split.protocol),creatorRemainderRaw:String(sample.split.creator)});
  if(address===alternate)Object.assign(markFields,{sender:core.swap.sender,
    amount0:String(BigInt.asIntN(128,BigInt(words[0]))),amount1:String(BigInt.asIntN(128,BigInt(words[1]))),
    hookLPfeeAmount0:String(BigInt(words[2])),hookLPfeeAmount1:String(BigInt(words[3]))});
  if(sample.matchingWords)markFields.matchingWords=sample.matchingWords;
  if(mark)core.show({log:mark},sample.split?'Montra FeeAccrued':address===alternate?'Ascend HookSwap':'Same-pool hook log with matching amount',markFields);
  core.showMint(mint);
  const funded=!typed?incomingSettlement(core,mint):null;
  const flows=[{stage:'accumulation',role:'ERC-6909 claim minted to the hook',asset:mint.asset,assetSymbol:mint.asset===native?'HYPE':mint.asset===wrapped?'WHYPE':null,
    amountRaw:String(mint.amount),recipient:address,...(typed?{economicPayer:'Swap side in the linked pool'}:{}),
    scope:typed?`PoolManager minted an accounting claim in ${assetLabel} to the hook. The swap-side fee basis is observed in this sample.`:mark?
      `PoolManager minted an accounting claim in ${assetLabel} to the hook. One exact pool swap and a hook log with the same pool ID and amount occur in this receipt.`:
      `PoolManager minted an accounting claim in ${assetLabel} to the hook. The same receipt contains one swap on this initialized pool.`,
    logIndexes:indexes,poolId:core.pool.poolId,proofStatus:'receipt-reconciled',...(rate?{formula,rateValue:String(rate.rate),rateUnit:'bps'}:{})}];
  if(funded){
    core.showTransfer(funded);
    flows.push({stage:'transfer',role:'Gross ERC-20 input settled to PoolManager',asset:mint.asset,amountRaw:funded.amountRaw,
      payer:funded.from,recipient:funded.to,poolId:core.pool.poolId,logIndexes:[core.log.index,mint.log.index,funded.log.index],
      scope:'The exact incoming token transfer covers the core input and the same amount as the claim credited to the hook.',
      formula:`${funded.amountRaw} raw input = ${funded.coreDebit} raw core input + ${funded.credit} raw claim units.`,proofStatus:'receipt-reconciled'});
  }
  if(sample.split)for(const [role,amount] of [['Protocol pending share',sample.split.protocol],['Creator pending share',sample.split.creator]]){
    flows.push({stage:'allocation',role,asset:mint.asset,assetSymbol:mint.asset===native?'HYPE':mint.asset===wrapped?'WHYPE':null,amountRaw:String(amount),poolId:core.pool.poolId,
      logIndexes:indexes,scope:'The publisher ABI identifies the protocol part. The creator remainder completes the same claim mint. Both are pending accounting amounts.',
      proofStatus:'receipt-reconciled'});
  }
  if(sample.movement){
    core.showTransfer(sample.movement);
    flows.push({stage:'transfer',role:'Net output to the next router leg',asset:mint.asset,amountRaw:String(sample.net),payer:manager,
      recipient:sample.movement.to,scope:'Observed ERC-20 settlement of gross output less the mint. Claim withdrawal is a separate event.',
      poolId:core.pool.poolId,logIndexes:[core.log.index,mint.log.index,sample.movement.log.index],proofStatus:'receipt-reconciled'});
  }
  const scopeSummary=!typed&&!mark?`PoolManager minted ${mint.amount} ERC-6909 units denominated in ${assetLabel} to the hook. The only core swap in the receipt is for this pool and records ${core.swap.feePips} core fee pips.`+(
    sample.ambiguousMarkers?` ${sample.ambiguousMarkers} same-pool hook logs contain the amount and the receipt leaves their meanings open.`:''):
    `PoolManager reported ${core.swap.feePips} core fee pips and minted ${mint.amount} raw ${mint.asset===native?'native-denominated':mint.asset+'-denominated'} ERC-6909 units to the hook on this ${sample.path} leg.`+
    (rate?` The amount matches ${rate.rate} bps of ${sample.basis} raw units in this receipt.`:'')+
    (sample.movement?` The net ${sample.net} raw tokens settled to the router for a later leg.`:'');
  const summary=scopeSummary+(funded?` The transfer of ${funded.amountRaw} raw units from ${funded.from} reconciles to the core input plus the claim.`:'');
  const sourceReferents=['elysium-erc6909-abi','elysium-integrated-receipts','elysium-pool-'+core.pool.poolId,
    ...(typed?[sample.split?'elysium-montra-abi':'elysium-ascend-abi']:[])];
  return {...eventCase({...core.saved,url:explorer+core.saved.txHash},{
    title:typed?'Elysium swap minted an ERC-6909 claim to the hook':'Elysium receipt shows a pool-linked ERC-6909 claim',summary,flows,sourceReferents,
    proof:core.evidence.sort((a,b)=>a.logIndex-b.logIndex)}),poolId:core.pool.poolId,
    ...(sample.ambiguousMarkers?{ambiguousMarkers:sample.ambiguousMarkers}:{})};
}

export function elysiumBurnCase(id,item){
  const [chain,address]=id.split(':');
  const currency=address===shared?native:address===alternate?wrapped:null;
  const raw=item?.receipt,header=item?.header;
  if(Number(chain)!==chainId||!currency||!header?.transactions?.includes(raw?.transactionHash)
    ||item.transaction?.hash!==raw.transactionHash||item.transaction?.blockHash!==header.hash)return null;
  const saved=validateReceipt({chainId,receipt:raw,header,source:item.provider,explorerUrl:explorer+raw.transactionHash},chainId);
  const match=saved?.logs.filter(log=>log.address===manager&&log.signature===topic.claimsTransfer&&log.topics.length===4
    &&log.index===Number(item.log?.logIndex)&&log.data===item.log.data&&log.topics.join()===item.log.topics.join()
    &&addressWord(log.topics[1])===address&&addressWord(log.topics[2])===native&&addressWord(log.topics[3])===currency);
  if(match?.length!==1)return null;
  const [burn]=match;
  const [operator,rawAmount]=decodeWords(burn.data,2)??[];
  if(addressWord(operator)!==address||!rawAmount||BigInt(rawAmount)<=0n)return null;
  const amount=String(BigInt(rawAmount));
  const proof=[adjusted(burn,'PoolManager ERC-6909 burn',{holder:address,asset:currency,amountRaw:amount})];
  const flows=[{stage:'claim',stageLabel:'Claim units burned',role:'ERC-6909 units deducted from the hook',payer:address,asset:currency,
    assetSymbol:currency===native?'Native':'WHYPE',amountRaw:amount,logIndexes:[burn.index],
    scope:'PoolManager decreased the hook’s fungible claim balance. The burn does not identify an originating pool or earlier mint.',proofStatus:'receipt-reconciled'}];
  let summary=`PoolManager burned ${amount} ${currencyUnit(currency)} of ERC-6909 claims held by the hook.`;
  let sweep=null;
  let collection=null;
  if(currency===wrapped){
    const movements=saved.logs.flatMap(log=>log.address===currency&&log.index>burn.index?(transfer(log)?[{log,...transfer(log)}]:[]):[]);
    const delivered=movements.find(row=>row.log.index===burn.index+1&&row.from===manager&&row.to===address&&row.amountRaw===amount);
    const sent=movements.filter(row=>row.from===address&&row.to!==native&&row.amountRaw===amount&&row.log.index>(delivered?.log.index??Infinity));
    if(!delivered||sent.length!==1)return null;
    const notice=saved.logs.find(log=>log.index===delivered.log.index+1&&log.address===alternate&&log.signature===ascend.getEvent('Collected').topicHash);
    if(notice){
      const named=ascend.decodeEventLog('Collected',notice.data,notice.topics);
      if(named.quoteFees===BigInt(amount)&&named.tokenFees===0n){
        collection={poolId:named.poolId};
        proof.push(adjusted(notice,'Ascend Collected',{poolId:named.poolId,quoteFees:String(named.quoteFees),tokenFees:String(named.tokenFees),
          tokensBurned:String(named.tokensBurned),flywheelQuote:String(named.flywheelQuote)}));
        const bid=saved.logs.filter(log=>log.index>notice.index&&log.address===alternate&&log.signature===ascend.getEvent('BidFunded').topicHash
          &&log.topics[1]===named.poolId);
        if(bid.length===1){
          const [bidLog]=bid,decoded=ascend.decodeEventLog('BidFunded',bidLog.data,bidLog.topics);
          const funder=decoded.funder.toLowerCase(),value=String(decoded.amount);
          const transfer=movements.find(row=>row.log.index===bidLog.index-1&&row.from===funder&&row.to===alternate&&row.amountRaw===value);
          proof.push(adjusted(bidLog,'Ascend BidFunded',{poolId:named.poolId,funder,amountRaw:value,matchedTransferIndex:transfer?.log.index??null}));
        }
      }
    }
    for(const [index,row] of [delivered,sent[0]].entries()){
      proof.push(adjusted(row.log,'WHYPE Transfer',{from:row.from,to:row.to,amountRaw:row.amountRaw}));
      flows.push({stage:'transfer',role:index?'Same WHYPE forwarded by the hook':'Underlying WHYPE delivered to the hook',
        payer:row.from,recipient:row.to,asset:currency,assetSymbol:'WHYPE',amountRaw:row.amountRaw,logIndexes:[burn.index,row.log.index],
        scope:'The underlying token transfer uses the same amount as the burned claims. Roles downstream remain open.',proofStatus:'receipt-reconciled'});
    }
    const tail=movements.filter(row=>row.from===sent[0].to&&row.to!==native&&row.log.index>sent[0].log.index);
    if(tail.length>1&&tail.reduce((sum,row)=>sum+BigInt(row.amountRaw),0n)===BigInt(amount)){
      for(const row of tail){
        proof.push(adjusted(row.log,'WHYPE Transfer',{from:row.from,to:row.to,amountRaw:row.amountRaw}));
        flows.push({stage:'transfer',role:row.to===address?'WHYPE returned to the hook':'WHYPE forwarded to a downstream address',
          payer:row.from,recipient:row.to,asset:currency,assetSymbol:'WHYPE',amountRaw:row.amountRaw,logIndexes:[row.log.index],
          scope:'These transfers sum to the intermediate’s incoming amount in this receipt. Beneficial ownership remains open.',proofStatus:'receipt-reconciled'});
      }
    }
    if(collection)summary+=' Ascend’s collection event names the source pool.';
    summary+=` PoolManager delivered the same WHYPE amount to the hook, and the hook forwarded it to ${sent[0].to}.`;
  }else{
    sweep=montraSweep(saved,burn,amount,proof,flows);
    if(sweep)summary+=' Montra’s matching sweep event names the pool and splits the debit into creator and protocol balances.';
    if(sweep?.claimed)summary+=` The creator claim event names ${sweep.claimed.recipient} and ${sweep.claimed.amountRaw} raw native units.`;
    summary+=' Native delivery needs its own call evidence.';
  }
  const sourceReferents=['elysium-erc6909-abi','elysium-integrated-receipts',...(sweep?['elysium-montra-abi']:[]),...(collection?['elysium-ascend-abi']:[])];
  return {...eventCase(saved,{title:currency===native?'Elysium native claim balance decreased':'Elysium WHYPE claim redeemed and forwarded',
    summary,proof:proof.sort((a,b)=>a.logIndex-b.logIndex),flows,sourceReferents}),
    ...(sweep||collection?{poolId:(sweep??collection).poolId}:{})};
}

export function elysiumCreditDossier(id,packet,runtime,verifiedSource){
  const selected=packet?.deployments?.[id];
  if(!selected||runtime?.status!=='observed'||selected.runtimeSha256!==runtime.bytecodeSha256
    ||selected.blockNumber!==runtime.blockNumber||selected.blockHash!==runtime.blockHash)return null;
  const publisher=id.endsWith(shared)?'montra':id.endsWith(alternate)?'ascend':null;
  const publication=publisher?publisherProof(publisher,packet.publisher?.[publisher]):null;
  if(publisher&&!publication)return null;
  const denominations=elysiumAssetMetadata(packet.denominations);
  const cases=[],pools=new Map();
  for(const item of selected.cases){
    let checked;
    try {checked=elysiumCreditCase(id,item);} catch {return null;}
    if(!checked||cases.some(item=>item.id===checked.id))return null;
    for(const flow of checked.flows){
      const proof=denominations.get(flow.asset);
      if(proof?.blockHash!==checked.blockHash)continue;
      flow.assetSymbol=proof.symbol;
      flow.decimals=proof.decimals;
      const evidenceId='elysium-currency-'+String(BigInt(flow.asset));
      if(!checked.sourceReferents.includes(evidenceId))checked.sourceReferents.push(evidenceId);
    }
    cases.push(checked);
    pools.set(item.pool.poolId,item.pool);
  }
  if(!cases.length)return null;
  const redemptions=(selected.redemptions??[]).map(item=>elysiumBurnCase(id,item));
  if(redemptions.some(caseData=>!caseData))return null;
  const {coverage}=selected;
  if(!selected.history||selected.history.count!==coverage.matched||!Array.isArray(selected.totals)
    ||selected.totals.reduce((sum,value)=>sum+value.count,0)!==coverage.matched)return null;
  const claims=selected.totals.map(total=>({id:'elysium-credit-total-'+total.currencyId,title:'Pool-linked ERC-6909 credit total',
    statement:`The hook received ${total.amountRaw} ${total.unit} of ERC-6909 credits for currency ID ${total.currencyId} across ${total.count} validated receipts.`+
      (total.creatorPendingRaw!=null?` Montra’s accrual events allocate ${total.creatorPendingRaw} raw units to pending creator balances and ${total.protocolPendingRaw} to pending protocol balances.`:''),
    status:'receipt-reconciled',scope:'Gross credits in the linked bounded receipt set. Claim-balance debits and cash delivery are separate stages.',
    provenanceIds:['elysium-integrated-receipts'],caseIds:[]}));
  const pinnedState=buildMontraPendingState(id,packet.stateProof,cases);
  const deploymentPublisher=publisher==='ascend'?publisherProof('ascendDeployment',packet.publisher?.ascendDeployment):null;
  const paired=publisher==='ascend'?ascendState(packet.ascendProof,deploymentPublisher,cases,redemptions):null;
  const state=[...pinnedState,...(paired?[paired]:[])];
  const tokenSources=selected.totals.flatMap(total=>{
    const proof=denominations.get(total.asset);
    if(!proof)return [];
    return [{id:'elysium-currency-'+total.currencyId,kind:'rpc-state',status:'observed',label:'Archived token denomination',
      details:{symbol:proof.symbol,decimals:proof.decimals,asset:total.asset,reads:proof.rows},
      blockNumber:proof.blockNumber,blockHash:proof.blockHash,url:packet.denominations.endpoint}];
  });
  for(const [index,total] of selected.totals.entries()){
    const proof=denominations.get(total.asset);
    if(proof&&total.unit===`raw ${proof.symbol} units`)claims[index].provenanceIds.push('elysium-currency-'+total.currencyId);
  }
  return {cases:[...cases,...redemptions],pools:[...pools.values()],history:selected.history,totals:selected.totals,coverage,
    claims:[...claims,...state.map(row=>row.claim)],
    provenance:[{id:'elysium-erc6909-abi',kind:'published-interface',status:'source-derived',label:'Uniswap v4 ERC-6909 claim mint and transfer',
      details:'PoolManager emits Transfer with the caller, the zero source, the credited hook, the currency ID and the amount when it mints a claim.',
      url:'https://github.com/Uniswap/v4-core/blob/main/src/interfaces/external/IERC6909Claims.sol#L13'},
    ...(publisher==='montra'?[{id:'elysium-montra-abi',kind:'published-interface',status:'publisher-reported',label:'Montra LaunchHook accounting ABI',
      details:'Montra publishes the exact FeeAccrued topic and field types. The protocolPart identifies a pending allocation alongside the creator remainder. The deployed Solidity source remains unmatched.',
      url:'https://montraxyz.com/docs/reference#claims-and-collection-launchhook',topic:matcher[shared],...publication}]:publisher==='ascend'?[
      {id:'elysium-ascend-abi',kind:'published-interface',status:'publisher-reported',label:'Ascend hook fee and collection ABI',
        details:'Ascend publishes the HookSwap and Collected event shapes for this hook. HookSwap reports hook LP fee amounts separate from core swap output. Collected names the pool with the quote amount redeemed.',
        url:'https://ascendlaunch.gitbook.io/docs/developers/abis-and-events',topic:matcher[alternate],...publication}]:[]),
    {id:'elysium-integrated-receipts',kind:'chain-event-scan',status:'observed',label:'Frozen Elysium receipt coverage and local recovery',
      details:`This analysis found ${coverage.matched} positive pool-linked claim transactions in ${coverage.checked} available receipt transactions touching this hook. The dossier displays ${cases.length} examples.`,
      archiveProof:packet.proof,scope:coverage,totals:selected.totals,chunkDigests:selected.history.chunks.map(row=>row.sha),
      exclusionDigest:packet.collection?.exclusionDigest,
      blockNumber:runtime.blockNumber,blockHash:runtime.blockHash,timestamp:runtime.timestamp,url:runtime.url},
    ...state.map(row=>row.point),
    ...tokenSources,
    ...(paired?[{id:'elysium-ascend-deployment',kind:'published-interface',status:'publisher-reported',label:'Ascend hook and escrow factory addresses',
      details:'Ascend’s mainnet registry lists this hook and the escrow factory read in the two block-pinned calls.',
      url:elysiumPublisherSources.ascendDeployment.url,...deploymentPublisher}]:[]),
    ...[...pools.values()].map(pool=>({id:'elysium-pool-'+pool.poolId,kind:'pool-log',status:'observed',label:'Canonical PoolManager initialization',
      details:'The original Elysium Initialize log binds the exact hook and currency pair.',...pool,txHash:pool.transactionHash,
      url:explorer+pool.transactionHash}))],
    economics:`Available Elysium receipts show ${coverage.matched} pool-linked positive ERC-6909 claim transactions credited to this hook. Core swap rates and claims are measured separately.`+
      (redemptions.length?(id.endsWith(alternate)?` ${redemptions.length} other transactions independently show WHYPE claim burns, token redemption and forwarding.`:` ${redemptions.length} other sampled receipts show separate native claim balance debits.`):''),
    gaps:[publisher?'A redemption uses a fungible claim balance. Sweep or collection events can identify its pool. Linking the debit to particular earlier mints and establishing beneficial ownership require separate evidence.':
      verifiedSource?.status==='compiler-immutable-runtime-peer'&&verifiedSource.publisherDocument?
      'The implementation peer establishes a shared fee mechanism. These examples show issuance to this hook. Pool configuration, the economic payer, later redemption and beneficial ownership need separate deployment evidence.':
      'The hook ABI remains unverified. These receipts establish issuance to the hook and identify the immediate token payer where exact settlement is retained. Callback rules, later redemption and beneficial ownership remain open.',
      'The receipt scan covers the frozen archive. Lifetime totals remain open outside its verified block ranges.']};
}
