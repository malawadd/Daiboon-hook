const notes=[
  ['src/PoolMetrics.sol','ccbad15674137f29f63fb872cc0be28843fb09e3e0e80ef6ab5fdf6caded4fc5',[
    ['afterSwap',22,47,'Oracle-gated callback response','The assembly reads the signed currency0 delta. For a positive value it compares an oracle read with the stored minimum and chooses the callback response selector. The returned hook balance delta word is zero.',false],
  ]],
  ['src/EMADynamicFeeHook.sol','ade7297e57ee17aac3bc462edc889490e116b22bcc26c2b792266be274135b93',[
    ['afterRemoveLiquidity',127,133,'Removal bookkeeping and zero hook delta','The callback clears the saved liquidity-addition block for this pool and transaction origin, then returns zero balance delta.',true],
  ]],
  ['src/v1/contracts/index/IndexHook.sol','e0402a99baacbd8ee488a4288688b49ac16081c57242088903b786c6ef0098e6',[
    ['afterSwap',260,307,'Input LP fee and tracked reserves','The hook uses zero for the index token’s self-swap and reads the pool LP rate otherwise. It computes the fee on the negative input delta and subtracts it from tracked active reserves. The callback returns zero hook delta.',true],
  ]],
  ['src/core/base/BaseStrategyHook.sol','1fccb346c0985c88e5a4ee610785ee27e26012d9f652867945cebf50f72fc862',[
    ['afterSwap',196,224,'Position update and accrued core fees','The active strategy calls modifyLiquidity with the negative authorized liquidity and reads its accrued fees in both currencies. It passes the result into settlement, emits HookFee, and returns zero swap delta. The emitted fee describes the position path.',true],
  ]],
  ['contracts/LaunchFeeHook.sol','76e5a7c0e3bfaaaf0de36ab2c2f6d9d928ed65a556d01ba5ae91b7008c8a79ef',[
    ['afterSwap',130,139,'Protocol fee difference','The callback reads accrued PoolManager protocol fees in the input currency and subtracts the saved pre-swap amount. It books the difference by direction and returns zero hook delta.',true],
  ]],
  ['src/launchpad/SpectraLaunchHook.sol','acc0fbe3d57461cc433102eaafc14e638d39d1400dae5d3ca8aa2dbfbaa197c2',[
    ['afterSwap',59,79,'Previously parked token fee harvest','The callback skips an internal harvest and accepts a native-first pool key. It calls takeFeeBalance on the paired token and routes a positive returned amount into the harvest helper. It returns zero hook delta.',true],
  ]],
  ['src/DynamicFeeHook.sol','9818c1e496866ff5f080ba539dddbe9aaddfd44d6b342b58af879aa7200dd69f',[
    ['afterSwap',172,240,'Next-swap fee update','The callback updates tracked volume and price. Outside emergency mode it computes a new fee and applies the stored elevation limits before writing currentFee. The afterSwap return delta is zero.',true],
  ]],
  ['src/DynamicFeeHook.sol','cf103cac8eb4518558a88007ca167a23cd32ed5baf742fa7e76a4e59f92c3c4b',[
    ['afterRemoveLiquidity',145,154,'Removal clears the position record','For a negative liquidity change, the callback constructs the position key and deletes its creation-block record. It returns zero balance delta.',true],
  ]],
  ['src/KnotBondHook.sol','d68de6b1aebe0689ec149b1c586f396be208c4a7defda7b528affb6b0a715df9',[
    ['afterSwap',398,427,'Bond-phase state and fee telemetry','During the bond phase the callback checks source price and available liquidity, updates netSold and curveSqrt, and emits absolute swap amounts with the current bond fee parameter. It returns zero additional balance delta.',true],
  ]],
  ['src/usdc/UsdcWstGbpHook.sol','596cd16e5c438b9835bcb58a5b4584ea19490b71e3a91cd78a4f65337925520c',[
    ['afterSwap',250,258,'Packed swap fee telemetry','The callback extracts the recorded fee word and flags from swap metadata and emits them with deviation. It returns zero additional swap delta.',true],
  ]],
  ['src/weth/WethWstGbpHook.sol','291dd6917b86ce9679e2e76aa6f52d2ecfb6da7ff131738c7639ed78281d29e0',[
    ['afterSwap',238,246,'Packed swap fee telemetry','The callback extracts the recorded fee word and flags from swap metadata and emits them with deviation. It returns zero additional swap delta.',true],
  ]],
  ['src/ProofOfTimeHook.sol','137b0c91c5422d9e851f26f179c839be8a69959d290958478d86c195dcf8dab4',[
    ['afterAddLiquidity',160,171,'Liquidity addition accounting','The callback resolves a position owner from sender and hook data and reports the positive liquidity change to the tracking helper. Its balance delta return is zero.',true],
    ['afterRemoveLiquidity',173,184,'Liquidity removal accounting','The callback resolves a position owner from sender and hook data and reports the absolute removed liquidity to the tracking helper. Its balance delta return is zero.',true],
  ]],
  ['src/ViperHook.sol','e33a2bab77222fafc23014b2652fba5bb8b7dc1a28c3b49734c2bb3068f35b3c',[
    ['beforeSwap',347,357,'Fee harvest attempt on the configured pool','The callback tries to harvest fees for the matching pool. The call can fail without stopping this callback. It supplies zero balance delta and a zero fee return word.',true],
  ]],
  ['lib/artcoins/src/hooks/ArtCoinsHookSkimFee.sol','0eb08db04939d50f5fe1061ba9ec40ce8a861bf205395cdf3c734fc1da9af3d7',[
    ['afterRemoveLiquidity',455,467,'Removal attestation and zero hook delta','The callback loads the pool’s skim configuration and passes the removal delta into its canonical skim-exemption attestation. It returns zero balance delta.',true],
  ]],
  ['src/HaloHook.sol','c80d392ed1519604683d8e5e401044126c09ad80acad84803bea68972dada687',[
    ['afterAddLiquidity',164,191,'Tracked liquidity and age','The callback identifies a position from the pool, sender, range and salt. For a positive addition it updates position liquidity and blends its age. It returns zero hook balance delta.',true],
  ]],
  ['contracts/ProofOfSwapHook.sol','d7f53bcb725c386c07b1e1525d88d93b9c67bbd8a96280748636e61bb56a81f1',[
    ['afterSwap',95,126,'Mining weight from native swap delta','For its configured token pool key the hook derives weight from the native delta, using half the positive native amount on the sell branch. A qualifying amount increments the transaction origin’s epoch weight. It returns zero hook delta.',true],
  ]],
  ['bundle/redbean_contracts/contracts/BeanHook.sol','db0ae2948c5d59e749b12744b7e39c4efeedd43eddfb8ed03d10564aa764d841',[
    ['afterSwap',197,255,'Balance-based renderer changes','For the target pool, the hook compares the user’s whole-token balance with its snapshot. It requests matching renderer mints or burns, updates the user’s level and time where applicable, clears the snapshot and returns zero balance delta.',true],
  ]],
  ['contracts/OVAPHook.sol','a00473c405ccb461a40a54976a2961901c4ba0ea51961b157aa652aec6e15275',[
    ['afterSwap',151,166,'Delegated collection and distribution','The callback validates its pool and skips recursive collection on manager-originated swaps. On an external swap it passes the direction to the liquidity manager’s collection and distribution method. The hook returns zero swap delta.',true],
  ]],
  ['src/EnhancedFeeDistributionHookV2.sol','0ac28eed23018cf587e12e3076f1c965a30e3c1a9c67b6b5444f5050bdbe0a03',[
    ['afterAddLiquidity',312,324,'Authorized position addition','The callback checks pool authority, records the signed position change by sender, range and salt, and returns zero balance delta.',true],
    ['afterRemoveLiquidity',327,339,'Authorized position removal','The callback checks pool authority, records the signed position change by sender, range and salt, and returns zero balance delta.',true],
  ]],
  ['src/EnhancedFeeDistributionHookV2.sol','dcf7416165036b1b7cafd5108dc589cc54437cb81d67afa4236d652638e3d728',[
    ['afterAddLiquidity',299,310,'Position addition tracking','The callback passes sender, range, salt and signed position change to the position update helper and returns zero balance delta.',true],
    ['afterRemoveLiquidity',313,324,'Position removal tracking','The callback passes sender, range, salt and signed position change to the position update helper and returns zero balance delta.',true],
  ]],
  ['src/PolHook.sol','4d55583bab96b5847893f8f6d9fb898db26e15e665716305337a7eb67d944b5d',[
    ['beforeSwap',44,59,'Optional origin check and zero return','The executable callback applies an origin check when enabled and supplies zero balance delta and fee word on the accepted branch. The amount arithmetic in this span is a source comment.',true],
  ]],
  ['src/hooks/RobinHook.sol','86743b53f467cd7fe86d18fc88dc97795184080569e9736b1d53436f37c0acde',[
    ['afterAddLiquidity',446,463,'Positive addition tracking','The callback requires an active pool. For a positive liquidity change it resolves the provider and updates its tracked position. The returned hook balance delta is zero.',true],
  ]],
  ['src/hooks/ArbitrageHook.sol','62e1428ff4193c931a0af7b2b3a2ad3f15aa4414cba603b91c84cc9b0d8a18ff',[
    ['afterSwap',121,186,'Manager-priced conditional rebalance','The callback retrieves a target price from the configured manager, requests a directional amount, and can pull that asset from the manager to execute a rebalance. It emits Rebalanced and returns zero hook delta. The source describes a path for a separate trade.',true],
  ]],
  ['src/hooks/ArbitrageHook.sol','bcd0130bb9a3eb9e8dfae2167767524029572602319b45ec17202182fcc33af9',[
    ['afterSwap',98,162,'Oracle-target conditional rebalance','The callback obtains an oracle target for currency1 from its manager, requests a directional amount, and can pull that asset from the manager to execute a rebalance. Its RebalanceAttempt event and zero hook delta describe the callback path.',true],
  ]],
];

