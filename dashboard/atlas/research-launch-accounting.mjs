const verified=new Set(['runtime-match','exact-runtime-match','explorer-full-verification','explorer-partial-verification',
  'exact-runtime-source-peer','compiler-immutable-runtime-peer']);

const grove={
  id:'grove',file:'src/grove/GroveHook.sol',contract:'GroveHook',flags:['beforeSwap','afterSwap','beforeSwapReturnDelta','afterSwapReturnDelta'],
  locations:{constants:[49,52],registration:[108,118],before:[120,138],after:[140,160],levy:[162,187],payout:[199,234]},
  summary:'Grove takes a quote-side levy into the hook. A registered planter can accrue an asset-specific sap credit with a separate native or token payout path.',
  fees:['Registered quote levy','Planter credit and claim'],roles:['Registered planter'],
  findings:[
    ['registration','Registered levy configuration','The factory registers a token with its quote currency and side. It copies the owner-configured levy into that ring. The owner’s rate setter caps the rate at 500 basis points.', ['constants','registration','payout']],
    ['charge','Specified and filled quote amounts','BeforeSwap passes the absolute request to the charge helper when the quote side is specified. AfterSwap passes the absolute realized quote delta when it is unspecified. The helper floors quote amount times the ring levy divided by 10,000 and takes the quote currency into the hook.', ['constants','before','after','levy']],
    ['planter','Planter credit and payment','The helper credits the quote asset to the factory-selected planter when that address exists and reports net quote activity to the factory. A tap clears the recipient’s credit and can pay its native or ERC-20 asset.', ['levy','payout']],
  ],
};

const mixpad={
  id:'mixpad',file:'src/MixpadHook.sol',contract:'MixpadHook',flags:['beforeSwap','afterSwap','beforeSwapReturnDelta','afterSwapReturnDelta'],
  summary:'The hook charges the quote asset and allocates treasury, creator and optional buyback balances. A separate claim pays the asset-specific credit.',
  fees:['Direction-specific quote charge','Creator and treasury credits','Buyback allocation'],roles:['Registered creator','Configured treasury'],
  findings:[
    ['charge','Quote charge basis','The callback uses requested quote when that currency is specified, otherwise the absolute realized quote delta. The fee uses a basis-point floor after applying the configured buy or sell route.', ['direction','charge']],
    ['rights','Creator, treasury and buyback accounting','The hook receives the quote currency. It credits the treasury and eligible creator and can reserve a portion of the creator’s share for a buyback. Credits and the pending buyback balance are separate from payout or burn.', ['charge','split']],
    ['claim','Asset-specific claim','A claim clears the accrued amount for the recipient and quote asset before paying through the native or ERC-20 branch.', ['claim']],
  ],
};

const mixpadDividend={
  ...mixpad,locations:{direction:[233,283],charge:[285,344],split:[346,424],claim:[541,572]},
  summary:'This Mixpad version rounds the quote charge and dividend component separately. Creator, treasury and buyback balances and a conditional dividend-vault route have distinct accounting.',
  fees:[...mixpad.fees,'Separate dividend fee'],roles:[...mixpad.roles,'Configured dividend vault','Creator split recipients'],
  findings:[
    mixpad.findings[0],
    ['royalties','Separate dividend component','The source caps its direction-specific hook rate, computes the dividend fee separately, and takes their sum in quote currency. The dividend route uses the configured vault and a native or ERC-20 branch.', ['charge','split']],
    ['rights','Creator, treasury and buyback accounting','The hook books the treasury’s share. Its creator path can reserve buyback funds and credit configured recipients. A later claim clears the asset-specific credit and pays that recipient.', ['split','claim']],
  ],
};

const arrakis={
  id:'arrakis-source',file:'src/hooks/ArrakisPrivateHook.sol',contract:'ArrakisPrivateHook',flags:['beforeSwap'],
  locations:{configuration:[90,142],direction:[262,280],fee:[372,385]},
  summary:'BeforeSwap returns a directional fee word from the configuration for this pool key. The active vault module and its designated executor govern fee updates.',
  fees:['Directional pool LP fee word'],roles:['Configured vault executor'],
  findings:[
    ['authority','Active vault module and executor','The fee setter resolves the module’s vault and checks its configured executor, with a universal executor fallback. It checks that the module is active for that vault.', ['configuration']],
    ['direction','Directional fee return','BeforeSwap fills its named LP fee return from _overrideFees. This helper loads the pool’s fee data, requires a module, and chooses one of the two stored words based on swap direction.', ['direction','fee']],
  ],
};

const models=new Map([
  ['1b8559a90d7a3320c1d57aee6f6ec996f8810ab22009b453579a7af7a7e5c862',grove],
  ['822cea893c325b430ebe529adf374a6407d34aed9a3cd53c76d9c7c5d3eaee5f',mixpadDividend],
  ['6549365cd03f7be514e1f590cf54c940cac725081354d2c638a5a2c7bd8319cd',
    {...mixpad,locations:{direction:[190,240],charge:[242,291],split:[293,320],claim:[379,412]}}],
  ['22bf3e160451f39ccac9055c37aa69690d0d9d484552ad2d6193a1f6742f1811',
    {...mixpad,locations:{direction:[185,235],charge:[237,278],split:[280,307],claim:[365,398]}}],
  ['a026f16825676139286e7bd9a62e4e2885136395f40b973401e1921860c41b28',
    {...mixpad,locations:{direction:[199,249],charge:[251,310],split:[312,339],claim:[398,434]}}],
  ['27d67033580a061005d563412f1dbc5ca3b7da4325d7e5d994328ce5f719e095',
    {...mixpad,locations:{direction:[188,238],charge:[240,289],split:[291,318],claim:[377,410]}}],
  ['440ba2097f6436c717c08775bc4d15246d41439bf7451d67076f952868c9dd53',arrakis],
]);

export function launchSourceAccounting(row,match,code,permissions){
  if(!verified.has(match?.status)||!code||code.compilationId!==match.compilationId)return null;
  const root=code.sources.find(item=>match.qualifiedName?.startsWith(item.file+':'));
  const model=models.get(root?.sha256);
  if(!model||match.qualifiedName!==model.file+':'+model.contract||!model.flags.every(flag=>permissions.includes(flag)))return null;
  const proof=key=>model.id+'-location-'+key;
  const provenance=Object.entries(model.locations).map(([key,[startLine,endLine]])=>({id:proof(key),kind:'local-source',
    status:'source-derived',label:model.contract+' · '+key,details:model.file+' lines '+startLine+'–'+endLine,url:null,
    compilationId:code.compilationId,file:model.file,sourceSha256:root.sha256,startLine,endLine,chainId:row.chainId,address:row.address}));
  const claims=model.findings.map(([id,title,statement,evidence])=>({id:model.id+'-source-'+id,title,statement,status:'source-derived',
    scope:'Matched source and enabled callbacks. Realized rates, balances and payout require deployment state or a transaction witness.',
    provenanceIds:['source-library','permissions',...evidence.map(proof)],caseIds:[]}));
  return {provenance,claims,architecture:claims.map(claim=>claim.statement),summary:model.summary,fees:model.fees,roles:model.roles,
    gaps:['The saved code identifies this mechanism. Pool settings, current actors and realized fee amounts require independent state and receipt evidence.']};
}
