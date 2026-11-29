"use strict";
const elem=id=>document.getElementById(id);
const escapeHTML=value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let templateDraft=null;
const workspace={record:null,pending:null,loading:false,version:0};
const tags=items=>'<dl class="pairs">'+items.map(([k,v])=>'<dt>'+escapeHTML(k)+'</dt><dd>'+escapeHTML(v??"Unknown")+'</dd>').join("")+'</dl>';
const exhibits=new Map();
function details(title,v){
  const key=String(exhibits.size);exhibits.set(key,v);
  return '<details data-exhibit="'+key+'"><summary>'+escapeHTML(title)+'</summary></details>';
}
document.addEventListener("toggle",event=>{
  const node=event.target;
  if(node.open && node.dataset?.exhibit!==undefined && !node.querySelector("pre")){
    const pre=document.createElement("pre");pre.textContent=JSON.stringify(exhibits.get(node.dataset.exhibit),null,2);
    node.append(pre);
  }
},true);
const words=s=>String(s??"").replaceAll("_"," ");
function amount(raw){
  if(raw===undefined || raw===null)return "Unknown";
  const n=BigInt(raw),a=n<0n?-n:n,frac=String(a%1000000n).padStart(6,"0").replace(/0+$/,"");
  return (n<0n?"−":"")+(a/1000000n).toLocaleString("en-US")+(frac?"."+frac:"");
}
function rawAmount(text){
  if(!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(text))throw Error("Use a nonnegative amount with at most six decimal places.");
  const [n,f=""]=text.split(".");
  return (BigInt(n)*1000000n+BigInt(f.padEnd(6,"0"))).toString();
}
function input(key,title,val="",attrs=""){
  return '<label>'+escapeHTML(title)+'<input name="'+escapeHTML(key)+'" value="'+escapeHTML(val)+'" '+attrs+'></label>';
}
function choices(key,title,options){
  return '<label>'+escapeHTML(title)+'<select name="'+escapeHTML(key)+'">'+options.map(([v,t])=>'<option value="'+escapeHTML(v)+'">'+escapeHTML(t)+'</option>').join("")+'</select></label>';
}
const cashInput=(key,label,val)=>input(key,label,val,'required inputmode="decimal"');
const integer=(key,label,val,min,max)=>input(key,label,val,'required type="number" step="1" min="'+min+'" max="'+max+'"');
const accountNames=new Map();
const optIssuer=[["issuer","Issuer 1"],["issuer2","Issuer 2"]];
elem("requestFields").innerHTML=input("title","Market name","",'required minlength="2" maxlength="80"')+
  choices("issuer","Capital owner",optIssuer)+input("objective","Customer conversion objective","",'required')+
  input("reference","Reference price or source","",'required')+
  cashInput("asset_inventory","Asset inventory · whole tokens","100000")+cashInput("quote_inventory","Quote inventory · dUSD","100000")+
  cashInput("service_budget","Service budget · dUSD","3000")+integer("term_seconds","Service duration · seconds",86400,600,2592000)+
  choices("direction","Customer direction",[["asset_to_quote","Sell asset for dUSD"],["quote_to_asset","Buy asset with dUSD"]])+
  cashInput("flow_budget","Net quote outflow limit · dUSD","20000")+
  cashInput("trade_size","Customer input · whole tokens","1000")+integer("max_deploy_bps","Maximum deployable inventory · bps",9000,1,10000)+
  choices("fee_rights","LP fee rights",[["issuer","Issuer keeps LP fees"],["none","No LP fee entitlement requested"]])+
  choices("exit_right","Exit rights",[["issuer_recall","Issuer can recall capital"],["locked","Locked for the term"]])+
  input("issuer_wallet","Issuer wallet for signed terms (optional)","","spellcheck=false placeholder='0x…' pattern='0x[0-9a-fA-F]{40}'");

