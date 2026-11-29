"use strict";
const byId=id=>document.getElementById(id);
const field=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
const option=(value,label)=>new Option(label,value);
const units=v=>{const n=BigInt(v),abs=n<0n?-n:n;return (n<0n?"−":"")+(abs/1000000n).toLocaleString("en-US")+"." +String(abs%1000000n).padStart(6,"0");};
const names={passive:"Broad range",unmanaged:"Carry existing position",inventory:"Inventory-sensitive"};
let catalog,active,activeId,request;
async function api(path,body){
 const response=await fetch(path,body===undefined?{cache:"no-store"}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 const data=await response.json();if(!response.ok)throw new Error(data.error||"Could not load the evaluation.");return data;
}
function showError(err){byId("notice").textContent=err.message;}
function setPolicies(){
 const market=catalog.markets.find(m=>m.id===byId("market").value);
 byId("candidate").replaceChildren(...(market?.candidates||[]).map(o=>option(o.id,o.name)));
 if(market?.candidates.some(c=>c.id===market.selected))byId("candidate").value=market.selected;
 byId("run").disabled=!market||!catalog.connected||!byId("candidate").value;
}
async function refresh(){
 const previous=byId("market").value||new URLSearchParams(location.search).get("id"), workload=byId("workload").value;
 catalog=await api("/api/evaluations");
 byId("market").replaceChildren(...catalog.markets.map(m=>option(m.id,m.title)));
 if(catalog.markets.some(m=>m.id===previous))byId("market").value=previous;
 else if(previous){
  byId("market").prepend(option("","Choose an eligible market"));
  byId("market").value="";
  byId("notice").textContent="The linked commission is currently ineligible. Select an active market or inspect a stored evaluation.";
 }
 byId("workload").replaceChildren(...catalog.workloads.map(w=>option(w.id,w.title)));
 if(workload)byId("workload").value=workload;
 byId("saved").replaceChildren(option("","Select an evaluation"),...catalog.reports.map(r=>option(r.id,r.title+" · "+r.workload+" · "+r.recorded_at)));
 setPolicies();describe();
 if(!catalog.markets.length)byId("notice").textContent="Launch a market with accepted provider authority to compare its policies.";
}
function describe(){byId("scenario").textContent=catalog.workloads.find(w=>w.id===byId("workload").value)?.description||"";}
function nameOf(branch){return branch.strategy===active.measurement.selectedStrategy||!names[branch.strategy]?active.candidate:names[branch.strategy];}
function row(target,values){const tr=document.createElement("tr");values.forEach((v,i)=>tr.append(field(i===0?"th":"td",v)));target.append(tr);}
function plotPrices(branch){
 const canvas=byId("priceChart"),context=canvas.getContext("2d");
 const width=canvas.clientWidth,height=canvas.clientHeight,ratio=window.devicePixelRatio||1;
 if(!width||!height)return;
 canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);context.scale(ratio,ratio);
 const spot=[Number(branch.metrics.openingSpotPpm)/1e6,...branch.steps.map(s=>Number(s.spotPpm)/1e6)];
 const mark=[1,...branch.steps.map(s=>s.order.markPpm/1e6)];
 const min=Math.min(...spot,...mark),max=Math.max(...spot,...mark),pad=Math.max((max-min)*.12,.005);
 const low=min-pad,high=max+pad,left=51,right=width-13,top=12,bottom=height-25;
 const x=i=>left+(right-left)*i/(spot.length-1),y=v=>bottom-(bottom-top)*(v-low)/(high-low);
 context.font="11px system-ui";context.fillStyle="#526356";
 for(let i=0;i<4;i++){const value=low+(high-low)*i/3;context.strokeStyle="#dce0d5";context.beginPath();context.moveTo(left,y(value));context.lineTo(right,y(value));context.stroke();context.fillText(value.toFixed(3),1,y(value)+4);}
 context.fillText("Open",left,bottom+18);context.fillText("Order "+(spot.length-1),Math.max(left+34,right-43),bottom+18);
 function line(series,color,dash){context.strokeStyle=color;context.lineWidth=2;context.setLineDash(dash);context.beginPath();series.forEach((v,i)=>{if(i)context.lineTo(x(i),y(v));else context.moveTo(x(i),y(v));});context.stroke();}
 line(mark,"#945530",[5,4]);line(spot,"#174f3a",[]);context.setLineDash([]);
}
new ResizeObserver(()=>{if(active)plotPrices(active.measurement.branches[Number(byId("arm").value)]);}).observe(byId("priceChart"));
function trace(){
 const branch=active.measurement.branches[Number(byId("arm").value)];
 plotPrices(branch);
 const target=byId("orders").tBodies[0];target.replaceChildren();
 for(const s of branch.steps){
  const buy=s.order.direction==="quoteIn";
  row(target,[String(s.order.index+1),units(s.order.amount)+" "+(s.order.exactInput?(buy?"quote in":"asset in"):(buy?"asset out":"quote out")),s.management.decision.replaceAll("_"," "),s.trade.status,units(s.trade.outputRaw),units(s.spotPpm),units(s.order.markPpm)]);
 }
 byId("trace").textContent=JSON.stringify({authority:active.measurement.authorityContext,actual_gas_cost_wei:branch.metrics.nativeFeesWei,unfilled_by_direction_and_unit:branch.metrics.demand,restoration:branch.restoredState,orders:branch.steps,receipts:branch.receipts},null,2);
}
async function display(id){
 if(!id)return;
 const envelope=await api("/api/evaluation?id="+encodeURIComponent(id)); active=envelope.report;activeId=envelope.id;
 const result=active.measurement,branches=result.branches;
 byId("results").hidden=false;byId("source").textContent="Saved market experiment";
 byId("title").textContent=active.workload.title;byId("context").textContent=active.market_title+" · "+result.tape.length+" customer requests per policy. All three branches restored their starting state.";
 const header=document.createElement("tr");["Outcome",...branches.map(nameOf)].forEach(t=>header.append(field("th",t)));
 byId("comparison").tHead.replaceChildren(header); const body=byId("comparison").tBodies[0];body.replaceChildren();
 const metrics=[["Filled / partial / refused",m=>m.fills+" / "+m.partials+" / "+m.refused],["Net marked change · quote",m=>units(m.netMarkedChangeRaw)],["Excess vs holding opening inventory · quote",m=>units(m.excessVsHoldingRaw)],["Closing asset",m=>units(m.closingInventory.totalAsset)],["Closing quote",m=>units(m.closingInventory.totalQuote)],["Collected fees · asset / quote",m=>units(m.feesAssetRaw)+" / "+units(m.feesQuoteRaw)],["All providers earned · quote",m=>units(m.earnedServiceRaw)],["Management gas",m=>BigInt(m.gas.management).toLocaleString()],["Customer gas incl. refusals",m=>BigInt(m.gas.customer).toLocaleString()],["Closing outflow allowance · quote",m=>units(m.remainingAllowance)]];
 for(const [label,fn] of metrics)row(body,[label,...branches.map(b=>fn(b.metrics))]);
 byId("assumptions").textContent=result.assumptions.join(" ");
 byId("arm").replaceChildren(...branches.map((b,i)=>option(i,nameOf(b))));byId("arm").value="1";trace();
}
byId("market").onchange=setPolicies;byId("workload").onchange=describe;byId("arm").onchange=trace;
byId("saved").onchange=()=>display(byId("saved").value).catch(showError);
byId("setup").onsubmit=async(event)=>{
 event.preventDefault();const m=catalog.markets.find(m=>m.id===byId("market").value);if(!m)return;
 const terms={id:m.id,revision:m.revision,offer_id:byId("candidate").value,workload:byId("workload").value,manifest_sha256:catalog.manifest_sha256};
 const fingerprint=JSON.stringify(terms);
 if(!request||request.fingerprint!==fingerprint)request={fingerprint,token:crypto.randomUUID()};
 byId("run").disabled=true;byId("notice").textContent="Executing three private-chain branches. Each branch restores the starting state.";
 try{const saved=await api("/api/evaluations",{...terms,token:request.token});request=null;
  await refresh();byId("saved").value=saved.id;await display(saved.id);byId("notice").textContent="Comparison saved. The original market is available at its restored state.";
 }catch(e){showError(e);}finally{setPolicies();}
};
byId("download").onclick=()=>{
 const url=URL.createObjectURL(new Blob([JSON.stringify({id:activeId,report:active},null,2)],{type:"application/json"}));
 const a=document.createElement("a");a.href=url;a.download="policy-evaluation-"+activeId+".json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
refresh().catch(showError);
