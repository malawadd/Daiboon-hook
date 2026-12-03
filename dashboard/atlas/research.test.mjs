import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { buildDossier, buildDossiers, bundledEvidence } from './research.mjs';
import { buildEconomicCases } from './research-economic-cases.mjs';
import { compareCompilerImmutableRuntime } from './research-compiler-peers.mjs';
import { readExplorerHtml } from './research-explorer-html.mjs';
import economicCases from './research-economics-cases.json' with { type:'json' };

const inkOutput='0x26b86c03bd6576b8661d53a48d70faf8c85b8044';
const ethCreator='0x39e18a77d8458e39db4710e1d52f49e1724b6145';
const aegis='0xe449e013004db4a5681e9622ca10c5ba0ea610cc';
const flaunch='0x23321f11a6d44fd1ab790044fdfde5758c902fdc';
const clankerV4='0xb429d62f8f3bffb98cdb9569533ea23bf0ba28cc';
const clankerV5='0x5e320ea6278107968c119942e57d876c5f922acc';
const ethPeer='0x26503d6f0adc770b2d0f822cafd3957e6991a145';
const dossier=(chainId,address,evidence=bundledEvidence)=>buildDossier({chainId,address},evidence);

test('a family runtime match preserves metadata and only accepts consistent compiler-documented words',()=>{
  const immutable='11'.repeat(32),replacement='22'.repeat(32),references={constructorValue:[{start:1,length:32},{start:34,length:32}]};
  const code=(first,second,end='aabb')=>'0xaa'+first+'bb'+second+end;
  const anchor=code(immutable,immutable),values={constructorValue:'0x'+immutable};
  assert.equal(compareCompilerImmutableRuntime(anchor,code(replacement,replacement),references,values).unmaskedBytes,4);
  assert.equal(compareCompilerImmutableRuntime(anchor,code(replacement,immutable),references,values),null);
  assert.equal(compareCompilerImmutableRuntime(anchor,code(replacement,replacement,'aaee'),references,values),null);
});

test('explorer HTML source requires an exact publication marker and matching runtime bytes',()=>{
  const source='pragma solidity ^0.8.0;\ncontract Verifiable { function fee() external pure returns (uint256) { return 0; } }';
  const editor=JSON.stringify({language:'Solidity',sources:{'src/Verifiable.sol':{content:source}}}).replaceAll('\\','\\\\').replaceAll('"','\\"');
  const bytecode='60'.repeat(120),runtime={codeSize:120,bytecodeSha256:createHash('sha256').update(Buffer.from(bytecode,'hex')).digest('hex')};
  const html="<strong>Source Code Verified</strong><h6>Contract Name</h6><h4>Verifiable</h4>v0.8.26+commit.8a97fa7a<div>" + bytecode
    + "</div><script>var editor_contractJsonData = '" + editor + "';</script>";
  const result=readExplorerHtml(html,runtime);
  assert.equal(result.status,'html-exact-source-matches-pinned-runtime');
  assert.deepEqual(result.files,[['src/Verifiable.sol',source]]);
  assert.equal(readExplorerHtml(html+'Similar Match:',runtime).status,'html-similar-source-report');
  assert.equal(readExplorerHtml(html,{...runtime,bytecodeSha256:'a'.repeat(64)}).status,'html-verified-runtime-unconfirmed');
});

test('the selected LimitOrder rate needs complete same-block protocol fee evidence for LP decomposition',()=>{
  const id='130:0x2016c0e4f8bb1d6fea777dc791be919e2eda40c0';
  const clean=buildEconomicCases(id,economicCases);
  assert.equal(clean.cases[0].flows[0].role,'Core LP fee rate');
  const altered=structuredClone(economicCases);
  altered.deployments[id].protocolHistory.logs.push({logIndex:'0x2'});
  assert.equal(buildEconomicCases(id,altered).cases[0].flows[0].role,'Total core fee rate');
});

