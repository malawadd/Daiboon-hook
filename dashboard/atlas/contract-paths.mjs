import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join,posix,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import parser from '@solidity-parser/parser';
import { writeArtifact } from './archive.mjs';

const callback=/^_?(before|after)(Swap|Initialize|AddLiquidity|RemoveLiquidity|Donate)$/;
const groups=new Map(Object.entries({
  safeTransfer:'Token transfer',transfer:'Token transfer',transferFrom:'Token transfer from an account',safeTransferFrom:'Token transfer from an account',
  take:'Currency withdrawal instruction',mint:'Mint instruction',settleFor:'Account settlement instruction',
  updateDynamicLPFee:'Pool fee update',modifyLiquidity:'Liquidity update',donate:'Pool donation',
  latestRoundData:'Reference price read',getSlot0:'Pool state read',
}));
const amountGroups=new Set(['Token transfer','Token transfer from an account','Currency withdrawal instruction','Account settlement instruction','Mint instruction','Pool fee update','Pool donation']);
const managerCalls=new Set(['take','settleFor','modifyLiquidity','donate','mint','updateDynamicLPFee']);
const usableKinds=new Set(['contract','abstract','interface']);
const feeCalls=/^_?(?:(get|set|compute|calculate|apply|update)(DynamicLP|LP|Hook|Swap)?Fee|beforeSwapFeeOverride)$/;
const rewardCalls=/^_?(award(Points|Rewards)|mintPoints|creditPoints)$/;
const gateCalls=/^_?(checkBlackListed|checkAllowListed|checkPermission|checkWhitelist)$/;
const feeQuotes=new Set(['quoteGross','quoteNet']);
const conversionCalls=/^_?(?:swapTo(?:Avax|Native|Weth)|sendFeesToStrategy)$/i;
const assetHelpers=new Set(['_deposit','_withdraw']);
const deltaBuilders=new Set(['toBeforeSwapDelta','toBalanceDelta']);
const currencySelection=/^(feeCurrency|outputCurrency|output|feeToken|chargeCurrency)$/i;
const economicHelpers=/(fee|tax|levy|royalt|charge|score|settle|take|quote|deposit|withdraw|swap|distribut)/i;
const feeResults=/^(fee|feeAmount|hookFee|protocolFee|creatorFee|actualFee|collectedFee|lpFee|totalFee|scaledProtocolFee|protocolFeeAmount|unspecifiedDelta)$/i;
const arithmeticOperators=new Set(['+','-','*','/','%']);
const assignmentOperators=new Set(['=','+=','-=','*=','/=','%=','|=','&=','^=','<<=','>>=']);
const unimplemented=/\b(HookNotImplemented|CallbackNotImplemented|NotImplemented)\b/;
const managerNamed=value=>/pool_?manager|^manager$/i.test(value);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const sourceTokens=/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|(?:\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|\s)+/g;
const short=(expression,fallback)=>expression.length<=220?expression:fallback;

function contractDeclarations(text){
  const snippet=node=>text.slice(node.range[0],node.range[1]+1).replace(sourceTokens,
    token=>token.startsWith('"')||token.startsWith("'")?token:' ').trim();
  const children=parser.parse(text,{range:true,loc:true}).children;
  const imports=children.filter(node=>node.type==='ImportDirective')
    .map(({path,unitAlias,symbolAliases})=>({path,unitAlias,symbolAliases}));
  const declarations=children.filter(node=>node.type==='ContractDefinition'&&usableKinds.has(node.kind))
    .map(node=>analyzeDeclaration(node,snippet));
  return {imports,declarations};
}

function containsFlag(expression){
  let found=false;
  parser.visit(expression,{
    MemberAccess:node=>{if(node.memberName==='OVERRIDE_FEE_FLAG')found=true;},
    Identifier:node=>{if(node.name==='OVERRIDE_FEE_FLAG')found=true;},
  });
  return found;
}

