import { createHash } from 'node:crypto';

const hash=value=>createHash('sha256').update(value).digest('hex');
const hexAddress=/^0x[\da-f]{40}$/;
const implementationSlot='0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const SOURCE_ROLES={
  StablePairHook:{
    family:'Uniswap Labs',liquidityModel:'Core v4 concentrated liquidity with stable-pair dynamic fee',
    narrative:'The implementation uses a directional, price-sensitive LP fee override. The stable fee decays toward a configured target when the AMM price is outside the optimal spread.',
    architecture:'A configured initializer admits dynamic-fee keys. The admin authorizes upgrades, and the configuration manager changes fees. The same PoolManager and callback flags must be maintained on upgrade.',
    economics:'The beforeSwap callback supplies a PoolManager LP fee override and returns zero balance delta. The shown callback path does not collect a separate hook fee.',
    fees:['Directional dynamic LP fee override'],roles:['LP fee beneficiary'],
  },
  VolatilePairHook:{
    family:'Uniswap Labs',liquidityModel:'Core v4 concentrated liquidity with volatile-pair dynamic fee',
    narrative:'The implementation sets a directional baseline fee, stores top-of-block state, and adjusts for price movement depending on whether a trade reverses or continues that movement.',
    architecture:'A configured initializer admits dynamic-fee keys. The admin authorizes upgrades, and the configuration manager changes fees. The same PoolManager and callback flags must be maintained on upgrade.',
    economics:'The beforeSwap callback supplies a PoolManager LP fee override and returns zero balance delta. The shown callback path does not collect a separate hook fee.',
    fees:['Directional dynamic LP fee override'],roles:['LP fee beneficiary'],
  },
  LunchTaxHookPair:{
    family:'LunchTax',liquidityModel:'Core v4 concentrated liquidity with quote-token charge',
    narrative:'The implementation takes a pool-configured buy/sell charge in quote currency, using beforeSwap for the specified side and afterSwap for the unspecified side.',
    architecture:'Owner configuration covers launchers, platform, admin and routes. Per-pool configuration governs creator, holder rewards and splitting terms.',
    economics:'Claims accrue in quote currency. A later distribution routes the 20% platform share to the configured referrer path or platform credit and allocates the remainder across creator and any holder-reward path.',
    fees:['Quote-denominated buy and sell tax','Recipient credit and claim'],roles:['Platform','Creator and split recipients','Holder reward tracker','Referrer'],
  },
  ProtocolFeeHook:{
    family:'ProtocolFeeHook',liquidityModel:'Core v4 concentrated liquidity with afterSwap accrual',
    narrative:'The implementation charges the realized unspecified swap side in afterSwap. Exact input charges output, and exact output charges input.',
    architecture:'The named owner controls upgrade and fee-recipient configuration. The fee uses a separately registered pool and tracks pending per-currency amounts.',
    economics:'The callback mints a PoolManager claim. Collection burns and takes the pending assets to the registered destination. A permissionless collect caller selects timing, while the pool configuration selects the recipient.',
    fees:['Actual-fill afterSwap charge','Pool-specific claim redemption'],roles:['Registered fee recipient'],
  },
  UniswapHook:{
    family:'Sivo',liquidityModel:'Oracle-priced share minting and queued withdrawals',
    narrative:'The implementation accepts the supported stablecoin-to-share direction using an oracle-priced conversion. The reverse path is a separate withdrawal queue.',
    architecture:'The pause and UUPS upgrade methods are restricted by an AccessManager. The stored authority address and paused state are retained where the proxy getters responded.',
    economics:'The retained beforeSwap branch returns the oracle-priced deposit delta and no LP fee override. Deposited assets and queued redemption proceed through separate methods.',
    fees:['Oracle-priced conversion'],roles:['Depositor','Queued withdrawal claimant'],
  },
  FaunaHook:{
    family:'Fauna',liquidityModel:'Core v4 liquidity with NFT-linked rendering callback',
    narrative:'After a core swap against the configured NFT currency, the implementation calls the renderer with the absolute NFT movement, when the renderer is configured.',
    architecture:'The owner can configure PoolManager, renderer and inventory holder and authorizes upgrades.',
    economics:'The shown afterSwap code returns zero fee delta. Renderer movement and pool liquidity are distinct records.',
    fees:[],roles:[],
  },
  AgentUniswapHook:{
    family:'AgentUniswapHook',liquidityModel:'Core v4 liquidity with pair-specific callback fee',
    narrative:'BeforeSwap applies a fee from the configured agent-token or collateral leg, depending on trade direction and the specified asset.',
    architecture:'The owner or controller can configure pair terms. The owner authorizes the UUPS upgrade path.',
    economics:'The collateral branch takes each configured fee directly to its respective recipient. The agent-token branch takes the configured burn-related amount into the hook. Receipt evidence is required for downstream burn or payment.',
    fees:['Pair-configured callback fee','Agent-token fee custody'],roles:['Pair-configured collateral recipients'],
  },
  OLYHook:{
    family:'Olympus OLY',liquidityModel:'Core v4 liquidity plus filled limit-order epochs',
    narrative:'This implementation matches limit-order epochs when a swap crosses ticks. It can charge a separate market-sell tax on native output through the beforeSwap or afterSwap callback, depending on exact-output or exact-input order type.',
    architecture:'The configured LaunchManager initializes the main pool. The owner can configure tax routes and tiers. The implementation rejects upgrades through its UUPS authorization method.',
    economics:'PoolManager sends market-sell tax directly to the configured tax router. Filled limit-order withdrawals use separate accounting, which can tax proceeds on its own terms.',
    fees:['Market-sell native tax','Limit-order withdrawal tax'],roles:['Configured tax router','Limit-order claimant'],
  },
  LaunchHook:{
    family:'LaunchHook',liquidityModel:'Core v4 liquidity with an initial swap restriction',
    narrative:'BeforeSwap enforces the configured launch window. AfterSwap collects a share of positive realized output on exact-input trades, subject to pause, bypass, and the current fee setting.',
    architecture:'The guardian controls pause and pool bypass. The admin sets the fee, its split, and the router. The upgrader role controls UUPS upgrades.',
    economics:'PoolManager pays the protocol portion directly to the fee router and sends the creator portion into the hook. The hook credits the creator by asset and pays a later claim from that balance.',
    fees:['Exact-input output charge','Creator credit with separate claim'],roles:['Fee router','Configured creator'],
  },
  Robin404LaunchHook:{
    family:'Robin404',liquidityModel:'Core v4 liquidity with one permitted seed addition per launch',
    narrative:'The registered launch accepts one seed liquidity addition. BeforeSwap overrides the core LP fee to zero. The native hook fee can decay linearly from an opening rate to a configured floor.',
    architecture:'The owner assigns the launchpad once and controls UUPS upgrades. The authorized launchpad initializes and registers pools. Graduation records an ETH absorption threshold while trading continues in the same pool.',
    economics:'The native fee uses the requested amount when ETH is specified and the filled amount when ETH is unspecified. The hook issues an ERC-6909 native claim directly to the configured locker. Issuance alone does not establish asset redemption.',
    fees:['Decaying native fee','Native claim issuance'],roles:['Configured locker'],
  },
  LunchTaxHook:{
    family:'LunchTax',liquidityModel:'Core v4 concentrated liquidity with a native charge',
    narrative:'The configured launch can set separate buy and sell rates. The hook applies the native tax in beforeSwap to the requested amount when native is specified, and in afterSwap to the filled amount when native is unspecified.',
    architecture:'The owner sets launchers, platform and admin. Authorized launchers register pools, and the pool creator can change eligible tax and recipient settings.',
    economics:'PoolManager native claims accrue per pool. Distribution redeems them, routes a 20% platform share to eligible referrers or a platform credit, and allocates the remainder among the configured creator, splits and eligible holder rewards.',
    fees:['Native buy and sell tax','Recipient credit and claim'],roles:['Platform','Creator and split recipients','Holder reward tracker','Referrer'],
  },
};