test('Ink fee charge reconciles the exact output token transfers and keeps the split unattributed',()=>{
  const {cases,engineering,economics}=dossier(57073,inkOutput);
  assert.deepEqual(engineering.permissions,['afterSwap','afterSwapReturnDelta']);
  const [trade,route]=cases;
  assert.equal(trade.txHash,'0x29a6c0d0d5dd31bf172c73635fd87f491eb65e32642f5c38cb2be0125c1866ab');
  assert.deepEqual(trade.logs.map(log=>log.logIndex),[110,111,112,113]);
  assert.equal(trade.logs[0].decoded.feePips,0);
  assert.equal(trade.logs[0].decoded.amount0,'432471106771278');
  const [zero,charge,custody,splitA,splitB]=trade.flows;
  assert.equal(zero.stage,'zero');
  assert.equal(charge.amountRaw,'1081177766928');
  assert.equal(charge.recipient,inkOutput);
  assert.equal(custody.stage,'retained');
  assert.equal(splitA.amountRaw,'540588883464');
  assert.equal(splitA.amountRaw,splitB.amountRaw);
  assert.equal(splitA.beneficiary,null);
  assert.equal(splitB.beneficiary,null);
  assert.equal(route.txHash,'0x3e2720cf4ceb86f4474c9da537fbc37593d8f7c41bff0e7662762cb020bc35f6');
  assert.equal(route.flows.length,8);
  assert.equal(new Set(route.flows.map(flow=>flow.poolId)).size,8);
  assert.equal(economics.rewardFlows.some(flow=>['claim','transfer'].includes(flow.stage)),false);
});

test('a modified Ink fee transfer is rejected instead of retaining a false charge',()=>{
  const draft=structuredClone(bundledEvidence);
  const target=draft.deployments['57073:'+inkOutput].receipts.inkSwap.receipt;
  target.logs.find(log=>Number(log.logIndex)===111).data='0x'+'0'.repeat(64);
  assert.equal(dossier(57073,inkOutput,draft).cases.length,0);
});

test('Ethereum zero fee ties the receipt to state and retains the native swap transfer separately',()=>{
  const {cases,state,engineering}=dossier(1,ethCreator);
  const [sell,buy]=cases;
  assert.equal(engineering.sourceStatus,'explorer-partial-verification');
  assert.equal(state.reads.find(row=>row.name==='creatorFeeBps()').value,'0');
  assert.equal(state.reads.find(row=>row.name==='creatorFeeBps()').blockHash,sell.blockHash);
  assert.equal(sell.logs[1].event,'CreatorFeeTaken');
  assert.equal(sell.flows[0].amountRaw,'0');
  assert.equal(sell.traces[0].amountRaw,'1460126958886708947');
  assert.notEqual(sell.traces[0].to.toLowerCase(),sell.flows[0].beneficiary);
  assert.equal(buy.flows.length,0);
});

test('matching runtime can reuse source while deployment reads provide creator and fee identity',()=>{
  const [reference,peer]=buildDossiers([ethCreator,ethPeer].map(address=>({chainId:1,address})));
  assert.equal(reference.state.runtime.bytecodeSha256,peer.state.runtime.bytecodeSha256);
  assert.equal(peer.engineering.sourceStatus,'exact-runtime-peer');
  assert.equal(peer.state.reads.find(row=>row.name==='creatorFeeBps()').value,'0');
  assert.notEqual(peer.state.reads.find(row=>row.name==='creator()').value,reference.state.reads.find(row=>row.name==='creator()').value);
  assert.equal(peer.economics.rewardFlows.length,0);
  assert.equal(peer.review.required,true);
});

test('Aegis pool configuration does not conflate a dynamic LP fee with a callback charge',()=>{
  const {cases,state,relationships}=dossier(57073,aegis);
  const [example]=cases;
  assert.equal(example.logs[0].decoded.feePips,2091);
  assert.equal(example.logs[1].decoded.baseFeePips,1500);
  assert.equal(example.logs[1].decoded.surgeFeePips,591);
  assert.equal(state.reads.find(row=>row.name==='hookFeePpm(bytes32)').value,'0');
  assert.deepEqual(example.flows.map(flow=>flow.stage),['zero']);
  assert.ok(relationships.find(edge=>edge.type==='depends-on'&&edge.label==='AEGIS_ENGINE'));
});