const baseRevert=(method,first,last)=>[method,first,last,'Base callback fallback','This inherited base body reverts with HookNotImplemented. The deployed callback path depends on the matching implementation or override.',false];
notes.push(
  ['src/HookBase.sol','68a54ccd0bbf884643b6c08f1248b361ceeddfcf3c832e574b29f435ca82e490',[
    baseRevert('afterAddLiquidity',38,47),baseRevert('afterRemoveLiquidity',57,66),baseRevert('beforeSwap',68,74),baseRevert('afterSwap',76,82),
  ]],
  ['src/HookBase.sol','b67a592c0a15941c90e24d9d8dfb5bbe6f1a32c00ffcb28616aa9af906d3dd43',[
    baseRevert('beforeInitialize',22,24),baseRevert('beforeSwap',68,74),baseRevert('afterSwap',76,82),
  ]],
  ['lib/v4-core/src/test/BaseTestHooks.sol','ac535ee6301586f36b6240e2f496fb299915c1c54dfcc3eb90fb57f76432abf4',[
    baseRevert('beforeInitialize',14,20),baseRevert('afterSwap',80,88),
  ]],
);
const byDigest=new Map(notes.map(([file,sha256,findings])=>[sha256,{file,findings}]));

export function reviewedCallbackNotes(row,code,analysis,permissions){
  if(!code||!analysis)return [];
  const exactFiles=[{file:analysis.file,sha256:analysis.sha256},...(analysis.inheritance??[])];
  const rows=new Map();
  for(const {file,sha256,inheritedBy} of exactFiles){
    const note=byDigest.get(sha256);
    if(note?.file!==file||!code.sources.some(ref=>ref.file===file&&ref.sha256===sha256))continue;
    for(const [callback,startLine,endLine,title,statement,economicOperation] of note.findings){
      if(!permissions.includes(callback))continue;
      const id='reviewed-source-'+sha256.slice(0,12)+'-'+startLine;
      const existing=rows.get(id);
      if(existing){
        if(inheritedBy&&!existing.evidence.inheritedBy)existing.evidence.inheritedBy=inheritedBy;
        continue;
      }
      const scope='Exact retained source. The observed transaction and deployed configuration establish any exercised branch or payment.';
      rows.set(id,{evidence:{id,kind:'local-source',label:title,status:'source-derived',details:statement,url:null,
        chainId:row.chainId,address:row.address,file,sourceSha256:sha256,startLine,endLine,callback,economicOperation,
        compilationId:code.compilationId,...(inheritedBy?{inheritedBy}:{})},
        claim:{id,title,statement,scope,status:'source-derived',provenanceIds:['source-library','permissions',id],caseIds:[]}});
    }
  }
  return [...rows.values()];
}