function localOverrideValues(body){
  const aliases=new Map(body.statements.flatMap(node=>node.type==='VariableDeclarationStatement'&&node.variables.length===1&&
    node.variables[0]?.name&&node.initialValue&&containsFlag(node.initialValue)?[[node.variables[0].name,node]]:[]));
  if(!aliases.size)return aliases;
  parser.visit(body,{
    InlineAssemblyStatement(){aliases.clear();},
    VariableDeclarationStatement(node){
      for(const variable of node.variables)if(aliases.has(variable?.name)&&aliases.get(variable.name)!==node)aliases.delete(variable.name);
    },
    BinaryOperation(node){
      if(node.left.type==='Identifier'&&assignmentOperators.has(node.operator))aliases.delete(node.left.name);
    },
    UnaryOperation(node){
      if(node.subExpression.type==='Identifier'&&['++','--','delete'].includes(node.operator))aliases.delete(node.subExpression.name);
    },
  });
  return aliases;
}

function analyzeDeclaration(declaration,snippet){
  const methods=declaration.subNodes.filter(node=>node.type==='FunctionDefinition'&&node.name);
  const storageNames=new Set(declaration.subNodes.filter(node=>node.type==='StateVariableDeclaration').flatMap(node=>
    node.variables.map(variable=>variable.name)));
  const findings=[],localCallbacks=[];
  for(const fn of methods.filter(node=>node.body)){
    const fnName=fn.name,cb=callback.test(fnName);
    const aliases=cb?localOverrideValues(fn.body):null;
    const before=fnName==='beforeSwap'||fnName==='_beforeSwap';
    const namedFee=before?fn.returnParameters?.[2]?.name:null;
    const localNames=new Set([...fn.parameters,...(fn.returnParameters??[])].map(parameter=>parameter.name));
    if(cb&&storageNames.size)parser.visit(fn.body,{VariableDeclarationStatement(node){
      for(const variable of node.variables)if(variable?.name)localNames.add(variable.name);
    }});
    const record=(node,group,detail,economic=false)=>findings.push({group,detail,economic,method:fnName,
      arity:fn.parameters.length,visibility:fn.visibility,callback:cb?fnName.replace(/^_/,''):null,
      first:node.loc.start.line,last:node.loc.end.line});
    const feeAssignment=(node,name,value)=>{
      if(!cb||!value||(!feeResults.test(name)&&name!=='reserved'))return;
      let calculation=false;
      parser.visit(value,{BinaryOperation:part=>{if(arithmeticOperators.has(part.operator))calculation=true;}});
      if(!calculation)return;
      const expression=snippet(value);
      if(name==='reserved'&&!/\b(?:fee|FEE_[A-Z_]+|BPS)\b/i.test(expression))return;
      record(node,'Callback fee arithmetic',fnName+' calculates '+name+' as '+short(expression,'shown at the cited source lines')+'.',true);
    };
    const ordinaryBody=snippet(fn.body);
    if(cb)localCallbacks.push({method:fnName,arity:fn.parameters.length,visibility:fn.visibility,
      first:fn.loc.start.line,last:fn.loc.end.line,scaffold:fn.body.statements.length===1&&ordinaryBody.includes('revert')&&unimplemented.test(ordinaryBody),
      hasStatements:Boolean(fn.body.statements.length)});
    for(const modifier of fn.modifiers??[]){
      if(/^(only|requiresRole|auth$)/i.test(modifier.name))
        record(modifier,'Declared access control',fnName+' declares the modifier '+short(snippet(modifier),modifier.name)+'.');
    }
    parser.visit(fn.body,{
      FunctionCall(node){
        const access=node.expression;
        const named=access.type==='Identifier'?access.name:access.memberName;
        if(cb){
          const called=short(snippet(node),named);
          if(feeCalls.test(named))record(node,'Fee calculation or setting call',fnName+' contains the call '+called+'.',true);
          else if(feeQuotes.has(named))record(node,'Callback amount quote',fnName+' contains the call '+called+'.',true);
          else if(conversionCalls.test(named))record(node,'Conversion or fee forwarding call',fnName+' contains the call '+called+'.',true);
          else if(assetHelpers.has(named))record(node,'Asset helper call',fnName+' contains the call '+called+'.',true);
          else if(named==='_takeFee')record(node,'Fee collection helper',fnName+' contains the call '+called+'.',true);
          else if(deltaBuilders.has(named))record(node,'Callback delta expression',fnName+' constructs a delta with '+called+'.',true);
          else if(rewardCalls.test(named))record(node,'Points or reward call',fnName+' contains the call '+called+'.');
          else if(gateCalls.test(named)||access.type==='Identifier'&&['require','assert'].includes(named))
            record(node,'Callback check',fnName+' contains the check '+called+'.');
          else if(access.type==='Identifier'&&/^_[A-Za-z]/.test(named))
            record(node,'Callback helper call',fnName+' invokes '+called+'.',economicHelpers.test(named));
        }
        if(access.type!=='MemberAccess')return;
        const method=access.memberName,group=groups.get(method);
        if(!group)return;
        const receiver=snippet(access.expression),args=node.arguments.map(snippet);
        const call=short(snippet(node),method);
        const argument=index=>short(args.at(index),'shown at the cited source lines');
        // Overloaded functions and unrelated token standards share these names.
        // Only interpret Uniswap-specific arguments for expressions naming a PoolManager.
        const currencyHelper=method==='take'&&!managerNamed(receiver)&&args.length===4&&managerNamed(args[0]);
        if(currencyHelper){
          record(node,'Currency withdrawal helper',fnName+' contains the call '+call+
            '. The destination expression is '+argument(1)+' and the amount expression is '+argument(2)+'.',true);
          return;
        }
        if(managerCalls.has(method)&&!managerNamed(receiver))return;
        if(['transfer','safeTransfer'].includes(method)&&args.length!==2)return;
        if(['transferFrom','safeTransferFrom'].includes(method)&&args.length!==3)return;
        let interpretation='';
        if(['transfer','safeTransfer','transferFrom','safeTransferFrom'].includes(method))interpretation=' The destination expression is '+argument(-2)+' and the amount expression is '+argument(-1)+'.';
        if(method==='take'&&args.length===3)interpretation=' The currency is '+argument(0)+', the immediate destination is '+argument(1)+', and the amount expression is '+argument(2)+'.';
        if(method==='mint'&&args.length===3)interpretation=' The destination expression is '+argument(0)+', the identifier is '+argument(1)+', and the amount expression is '+argument(2)+'.';
        if(method==='updateDynamicLPFee'&&args.length===2)interpretation=' The fee expression passed for the selected pool is '+argument(1)+'.';
        record(node,group,fnName+' contains the call '+call+'.'+interpretation,amountGroups.has(group));
      },
      VariableDeclarationStatement(node){
        if(node.variables.length===1)feeAssignment(node,node.variables[0]?.name,node.initialValue);
        if(cb&&node.initialValue?.type==='Conditional'){
          const currency=node.variables.find(variable=>currencySelection.test(variable?.name));
          if(currency)record(node,'Callback currency selection',fnName+' selects '+currency.name+' using '+
            short(snippet(node.initialValue),'the condition at the cited source lines')+'.',true);
        }
      },
      BinaryOperation(node){
        if(node.operator==='='&&node.left.type==='Identifier')feeAssignment(node,node.left.name,node.right);
        if(cb&&assignmentOperators.has(node.operator)){
          let target=node.left;
          while(target.type==='IndexAccess'||target.type==='MemberAccess')target=target.base??target.expression;
          if(target.type!=='Identifier')return;
          const expression=snippet(node);
          if(namedFee&&target.name===namedFee)record(node,'Named fee return assignment',fnName+' fills the named fee return using '+
            short(expression,'the assignment at the cited source lines')+'.',true);
          else if(storageNames.has(target.name)&&!localNames.has(target.name))record(node,'Callback state update',
            fnName+' updates '+target.name+' through '+short(expression,'the assignment at the cited source lines')+'.');
        }
      },
      IfStatement(node){
        if(!cb)return;
        const condition=snippet(node.condition);
        if(/\b(?:amountSpecified|zeroForOne|wrapZeroForOne|isFeePool)\b/.test(condition))
          record(node.condition,'Callback routing condition',fnName+' checks '+short(condition,'the condition at the cited source lines')+'.');
      },
      ReturnStatement(node){
        if(!cb||!node.expression)return;
        const tuple=node.expression.type==='TupleExpression'?node.expression.components:[];
        if(tuple[1]){
          const delta=snippet(tuple[1]);
          const zero=/^(?:0|(?:\w+\.)?ZERO_DELTA|(?:BalanceDelta\.wrap|toBeforeSwapDelta|toBalanceDelta)\(\s*0\s*,?\s*0?\s*\))$/.test(delta);
          record(tuple[1],zero?'Zero callback delta return':'Callback balance delta return',
            fnName+' returns the balance delta expression '+short(delta,'at the cited source lines')+'.',!zero);
        }else if(node.expression.type==='MemberAccess'&&node.expression.memberName==='selector'){
          record(node,'Callback selector return',fnName+' returns '+snippet(node.expression)+' on this source path.');
        }
        if(!before)return;
        const part=node.expression.type==='TupleExpression'?node.expression.components.at(-1):node.expression;
        if(!part)return;
        if(containsFlag(part)){
          const expression=snippet(node.expression);
          const explanation=expression.length<=220?'returns '+expression+' with the LP-fee override flag.':
            'returns a value that includes the LP-fee override flag. The complete expression is at the cited source lines.';
          record(node,'Swap fee override',fnName+' '+explanation,true);
          return;
        }
        if(part.type==='Identifier'&&aliases.has(part.name)){
          const declaration=aliases.get(part.name);
          if(declaration.range[0]>=node.range[0])return;
          record(declaration,'Fee override value',fnName+' defines '+part.name+' with '+
            short(snippet(declaration.initialValue),'the LP-fee override flag')+'.',true);
          record(node,'Swap fee override',fnName+' returns '+part.name+' from that local LP-fee override expression.',true);
        }else if(tuple.length===3&&!(part.type==='NumberLiteral'&&part.number==='0')){
          record(part,'Callback fee return word',fnName+' supplies '+short(snippet(part),'the expression at the cited source lines')+
            ' as its fee return word.',true);
        }
      },
      EmitStatement(node){
        if(cb)record(node,'Callback event emission',fnName+' contains the event emission '+
          short(snippet(node.eventCall),'at the cited source lines')+'.');
      },
      UnaryOperation(node){
        const target=node.subExpression;
        if(cb&&node.operator==='++'&&target.type==='IndexAccess'&&/Count$/.test(target.base.name??''))
          record(node,'Callback counter update',fnName+' increments '+short(snippet(target),target.base.name)+'.');
      },
      RevertStatement(node){
        if(!cb)return;
        const expression=snippet(node);
        if(!unimplemented.test(expression))record(node,'Callback rejection path',fnName+' contains '+
          short('the rejection '+expression.replace(/;$/,''),'a rejection branch')+'.');
      },
    });
  }
  findings.sort((a,b)=>Number(Boolean(b.callback))-Number(Boolean(a.callback))||Number(b.economic)-Number(a.economic)||a.first-b.first);
  const unique=[];
  for(const item of findings)if(!unique.some(previous=>previous.method===item.method&&previous.group===item.group&&previous.detail===item.detail))unique.push(item);
  return {contract:declaration.name,kind:declaration.kind,parents:declaration.baseContracts.map(parent=>parent.baseName.namePath),
    findings:unique,localCallbacks,methods:methods.filter(method=>method.visibility!=='private')
      .map(method=>method.name+'/'+method.parameters.length)};
}

