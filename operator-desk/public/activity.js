"use strict";
const get=id=>document.getElementById(id);
const escapeText=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const words=s=>String(s??"").replaceAll("_"," ");
const params=new URLSearchParams(location.search);
let market=params.get("id"), tx=params.get("tx"), generation=0, lookupEpoch=0, cursor=null, shown=[];
const filters=Object.fromEntries(["role","action","kind","status"].map(k=>[k,params.get(k)||""]));
function msg(s="",bad=false){get("feedback").textContent=s;get("feedback").dataset.error=bad;}
function work(f){return async e=>{if(e)e.preventDefault();try{await f(e);}catch(err){msg(err.message,true);}};}
async function api(path,p={}){const r=await fetch("/api/activity"+path+"?"+new URLSearchParams(p),{cache:"no-store"});const d=await r.json();if(!r.ok)throw Error(d.error||"Could not load market activity");return d;}
function url(){const p={id:market,...Object.fromEntries(Object.entries(filters).filter(([,v])=>v))};if(tx)p.tx=tx;history.replaceState(null,"","?"+new URLSearchParams(p));}
function opt(value,label){return '<option value="'+escapeText(value)+'">'+escapeText(label)+'</option>';}
function json(v){return '<pre>'+escapeText(JSON.stringify(v,null,2))+'</pre>';}
function signedAmount(x){const n=BigInt(x),v=n<0n?-n:n;return (n<0n?"−":"")+(v/1000000n).toLocaleString("en-US")+"."+(v%1000000n).toString().padStart(6,"0");}
function effect(e){
 if(e.order){const o=e.order;return '<p><strong>Customer settlement</strong> · '+signedAmount(o.input_debited)+" "+escapeText(o.input_token)+" debited · "+signedAmount(o.output_credited)+" "+escapeText(o.output_token)+" credited. "+(o.transfers_match?"Both transfers match the order.":"The transfer amounts differ from the order.")+"</p>";}
 return (e.movements||[]).map(m=>'<p><strong>'+escapeText(words(m.kind))+'</strong> · '+signedAmount(m.amount_raw)+' '+escapeText(m.unit)+(m.agreement_id==null?"":" · agreement "+escapeText(m.agreement_id))+'</p>').join("");
}
function entry(e){return '<article class="audit-entry"><div class="time">'+(e.at?escapeText(new Date(e.at).toLocaleString()):"Time unrecorded")+'<span>'+escapeText(words(e.kind))+(e.block==null?"":" · block "+e.block)+'</span></div><div><small>'+escapeText(words(e.role))+' · '+escapeText(words(e.status))+(e.revision==null?"":" · revision "+e.revision)+'</small><h3>'+escapeText(words(e.action))+'</h3><p>'+escapeText(e.summary)+'</p>'+effect(e.details)+(e.tx_hash?'<button class="secondary" data-tx="'+escapeText(e.tx_hash)+'">Inspect receipt</button>':'')+'<details><summary>Source record</summary>'+json(e)+'</details></div></article>';}
function bindReceipts(){get("stream").querySelectorAll("[data-tx]").forEach(b=>b.onclick=work(async()=>{await receipt(b.dataset.tx);get("lookup").scrollIntoView();}));}
async function read(append=false){
 if(!market)return;
 const g=++generation;
 const q={id:market,...Object.fromEntries(Object.entries(filters).filter(([,v])=>v))};if(append&&cursor)q.cursor=cursor;
 const d=await api("",q);if(g!==generation)return;
 shown=append?shown.concat(d.events):d.events;
 if(!append){get("filters").innerHTML=Object.entries(d.options).map(([k,values])=>'<label>'+escapeText(({kind:"Record type",role:"Role",status:"Status",action:"Action"})[k])+'<select data-filter="'+k+'">'+opt("","All")+(filters[k]&&!values.includes(filters[k])?opt(filters[k],words(filters[k])):"")+values.map(v=>opt(v,words(v))).join("")+'</select></label>').join("");
 get("filters").querySelectorAll("[data-filter]").forEach(s=>{s.value=filters[s.dataset.filter];s.onchange=work(async()=>{filters[s.dataset.filter]=s.value;url();await read();});});}
 get("count").textContent=shown.length+" shown · "+d.matched+" matching records · "+d.total+" total in "+d.market.title;
 get("stream").innerHTML=shown.map(entry).join("")||'<p class="empty">No records match these filters.</p>';bindReceipts();
 cursor=d.next_cursor;get("more").hidden=!cursor;get("export").disabled=false;
 const dossier=get("dossier");dossier.hidden=!d.market.pool_id;
 if(d.market.pool_id){dossier.href="/api/market-handoff?id="+encodeURIComponent(d.market.id);dossier.download="market-dossier-"+d.market.id+".zip";}else dossier.removeAttribute("href");
}
async function receipt(hash){
 const n=++lookupEpoch;
 get("lookup").hidden=true;msg("");
 const d=await api("-receipt",{id:market,hash});if(n!==lookupEpoch)return;
 tx=d.entry.tx_hash;url();get("receiptSearch").elements.tx.value=tx;
 const v=d.verification;
 const t=v.status==="canonical"?"Matched the private node’s block, signer, gas and event logs.":v.status==="stored"?"Loaded from the saved journal. Live chain verification is unavailable.":"The saved receipt differs from the running private chain.";
 get("lookup").innerHTML='<div class="panelhead"><h2>Transaction receipt</h2><button id="dismiss" class="secondary">Close</button></div><p><code>'+escapeText(tx)+'</code></p><p>'+escapeText(t)+'</p><p>Block '+d.receipt.blockNumber+' · '+escapeText(words(d.entry.action))+' · '+escapeText(words(d.entry.status))+'</p>'+effect(d.entry.details)+'<details><summary>Signer, receipt and logs</summary>'+json(d)+'</details>';
 get("lookup").hidden=false;get("dismiss").onclick=()=>{tx=null;get("lookup").hidden=true;get("receiptSearch").reset();url();};
}
get("receiptSearch").onsubmit=work(()=>receipt(get("receiptSearch").elements.tx.value.trim()));
get("market").onchange=work(async()=>{market=get("market").value;tx=null;lookupEpoch++;for(const k of Object.keys(filters))filters[k]="";get("lookup").hidden=true;get("receiptSearch").reset();msg("");url();await read();});
get("reload").onclick=work(async()=>{await read();if(tx)await receipt(tx);});
get("more").onclick=work(async()=>{get("more").disabled=true;try{await read(true);}finally{get("more").disabled=false;}});
get("export").onclick=work(async()=>{const d=await api("-export",{id:market});const link=document.createElement("a"),u=URL.createObjectURL(new Blob([JSON.stringify(d,null,2)],{type:"application/json"}));link.href=u;link.download="market-activity-"+d.market.id+".json";link.click();setTimeout(()=>URL.revokeObjectURL(u),1200);msg("Market audit exported with its content digest.");});
work(async()=>{const d=await api("-markets");get("market").innerHTML=d.requests.map(r=>opt(r.id,r.title)).join("");
 if(!d.requests.length){get("count").textContent="Create a commissioning request to start its activity record.";get("receiptSearch").hidden=true;return;}
 if(market&&!d.requests.some(r=>r.id===market))throw Error("That commission is unavailable. Select a market to continue.");
 market=market||d.requests[0].id;get("market").value=market;url();await read();if(tx)await receipt(tx);})();