test('Base receipts separate a Clanker transfer from escrow credit and Flaunch allocation',()=>{
  const v4=dossier(8453,clankerV4);
  const payment=v4.economics.rewardFlows.find(flow=>flow.stage==='transfer');
  assert.equal(payment.amount,'0.001996007984035712');
  assert.equal(payment.assetSymbol,'WETH');
  assert.match(payment.scope,/Hook-aggregate/);
  assert.deepEqual(payment.logIndexes,[13,14]);
  assert.equal(v4.provenance.find(row=>row.id==='source').sourceExcerpts.length,6);
  const v5=dossier(8453,clankerV5);
  assert.ok(v5.economics.rewardFlows.some(flow=>flow.stage==='escrow-credit'&&flow.role==='creator'));
  assert.ok(v5.economics.rewardFlows.some(flow=>flow.stage==='claim'&&flow.role==='unallocated'));
  assert.ok(v5.economics.rewardFlows.some(flow=>flow.stage==='escrow-credit'&&flow.role==='burn'));
  assert.ok(!v5.economics.rewardFlows.some(flow=>flow.stage==='transfer'&&flow.assetSymbol==='ETH'));
  const launch=dossier(8453,flaunch);
  const april=launch.cases.find(c=>c.txHash.startsWith('0x76c432a8'));
  assert.ok(april.flows.some(flow=>flow.stage==='allocation'&&flow.role==='bid wall'));
  assert.ok(april.flows.some(flow=>flow.stage==='zero'&&flow.role==='protocol allocation'));
  assert.ok(april.flows.every(flow=>flow.stage!=='transfer'));
  const reinvestment=april.flows.find(flow=>flow.stage==='reinvestment');
  assert.equal(reinvestment.distributionTotalRaw,'6805397716229233');
  assert.equal(reinvestment.distributionSharePercent,'20');
  assert.equal(reinvestment.amountRaw,'1361079543245847');
  assert.equal(reinvestment.recipient,'0x498581ff718922c3f8e6a244956af099b2652b2b');
  assert.deepEqual(reinvestment.logIndexes,[30,31,33,34,35,37,38,39]);
  assert.match(reinvestment.formula,/6987400124570696.*5626320581324849/);
  assert.deepEqual(april.flows.find(flow=>flow.role==='creator').logIndexes,[28,29,39]);
  const december=launch.cases.find(c=>c.txHash.startsWith('0x98207989'));
  assert.equal(december.flows.find(flow=>flow.role==='creator').distributionSharePercent,'90');
  assert.deepEqual(december.flows.find(flow=>flow.role==='project protocol').logIndexes,[22,23,24]);
});

test('an identity-only record keeps revenue unknown and material review pending',()=>{
  const basic=dossier(1,'0x0000000000000000000000000000000000004080');
  assert.deepEqual(basic.engineering.permissions,['beforeSwap']);
  assert.equal(basic.dimensions.sourceStatus,'source-unchecked');
  assert.equal(basic.economics.rewardFlows.length,0);
  assert.equal(basic.review.status,'pending-independent-review');
  assert.equal(basic.review.required,false);
  for(const entry of [basic,dossier(57073,inkOutput),dossier(1,ethCreator),dossier(8453,clankerV5),dossier(8453,flaunch)]) {
    const references=new Set(entry.provenance.map(item=>item.id));
    const cases=new Set(entry.cases.map(item=>item.id));
    assert.ok(entry.claims.every(claim=>claim.provenanceIds.every(id=>references.has(id))&&claim.caseIds.every(id=>cases.has(id))));
  }
});