function message(text,bad=false){
  elem("feedback").innerHTML=text?'<p class="status'+(bad?' bad':'')+'">'+escapeHTML(text)+'</p>':"";
}
async function api(path,body){
  const opts=body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)};
  const response=await fetch("/api/"+path,opts);
  const result=await response.json();
  if(!response.ok)throw Error(result.error || "The request failed.");
  return result;
}
async function busy(action,text){
  if(workspace.loading)return;
  workspace.loading=true;
  document.querySelectorAll("form, #providerOffers, #operatingActions").forEach(n=>n.inert=true);
  elem("requestPicker").disabled=true;elem("newRequest").disabled=true;elem("reloadRequest").disabled=true;
  message(text);
  try{await action();}
  catch(e){message(e.message,true);}
  finally{
    workspace.loading=false;
    document.querySelectorAll("form, #providerOffers, #operatingActions").forEach(n=>n.inert=false);
    elem("requestPicker").disabled=false;elem("newRequest").disabled=false;elem("reloadRequest").disabled=false;
  }
}
function writeToken(body){
  const signature=JSON.stringify(body);
  if(workspace.pending?.signature!==signature)workspace.pending={signature,token:crypto.randomUUID()};
  return workspace.pending.token;
}
async function listRequests(){
  const list=(await api("commissions")).requests;
  const chosen=workspace.record?.id || "";
  elem("requestPicker").innerHTML='<option value="">New request</option>'+list.map(r=>'<option value="'+escapeHTML(r.id)+'">'+escapeHTML(r.title)+' · '+escapeHTML(words(r.status))+'</option>').join("");
  elem("requestPicker").value=chosen;
}
elem("reloadRequest").onclick=()=>busy(async()=>{await listRequests();if(workspace.record)await pickRequest(workspace.record.id);message("Current saved records loaded.");},"Reading saved requests…");
function clearTemplate(){
  templateDraft=null;elem("templateContext").hidden=true;elem("templateLabelField").hidden=true;
  elem("templateLabel").required=false;elem("requestHeading").textContent="What should the market deliver?";
  elem("submitRequest").textContent="Compare offers";elem("requestForm").elements.issuer_wallet.closest("label").hidden=false;
}
function newRequest(){
  clearTemplate();
  workspace.record=null;workspace.pending=null;history.replaceState(null,"",location.pathname);
  elem("requestForm").reset();elem("requestForm").hidden=false;elem("requestPicker").value="";
  ["currentRequest","supplierInvites","recoveryPanel","offersPanel","servicePanel","benchmarkPanel","accountsPanel","recordsPanel"].forEach(id=>elem(id).hidden=true);
  message("");elem("requestForm").elements.title.focus();
}
async function pickRequest(id){
  if(!id){newRequest();return;}
  clearTemplate();
  const record=await api("commission?"+new URLSearchParams({id}));
  render(record);history.replaceState(null,"",location.pathname+"?"+new URLSearchParams({id}));message("");
}
elem("requestPicker").onchange=e=>busy(()=>pickRequest(e.target.value),"Opening saved request…");
elem("newRequest").onclick=newRequest;
elem("requestForm").onsubmit=e=>{
  e.preventDefault();
  busy(async()=>{
    const f=Object.fromEntries(new FormData(e.target));
    for(const k of ["asset_inventory","quote_inventory","service_budget","trade_size","flow_budget"])f[k]=rawAmount(f[k]);
    for(const k of ["term_seconds","max_deploy_bps"])f[k]=Number(f[k]);
    if(!f.issuer_wallet)delete f.issuer_wallet;
    if(templateDraft){
      const {id,version,mode}=templateDraft;
      const wallet=f.issuer_wallet;delete f.issuer_wallet;
      const body={id,version,terms:f};
      if(mode==="revise")body.label=elem("templateLabel").value.trim();else if(wallet)body.issuer_wallet=wallet;
      const op=mode==="revise"?"revise":"instantiate";
      const cacheKey="issuer-template.command";
      let saved;
      try{saved=JSON.parse(sessionStorage.getItem(cacheKey));}catch{}
      const signature=JSON.stringify([op,body]);
      if(saved?.signature!==signature)saved={signature,token:crypto.randomUUID()};
      sessionStorage.setItem(cacheKey,JSON.stringify(saved));
      const result=await api("issuer-template-"+op,{...body,token:saved.token});
      sessionStorage.removeItem(cacheKey);
      location.assign(op==="revise"?"/templates.html?"+new URLSearchParams({id:result.id,version:result.version}):"/commissioning.html?"+new URLSearchParams({id:result.request_id}));
      return;
    }
    const record=await api("commissions",{...f,token:writeToken(f)});
    workspace.pending=null;render(record);await listRequests();
    history.replaceState(null,"",location.pathname+"?"+new URLSearchParams({id:record.id}));
    message("Commissioning request saved.");
  },"Checking provider offers…");
};

function readPending(id){
  try{return JSON.parse(sessionStorage.getItem("commissioning.command."+id));}catch{return null;}
}
function storePending(id,command){
  try{
    const key="commissioning.command."+id;
    if(command)sessionStorage.setItem(key,JSON.stringify(command));else sessionStorage.removeItem(key);
  }catch{}
}
function exposePending(record){
  const saved=readPending(record.id),panel=elem("recoveryPanel");
  if(saved && saved.revision<record.revision)storePending(record.id,null);
  panel.hidden=!record.pending_token;
  if(panel.hidden)return;
  const matches=saved?.token===record.pending_token;
  elem("retryCommand").hidden=!matches;
  elem("recoveryHint").textContent=matches?"The last command has a saved identity. Its original terms can be retried without creating a second order.":"Another session submitted this command. Reopen that session to recover the original request, then reload this record.";
  elem("retryCommand").onclick=()=>performCommand(saved);
}
async function performCommand(body){
  await busy(async()=>{
    storePending(body.id,body);
    try{
      const record=await api("commission-action",body);
      storePending(body.id,null);workspace.pending=null;render(record);await listRequests();message("Commissioning record updated.");
    }catch(error){
      try{render(await api("commission?"+new URLSearchParams({id:body.id})));}catch{}
      throw error;
    }
  },"Processing "+words(body.action)+"…");
}
async function sendAction(action,fields){
  const previous=workspace.record,body={id:previous.id,revision:previous.revision,action,...fields};
  if(previous.pending_token){message("Recover the outstanding command before submitting another action.",true);return;}
  return performCommand({...body,token:writeToken(body)});
}