const reviewedRoots={
  StablePairHook:['246978c1ea0a87eafdcfe9ec44afeb4fb7d7930ad5b184275c0916ad4da40218'],
  VolatilePairHook:['67f16583c06c3493f4214d58530215dc6cc64d91372307d3b53aaef722dc1088','d69dc708f748264977d2c3c4d53b9688a781ab9c156f91e6b6384ac93a2c8fe0'],
  LunchTaxHookPair:['1377eb422fa6771d29e027ffd0014bfd04d7e0c78868a1bd6c7e7a19dbe5f7a3'],
  ProtocolFeeHook:['de7b2bfcb3301549edb67e19750ed4ada086036c9a9ba3feddd1098498a7d441'],
  UniswapHook:['380c4d25f563647cea9a9f87b631d6dee3a1e50f86cd759ca7acf879cff4530e'],
  FaunaHook:['df2d497faf987e3ea6dc061aab85703f89df9edb4baf2bda24023be438d380ba'],
  AgentUniswapHook:['e60ba959fc2d296cc128e53c83dda9534075a8042c888eefa25f9311fd48c3e1'],
  OLYHook:['9cb33a012028d054e95e9a63d5a339bbb20c28b2f42ce79745dcb8979c8de07e'],
  LaunchHook:['9009d6bd38ba3f4898200017ab95d58152df31ef3ca9dae4725fc693c7e0a090'],
  Robin404LaunchHook:['87bbd9ec6db190f0ee20d56f511b6f11a01c3f699f523aaf1b96ebbe047fe856'],
  LunchTaxHook:['094687b6e920dbf83f453ed7ac0cfaffdc0cadcc59fb7f0cc4cebc0f55f5a1ce'],
};
const manualLocations={
  StablePairHook:{'StablePairHook.sol':[[34,49],[53,99],[126,175]],'BaseDynamicFeeHook.sol':[[33,50],[59,82]],'StableFeeConfiguration.sol':[[41,64]]},
  VolatilePairHook:{'VolatilePairHook.sol':[[37,63],[71,100],[146,170]],'BaseDynamicFeeHook.sol':[[33,50],[59,82]],'VolatileFeeConfiguration.sol':[[38,57]]},
  LunchTaxHookPair:{'LunchTaxHookPair.sol':[[169,207],[380,438],[442,483],[502,558]]},
  ProtocolFeeHook:{'ProtocolFeeHook.sol':[[293,319],[674,698],[867,899]]},
  UniswapHook:{'UniswapHook.sol':[[239,262],[320,343],[950,964]]},
  FaunaHook:{'FaunaHook.sol':[[44,67],[146,163]]},
  AgentUniswapHook:{'AgentUniswapHook.sol':[[78,95],[161,168],[187,235]]},
  OLYHook:{'OLYHook.sol':[[252,268],[348,363],[368,425],[501,540],[596,664],[698,739]],'OLYHookLib.sol':[[141,153],[164,191]]},
  LaunchHook:{'LaunchHook.sol':[[151,170],[202,230],[251,283],[285,338],[381,400],[404,436]]},
  Robin404LaunchHook:{'Robin404LaunchHook.sol':[[197,219],[236,295],[325,359],[373,403],[413,469],[488,499],[562,563]]},
  LunchTaxHook:{'LunchTaxHook.sol':[[51,54],[177,208],[243,308],[343,360],[370,395],[399,435],[439,454],[472,531]]},
};
const conventional=/^\s*function\s+(_?before|_?after|_authorizeUpgrade|set\w*(Fee|Owner)|claim|collect|withdraw)/;
const roleOf=(read)=>read.semantics==='implementation ABI'?'ABI-backed proxy getter':'Standard selector probe';
const sourceRows=(source)=>source.files.filter(row=>hash(row.content)===row.sha256);

