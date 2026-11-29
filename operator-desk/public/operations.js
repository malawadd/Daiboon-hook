"use strict";
const $=id=>document.getElementById(id);
const esc=x=>String(x??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const enc=encodeURIComponent;
const human=x=>String(x??"").replaceAll("_"," ");
const opt=(v,label,sel=false)=>`<option value="${esc(v)}" ${sel?"selected":""}>${esc(label)}</option>`;
const detail=(name,value)=>`<div><dt>${esc(name)}</dt><dd>${esc(value??"Unavailable")}</dd></div>`;
const sum=(name,value)=>detail(name,units(value)+" quote");
function units(raw){const n=BigInt(raw);return (n/1000000n).toLocaleString("en-US")+"."+(n%1000000n).toString().padStart(6,"0");}
const privateTime=x=>x==null?"Unavailable":new Date(Number(x)*1000).toISOString().replace("T"," ").slice(0,19)+" UTC";
const localTime=x=>new Date(x).toLocaleString();
const signRole=r=>r?.startsWith("external_")?"Supplier wallet "+r.slice(9):human(r);
let data,view="coverage",market="",offerId="",caseId="",timelineId="",caseFilter="open",offerFilter="pending",signalFilter="",historyCache=[],before=null,caseData=null,creating=false;
let loading=0,overviewEpoch=0,cmd=null;const qs=new URLSearchParams(location.search);
if(["coverage","offers","cases","history"].includes(qs.get("view")))view=qs.get("view");
market=qs.get("id")||"";
function notify(msg="",bad=false){$("feedback").dataset.error=bad;$("feedback").textContent=msg;}
async function api(path,body){const r=await fetch("/api/operations"+path,{cache:"no-store",method:body?"POST":"GET",headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined});
 const d=await r.json();if(!r.ok)throw Error(d.error||"Request failed");return d;}
function tokenFor(parts){const key=JSON.stringify(parts);if(cmd?.key!==key)cmd={key,token:crypto.randomUUID()};return cmd.token;}
async function run(fn){try{await fn();}catch(e){notify(e.message,true);}}
function bind(id,fn){$(id)?.addEventListener("click",e=>{e.preventDefault();run(()=>fn(e));});}
function title(id){return data.markets.find(m=>m.id===id)?.title||id;}
function markets(){return data.markets.filter(m=>!market||m.id===market);}
function frame(list,body){return '<div class="twocol"><section class="left">'+list+'</section><section class="sheet">'+body+'</section></div>';}
const empty=text=>'<p class="empty">'+esc(text)+'</p>';
function records(items,active){return items.map(([key,name,sub])=>`<button class="record" data-key="${esc(key)}" aria-pressed="${key===active}"><strong>${esc(name)}</strong><small>${esc(sub)}</small></button>`).join("");}
function link(id,section,text,action="",role="",agreement=null){
 const w=data.markets.find(m=>m.id===id);
 if(w?.issuer_wallet&&["provision","renew","replace"].includes(action))return '<a href="/issuer-wallet.html?commission='+enc(id)+'&amp;action='+enc(action)+'">Open issuer wallet approval</a>';
 if(role?.startsWith("external_")&&["accept","claim"].includes(action))return '<a href="/commissioning.html?id='+enc(id)+'#supplierInvites">Manage supplier invitation</a>';
 const extra=action?"&amp;op="+enc(action)+(role?"&amp;role="+enc(role):"")+(agreement==null?"":"&amp;agreement="+enc(agreement)):"";return '<a href="/commissioning.html?id='+enc(id)+extra+'#'+enc(section)+'">'+esc(text)+'</a>';}
const issuerAction={selection:"select",fund:"provision",accept:"accept",launch:"launch",handover:"replace",renewal:"renew",close:"close",claim:"claim"};
function choose(fn){document.querySelectorAll(".record").forEach(b=>b.onclick=()=>run(()=>fn(b.dataset.key)));}
function seturl(){const p=new URLSearchParams();if(market)p.set("id",market);p.set("view",view);history.replaceState(null,"","?"+p);}
async function reload(){
 const requested=++overviewEpoch, fresh=await api("");if(requested!==overviewEpoch)return;data=fresh;
 if(market&&!data.markets.some(m=>m.id===market))market="";
 $("scope").innerHTML=opt("","All commissions")+data.markets.map(m=>opt(m.id,m.title,m.id===market)).join("");
 $("source").textContent="Coverage and balances use the last block recorded for each private market.";
 await render();
}
async function render(){
 const epoch=++loading;
 document.querySelectorAll(".views button").forEach(b=>{if(b.dataset.view===view)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");});
 if(view==="coverage")return coverage();
 if(view==="offers")return bids();
 if(view==="cases"){if(caseId&&!creating){$("content").innerHTML=empty("Loading case record…");const current=await api("-case?id="+enc(caseId));if(epoch!==loading)return;caseData=current;}return cases();}
 const all=markets();if(!all.some(m=>m.id===timelineId))timelineId=all[0]?.id||"";
 if(timelineId){$("content").innerHTML=empty("Loading commission history…");const d=await api("-history?id="+enc(timelineId));if(epoch!==loading)return;historyCache=d.history;before=d.next_before;}
 else{historyCache=[];before=null;}timeline();
}
function coverage(){
 const rows=markets(),allSignals=rows.flatMap(m=>m.signals.map(s=>({m,s})));
 const priority=["pending","outage","handover","coverage","renewal","accept","launch","fund","selection","claim","close","refresh"];
 const signals=allSignals.filter(x=>!signalFilter||x.s.kind===signalFilter).sort((a,b)=>priority.indexOf(a.s.kind)-priority.indexOf(b.s.kind));
 const categories=[...new Set(allSignals.map(x=>x.s.kind))],scopeChoice='<label>Action type<select id="signalFilter">'+opt("","All open actions",!signalFilter)+[...new Set([...categories,...(signalFilter?[signalFilter]:[])])].map(c=>opt(c,human(c),signalFilter===c)).join("")+'</select></label>';
 const items=signals.map(({m,s})=>`<div class="signal"><small>${esc(m.title)} · ${esc(signRole(s.owner))}</small><h3>${esc(s.label)}</h3><p>${esc(s.detail)}</p>
 ${s.kind==="refresh"?'<button class="secondary" data-refresh="'+esc(m.id)+'">Read current contract state</button>':link(m.id,s.section,s.kind==="handover"?"Review standby takeover":s.kind==="renewal"?"Review renewal terms":"Open commission",issuerAction[s.kind],s.owner,s.agreement_id)}</div>`).join("");
 const groups=rows.map(m=>`<div class="entry"><h3>${esc(m.title)}</h3><small>Revision ${m.revision} · ${esc(human(m.status))}</small>
 <dl class="detail">${detail("Observed block",m.block??"Awaiting funding")}${detail("Chain time",privateTime(m.chain_time))}${m.coverage_end?detail("Next agreement ends",privateTime(m.coverage_end)):""}${m.operator?detail("Vault operator",m.operator):""}</dl>
 <div class="actions"><button class="secondary" data-case="${esc(m.id)}">Open an incident</button>${link(m.id,m.block==null?"offersPanel":"servicePanel",m.block==null?"Open procurement":"Manage operating term")}</div></div>`).join("");
 $("content").innerHTML=frame('<h2>Needs attention</h2>'+scopeChoice+(items||empty("No outstanding coverage actions for this selection.")), '<h2>Market observations</h2>'+(groups||empty("Create a commission to monitor service coverage.")));
 $("signalFilter").onchange=e=>{signalFilter=e.target.value;coverage();};
 document.querySelectorAll("[data-refresh]").forEach(b=>b.onclick=()=>run(async()=>{const m=rows.find(x=>x.id===b.dataset.refresh);const args={id:m.id,revision:m.revision};b.disabled=true;try{await api("-refresh",{...args,token:tokenFor(args)});cmd=null;await reload();notify("Contract observation refreshed.");}finally{b.disabled=false;}}));
 document.querySelectorAll("[data-case]").forEach(b=>b.onclick=()=>run(async()=>{market=b.dataset.case;creating=true;caseId="";view="cases";seturl();await reload();}));
}
function bids(){
 const offers=data.offers.filter(o=>(!market||o.commission_id===market)&&(offerFilter==="all"||!o.review));
 const key=o=>o.commission_id+"/"+o.id;
 let o=offers.find(x=>key(x)===offerId)||offers[0];offerId=o?key(o):"";
 const list='<div class="panelhead"><h2>Offer reviews</h2><select aria-label="Offer review filter" id="bidFilter">'+opt("pending","Awaiting review",offerFilter==="pending")+opt("all","All current offers",offerFilter==="all")+'</select></div>'+
 (records(offers.map(x=>[key(x),x.name,x.market_title+" · "+(x.review?x.review.decision:x.eligible?"Eligible":"Rights or price mismatch")]),offerId)||empty("No current offers match this view.")+'<a href="/commissioning.html">Create a market request</a>');
 let sheet=empty("Choose an offer to inspect price, rights and supplier authority.");
 if(o){const reviewed=o.review?`<p>Last decision · <b>${esc(o.review.decision)}</b> · ${esc(o.review.rationale)}</p>`:"";
 sheet=`<p class="muted">${esc(o.market_title)} · Request revision ${o.revision}</p><h2>${esc(o.name)}</h2><p>${esc(o.objective)}</p><p class="pill ${o.eligible?"":"warning"}">${o.eligible?"Within requested constraints":"Ineligible for approval"}</p>
 <p>${esc(o.policy)}</p><ul class="warning">${o.reasons.map(x=>"<li>"+esc(x)+"</li>").join("")}</ul>
 <dl class="detail">${sum("Quoted term",o.total_price)}${sum("Issuer budget",o.budget)}${sum("Primary retainer",o.primary_price)}${sum("Standby retainer",o.standby_price)}
 ${detail("Service duration",o.term_seconds+" s")}${detail("Deployment cap",o.max_deploy_bps/100+"% offered / "+o.deployment_limit/100+"% requested")}${detail("Supplier compensation",human(o.fee_claim))}${detail("LP fee rights",human(o.fee_rights))}
 ${detail("Issuer exit",human(o.exit_right))}${detail("Authority",o.authority)}${o.provider_wallet?detail("Commercial signer",o.provider_wallet)+detail("Execution",human(o.execution_mode)):""}</dl>
 <details><summary>Offer version</summary><code>${esc(o.sha256)}</code></details>${reviewed}
 <form id="bidForm"><label>Curator rationale<textarea name="rationale" required maxlength="600" rows="2"></textarea></label>
 <div class="actions"><button name="decision" value="approve" ${!o.eligible||o.pending?"disabled":""}>Approve offer</button><button class="secondary" name="decision" value="reject" ${o.pending?"disabled":""}>Reject offer</button></div></form>
 <p class="muted">The local curator records this decision. The issuer signs any required funding or authority changes.</p>`;}
 $("content").innerHTML=frame(list,sheet);$("bidFilter").onchange=e=>{offerFilter=e.target.value;bids();};
 choose(k=>{offerId=k;bids();});
 if(o)$("bidForm").onsubmit=e=>{e.preventDefault();run(async()=>{const f=e.target,b=e.submitter;
  const args={id:o.commission_id,revision:o.revision,offer_sha256:o.sha256,offer_id:o.id,decision:b.value,rationale:f.rationale.value.trim()};
  b.disabled=true;try{await api("-review",{...args,token:tokenFor(args)});cmd=null;await reload();notify("Curator decision recorded for "+o.name+".");}finally{b.disabled=false;}});};
}
function cases(){
 const matching=data.cases.filter(c=>(!market||market===c.commission_id)&&(caseFilter==="all"||((c.status==="resolved")===(caseFilter==="resolved"))));
 matching.sort((a,b)=>["critical","urgent","routine"].indexOf(a.severity)-["critical","urgent","routine"].indexOf(b.severity)||b.updated_at.localeCompare(a.updated_at));
 const list='<div class="panelhead"><h2>Incident cases</h2><button id="newCase">Open a case</button></div><label>Case status<select id="caseFilter">'+["open","resolved","all"].map(s=>opt(s,human(s),s===caseFilter)).join("")+'</select></label>'+
 (records(matching.map(c=>[c.id,c.title,title(c.commission_id)+" · "+c.severity+" · "+c.status+(c.assignee?" · "+c.assignee:"")]),caseId)||empty("No matching incident cases."));
 let sheet=empty("Select a case to read the record, assign its owner or add a note.");
 if(creating)sheet='<h2>Open incident case</h2><form id="caseForm"><label>Commission<select name="commission_id" required>'+markets().map(m=>opt(m.id,m.title)).join("")+'</select></label><label>Case title<input name="title" maxlength="140" required></label><label>Priority<select name="severity">'+["routine","urgent","critical"].map(s=>opt(s,human(s))).join("")+'</select></label>'+caseFields()+'<button>Create case</button></form>';
 else if(caseData&&matching.some(c=>c.id===caseData.id)){const c=caseData;
 const targetMarket=data.markets.find(m=>m.id===c.commission_id);
 const choices=c.status==="resolved"?["reopen"]:["note","assign",...(c.status==="open"?["acknowledge"]:[]),"resolve"];
 sheet=`<p class="muted">${esc(title(c.commission_id))} · Case revision ${c.revision}</p><h2>${esc(c.title)}</h2><dl class="detail">${detail("Priority",c.severity)}${detail("Status",c.status)}${detail("Assigned to",c.assignee??"Unassigned")}${detail("Opening market revision",c.opened_at_revision)}</dl>
 ${!targetMarket.pending&&targetMarket.status==="active"&&!targetMarket.outage&&c.status!=="resolved"?
 '<details><summary>Report an operator outage</summary><form id="outageForm"><p>Record the outage as the local issuer. Operating authority stays with the current provider until the issuer authorizes a handover.</p><label>Issuer outage reason<textarea name="rationale" required maxlength="480"></textarea></label><button>Record issuer outage</button></form></details>':""}
 ${targetMarket.outage?'<p class="warning">An issuer outage is on record. '+link(c.commission_id,"servicePanel","Open issuer handover controls","replace",targetMarket.issuer)+'</p>':""}
 <form id="caseForm"><label>Action<select name="action" aria-label="Action">${choices.map(s=>opt(s,human(s))).join("")}</select></label><label id="assignment" hidden>Assign to<input name="assignee" maxlength="80"></label>${caseFields()}<button>Save case update</button></form><h3>Case timeline</h3>${c.events.slice().reverse().map(x=>`<div class="entry"><small>${esc(localTime(x.at))} · ${esc(x.actor)}</small><p><strong>${esc(human(x.action))}</strong>${x.action==="assign"?" · "+esc(x.assignee):""}</p><p>${esc(x.note)}</p></div>`).join("")}`;}
 $("content").innerHTML=frame(list,sheet);
 bind("newCase",()=>{creating=true;caseId="";caseData=null;cases();});
 $("caseFilter").onchange=e=>{caseFilter=e.target.value;caseId="";caseData=null;creating=false;cases();};
 choose(async k=>{creating=false;caseId=k;await render();});
 const outageForm=$("outageForm");
 if(outageForm)outageForm.onsubmit=e=>{e.preventDefault();run(async()=>{
  const m=data.markets.find(x=>x.id===caseData.commission_id);
  const args={case_id:caseId,id:m.id,revision:m.revision,rationale:outageForm.rationale.value.trim()};
  const b=e.submitter;b.disabled=true;try{await api("-outage",{...args,token:tokenFor(args)});cmd=null;await reload();notify("Issuer outage recorded. Review the handover controls.");}finally{b.disabled=false;}
 });};
 const f=$("caseForm");
 if(f){const action=f.elements.action;
 if(action)action.onchange=()=>{$("assignment").hidden=action.value!=="assign";f.assignee.required=action.value==="assign";};
 f.onsubmit=e=>{e.preventDefault();run(async()=>{const args={action:creating?"create":action.value,actor:f.actor.value.trim(),note:f.note.value.trim()};
 if(creating)Object.assign(args,{title:f.elements.namedItem("title").value.trim(),commission_id:f.commission_id.value,severity:f.severity.value});else{Object.assign(args,{case_id:caseId,revision:caseData.revision});if(args.action==="assign")args.assignee=f.assignee.value.trim();}
 const b=e.submitter;b.disabled=true;try{const c=await api("-case",{...args,token:tokenFor(args)});cmd=null;caseId=c.id;creating=false;caseFilter=c.status==="resolved"?"resolved":"open";await reload();notify("Case update saved.");}finally{b.disabled=false;}});};}
}
function caseFields(){return '<label>Recorded by<input name="actor" maxlength="80" required></label><label>Note<textarea name="note" maxlength="1600" rows="3" required></textarea></label><p class="muted">Names are entered by desk users. Case updates do not change contracts.</p>';}
function timeline(){
 const rows=markets();const doc=historyCache.map(h=>`<div class="entry"><small>${esc(localTime(h.at))} · Revision ${h.revision}</small><h3>${esc(human(h.action))} · ${esc(signRole(h.role))}</h3>
 ${h.rationale?"<p>"+esc(h.rationale)+"</p>":""}${h.decision?"<p>Decision · "+esc(h.decision)+"</p>":""}
 ${h.receipts.length?`<details><summary>${h.receipts.length} retained receipt(s) · block ${h.block}</summary>${h.receipts.map(x=>'<p><a href="/activity.html?id='+enc(timelineId)+'&amp;tx='+enc(x)+'"><code>'+esc(x)+'</code></a></p>').join("")}</details>`:""}</div>`).join("");
 $("content").innerHTML=frame('<h2>Commission activity</h2>'+records(rows.map(m=>[m.id,m.title,"Revision "+m.revision]),timelineId),'<h2>'+esc(title(timelineId)||"Activity")+'</h2>'+(timelineId?'<p><a href="/activity.html?id='+enc(timelineId)+'">Inspect all activity and receipts</a></p>':'')+doc+(before?'<button id="older" class="secondary">Load earlier actions</button>':""));
 choose(async k=>{timelineId=k;await render();});bind("older",async()=>{const id=timelineId,p=before,b=$("older");b.disabled=true;try{const next=await api("-history?id="+enc(id)+"&before="+p);if(id===timelineId&&p===before&&view==="history"){historyCache.push(...next.history);before=next.next_before;timeline();}}finally{b.disabled=false;}});
}
$("scope").onchange=e=>run(async()=>{market=e.target.value;caseId="";caseData=null;seturl();await render();});
bind("reload",()=>reload());
document.querySelectorAll(".views button").forEach(b=>b.onclick=()=>run(async()=>{view=b.dataset.view;notify();seturl();await render();}));
run(()=>reload());