export function analyzeRoot(text,contract){
  return contractDeclarations(text).declarations.find(unit=>unit.kind==='contract'&&unit.contract===contract)??null;
}

function importTarget(file,path,remappings){
  const unit=/^\.\.?\//.test(path)?posix.join(posix.dirname(file),path):path;
  let match;
  for(const row of remappings){
    if(typeof row!=='string')continue;
    const equal=row.indexOf('=');
    if(equal<1)continue;
    const source=row.slice(0,equal),colon=source.indexOf(':');
    const context=colon<0?'':source.slice(0,colon),prefix=source.slice(colon+1);
    if(!prefix||!file.startsWith(context)||!unit.startsWith(prefix))continue;
    if(!match||context.length>match.context.length||context.length===match.context.length&&prefix.length>=match.prefix.length)
      match={context,prefix,target:row.slice(equal+1)};
  }
  return match?match.target+unit.slice(match.prefix.length):unit;
}

const keyOf=({file,contract})=>file+':'+contract;

export function createCompilationAnalyzer(load){
  const parsed=new Map();
  const loadUnit=file=>{
    if(!parsed.has(file.sha256))parsed.set(file.sha256,load(file,contractDeclarations));
    return parsed.get(file.sha256);
  };
  return async function analyzeCompilation({file,contract,sources,remappings=[]}){
    // Conflicting archives for the same source-unit name cannot supply an inheritance witness.
    const refs=new Map();
    for(const ref of sources){
      if(!refs.has(ref.file))refs.set(ref.file,ref);
      else if(refs.get(ref.file)?.sha256!==ref.sha256)refs.set(ref.file,null);
    }
    const rootRef=refs.get(file);
    if(!rootRef)return null;
    const locate=async(file,name,seen)=>{
      const identity=file+':'+name;
      if(seen.has(identity)||!refs.get(file))return [];
      seen.add(identity);
      const unit=await loadUnit(refs.get(file)).catch(()=>null);
      if(!unit)return [];
      const local=unit.declarations.filter(item=>item.contract===name);
      if(local.length)return local.map(item=>({...item,file,sha256:refs.get(file).sha256}));
      const found=new Map();
      for(const directive of unit.imports){
        const {path,unitAlias,symbolAliases}=directive;
        const symbols=unitAlias?(name.startsWith(unitAlias+'.')?[name.slice(unitAlias.length+1)]:[]):symbolAliases?
          symbolAliases.filter(([source,alias])=>(alias??source)===name).map(([source])=>source):[name];
        for(const symbol of symbols){
          for(const candidate of await locate(importTarget(file,path,remappings),symbol,seen))found.set(keyOf(candidate),candidate);
        }
      }
      return [...found.values()];
    };
    const root=(await loadUnit(rootRef)).declarations.find(item=>item.contract===contract&&item.kind==='contract');
    if(!root)return null;
    const inherited=new Map(),unresolvedParents=new Set(),checked=new Set(),parentLookup=new Map();
    async function walk(child,chain,overrides){
      const key=keyOf(child)+'\n'+[...overrides].sort().join(',');
      if(checked.has(key))return;
      checked.add(key);
      for(const name of child.parents){
        const location=child.file+':'+name;
        if(!parentLookup.has(location))parentLookup.set(location,locate(child.file,name,new Set()));
        const candidates=await parentLookup.get(location);
        if(candidates.length!==1){unresolvedParents.add(keyOf(child)+' → '+name);continue;}
        const parent=candidates[0],parentId=keyOf(parent);
        if(chain.some(item=>keyOf(item)===parentId))continue;
        const step={contract:parent.contract,file:parent.file,sha256:parent.sha256};
        const inheritedBy=[...chain,step];
        let target=inherited.get(parentId);
        if(!target){target={...step,kind:parent.kind,inheritedBy,overrides:new Set(),declaration:parent};inherited.set(parentId,target);}
        for(const method of overrides)target.overrides.add(method);
        await walk(parent,inheritedBy,new Set([...overrides,...parent.methods]));
      }
    }
    await walk({...root,file},[{file,contract,sha256:rootRef.sha256}],new Set(root.methods));
    const inheritedFindings=[],inheritance=[];
    for(const {overrides,declaration,inheritedBy,...parent} of inherited.values()){
      const {localCallbacks,findings}=declaration;
      inheritance.push({...parent,inheritedBy,localCallbacks});
      const active=findings.filter(f=>f.callback&&f.visibility!=='private');
      const uncovered=localCallbacks.filter(fn=>fn.hasStatements&&!fn.scaffold&&fn.visibility!=='private'&&
        !active.some(f=>f.method===fn.method&&f.arity===fn.arity));
      for(const finding of [...active,...uncovered.map(method=>({...method,group:'Inherited callback body',
        callback:method.method.replace(/^_/,''),detail:method.method+' has an executable body.',economic:false}))]){
        const parentMethod=finding.method+'/'+finding.arity;
        inheritedFindings.push({...finding,file:parent.file,sha256:parent.sha256,declaredBy:parent.contract,inheritedBy,
          possibleOverride:overrides.has(parentMethod)});
      }
    }
    return {...root,file,sha256:rootRef.sha256,inheritance,inheritedFindings,unresolvedParents:[...unresolvedParents]};
  };
}

