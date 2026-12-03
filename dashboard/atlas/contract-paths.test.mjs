import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { analyzeRoot, createCompilationAnalyzer } from './contract-paths.mjs';
import { reviewedCallbackNotes } from './research-source-notes.mjs';
import { launchSourceAccounting } from './research-launch-accounting.mjs';

test('root source evidence binds actual method calls to their contract, arguments and exact lines',()=>{
  const source=[
    'interface I { function transfer(address,uint256) external; }',
    'contract Unrelated { function pay() external { token.transfer(owner, 42); } }',
    'contract Hook {',
    ' function _afterSwap() internal onlyManager {',
    '   // token.transfer(owner, 999);',
    '   poolManager.take(currency, treasury, fee);',
    ' }',
    ' function quote() external { helper.mint(other, amount); }',
    '}',
  ].join('\n');
  const result=analyzeRoot(source,'Hook');
  assert.deepEqual(result.localCallbacks.map(x=>x.method),['_afterSwap']);
  const calls=result.findings.filter(x=>x.economic);
  assert.equal(calls.length,1);assert.equal(calls[0].first,6);
  assert.match(calls[0].detail,/currency.*treasury.*fee/);
  assert.equal(analyzeRoot(source,'I'),null);
});

function sourceFixture(files){
  const sources=Object.entries(files).map(([file,bytes])=>({file,sha256:createHash('sha256').update(bytes).digest('hex')}));
  const loads=[];
  const analyze=createCompilationAnalyzer(async(ref,parse)=>{
    loads.push(ref.file);
    return parse(files[ref.file]);
  });
  return {analyze,sources,loads};
}

test('named, relative and namespace imports trace only the resolved inheritance chain',async()=>{
  const {analyze,sources,loads}=sourceFixture({
    'app/src/Hook.sol':[
      'import {Base as ProjectBase} from "./hook/Base.sol";',
      'import * as Extras from "./other/Extra.sol";',
      'import {Base} from "./unrelated/Base.sol";',
      'contract Hook is ProjectBase, Extras.Other {',
      '  function _beforeSwap() internal override returns (uint24) { return 0; }',
      '}',
    ].join('\n'),
    'app/src/hook/Base.sol':[
      'import "./Common.sol";',
      'abstract contract Base is Common {',
      '  function _beforeSwap() internal virtual returns (uint24) {',
      '    return 100 | LPFeeLibrary.OVERRIDE_FEE_FLAG;',
      '  }',
      '}',
      'contract Unrelated { function _afterSwap() internal { token.transfer(owner, 15); } }',
    ].join('\n'),
    'app/src/hook/Common.sol':'abstract contract Common { function _afterSwap() internal { poolManager.mint(this, asset, fee); } }',
    'app/src/other/Extra.sol':'contract Other { function _beforeAddLiquidity() internal { revert LiquidityOnlyViaHook(); } }',
    'app/src/unrelated/Base.sol':'contract Base { function _afterSwap() internal { token.transfer(owner, 999); } }',
  });
  const result=await analyze({file:'app/src/Hook.sol',contract:'Hook',sources});
  const override=result.inheritedFindings.find(f=>f.group==='Swap fee override');
  assert.equal(override.file,'app/src/hook/Base.sol');
  assert.equal(override.first,4);
  assert.equal(override.possibleOverride,true);
  const mint=result.inheritedFindings.find(f=>f.group==='Mint instruction');
  assert.equal(mint.file,'app/src/hook/Common.sol');
  assert.equal(mint.possibleOverride,false);
  assert.deepEqual(mint.inheritedBy.map(item=>item.contract),['Hook','Base','Common']);
  assert.ok(result.inheritedFindings.some(f=>f.file==='app/src/other/Extra.sol'&&f.group==='Callback rejection path'));
  assert.equal(result.inheritedFindings.some(f=>f.detail.includes('999')||f.detail.includes(', 15')),false);
  await analyze({file:'app/src/Hook.sol',contract:'Hook',sources});
  assert.equal(loads.length,new Set(loads).size);
});

test('published remappings resolve exact source-unit names and missing imports never fall back to a basename',async()=>{
  const {analyze,sources}=sourceFixture({
    'src/Hook.sol':[
      'import "@fee/src/Base.sol" as Parent;',
      'contract Hook is Parent.Base {}',
    ].join('\n'),
    'lib/broad/src/Base.sol':'contract Base { function _beforeSwap() internal { token.transfer(owner, 25); } }',
    'lib/exact/Base.sol':'contract Base { function _beforeSwap() internal { token.transfer(treasury, 50); } }',
    'different/Base.sol':'contract Base { function _beforeSwap() internal { token.transfer(owner, 100); } }',
  });
  const input={file:'src/Hook.sol',contract:'Hook',sources};
  const missing=await analyze(input);
  assert.equal(missing.inheritedFindings.length,0);
  assert.deepEqual(missing.unresolvedParents,['src/Hook.sol:Hook → Parent.Base']);
  const result=await analyze({...input,remappings:[':@fee/=lib/broad/','src/:@fee/src/=lib/exact/']});
  assert.equal(result.inheritedFindings.length,1);
  assert.equal(result.inheritedFindings[0].file,'lib/exact/Base.sol');
  assert.match(result.inheritedFindings[0].detail,/treasury.*50/);
});