test('supplemental Clanker factory claims retain both exact WETH transfers',()=>{
  const record=dossier(8453,'0xd60d6b218116cfd801e28f78d011a203d2b068cc');
  const transfers=record.economics.rewardFlows.filter(flow=>flow.stage==='transfer');
  assert.deepEqual(transfers.map(flow=>[flow.assetSymbol,flow.amountRaw]),
    [['WETH','51237905971'],['WETH','2153101231565']]);
  assert.ok(transfers.every(flow=>flow.scope.startsWith('Hook-aggregate claim')));
  assert.ok(record.provenance.some(item=>item.id==='base-adapter-supplement'));
});

test('a proxy binds slot and implementation runtime to the exact saved bytecode and block',()=>{
  const chainId=1,address='0x0000113dcf4add69999fad8f20f2b63f979bfcc0',id=chainId+':'+address;
  const blockHash='0x'+'01'.repeat(32), bytecodeSha256='03'.repeat(32);
  const target='0x'+'04'.repeat(20);
  const implementationSlot='0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
  const observations={deployments:{[id]:{runtime:{status:'observed',blockNumber:10,blockHash,bytecodeSha256}}}};
  const source={status:'implementation-source-unavailable',files:[],url:null};
  const runtimeHash=createHash('sha256').update(Buffer.from('1234','hex')).digest('hex');
  const proxy={status:'implementation-pinned',blockNumber:10,blockHash,proxyBytecodeSha256:bytecodeSha256,
    implementation:target,slots:{implementation:{slot:implementationSlot,raw:'0x'+'00'.repeat(12)+target.slice(2)}},
    source,implementationRuntime:{bytecode:'0x1234',codeSize:2,sha256:runtimeHash}};
  const withProxy=entry=>buildDossier({chainId,address},undefined,{observations,proxyEvidence:{deployments:{[id]:entry}}});
  const accepted=withProxy(proxy);
  assert.equal(accepted.state.proxy.implementation,target);
  assert.ok(accepted.claims.some(claim=>claim.id==='proxy-link'));
  assert.equal(accepted.economics.rewardFlows.length,0);
  assert.equal(withProxy({...proxy,blockHash:'0x'+'02'.repeat(32)}).state.proxy,null);
  assert.equal(withProxy({...proxy,slots:{implementation:{...proxy.slots.implementation,slot:'0x'+'00'.repeat(32)}}}).state.proxy,null);
  assert.equal(withProxy({...proxy,implementationRuntime:{...proxy.implementationRuntime,bytecode:'0x5678'}}).state.proxy,null);
});

test('Strategy Fee Hook source separates allowance, delivery and mixed raw units',()=>{
  const chainId=43114,address='0x28386dbfdc3e7d1877fac9c437da681a0b734044',id=chainId+':'+address;
  const compilationId='b53ccd7e-5e15-4899-9874-2a4b10692755',file='contracts/StrategyFeeHook.sol';
  const sha256='37752a75155709beb7ae1fba4c5df3b2cd2e94c2ba28284bfa2205ed7e3da077';
  const match={status:'runtime-match',qualifiedName:file+':StrategyFeeHook',contractName:'StrategyFeeHook',compilationId};
  const dossier=digest=>buildDossier({chainId,address},undefined,{
    sourceExport:{positiveMatches:{[id]:match}},
    codeIndex:{byDeployment:{[id]:compilationId},byCompilation:{[compilationId]:{sources:[{file,sha256:digest,bytes:9186}]}}},
  });
  const supported=dossier(sha256);
  assert.equal(supported.economics.rewardFlows.length,0);
  assert.match(supported.economics.summary,/ERC-20 branch grants an allowance/);
  assert.match(supported.claims.find(c=>c.id==='strategy-source-units').statement,/mix units from different currencies/);
  const provenance=supported.provenance.find(p=>p.id==='strategy-forwarding-branch');
  assert.deepEqual([provenance.sourceSha256,provenance.startLine,provenance.endLine],[sha256,239,254]);
  assert.equal(dossier('0'.repeat(64)).claims.some(c=>c.id==='strategy-source-forwarding'),false);
});

