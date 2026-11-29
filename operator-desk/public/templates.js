"use strict";
const el=id=>document.getElementById(id);
const elem=(tag,text)=>{const n=document.createElement(tag);n.textContent=text??"";return n;};
let selected,source,revision,list=[];
async function api(path,body){
 const opts={cache:"no-store"};
 if(body){opts.method="POST";opts.headers={"Content-Type":"application/json"};opts.body=JSON.stringify(body);}
 const r=await fetch("/api/"+path,opts),j=await r.json();if(!r.ok)throw Error(j.error||"Request failed");return j;
}
function showError(err){el("notice").textContent=err.message;}
function money(val){const n=BigInt(val);return (n/1000000n).toLocaleString("en-US")+"."+String(n%1000000n).padStart(6,"0");}
async function command(op,body){
 const cache="issuer-template.manager-command",signature=JSON.stringify([op,body]);let pending;
 try{pending=JSON.parse(sessionStorage.getItem(cache));}catch{}
 if(pending?.signature!==signature)pending={token:crypto.randomUUID(),signature};
 sessionStorage.setItem(cache,JSON.stringify(pending));
 const result=await api("issuer-template-"+op,{...body,token:pending.token});sessionStorage.removeItem(cache);return result;
}
function page(id,version){return "/templates.html?"+new URLSearchParams({id,version});}
function mark(){for(const b of el("items").querySelectorAll("button"))b.setAttribute("aria-current",String(b.dataset.id===selected?.id));}
async function openVersion(id,v){
 const p=new URLSearchParams({id});if(v)p.set("version",v);
 const r=await api("issuer-template?"+p);selected=r;el("label").textContent=r.label;
 el("version").replaceChildren(...r.versions.map(i=>new Option("Version "+i.version+" · "+i.label,i.version)));
 el("version").value=String(r.version);const newest=r.versions[0].version===r.version;
 el("origin").textContent="Saved "+new Date(r.created_at).toLocaleString()+" · "+(newest?"Current version":"Earlier version");
 const use=new URLSearchParams({template:r.id,version:r.version});
 el("use").href="/commissioning.html?"+use;use.set("mode","revise");el("edit").href="/commissioning.html?"+use;el("edit").hidden=!newest;
 el("duplicate").elements.label.value=r.label.slice(0,94)+" copy";
 const t=r.terms;
 const props=[["Market name",t.title],["Issuer",t.issuer],["Objective",t.objective],["Price reference",t.reference],["Asset inventory",money(t.asset_inventory)+" tokens"],["Quote inventory",money(t.quote_inventory)+" dUSD"],["Service budget",money(t.service_budget)+" dUSD"],["Term",t.term_seconds+" seconds"],["Customer order",money(t.trade_size)+" · "+(t.direction==="asset_to_quote"?"sell asset for quote":"buy asset with quote")],["Quote outflow limit",money(t.flow_budget)+" dUSD"],["Deployment ceiling",(t.max_deploy_bps/100)+"%"],["LP fee rights",t.fee_rights==="issuer"?"Issuer retains LP fees":"No entitlement requested"],["Exit right",t.exit_right==="issuer_recall"?"Issuer can recall capital":"Locked through the term"]];
 el("terms").replaceChildren(...props.flatMap(([name,value])=>[elem("dt",name),elem("dd",value)]));
 el("uses").replaceChildren(...r.requests.map(u=>{const p=elem("p"),a=elem("a","Open commission "+u.request_id.slice(0,10));a.href="/commissioning.html?"+new URLSearchParams({id:u.request_id});p.append(a,document.createTextNode(" · "+new Date(u.created_at).toLocaleString()));return p;}));
 if(!r.requests.length)el("uses").append(elem("p","No requests created from this version."));
 el("identity").textContent=JSON.stringify({id:r.id,version:r.version,terms_sha256:r.terms_sha256,origin:r.origin},null,2);
 el("details").hidden=false;el("sourcePanel").hidden=true;el("nothing").hidden=true;mark();
 history.replaceState(null,"",page(r.id,r.version));
}
function listing(){
 el("items").replaceChildren(...list.map(r=>{const b=elem("button",r.label+" · v"+r.version);b.dataset.id=r.id;b.onclick=()=>openVersion(r.id,r.version).catch(showError);return b;}));
 if(!list.length)el("items").append(elem("p","No saved templates."));mark();
}
async function start(){
 const q=new URLSearchParams(location.search);list=(await api("issuer-templates")).templates;listing();
 if(q.has("source")){
  source=q.get("source");const w=await api("commission?"+new URLSearchParams({id:source}));revision=Number(q.get("revision")||w.revision);
  if(revision!==w.revision)throw Error("The commissioning record changed. Open the current request and save its terms.");
  el("sourceInfo").textContent=w.request.title+" · "+w.request.issuer+" · revision "+w.revision;el("save").elements.label.value=w.request.title;
  el("sourcePanel").hidden=false;return;
 }
 if(q.has("id"))return openVersion(q.get("id"),q.get("version"));
 if(list.length)return openVersion(list[0].id,list[0].version);el("nothing").hidden=false;
}
function handler(fn){return async e=>{e.preventDefault();const b=e.submitter;b.disabled=true;try{await fn();}catch(err){showError(err);}finally{b.disabled=false;}};}
el("save").onsubmit=handler(async()=>{const r=await command("save",{source_id:source,source_revision:revision,label:el("save").elements.label.value});location.assign(page(r.id,r.version));});
el("duplicate").onsubmit=handler(async()=>{const r=await command("duplicate",{id:selected.id,version:selected.version,label:el("duplicate").elements.label.value});location.assign(page(r.id,r.version));});
el("version").onchange=()=>openVersion(selected.id,el("version").value).catch(showError);
start().catch(showError);