test('callback source paths distinguish settings, admission, points and counter changes from payment',()=>{
  const source=[
    'contract Hook {',
    '  function beforeSwap() external returns (bytes4, BeforeSwapDelta, uint24) {',
    '    require(whitelist[tx.origin]);',
    '    beforeSwapCount[key.toId()]++;',
    '    uint24 fee = defaultSettings.beforeSwapFeeOverride();',
    '    return (this.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, fee /* OVERRIDE_FEE_FLAG */);',
    '  }',
    '  function _afterSwap() internal {',
    '    _awardPoints(user, amount);',
    '    currency.take(poolManager, address(this), fee, false);',
    '  }',
    '}',
  ].join('\n');
  const byGroup=new Map(analyzeRoot(source,'Hook').findings.map(f=>[f.group,f]));
  assert.equal(byGroup.get('Callback check').first,3);
  assert.equal(byGroup.get('Callback counter update').first,4);
  assert.equal(byGroup.get('Points or reward call').economic,false);
  assert.match(byGroup.get('Currency withdrawal helper').detail,/destination expression is address\(this\).*amount expression is fee/);
  assert.equal(byGroup.get('Fee calculation or setting call').first,5);
  assert.equal(byGroup.has('Swap fee override'),false);
});

test('return prose uses whole uncommented expressions and preserves quoted text',()=>{
  const long='x'.repeat(240);
  const source=[
    'contract Hook {',
    '  function _beforeSwap() internal returns (bytes4, BeforeSwapDelta, uint24) {',
    '    return (BaseHook.beforeSwap.selector,',
    '      toBeforeSwapDelta(specifiedDelta, 0),',
    '      LPFeeLibrary.OVERRIDE_FEE_FLAG // source note mentions another fee',
    '    );',
    '  }',
    '  function beforeSwap() external returns (uint24) {',
    '    require(active, "https://example.org/a//b with  spaces");',
    '    return uint24('+long+') | LPFeeLibrary.OVERRIDE_FEE_FLAG;',
    '  }',
    '}',
  ].join('\n');
  const findings=analyzeRoot(source,'Hook').findings;
  const tuple=findings.find(f=>f.method==='_beforeSwap'&&f.group==='Swap fee override');
  assert.match(tuple.detail,/LPFeeLibrary\.OVERRIDE_FEE_FLAG \) with/);
  assert.doesNotMatch(tuple.detail,/source note/);
  assert.deepEqual([tuple.first,tuple.last],[3,6]);
  const longReturn=findings.find(f=>f.method==='beforeSwap'&&f.group==='Swap fee override');
  assert.match(longReturn.detail,/complete expression is at the cited source lines/);
  assert.doesNotMatch(longReturn.detail,/uint24\(/);
  assert.match(findings.find(f=>f.group==='Callback check').detail,/https:\/\/example.org\/a\/\/b with  spaces/);
});

test('callback claims trace gross quotes, explicit fee arithmetic and the selected currency',()=>{
  const source=[
    'contract Hook {',
    '  function _beforeSwap() internal { returnData = F.quoteGross(gross, _creatorFeeBps(buy), feeCarry[buy]); }',
    '  function _afterSwap() internal {',
    '    Currency output = zeroForOne ? key.currency1 : key.currency0;',
    '    uint128 feeAmount = uint128((uint128(outAmt) * FEE_BPS) / BPS_DENOM);',
    '    fee = (amt * cfg.feePips) / PIPS_DENOMINATOR;',
    '    POOL_MANAGER.take(output, treasury, feeAmount);',
    '    _sendFeesToStrategy(avaxReceived);',
    '  }',
    '}',
  ].join('\n');
  const findings=analyzeRoot(source,'Hook').findings;
  assert.match(findings.find(f=>f.group==='Callback amount quote').detail,/quoteGross.*feeCarry\[buy\]/);
  assert.match(findings.find(f=>f.group==='Callback currency selection').detail,/zeroForOne.*currency1.*currency0/);
  assert.deepEqual(findings.filter(f=>f.group==='Callback fee arithmetic').map(f=>f.first),[5,6]);
  assert.equal(findings.find(f=>f.group==='Currency withdrawal instruction').first,7);
  assert.equal(findings.find(f=>f.group==='Conversion or fee forwarding call').first,8);
});