const roleLabel=r=>accountNames.get(r)||({issuer:"Issuer 1",issuer2:"Issuer 2",operator:"Operator account 1",operator3:"Operator account 3",fallback:"Standby provider",curator:"Curator",trader:"Customer"}[r]||r);
const transitions={
  select:["Select this offer","Record the issuer’s choice for this mandate."],
  provision:["Fund and propose service","Move the agreed inventory and service funding on the private chain and propose the provider terms."],
  accept:["Accept provider terms","Accept the funded agreement in the stated provider role."],
  launch:["Open the market","Initialize the approved v4 market under the accepted terms."],
  operate:["Manage liquidity","Run the authorized provider’s policy against the funded market."],
  provider_approval:["Apply shared registry decision","Record a curator approval or revocation on the network registry."],
  compare:["Compare operating strategies","Replay the same customer orders on temporary chain snapshots, then inspect fills, refusals and operating costs."],
  quote:["Request customer quote","Price the exact customer input on the current market."],
  trade:["Settle customer trade","Use the specified minimum output for the customer transaction."],
  outage:["Record an outage","Record the reason this provider cannot continue service."],
  replace:["Activate the standby provider","Hand the existing market over to its accepted replacement."],
  renew:["Renew operating service","Set a new funded term for this market."],
  end:["End operating service","Stop further service accrual. Previously earned claims remain recorded."],
  claim:["Claim earned pay","Settle this provider’s earned amount from its service agreement."],
  close:["Recover issuer capital","Recover liquidity inventory and refund service funds eligible for return."],
  refresh:["Read current chain state","Refresh positions, accrued service and balances from the market."]
};
function optionActions(record,a,index){
  let fields="";
  const title=transitions[a.action]?.[0] || words(a.action);
  if(record.request.issuer_wallet && ["provision","replace","renew"].includes(a.action))
    return '<div class="operation"><h3>'+escapeHTML(title)+'</h3><p>'+escapeHTML(roleLabel(a.role))+
      ' must approve this instruction with the registered wallet.</p><a href="/issuer-wallet.html?commission='+encodeURIComponent(record.id)+'&amp;action='+encodeURIComponent(a.action)+'">Sign '+escapeHTML(words(a.action))+' instruction</a></div>';
  if(a.action==="import_offer"){
    const sample={id:"custom_reference",name:"",author:"",policy:"",daily_price:"50000000",max_deploy_bps:9000,
      fee_claim:"retainer",parameters:{lower:-2400,upper:2400,fee:3000,deployBps:8000}};
    fields='<label>Provider offer JSON<textarea name="offer" required rows="9" spellcheck="false">'+escapeHTML(JSON.stringify(sample,null,2))+'</textarea></label>'+
      '<p class="note">Supply an offer ID, author, policy and price. Daily price is in six-decimal base units. The configured provider role submits and executes the bounded strategy.</p>';
  }
  if(a.action==="compare"){
    const candidates=record.offers.filter(o=>o.eligible && (o.strategy==="inventory" || o.strategy==="external"));
    if(!candidates.length)return '<p class="note">There is no eligible active offer to compare against the broad-range and unmanaged controls.</p>';
    fields=choices("offer_id","Offer to compare",candidates.map(o=>[o.id,o.name]));
  }
  if(a.action==="trade")fields=cashInput("minimum_out","Minimum customer output · whole tokens","");
  if(a.action==="provider_approval"){
    const providers=record.allowed_actions.filter(o=>o.action==="provider_approval" && o.role===a.role);
    if(providers[0]!==a)return "";
    fields=choices("provider","Provider registry entry",providers.map(o=>[o.provider,roleLabel(o.provider)]))+
      choices("approval","Registry decision",[["","Select a decision"],["false","Revoke approval across markets"],["true","Approve across markets"]])+
      input("rationale","Reason for this registry change","",'required maxlength="500"')+
      '<p class="note">Revocation blocks this provider’s management in every market on the shared private registry. Existing positions, public swaps and accrued service continue under their own terms. The issuer can activate its standby or recover inventory. Reapproval cannot undo a completed handover.</p>';
  }
  if(a.action==="outage")fields=input("rationale","Reason the provider is unavailable","",'required maxlength="500"');
  if(a.action==="renew")fields=cashInput("service_budget","Renewal budget · dUSD",String(BigInt(record.term.service_budget)/1000000n))+
    integer("term_seconds","Renewal duration · seconds",record.term.term_seconds,600,2592000);
  if(a.action==="review" || a.action==="assess")fields=choices("decision","Curator decision",[["approve","Approve offer"],["reject","Reject offer"]])+
    input("rationale","Decision rationale","",'required maxlength="500"');
  if(a.action==="renew"){
    const selected=record.selection.offer_id,candidates=record.offers.filter(o=>{
      const qualification=record.qualifications?.[o.id];
      if(!o.eligible || o.id==="self")return false;
      if(qualification?.offer_sha256===o.sha256)return qualification.decision==="approve";
      return o.id===selected || o.review?.decision==="approve";
    });
    if(!candidates.length)return '<p class="note">Qualify a paid offer to renew this market.</p>';
    candidates.sort((a,b)=>Number(b.id===selected)-Number(a.id===selected));
    fields=choices("offer_id","Provider for the next term",candidates.map(o=>[o.id,o.name]))+fields;
  }
  if(a.action==="propose")fields=choices("fee_claim","Proposed compensation",[["retainer","Service retainer"],["lp_fees","Claim LP fees"]]);
  const needsRuntime=!["propose","import_offer","review","select","outage"].includes(a.action);
  const form='<form class="operation" data-action-index="'+index+'" data-action="'+escapeHTML(a.action)+'" data-role="'+escapeHTML(a.role)+'"'+
    (a.agreement_id!==undefined?' data-agreement="'+escapeHTML(a.agreement_id)+'"':"")+(a.offer_id?' data-offer="'+escapeHTML(a.offer_id)+'"':'')+'>'+
    '<h3>'+escapeHTML(a.action==="assess"?"Renewal qualification":a.action==="review"?"Curator review":a.action==="propose"?"Provider proposal":title)+'</h3>'+
    '<p>'+escapeHTML(roleLabel(a.role))+(a.agreement_id!==undefined?' · agreement '+escapeHTML(a.agreement_id):'')+'</p>'+
    (transitions[a.action] && !["accept","select","refresh"].includes(a.action)?'<p>'+escapeHTML(transitions[a.action][1])+'</p>':"")+
    (fields?'<div class="fields">'+fields+'</div>':"")+
    '<button type="submit"'+(needsRuntime && !workspace.connected?' disabled title="Start the commissioning runtime"':'')+(a.action==="refresh"?' class="sub"':'')+'>'+escapeHTML(a.action==="assess"?"Save qualification":a.action==="review"?"Save review":a.action==="propose"?"Submit proposal":title)+'</button></form>';
  if(a.action==="provider_approval")return '<details class="commission-proposal"><summary>Change a provider’s shared registry approval</summary>'+form+'</details>';
  if(a.action==="import_offer" || a.action==="propose")
    return '<details class="commission-proposal"><summary>'+escapeHTML(a.action==="import_offer"?"Submit a custom offer · "+roleLabel(a.role):"Revise the provider claim")+'</summary>'+form+'</details>';
  return form;
}
const dUSD=v=>v==null?"Unknown":amount(v)+" dUSD";
function renderOffers(record){
  const {offers,allowed_actions}=record;
  elem("offersPanel").hidden=!offers.length;elem("offersPanel").open=["requested","selected"].includes(record.status);
  elem("providerOffers").innerHTML=offers.map(o=>{
    const forms=allowed_actions.map((a,i)=>a.offer_id===o.id && a.action!=="assess"?optionActions(record,a,i):"").join("");
    const reviewed=o.review?words(o.review.decision)+" · "+o.review.rationale:"Awaiting review";
    return '<article class="offer" data-fit="'+(o.eligible?"yes":"no")+'"><h3>'+escapeHTML(o.name)+'</h3>'+
      '<p class="figure">'+(o.id==="self"?"No retainer":escapeHTML(dUSD(o.total_price)))+'</p><small>'+(o.id==="self"?"Internal operating cost unknown":"Quoted service price")+'</small>'+
      tags([["Primary service",dUSD(o.primary_price)],["Standby service",dUSD(o.standby_price)],
        ["Inventory deployment limit",o.max_deploy_bps==null?"Unspecified":o.max_deploy_bps/100+"%"],
        ["Fee claim",words(o.fee_claim)],["Meets request",o.eligible?"Yes":"No"],["Review",reviewed]])+
      (o.provider_identity?tags([["Offer signer",o.provider_identity.provider_wallet],["Transaction authority",o.provider_identity.execution_mode==="provider_owned"?"Supplier signs with own wallet":"Desk relay account"],["Organization",o.author||"Self-reported name"]])+'<p class="note">Wallet signature verified. The supplier reports its own affiliation.</p>'+details("Signed commercial offer",o.provider_identity):"")+
      (o.reasons?.length?'<p class="status bad">'+o.reasons.map(escapeHTML).join(". ")+'</p>':"")+
      (typeof o.policy==="string"?'<p>'+escapeHTML(o.policy)+'</p>':details("Operating policy",o.policy))+
      (record.selection?.offer_id===o.id?'<p class="status">Selected offer</p>':"")+forms+'</article>';
  }).join("");
}
function renderAccounts(r){
  const service=r.service,market=r.market;
  elem("accountsPanel").hidden=!market;
  if(!market)return;
  const inventory=market.inventory || {},agreements=service?.agreements || market.service?.agreements || [];
  elem("serviceAccounts").innerHTML=tags([
    ["Asset inventory, idle and deployed",amount(inventory.totalAsset)],
    ["Quote inventory, idle and deployed",dUSD(inventory.totalQuote)],
    ["Cumulative LP fees · asset",amount(service?.lp_fees_asset)],["Cumulative LP fees · quote",dUSD(service?.lp_fees_quote)],["Active positions",market.vault?.positionCount],["Operator epoch",market.vault?.epoch],["Recovery",service?.recovery],
    ["Current authorized operator",market.vault?.operator],["Remaining quote allowance",dUSD(market.policy?.remainingAllowance)],
    ["Earned service",dUSD(service?.earned)],["Paid service",dUSD(service?.paid)],["Earned and unpaid",dUSD(service?.unpaid)],
    ["Escrow balance",dUSD(service?.escrow_balance)],["Reserved for providers",dUSD(service?.reserved)],
    ["Refundable to issuer",dUSD(service?.refundable)],["Observed block",market.blockNumber]
  ])+agreements.map(a=>'<details><summary>'+escapeHTML(roleLabel(a.role) || "Provider")+' · agreement '+escapeHTML(a.id)+'</summary>'+
    tags([["Committed",dUSD(a.total)],["Earned",dUSD(a.earned)],["Paid",dUSD(a.paid)],["Claimable",dUSD(a.claimable)],["Payee",a.beneficiary || a.provider]])+'</details>').join("");
}
const strategyLabel=value=>({passive:"Broad range retainer",inventory:"Inventory-sensitive retainer",unmanaged:"Unmanaged starting positions"}[value]||words(value));
const comparisonCache=new Map();
function fullComparison(record){
  const digest=record.comparison.sha256;
  if(!digest)return Promise.reject(Error("This capture has no full evidence digest."));
  if(!comparisonCache.has(digest)){
    const fetchReport=api("commission-comparison?"+new URLSearchParams({id:record.id,sha256:digest}))
      .catch(error=>{comparisonCache.delete(digest);throw error;});
    comparisonCache.clear();comparisonCache.set(digest,fetchReport);
  }
  return comparisonCache.get(digest);
}
function renderComparison(record){
  const comparison=record.comparison,panel=elem("benchmarkPanel");
  panel.hidden=!comparison;
  if(!comparison)return;
  const branches=comparison.branches,restored=comparison.restoredState?.verified;
  const branchName=strategy=>record.offers.find(o=>o.id===strategy)?.name || strategyLabel(strategy);
  const compareCards=branches.map(branch=>{
    const m=branch.metrics,valuation=branch.valuation || {},title=branchName(branch.strategy);
    if(!m)return '<article class="offer"><h3>'+escapeHTML(title)+'</h3><p class="status bad">'+escapeHTML(branch.error?.message || "No completed measurement")+'</p></article>';
    return '<article class="offer"><h3>'+escapeHTML(title)+'</h3><p class="figure">'+escapeHTML(m.successfulTrades)+' filled · '+escapeHTML(m.refusedTrades)+' refused</p>'+
      tags([["Position-management gas units",m.managementGas],["Trade gas units",m.tradeGas],["Exit measurement gas units",m.exitMeasurementGas],
        ["Asset inventory after exit",amount(m.assetInventory)],["Quote inventory after exit",dUSD(m.quoteInventory)],
        ["Remaining quote allowance",dUSD(m.remainingAllowance)],["Actual contract accrual in replay",dUSD(m.allServiceEarnedDelta)],
        ["Modeled offer price for the interval",dUSD(branch.pricing_model?.allocated_retainer_quote)],
        ["Change at fixed reference after actual contract accrual",dUSD(valuation.allServiceAdjustedChange)]])+
      (record.qualifications?.[branch.offer_id]?'<p class="status">Curator decision · '+escapeHTML(record.qualifications[branch.offer_id].decision)+
        '<br>'+escapeHTML(record.qualifications[branch.offer_id].rationale)+'</p>':"")+
      record.allowed_actions.map((a,i)=>a.action==="assess" && a.offer_id===branch.offer_id?optionActions(record,a,i):"").join("")+'</article>';
  }).join("");
  elem("comparisonReport").innerHTML='<p class="note">Temporary private-chain replays with a fixed synthetic valuation of one dUSD per asset. All branches start with the same positions. The unmanaged case keeps those positions and makes no management transactions. Existing service agreements accrue in every replay.</p>'+
    '<div class="offers">'+compareCards+'</div><p class="status'+(restored?'':' bad')+'">'+(restored?'Original chain state restored after all branches.':'Restoration requires review.')+'</p>'+
    '<details id="orderReplay"><summary>View order-by-order fills and refusals</summary><div id="orderReplayRows"></div></details>'+
    details("Assumptions and tape hash",{hash:comparison.tapeHash,assumptions:comparison.assumptions,restoration:comparison.restoredState})+
    '<button class="sub" id="downloadComparison" type="button">Download full comparison evidence</button>';
  elem("orderReplay").ontoggle=async event=>{
    const node=event.currentTarget,rows=node.querySelector("#orderReplayRows");
    if(!node.open || rows.dataset.ready)return;
    rows.textContent="Loading the captured orders and receipts…";
    try{
      const report=await fullComparison(record);
      rows.innerHTML=report.tape.map((order,i)=>{
        const asset=order.direction==="quoteIn"?(order.exactInput?"dUSD":"asset"):(order.exactInput?"asset":"dUSD");
        const outcomes=report.branches.map(branch=>{
          const step=branch.steps.find(s=>s.kind==="trade" && s.index===i);
          let status="No result recorded";
          if(step?.error)status=step.error.message || step.error.code;
          else if(step?.result)status=Number(step.result.receipt?.status)===1?
            amount(step.result.amountOut)+" "+(order.direction==="quoteIn"?"asset":"dUSD")+" delivered":
            "Refused · "+(step.result.receipt?.gasUsed ?? "unknown")+" gas units";
          return [branchName(branch.strategy), status];
        });
        return '<article class="replayOrder"><h3>Request '+(i+1)+' · '+escapeHTML(amount(order.amount)+" "+asset+(order.exactInput?" input":" requested output"))+'</h3>'+tags(outcomes)+'</article>';
      }).join("");rows.dataset.ready="yes";
    }catch(e){rows.textContent=e.message;}
  };
  elem("downloadComparison").onclick=async event=>{
    const button=event.currentTarget;button.disabled=true;
    try{
      const report=await fullComparison(record);
      const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:"application/json"}));
      const a=document.createElement("a");a.href=url;a.download="commission-"+record.id+"-comparison.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
    }catch(e){message(e.message,true);}finally{button.disabled=false;}
  };
}
function renderEvents(r){
  const events=r.history || [];
  elem("recordsPanel").hidden=!events.length;
  elem("serviceEvents").innerHTML=events.slice().reverse().map(event=>{
    const receipts=event.receipts || [];
    return '<details><summary>'+escapeHTML(words(event.action))+' · '+escapeHTML(roleLabel(event.role) || "Request")+
      ' · revision '+escapeHTML(event.revision)+'</summary>'+tags([["Recorded",event.recorded_at],["Transaction receipts",receipts.length]])+
      (event.rationale?'<p>'+escapeHTML(event.rationale)+'</p>':"")+details("Recorded action and receipts",event)+'</details>';
  }).join("");
}
function showLatestTrade(record){
  const last=[...record.history].reverse().find(item=>["quote","trade"].includes(item.action));
  const box=elem("latestTrade");
  if(!last){box.replaceChildren();return;}
  const action=last.result || {};
  if(action.amountOut==null){box.innerHTML=details("Latest recorded customer "+last.action,last);return;}
  const output=record.request.direction==="asset_to_quote"?" dUSD":" asset";
  box.innerHTML='<div class="panel"><h3>Latest customer '+(last.action==="quote"?"quote":"fill")+'</h3>'+
    '<p class="figure">'+escapeHTML(amount(action.amountOut)+output)+'</p>'+
    tags([["Exact input",amount(action.amountIn)],["Revision",last.revision],["Chain block",action.blockNumber??action.receipt?.blockNumber]])+
    details("Customer evidence",last)+'</div>';
}
function render(record){
  if(workspace.record?.id!==record.id){
    elem("invitationReady").hidden=true;elem("inviteForm").reset();elem("inviteLink").removeAttribute("href");elem("inviteRecords").replaceChildren();
  }
  elem("supplierInvites").hidden=false;
  if(elem("supplierInvites").open)loadInvites(record.id).catch(e=>message(e.message,true));
  exhibits.clear();workspace.record=record;exposePending(record);elem("requestForm").hidden=true;elem("currentRequest").hidden=false;
  elem("requestPicker").value=record.id;
  const r=record.request;
  elem("requestTitle").textContent=r.title;
  const originBox=elem("templateOrigin");originBox.hidden=true;
  api("issuer-template-origin?"+new URLSearchParams({id:record.id})).then(data=>{
    if(workspace.record?.id!==record.id||!data.origin)return;
    const o=data.origin,a=document.createElement("a");a.textContent=o.label+" · version "+o.version;
    a.href="/templates.html?"+new URLSearchParams({id:o.template_id,version:o.version});
    originBox.replaceChildren(document.createTextNode("Created from "),a,document.createTextNode(o.template_terms_sha256===o.request_terms_sha256?". Terms match the saved version.":". This request has issuer-specific changes."));
    originBox.hidden=false;
  }).catch(()=>{});
  elem("saveTemplate").href="/templates.html?"+new URLSearchParams({source:record.id,revision:record.revision});
  elem("marketDossier").hidden=!record.market;
  if(record.market)elem("marketDossier").href="/api/market-handoff?"+new URLSearchParams({id:record.id});
  else elem("marketDossier").removeAttribute("href");
  elem("saveCommission").href="/api/commission?id="+encodeURIComponent(record.id);
  elem("saveCommission").download="commission-"+record.id+".json";
  elem("requestState").textContent=words(record.status)+" · r"+record.revision;
  elem("requestTerms").innerHTML='<p>'+escapeHTML(r.objective)+'</p>'+
    tags([["Capital owner",roleLabel(r.issuer)],["Asset inventory",amount(r.asset_inventory)],["Quote inventory",dUSD(r.quote_inventory)],
      ["Service budget",dUSD(record.term?.service_budget??r.service_budget)],["Service duration",(record.term?.term_seconds??r.term_seconds)+" seconds"],
      ["Customer input",amount(r.trade_size)+(r.direction==="asset_to_quote"?" asset":" dUSD")],
      ["Reference",r.reference],["Issuer signing authority",r.issuer_wallet || "Local test account"],["LP fee rights",words(r.fee_rights)],["Exit rights",words(r.exit_right)]])+
    (record.selection && record.selection.offer_id!=="self"?'<p><a href="/issuer-wallet.html?commission='+encodeURIComponent(record.id)+'">Review and sign provider terms</a></p>':"");
  renderOffers(record);
  const controls=record.allowed_actions.map((a,i)=>a.offer_id?"":optionActions(record,a,i)).join("");
  elem("servicePanel").hidden=!controls;
  elem("operatingActions").innerHTML=controls;
  const guidance={requested:"Review and select a provider offer above.",selected:"Review the selected terms before funding the market.",
    awaiting_acceptance:"Both the primary and standby provider must accept their funded agreements.",ready:"The providers have accepted. Open the market to begin service.",
    active:record.market?.vault?.managementReady===false?"Management is suspended. Customers can still request a quote against any available liquidity.":"The active provider can manage positions. Customers can check the price and settle under an explicit minimum.",
    ended:"Review earned provider claims, then recover the issuer’s capital.",recovered:"Capital has been recovered. Outstanding provider claims remain payable.",
    closed:"The service is closed. Create another request to compare terms for a second market.",self_managed:"The issuer selected self-management."};
  elem("nextStep").textContent=guidance[record.status]||"";
  showLatestTrade(record);
  renderAccounts(record);renderComparison(record);renderEvents(record);
}
function handleAction(event){
  const form=event.target.closest("form[data-action-index]");
  if(!form)return;
  event.preventDefault();
  const allowed=workspace.record.allowed_actions[Number(form.dataset.actionIndex)];
  if(!allowed)return;
  try{
    const {action,...identity}=allowed,values=Object.fromEntries(new FormData(form));
    for(const name of ["service_budget","minimum_out"])if(name in values)values[name]=rawAmount(values[name]);
    if(action==="provider_approval"){
      if(!["true","false"].includes(values.approval))throw Error("Choose a shared registry decision first.");
      values.approved=values.approval==="true";delete values.approval;values.scope="shared_registry";
    }
    if(action==="assess")values.comparison_sha256=workspace.record.comparison.sha256;
    if("term_seconds" in values)values.term_seconds=Number(values.term_seconds);
    if("offer" in values){
      try{values.offer=JSON.parse(values.offer);}catch{throw Error("The custom offer must be valid JSON.");}
    }
    sendAction(action,{...identity,...values});
  }catch(e){message(e.message,true);}
}
elem("providerOffers").addEventListener("submit",handleAction);
elem("operatingActions").addEventListener("submit",handleAction);
elem("benchmarkPanel").addEventListener("submit",handleAction);
async function loadOwners(chosen){
  const data=await api("issuer-accounts"),select=elem("requestForm").elements.issuer;
  const prior=chosen||select.value;accountNames.clear();
  select.replaceChildren(...data.accounts.map(a=>{accountNames.set(a.role,a.name);return new Option(a.name,a.role);}));
  if(data.accounts.some(a=>a.role===prior))select.value=prior;
  elem("ownerForm").hidden=!data.connected;
  elem("ownerList").replaceChildren(...data.accounts.map(a=>{const li=document.createElement("li");li.textContent=a.name+(a.address?" · "+a.address:" · address available after first deployment");li.style.overflowWrap="anywhere";return li;}));
}
let pendingOwner;
elem("ownerForm").onsubmit=async event=>{
 event.preventDefault();const form=event.currentTarget,name=form.elements.name.value.trim(),button=event.submitter;
 if(!pendingOwner||pendingOwner.name!==name)pendingOwner={name,token:crypto.randomUUID()};
 button.disabled=true;
 try{const account=await api("issuer-accounts",pendingOwner);await loadOwners(account.role);pendingOwner=null;form.reset();
  elem("ownerStatus").textContent=account.name+" is selected as capital owner for this request.";}
 catch(e){elem("ownerStatus").textContent=e.message;}
 finally{button.disabled=false;}
};
async function init(){
  elem("environment").textContent="Local demonstration. Role-labeled actions use private test accounts. Token balances, trades and service payments are reported from the configured execution network.";
  const runtime=await api("commission-runtime");workspace.connected=runtime.connected;
  elem("environment").textContent=runtime.connected?"Private local chain · role buttons use synthetic demonstration accounts.":"Saved procurement records. Start the desk with --commissioning for local on-chain funding, trades, payments and recovery.";
  await Promise.all([listRequests(),loadOwners()]);
  const params=new URLSearchParams(location.search);
  if(params.has("template")){
    const form=elem("requestForm"), version=params.get("version"), id=params.get("template");
    const query=new URLSearchParams({id});if(version)query.set("version",version);
    form.hidden=true;
    const record=await api("issuer-template?"+query);
    const mode=params.get("mode")==="revise"?"revise":"instantiate";
    if(mode==="revise" && record.versions[0].version!==record.version)throw Error("Only the latest version can be revised. Open templates to choose it.");
    const amounts=["asset_inventory","quote_inventory","service_budget","trade_size","flow_budget"];
    for(const [key,value] of Object.entries(record.terms)){
      const field=form.elements[key];
      if(field)field.value=amounts.includes(key)?amount(value).replaceAll(",",""):value;
    }
    form.elements.issuer_wallet.value="";form.elements.issuer_wallet.closest("label").hidden=mode==="revise";
    templateDraft={id:record.id,version:record.version,mode};
    elem("templateLabel").value=record.label;elem("templateLabel").required=mode==="revise";
    elem("templateLabelField").hidden=mode!=="revise";elem("templateContext").hidden=false;
    elem("templateHint").textContent=record.label+" · version "+record.version+". "+(mode==="revise"?"Save new terms as a separate version. Previously created requests retain their original terms.":"Review the proposed amounts and choose the issuer for this new request. Supply a fresh wallet if this issuer requires signed terms.");
    elem("requestHeading").textContent=mode==="revise"?"Revise issuer template":"Commission from a template";
    elem("submitRequest").textContent=mode==="revise"?"Save new version":"Create commissioning request";
    form.hidden=false;return;
  }
  const role=params.get("issuer");
  if(accountNames.has(role))elem("requestForm").elements.issuer.value=role;
  const id=params.get("id") || params.get("commission");
  if(id){
    await pickRequest(id);
    const op=params.get("op"),role=params.get("role"),agreement=params.get("agreement");
    const match=Array.from(document.querySelectorAll("form[data-action]")).find(form=>
      form.dataset.action===op&&(!role||form.dataset.role===role)&&(!agreement||form.dataset.agreement===agreement));
    const panel=document.getElementById(location.hash.slice(1));
    const target=match||((panel?.closest("main")&&!panel.hidden)?panel:null);
    if(target){
      const disclosure=target.closest("details");if(disclosure)disclosure.open=true;
      target.setAttribute("tabindex","-1");target.focus({preventScroll:true});target.scrollIntoView({block:"start"});
    }
  }
}
init().catch(e=>message(e.message,true));