export async function indexRootPaths(work,library){
  const read=path=>readFile(path,'utf8').then(JSON.parse).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
  const [primary,secondary,fullRemappingArchive,targetedRemappingArchive,...indexes]=await Promise.all([
    'research-source-export.json','source-export.json','research-remappings-full.json','research-import-remappings.json',
    'research-code-index.json','research-root-index.json','research-family-mechanism-index.json',
  ].map(name=>read(join(work,name))));
  const source=primary??secondary,inputs=indexes.filter(Boolean);
  if(!source||!inputs.length)throw Error('No verified source inputs for path analysis');
  const byCompilation={},gaps={},roots=new Map(Object.values(source.positiveMatches).map(row=>[row.compilationId,row]));
  const analyze=createCompilationAnalyzer(async(file,parse)=>{
    const filename=file.sha256+'.json';
    const cache=join(library,'source-declarations-v6',file.sha256.slice(0,2),filename);
    const previousCache=join(library,'source-declarations-v5',file.sha256.slice(0,2),filename);
    const [previous,unchanged,bytes]=await Promise.all([
      read(cache),read(previousCache),readFile(join(library,'blobs',file.sha256.slice(0,2),file.sha256+'.txt')),
    ]);
    if(hash(bytes)!==file.sha256)throw Error('Source file digest changed');
    if(previous?.sha256===file.sha256)return previous.analysis;
    if(unchanged?.sha256===file.sha256&&unchanged.analysis.declarations.every(contract=>!contract.localCallbacks.length))
      return unchanged.analysis;
    const result=parse(bytes.toString('utf8'));
    await writeArtifact(cache,{sha256:file.sha256,analysis:result});
    return result;
  });
  for(const [id,match] of roots){
    const name=match.qualifiedName.slice(0,match.qualifiedName.lastIndexOf(':'));
    const sources=inputs.flatMap(input=>input.byCompilation?.[id]?.sources??[]);
    if(!sources.some(file=>file.file===name)){gaps[id]='Verified primary source bytes pending';continue;}
    const configured=[fullRemappingArchive,targetedRemappingArchive].flatMap(archive=>{
      const row=archive?.inventoryCapturedAt===source.inventoryCapturedAt?archive.byCompilation?.[id]:null;
      return row&&row.verificationId===match.verificationId&&row.qualifiedName===match.qualifiedName&&row.compiler===match.compiler&&
        Array.isArray(row.remappings)&&sources.some(file=>file.file===name&&file.sha256===row.rootSourceSha256)?[{row,source:archive.source??row.url}]:[];
    })[0];
    const remappings=match.remappings??configured?.row.remappings??[];
    try{
      const result=await analyze({file:name,contract:match.contractName,sources,remappings});
      if(result)byCompilation[id]={...result,qualifiedName:match.qualifiedName,
        ...(configured?{remappingEvidence:{source:configured.source,verificationId:match.verificationId,rootSourceSha256:configured.row.rootSourceSha256,
          count:remappings.length}}:{})};
      else gaps[id]='Primary declaration was outside the Solidity root-contract analysis';
    }catch(error){gaps[id]=error.message.slice(0,180);}
  }
  await writeArtifact(join(work,'research-contract-paths.json'),{inventoryCapturedAt:source.inventoryCapturedAt,byCompilation,gaps});
  return {parsed:Object.keys(byCompilation).length,gaps:Object.keys(gaps).length,
    withInheritedFindings:Object.values(byCompilation).filter(result=>result.inheritedFindings.length>0).length};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const work=resolve(process.argv[2]??'.daiboon/dashboard/atlas');
  console.log(await indexRootPaths(work,process.argv[3]??join(work,'source-library')));
}