test('a fee flag carried by a single-assignment local requires its definition and returned fee slot',()=>{
  const source=[
    'contract Hook {',
    '  function _beforeSwap() internal returns (bytes4, BeforeSwapDelta, uint24) {',
    '    uint24 feeWithFlag = LPFeeLibrary.OVERRIDE_FEE_FLAG | fee;',
    '    return (this.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, feeWithFlag);',
    '  }',
    '}',
  ].join('\n');
  const paths=analyzeRoot(source,'Hook').findings;
  assert.equal(paths.find(f=>f.group==='Fee override value').first,3);
  assert.equal(paths.find(f=>f.group==='Swap fee override').first,4);
  const modified=source.replace('return (','feeWithFlag = 0; return (');
  assert.equal(analyzeRoot(modified,'Hook').findings.some(f=>f.group==='Swap fee override'),false);
  const wrongSlot=source.replace('BeforeSwapDeltaLibrary.ZERO_DELTA, feeWithFlag','feeWithFlag, 0');
  assert.equal(analyzeRoot(wrongSlot,'Hook').findings.some(f=>f.group==='Swap fee override'),false);
});

test('source action claims include named return assignments, settlement helpers and state updates',()=>{
  const source=[
    'contract Hook {',
    '  mapping(uint256 => uint256) positionEpoch;',
    '  function beforeSwap() external returns (bytes4 selector, BeforeSwapDelta, uint24 lpFeeOverride) {',
    '    lpFeeOverride = _overrideFees(key, params.zeroForOne);',
    '  }',
    '  function _afterSwap() internal returns (bytes4, int128) {',
    '    uint256 paid = _score(key, quoteAmount, buyer);',
    '    return (this.afterSwap.selector, int128(paid));',
    '  }',
    '  function afterInitialize() external returns (bytes4) {',
    '    positionEpoch[0] = 1;',
    '    emit PoolStarted();',
    '    return this.afterInitialize.selector;',
    '  }',
    '}',
  ].join('\n');
  const methods=analyzeRoot(source,'Hook').findings;
  assert.match(methods.find(f=>f.group==='Named fee return assignment').detail,/_overrideFees\(key, params.zeroForOne\)/);
  assert.match(methods.find(f=>f.group==='Callback helper call'&&f.method==='_afterSwap').detail,/_score\(key, quoteAmount, buyer\)/);
  assert.equal(methods.find(f=>f.group==='Callback balance delta return').first,8);
  assert.equal(methods.find(f=>f.group==='Callback state update').first,11);
  assert.equal(methods.find(f=>f.group==='Callback event emission').first,12);
  assert.equal(methods.find(f=>f.group==='Callback selector return').first,13);
});

test('reviewed economic source notes require the exact root or a resolved ancestor',()=>{
  const file='src/EMADynamicFeeHook.sol';
  const sha256='ade7297e57ee17aac3bc462edc889490e116b22bcc26c2b792266be274135b93';
  const row={chainId:1,address:'0x'+'1'.repeat(40)};
  const code={compilationId:'example',sources:[{file,sha256}]};
  const [exact]=reviewedCallbackNotes(row,code,{file,sha256},['afterRemoveLiquidity']);
  assert.match(exact.claim.statement,/clears the saved liquidity-addition block/);
  assert.equal(exact.evidence.startLine,127);
  assert.equal(exact.evidence.endLine,133);
  const inheritedBy=[{file,sha256,contract:'Derived'},{file,sha256,contract:'Base'}];
  const shared=reviewedCallbackNotes(row,code,{file,sha256,inheritance:[{file,sha256,inheritedBy}]},['afterRemoveLiquidity']);
  assert.deepEqual(shared,[{evidence:{...exact.evidence,inheritedBy},claim:exact.claim}]);
  assert.deepEqual(reviewedCallbackNotes(row,code,{file:'src/Other.sol',sha256:'0'.repeat(64)},['afterRemoveLiquidity']),[]);
  assert.deepEqual(reviewedCallbackNotes(row,code,{file,sha256},['afterSwap']),[]);
});

test('Grove levy claims both cite the exact source span that defines the rate cap and denominator',()=>{
  const file='src/grove/GroveHook.sol';
  const sha256='1b8559a90d7a3320c1d57aee6f6ec996f8810ab22009b453579a7af7a7e5c862';
  const row={chainId:1,address:'0x00ed436dd2d64f2afc7e2c4dd7e141ee386d40cc'};
  const match={status:'exact-runtime-match',compilationId:'example',qualifiedName:file+':GroveHook'};
  const code={compilationId:match.compilationId,sources:[{file,sha256}]};
  const permissions=['beforeSwap','afterSwap','beforeSwapReturnDelta','afterSwapReturnDelta'];
  const research=launchSourceAccounting(row,match,code,permissions);
  const constants=research.provenance.find(proof=>proof.id==='grove-location-constants');
  assert.deepEqual([constants.file,constants.sourceSha256,constants.startLine,constants.endLine],[file,sha256,49,52]);
  for(const claimId of ['grove-source-registration','grove-source-charge']){
    assert.ok(research.claims.find(claim=>claim.id===claimId).provenanceIds.includes(constants.id));
  }
});