async function loadInvites(id){
  const list=await api("supplier-invitations?id="+encodeURIComponent(id));
  if(workspace.record?.id!==id)return;
  const table=elem("inviteRecords");
  table.innerHTML=list.invitations.map(i=>{
    const state=i.revoked?"Revoked":i.expires*1000<=Date.now()?"Expired":"Active";
    return '<div class="operation"><h3>'+escapeHTML(i.label)+'</h3>'+tags([["Wallet",i.provider_wallet],["Access",state],["Expires",new Date(i.expires*1000).toLocaleString()]])+
      (state==="Active"?'<button type="button" class="sub" data-revoke="'+escapeHTML(i.invitation_id)+'">Revoke this invitation</button>':"")+'</div>';
  }).join("");
}
elem("supplierInvites").ontoggle=()=>{if(workspace.record&&elem("supplierInvites").open)loadInvites(workspace.record.id).catch(e=>message(e.message,true));};
elem("inviteForm").onsubmit=e=>{
  e.preventDefault();busy(async()=>{
    const id=workspace.record.id,data=Object.fromEntries(new FormData(e.target));
    const invitation=await api("supplier-invitations",{id,...data,valid_hours:Number(data.valid_hours)});
    const url=new URL(invitation.url);
    if(url.protocol!=="http:" || url.hostname!=="127.0.0.1")throw Error("The invitation URL does not refer to the local supplier listener.");
    elem("inviteLink").href=invitation.url;elem("inviteLink").dataset.invite=invitation.invitation_id;elem("invitationReady").hidden=false;
    await loadInvites(id);message("Private supplier invitation created. Copy the link while it is visible.");
  },"Creating invitation…");
};
elem("copyInvite").onclick=async()=>{try{await navigator.clipboard.writeText(elem("inviteLink").href);message("Invitation link copied.");}catch{message("Use the link’s context menu to copy its address.",true);}};
elem("inviteRecords").onclick=e=>{
  const button=e.target.closest("button[data-revoke]");if(!button)return;
  busy(async()=>{
    const id=workspace.record.id;
    await api("supplier-invitation-revoke",{id,invitation_id:button.dataset.revoke});
    if(button.dataset.revoke===elem("inviteLink").dataset.invite){elem("invitationReady").hidden=true;elem("inviteLink").removeAttribute("href");}
    await loadInvites(id);message("Supplier invitation revoked.");
  },"Revoking this invitation…");
};
