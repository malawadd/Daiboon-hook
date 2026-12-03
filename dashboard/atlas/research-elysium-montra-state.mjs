import { Interface } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';

const chainId=99901;
const hook='0x6b1216a40b65c83e9c9e18a562c446697b8cf8ec';
const native='0x'+'0'.repeat(40);
const provider='https://rpc.elyscan.live';
const publisher='https://montramarkets.xyz/docs/abis.json';
const publisherDigest='8f4ea0537eacd12075009c97b2a6adbe167f1a7fb949fcdffdfe7474c23704d2';
const abi=new Interface([
  'event FeeAccrued(bytes32 indexed poolId,bool zeroForOne,int256 amountSpecified,uint256 fee,uint256 protocolPart)',
  'event FeesSwept(bytes32 indexed poolId,address indexed caller,uint256 creatorAmount,uint256 protocolAmount)',
  'function pendingCreator(bytes32) view returns (uint256)',
  'function pendingProtocol(bytes32) view returns (uint256)',
  'function currentFeeRate(bytes32,address) view returns (uint256)',
  'function currentBuyFeeRate(bytes32) view returns (uint256)',
]);
const topics=['FeeAccrued','FeesSwept'].map(name=>abi.getEvent(name).topicHash);
const word=/^0x[0-9a-f]{64}$/i;
const equalTopics=(left,right)=>Array.isArray(left)&&Array.isArray(right)&&left.length===right.length&&left.every((value,index)=>value===right[index]);

function stateRead(read,name,params,hash){
  const [call,tag]=read?.query?.params??[];
  const calldata=abi.encodeFunctionData(name,params);
  if(read?.query?.method!=='eth_call'||read.query.id!==read.response?.id||read.calldata!==calldata||call?.to!==hook||call.data!==calldata
    ||tag?.blockHash!==hash||tag.requireCanonical!==true||!word.test(read.response.result))return null;
  const decoded=abi.decodeFunctionResult(name,read.response.result)[0];
  if(read.decoded!==String(decoded))return null;
  return {amount:decoded,raw:{call:read.query,answer:read.response}};
}

function verifiedBlock(row,receipt){
  const {end,parent}=row.headers??{};
  const rawFilter=row.filter?.params?.[0];
  if(receipt?.chainId!==chainId||receipt.id!==`logcase:${chainId}:${row.tx}`||row.hook!==hook||!word.test(row.pool)
    ||receipt.poolId!==row.pool||receipt.blockHash!==row.blockHash||receipt.blockNumber!==row.block
    ||end?.hash!==row.blockHash||parent?.hash!==row.parentHash||end.parentHash!==parent.hash
    ||Number(end.number)!==row.block||Number(parent.number)!==row.block-1||Number(end.timestamp)!==receipt.timestamp
    ||!end.transactions?.includes(row.tx)||row.filter?.method!=='eth_getLogs'||row.filter.id!==row.matchingLogs?.id
    ||rawFilter?.blockHash!==end.hash||rawFilter.address!==hook||!equalTopics(rawFilter.topics?.[0],topics)
    ||rawFilter.topics?.length!==2||rawFilter.topics[1]!==row.pool||row.matchingLogs?.result?.length!==1)return null;

  const log=row.matchingLogs.result[0];
  const recorded=receipt.logs?.find(item=>item.logIndex===Number(log.logIndex));
  if(log.address!==hook||log.blockHash!==end.hash||Number(log.blockNumber)!==row.block||log.transactionHash!==row.tx||log.removed
    ||log.topics[0]!==topics[0]||log.topics[1]!==row.pool||recorded?.address!==hook
    ||!equalTopics(recorded.topics,log.topics)||recorded.data!==log.data)return null;
  const {args}=abi.parseLog(log);
  const roundtrip=abi.encodeEventLog('FeeAccrued',args);
  if(roundtrip.data!==log.data||!equalTopics(roundtrip.topics,log.topics)||args.fee<=0n||args.protocolPart>args.fee)return null;
  const shareNames=['pendingCreator','pendingProtocol'];
  const before=shareNames.map(name=>stateRead(row.before?.[name],name,[row.pool],parent.hash));
  const after=shareNames.map(name=>stateRead(row.after?.[name],name,[row.pool],end.hash));
  if([...before,...after].some(read=>!read))return null;
  const [creator,protocol]=after.map((read,index)=>read.amount-before[index].amount);
  if(creator!==args.fee-args.protocolPart||protocol!==args.protocolPart)return null;

  const quote=stateRead(row.after?.currentFeeRate,'currentFeeRate',[row.pool,native],end.hash);
  const buyQuote=stateRead(row.after?.currentBuyFeeRate,'currentBuyFeeRate',[row.pool],end.hash);
  const id='elysium-montra-pending-'+row.tx;
  const point={id,kind:'rpc-state',status:'observed',label:'Montra pending fee balances at the swap block',chainId,
    blockNumber:row.block,blockHash:end.hash,timestamp:receipt.timestamp,txHash:row.tx,caseId:receipt.id,poolId:row.pool,url:provider,
    details:{summary:'The canonical block filter returned one FeeAccrued and zero FeesSwept events for this pool. Both getters match the pending amounts in that event.',
      asset:'Native HYPE',units:'raw native units',publisherAbi:publisher,publisherAbiSha256:publisherDigest,
      parentBlock:{number:Number(parent.number),hash:parent.hash},endBlock:{number:row.block,hash:end.hash},
      pendingCreator:{before:String(before[0].amount),after:String(after[0].amount),increase:String(creator)},
      pendingProtocol:{before:String(before[1].amount),after:String(after[1].amount),increase:String(protocol)},
      ...(quote&&buyQuote?{endOfBlockQuotes:{unit:'pips',normal:String(quote.amount),buy:String(buyQuote.amount),
        scope:'These getters quote the state at the end of the block. The linked swap receipt records the executed leg.'}}:{}),
      rawReads:{parent:before.map(v=>v.raw),end:after.map(v=>v.raw),quotes:[quote?.raw,buyQuote?.raw].filter(Boolean)},
      eventFilter:{call:row.filter,answer:row.matchingLogs}}};
  const claim={id:id+'-finding',title:'Montra pending creator and protocol fees',status:'state-and-event-reconciled',
    statement:`The pool’s pending creator balance increased by ${creator} raw HYPE units and the pending protocol balance increased by ${protocol}. Both amounts reconcile to the single FeeAccrued log in this block.`,
    scope:'The balances measure changes from the canonical parent block to the end of the swap block. Creator and protocol cash movement require separate evidence.',
    caseIds:[receipt.id],provenanceIds:[id,'proof-'+receipt.id,'elysium-montra-abi']};
  return {point,claim};
}

export function buildMontraPendingState(id,proof,cases){
  if(id!==`${chainId}:${hook}`||proof?.publisher!==publisher||proof.digest!==publisherDigest||proof.provider!==provider
    ||!Array.isArray(proof.blockReads))return [];
  const byTransaction=new Map(cases.map(receipt=>[receipt.txHash,receipt]));
  return proof.blockReads.flatMap(row=>{
    try {
      const result=verifiedBlock(row,byTransaction.get(row.tx));
      return result?[result]:[];
    } catch {return [];}
  });
}
