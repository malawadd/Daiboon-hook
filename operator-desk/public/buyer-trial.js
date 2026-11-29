"use strict";
const stageNames={provision:"Fund and authorize",launch:"Open market",operate:"Deploy liquidity",renew:"Fund replacement service term",settle_predecessor:"Pay predecessor’s vested retainer",trade:"Settle customer trade",replace:"Replace provider",close:"Recover capital"};
const decisionNames={inconclusive:"Evidence incomplete or unmatched",thresholds_met:"Registered thresholds met",thresholds_missed:"Registered thresholds missed"};
let record,requests=[],saved=[],selectedID=new URLSearchParams(location.search).get("id"),sequence=0;
const register=el("register"),observation=el("observation");
async function load(){
  const [list,commissions]=await Promise.all([api("buyer-trials"),api("commissions")]);
  saved=list.trials;requests=commissions.requests;
  options(el("trialPicker"),saved.map(r=>[r.id,(r.buyer||r.protocol?.buyer||r.id)+" · "+r.observation_count+" observations"]),"Choose a trial");
  const available=requests.filter(r=>["requested","selected"].includes(r.status)).map(r=>[r.id,r.title+" · "+r.status]);
  for(const index of [0,1])options(el("issuer"+index),available,"Choose an issuer request");
  el("issuerHint").textContent=available.length<2?"Create two eligible requests with different issuer accounts.":"The two requests must belong to different issuer accounts.";
  el("stages").innerHTML=list.stages.map(k=>[k,stageNames[k]||words(k)]).map(([k,v])=>'<label><input type="checkbox" value="'+k+'" '+(k==="launch"?"checked disabled":"checked")+'>'+v+'</label>').join("");
  if(selectedID)await pick(selectedID);
}
async function pick(id){
  const serial=++sequence;
  selectedID=id;const url=new URL(location.href);
  if(id)url.searchParams.set("id",id);else url.searchParams.delete("id");
  history.replaceState(null,"",url);
  el("trialPicker").value=id||"";
  const r=id?await api("buyer-trial?id="+query(id)):null;
  if(serial!==sequence)return;
  record=r;el("registration").hidden=!!r;el("active").hidden=!r;
  if(r)render();else status("");
}
function render(){
  const r=record,p=r.protocol,d=r.decision;
  el("trialTitle").textContent=p.buyer+" · "+p.incumbent;
  el("protocolLead").textContent="Registered "+r.registered_at+" · observed by "+p.observer+" · "+p.currency;
  el("decision").innerHTML='<h3>'+esc(decisionNames[d.status]||words(d.status))+'</h3><p>'+esc(d.reason)+'</p><p><strong>Assessed workflow</strong> · '+esc(p.stages.map(s=>stageNames[s]||words(s)).join(", "))+(d.full_service_coverage===true?' · complete service workflow':' · selected stages only')+'</p><p class="note">'+esc(r.scope)+'</p>'+
    ((d.gaps||[]).length?'<ul>'+d.gaps.map(g=>'<li>'+esc(g)+'</li>').join("")+'</ul>':"");
  el("pairs").innerHTML=d.pairs?.length?'<table><thead><tr><th>Matched case</th><th>Minutes saved</th><th>Cost saved · '+esc(p.currency)+' minor units</th><th>OMO waivers</th><th>Meets thresholds</th></tr></thead><tbody>'+
    d.pairs.map(pair=>'<tr><td>'+esc(nameFor(pair.request_id))+'</td><td>'+esc(pair.minutes_saved??"Unknown")+'</td><td>'+esc(pair.cost_saved_minor??"Unknown")+'</td><td>'+esc(pair.omo_waivers??"Unknown")+'</td><td>'+esc(pair.thresholds_met==null?"Undetermined":pair.thresholds_met?"Yes":"No")+'</td></tr>').join("")+'</tbody></table>':"";
  el("protocol").textContent=JSON.stringify({sha256:r.protocol_sha256,protocol:p},null,2);
  el("cases").innerHTML=p.issuers.map(i=>{
    const stages=r.omo_evidence?.[i.request_id]?.stages||{};
    return '<article><h3>'+esc(nameFor(i.request_id))+'</h3><p>Incumbent case · '+esc(i.incumbent_reference)+'</p><p>'+
      p.stages.map(s=>esc(stageNames[s])+" — "+(stages[s]?.complete?"receipt recorded":"pending")).join(" · ")+'</p><a href="/commissioning.html?id='+query(i.request_id)+'">Open this commissioning workflow</a></article>';
  }).join("<hr>");
  const remaining=p.issuers.filter(i=>["omo","incumbent"].some(side=>!r.observations.some(o=>o.request_id===i.request_id&&o.side===side)));
  observation.closest("section").hidden=!remaining.length;
  options(el("casePicker"),remaining.map(i=>[i.request_id,nameFor(i.request_id)]));
  observation.elements.observer.value=p.observer;
  updateSides();
  const entries=Array.isArray(r.observations)?r.observations:Object.values(r.observations||{}).flat();
  el("history").innerHTML=entries.length?entries.map(o=>'<details><summary>'+esc(nameFor(o.request_id)+" · "+(o.side==="omo"?"OMO":"Incumbent")+" · "+words(o.outcome))+'</summary><pre>'+esc(JSON.stringify(o,null,2))+'</pre></details>').join(""):"No observations recorded.";
}
function nameFor(id){return requests.find(r=>r.id===id)?.title||record?.protocol.issuers.find(i=>i.request_id===id)?.title||id;}
function updateSides(){
  const id=el("casePicker").value,rows=[["omo","Open Market Operators"],["incumbent","Incumbent process"]];
  options(observation.elements.side,rows.filter(([side])=>!record.observations.some(o=>o.request_id===id&&o.side===side)));
  updateScope();
}
el("casePicker").onchange=updateSides;
function updateScope(){
  const f=observation.elements,opts=[["private_rehearsal","Private rehearsal"]];
  if(f.side.value==="incumbent")opts.push(["external_operation","External operation"]);
  options(f.scope,opts);
}
function localDate(d){const copy=new Date(d.getTime()-d.getTimezoneOffset()*60000);return copy.toISOString().slice(0,23);}
el("timeWindow").onclick=()=>{
  const start=new Date(record.registered_at);
  observation.elements.started_at.value=localDate(start);
  observation.elements.finished_at.value=localDate(new Date());
};
observation.elements.side.onchange=updateScope;
el("evidenceFile").onchange=run(async()=>{
  const file=el("evidenceFile").files[0];if(!file)return;
  const hash=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
  el("evidenceDigest").value=[...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,"0")).join("");
  status("File digest calculated.");
});
el("trialPicker").onchange=run(()=>pick(el("trialPicker").value));
el("new").onclick=run(()=>pick(null));
el("loadCases").onclick=run(async()=>{
  const staged=[...el("stages").querySelectorAll("input:checked")].map(n=>n.value);
  const ids=[el("issuer0").value,el("issuer1").value];
  await load();
  for(const checkbox of el("stages").querySelectorAll("input"))checkbox.checked=staged.includes(checkbox.value);
  ids.forEach((id,i)=>{if(id)el("issuer"+i).value=id;});
  status("Eligible issuer requests refreshed.");
});
el("reload").onclick=run(async()=>{await load();status("Trial records refreshed.");});
el("export").onclick=run(async()=>{
  const current=await api("buyer-trial?id="+query(record.id));
  download("buyer-trial-"+current.id+".json",JSON.stringify(current,null,2));status("Trial evidence exported.");
});
register.onsubmit=run(async()=>{
  if(el("issuer0").value===el("issuer1").value)throw Error("Choose two different issuer requests.");
  const f=register.elements;
  const body={token:crypto.randomUUID(),buyer:f.buyer.value.trim(),observer:f.observer.value.trim(),incumbent:f.incumbent.value.trim(),currency:f.currency.value,measurement_terms:f.measurement_terms.value.trim(),
    stages:[...el("stages").querySelectorAll("input:checked")].map(i=>i.value),
    issuers:[0,1].map(i=>({request_id:el("issuer"+i).value,incumbent_reference:el("reference"+i).value.trim()})),
    thresholds:Object.fromEntries(["min_minutes_saved","min_cost_saved_minor","max_waivers"].map(k=>[k,Number(f[k].value)]))};
  const trial=await api("buyer-trials",body);selectedID=trial.id;await load();status("Comparison protocol registered.");
});
observation.onsubmit=run(async()=>{
  const body=Object.fromEntries(new FormData(observation));
  for(const k of ["minutes","cost_minor"])body[k]=Number(body[k]);
  for(const k of ["started_at","finished_at"])body[k]=new Date(body[k]).toISOString();
  body.waivers=body.waivers.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  const result=await api("buyer-trial-observation",{...body,id:record.id,revision:record.revision,token:crypto.randomUUID()});
  observation.reset();await pick(result.id);status("Observation recorded.");
});
load().catch(e=>status(e.message,true));