export function proxySourceFile(proxy,sha256) {
  if (!proxy?.source?.files) return null;
  return sourceRows(proxy.source).find(file=>file.sha256===sha256)??null;
}

export function buildProxyEvidence(row,pinned) {
  const {chainId,address}=row;
  if(pinned?.status!=='implementation-pinned'||!hexAddress.test(pinned.implementation)||
    pinned.slots?.implementation?.slot!==implementationSlot||
    !/^0x0{24}[\da-f]{40}$/.test(pinned.slots?.implementation?.raw??'')||
    pinned.slots.implementation.raw.slice(-40)!==pinned.implementation.slice(2)) return null;
  const runtime=pinned.implementationRuntime;
  if(typeof runtime?.bytecode!=='string'||!/^0x(?:[\da-f]{2})+$/.test(runtime.bytecode)||
    (runtime.bytecode.length-2)/2!==runtime.codeSize||hash(Buffer.from(runtime.bytecode.slice(2),'hex'))!==runtime.sha256) return null;
  const {blockNumber,blockHash,timestamp,url,implementation}=pinned;
  const local={chainId,address,blockNumber,blockHash,timestamp,implementation};
  const source=pinned.source;
  const files=sourceRows(source??{files:[]});
  const rootFile=files.find(file=>file.file===source.qualifiedName?.split(':')[0]);
  const contract=rootFile?source.name:null;
  const model=reviewedRoots[contract]?.includes(rootFile?.sha256)?SOURCE_ROLES[contract]:null;
  const named=model?manualLocations[contract]:{};
  const spans=files.flatMap(({file,sha256,content})=>{
    const lines=content.split(/\r?\n/);
    const selected=named[file.split('/').at(-1)]??(file===source.qualifiedName?.split(':')[0]?
      lines.flatMap((line,index)=>conventional.test(line)?[[index+1,Math.min(index+16,lines.length)]]:[]).slice(0,6):[]);
    return selected.filter(([start,end])=>start>=1&&end<=lines.length).map(([start,end])=>({file,sha256,start,end,
      lines:lines.slice(start-1,end)}));
  });
  const implementationId=chainId+':'+implementation;
  const proof=[
    {id:'proxy-storage',label:'ERC-1967 implementation slot',kind:'rpc-state',status:'observed',url,details:implementation,
      method:'eth_getStorageAt',slots:pinned.slots,...local},
    {id:'proxy-runtime',label:'Implementation bytecode',kind:'rpc-state',status:'observed',url,
      details:runtime.codeSize+' bytes · SHA-256 '+runtime.sha256,bytecodeSha256:runtime.sha256,...local},
  ];
  const claims=[];
  const add=(id,title,statement,status,scope,refs)=>claims.push({id,title,statement,status,scope,provenanceIds:refs,caseIds:[]});
  add('proxy-link','Implementation selected by the proxy','The ERC-1967 implementation slot points to '+implementation+' at block '+blockNumber+'.',
    'observed','Exact proxy storage and implementation runtime at the pinned block',['proxy-storage','proxy-runtime']);
  for (const [index,span] of spans.entries()) {
    proof.push({id:'proxy-source-'+index,label:'Implementation source · '+span.file,kind:'local-source',
      status:source.status,url:source.url,details:'Implementation lines '+span.start+'–'+span.end,file:span.file,
      sourceSha256:span.sha256,startLine:span.start,endLine:span.end,...local});
  }
  if(contract) {
    proof.push({id:'proxy-source',label:'Verified implementation source',kind:'verified-source',status:source.status,url:source.url,
      details:source.qualifiedName+' compiles to the implementation runtime for this proxy at the captured block.',
      compiler:source.compiler,sourceExcerpts:spans,...local});
    add('proxy-source-match','Verified implementation source',proof.at(-1).details,'source-matched','Exact implementation runtime bound through the proxy slot',
      ['proxy-storage','proxy-runtime','proxy-source']);
  }
  if(model&&spans.length){
    const citations=['proxy-source',...spans.map((_,index)=>'proxy-source-'+index)];
    add('proxy-mechanism','Implementation callback behavior',model.narrative,'source-derived',
      'Source bound to the implementation at the pinned block',citations);
    add('proxy-authority','Implementation authority path',model.architecture,'source-derived',
      'Role gates and ownership from source. Current members need pinned role or getter evidence.',citations);
    add('proxy-economic-path','Implementation accounting path',model.economics,'source-derived',
      'Source-level mechanism. Actual charges, credits and payments require matching runtime flow evidence.',citations);
  }
  const findings=[];
  const relationships=[{type:'depends-on',id:implementationId,from:chainId+':'+address,to:implementationId,
    label:contract??'ERC-1967 implementation',address:implementation,chainId,
    scope:'Implementation selected by the pinned proxy storage',provenanceIds:['proxy-storage','proxy-runtime']}];
  for(const getter of pinned.reads??[]){
    if(getter.blockHash!==blockHash||getter.blockNumber!==blockNumber)continue;
    const id='proxy-read-'+getter.name;
    const detail=roleOf(getter)+' '+getter.name+' returned '+JSON.stringify(getter.value)+'.';
    proof.push({id,label:getter.name,kind:'rpc-state',status:'observed',details:detail,url:getter.url,method:'eth_call',
      calldata:getter.calldata,result:getter.result,...local});
    add(id,'Historical proxy getter',detail,'observed','This proxy and block. Selector probes without verified source establish only the returned bytes and interpretation.',['proxy-storage',id]);
    findings.push(detail);
    if(hexAddress.test(getter.value)&&BigInt(getter.value)!==0n) {
      const to=chainId+':'+getter.value;
      relationships.push({type:'depends-on',id:to,from:chainId+':'+address,to,label:getter.name,address:getter.value,chainId,
        scope:roleOf(getter)+' at the pinned block',provenanceIds:[id]});
    }
  }
  for(const fee of pinned.poolFeeReads??[]){
    if(fee.blockHash!==blockHash||fee.blockNumber!==blockNumber)continue;
    const id='proxy-lp-fee-'+fee.poolId;
    const detail='At the pinned block, getFee returns '+fee.zeroForOne+' pips for zeroForOne and '+fee.oneForZero+' pips for oneForZero.';
    proof.push({id,label:'Directional pool fee',kind:'rpc-state',status:'observed',details:detail,url:fee.url,method:'eth_call',
      calldata:fee.calldata,result:fee.result,poolId:fee.poolId,...local});
    add(id,'Directional LP fee getter',detail,'observed','Exact pool key and block. This is a fee rate rather than a paid amount.',['proxy-storage',id]);
    findings.push(detail);
  }
  for(const read of pinned.roleReads??[]){
    if(read.blockHash!==blockHash||read.blockNumber!==blockNumber)continue;
    const id='proxy-role-'+read.name+'-'+read.account;
    const detail='hasRole for '+read.name+' and '+read.account+' returned '+read.value+' at the pinned block.';
    const tx=read.grantedAt;
    proof.push({id,label:'Pinned role membership',kind:'rpc-state',status:'observed',details:detail,url:read.url,method:'eth_call',
      calldata:read.calldata,result:read.result,role:read.role,account:read.account,grantReceiptLog:tx,...local});
    add(id,'Role membership check',detail,'observed','Named address from the deployment receipt’s RoleGranted log. Other role members may exist.',
      ['proxy-storage','proxy-source',id].filter(ref=>proof.some(item=>item.id===ref)));
    findings.push(detail);
  }
  const candidates=source?.functions?.filter(fn=>!/^(before|after)/.test(fn.name)).slice(0,7).map(fn=>fn.name)??[];
  const gaps=contract?['Pool configuration, actual swaps and recipient settlement require their own matching state or receipt.']:
    ['The implementation source remains unavailable. Getter outputs establish selected return values only. Fee behavior and upgrade control remain unresolved.'];
  return {
    state:{type:'ERC-1967',status:pinned.status,implementation,implementationName:contract,implementationRuntimeSha256:runtime.sha256,
      blockNumber,blockHash,timestamp,slots:pinned.slots,sourceStatus:source?.status},
    evidence:proof,claims,relationships,findings,
    summary:model?.narrative??(contract?'The ERC-1967 proxy selects '+contract+' at block '+blockNumber+'.':
      'The ERC-1967 proxy selects implementation '+implementation+' at block '+blockNumber+'. The implementation’s source is unresolved.'),
    architecture:[model?.narrative,model?.architecture,...(!model&&candidates.length?['The matched implementation exposes '+candidates.join(', ')+'.']:[])].filter(Boolean),
    economics:model?.economics,gaps,
    family:model?.family??null,liquidityModel:model?.liquidityModel,fees:model?.fees,roles:model?.roles,
  };
}