test('authored dossiers retain enabled source paths beyond the initial seven findings',()=>{
  const chainId=43114,address='0x28386dbfdc3e7d1877fac9c437da681a0b734044',id=chainId+':'+address;
  const compilationId='strategy-evidence-paths',file='contracts/StrategyFeeHook.sol';
  const sha256='37752a75155709beb7ae1fba4c5df3b2cd2e94c2ba28284bfa2205ed7e3da077';
  const qualifiedName=file+':StrategyFeeHook';
  const sourceExport={positiveMatches:{[id]:{status:'runtime-match',qualifiedName,contractName:'StrategyFeeHook',compilationId}}};
  const codeIndex={byDeployment:{[id]:compilationId},byCompilation:{[compilationId]:{sources:[{file,sha256,bytes:9000}]}}};
  const findings=Array.from({length:12},(_,i)=>({group:'Callback fee arithmetic',detail:'Fee branch '+i,
    callback:'afterSwap',method:'_afterSwap',first:110+i,last:110+i,economic:true}));
  const disabled={...findings[0],detail:'Disabled callback',callback:'beforeSwap'};
  const contractPaths={byCompilation:{[compilationId]:{qualifiedName,contract:'StrategyFeeHook',file,sha256,
    findings:[...findings,findings[0],disabled]}}};
  const result=buildDossier({chainId,address},undefined,{sourceExport,codeIndex,contractPaths});
  const paths=result.claims.filter(item=>item.id.startsWith('contract-path-'));
  assert.equal(paths.length,12);
  assert.ok(paths.every(item=>result.provenance.some(proof=>proof.id===item.id)));
  assert.match(result.economics.summary,/ERC-20 branch grants an allowance/);
  assert.equal(result.claims.at(-1).statement,'Fee branch 11');
});

test('Spot claim issuance and redeemed custody do not imply new liquidity',()=>{
  const id='130:0x88c9ff9fc0b22cca42265d3f1d1c2c39e41cdacc';
  const [charge,custody]=buildEconomicCases(id,economicCases).cases;
  assert.equal(charge.flows[0].amountRaw,'361133742152');
  assert.deepEqual(custody.flows.map(flow=>[flow.stage,flow.amountRaw]),
    [['retained','3531224005256'],['retained','394571067053022620'],['zero','0']]);
  const altered=structuredClone(economicCases);
  altered.deployments[id].custodyReceipt.receipt.logs.find(log=>Number(log.logIndex)===77).data='0x'+'00'.repeat(95)+'01';
  assert.equal(buildEconomicCases(id,altered).cases.length,1);
});

test('Glue actual delivery requires a matching token transfer',()=>{
  const id='480:0x03d482cb3ff339c2d29736818d0f72c66dd6a040';
  const [receipt]=buildEconomicCases(id,economicCases).cases;
  assert.deepEqual(receipt.flows.filter(flow=>flow.role==='Purchased tokens delivered directly')
    .map(flow=>[flow.assetSymbol,flow.amountRaw]),[['WLD','871901102415'],['WLD','127857511864889']]);
  const altered=structuredClone(economicCases);
  altered.deployments[id].receipt.receipt.logs.find(log=>Number(log.logIndex)===25).topics[2]='0x'+'00'.repeat(32);
  assert.equal(buildEconomicCases(id,altered),null);
});

test('limit-order core fee rate matches the historical directional fee setting',()=>{
  const id='130:0x2016c0e4f8bb1d6fea777dc791be919e2eda40c0';
  const [receipt]=buildEconomicCases(id,economicCases).cases;
  assert.equal(receipt.flows[0].rateValue,'670');
  assert.equal(receipt.flows[0].amountRaw,null);
  const altered=structuredClone(economicCases);
  const state=altered.deployments[id].config.reads[0];
  state.result='0x'+(BigInt(state.result)|(1n<<184n)).toString(16).padStart(64,'0');
  assert.equal(buildEconomicCases(id,altered),null);
});
