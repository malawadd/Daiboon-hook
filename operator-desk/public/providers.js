"use strict";
(() => {
  const el=id=>document.getElementById(id);
  const make=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
  const link=(text,href)=>{const a=make("a",text);a.href=href;return a;};
  const names={signed_wallet:"Wallet-signed bid",unsigned_import:"Unsigned import",desk_reference:"Desk reference"};
  const format=raw=>{const n=BigInt(raw);return (n/1000000n).toLocaleString("en-US")+"."+(n%1000000n).toString().padStart(6,"0");};
  const note=t=>{const p=make("p",t);p.className="muted";return p;};
  const reqLink=(m,path,label,params={})=>link(label,path+"?"+new URLSearchParams({id:m.commission_id,...params}));
  async function api(path,body){
    const r=await fetch("/api/"+path,{method:body?"POST":"GET",headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined,cache:"no-store"});
    const d=await r.json();if(!r.ok)throw Error(d.error||"Request failed");return d;
  }
  let data,selected="";
  const short=id=>id.slice(0,8)+"…"+id.slice(-6);
  function caption(p){return p.label+" · "+(p.commercial_wallet?short(p.commercial_wallet):p.kind==="unsigned_import"?p.offers[0].commission_title:names[p.kind]);}
  function fits(p){
    const term=el("find").value.trim().toLowerCase(),kind=el("kind").value,cap=el("capability").value;
    if(kind&&p.kind!==kind)return false;
    const text=[p.label,p.commercial_wallet,...p.offers.flatMap(o=>[o.name,o.author,o.policy,o.commission_title])].filter(Boolean).join(" ").toLowerCase();
    if(term&&!text.includes(term))return false;
    if(!cap)return true;
    if(cap==="operated")return !!p.operations.length;
    if(cap==="standby")return p.mandates.some(m=>m.slot==="standby");
    if(cap==="externally_signed")return p.offers.some(o=>o.execution_mode==="provider_owned");
    return p.offers.some(o=>o.strategy===cap);
  }
  function balances(p){
    const box=make("div");
    for(const b of p.balances){
      const row=make("div");row.className="balance";
      row.append(make("p",format(b.earned_raw)+" earned · "+format(b.paid_raw)+" paid to agreement payees · "+format(b.due_raw)+" outstanding"),
        note("Network "+b.network+" · quote token "+b.quote_token));
      if(p.commercial_wallet)row.append(note("Receipt-matched transfers to the commercial signer: "+format(b.paid_to_commercial_wallet_raw)+"."));
      box.append(row);
    }
    if(!p.balances.length)box.append(note("No funded agreement linked to these terms."));
    return box;
  }
  function submitted(o){
    const a=make("article");
    a.append(make("h3",o.name),make("p",o.policy),
      make("p",format(o.daily_price_raw)+" quote units per day · deployment cap "+(Number(o.deployment_cap_bps)/100)+"% · "+o.execution_mode.replaceAll("_"," ")),
      make("p","Offer source: "+o.author+". "+(o.eligible?"Eligible in this request.":o.reasons.join(" "))+" Curator decision: "+(o.review||"pending")+"."),
      reqLink(o,"/commissioning.html",o.commission_title));
    const details=make("details");details.append(make("summary","Inspect terms and selections"),
      make("pre",JSON.stringify({offer_id:o.offer_id,current_terms_sha256:o.source_sha256,signed_offer_sha256:o.signed_offer_sha256,
        signed_revision:o.signed_revision,term_seconds:o.term_seconds,term_price_raw:o.term_price_raw,selected_at:o.selections},null,2)));
    a.append(details);return a;
  }
  function mandate(m){
    const a=make("article"),line=make("div");line.className="links";
    line.append(reqLink(m,"/commissioning.html","Issuer record"),reqLink(m,"/finance.html","Payee statement",{provider:m.recipient}));
    a.append(make("h3",m.commission_title+" · "+m.slot),
      make("p","Agreement "+m.agreement_id+" · "+m.market_status.replaceAll("_"," ")+" · "+(m.cancelled?"ended early":m.accepted?"accepted":"awaiting acceptance")),
      make("p","Contracted "+format(m.contracted_raw)+" quote units · earned "+format(m.earned_raw)+" · paid "+format(m.paid_raw)),
      note("Agreement payee "+m.recipient+" · observed at block "+m.observed_block),line);
    if(m.transfers.length){
      const d=make("details");d.append(make("summary","Matched escrow transfers ("+m.transfers.length+")"));
      for(const t of m.transfers){
        const line=make("p",format(t.amount_raw)+" quote units · block "+t.block+" · ");
        line.append(reqLink(m,"/activity.html",t.tx_hash,{tx:t.tx_hash}));d.append(line);
      }
      a.append(d);
    }
    if(!m.receipt_matches)a.append(note("The paid balance and retained matched transfers differ."));
    return a;
  }
  function invite(p){
    const box=make("section");
    box.append(make("h3","Invite this wallet"));
    if(!data.open_requests.length){box.append(note("Create an unfunded request that is accepting offers."),link("Create a request","/commissioning.html"));return box;}
    const form=make("form");form.className="filters";const label=make("label","Open request"),select=make("select");
    select.id="inviteRequest";select.required=true;
    for(const r of data.open_requests)select.add(new Option(r.title+" · "+r.issuer,r.id));
    label.append(select);const submit=make("button","Create invitation");submit.className="primary";submit.type="submit";
    const result=make("p");result.id="inviteResult";result.setAttribute("role","status");
    form.append(label,submit);box.append(form,result);
    form.onsubmit=async e=>{e.preventDefault();submit.disabled=true;result.textContent="";
      try{const r=await api("supplier-invitations",{id:select.value,provider_wallet:p.commercial_wallet,label:("Repeat supplier: "+p.label).slice(0,120)});
        const uri=new URL(r.url);
        if(uri.protocol!=="http:"||!["127.0.0.1","localhost"].includes(uri.hostname)||uri.pathname!=="/supplier.html")throw Error("Unexpected supplier listener");
        const a=link("Open private invitation",r.url);a.target="_blank";a.rel="noopener noreferrer";
        result.append(a,document.createTextNode(" · The link contains this wallet’s private invitation. Copy its address for the supplier."));
      }catch(err){result.textContent=err.message;submit.disabled=false;}
    };return box;
  }
  function show(){
    const panel=el("panel"),p=data.providers.find(x=>x.id===selected);
    panel.replaceChildren();if(!p){panel.append(make("p","Choose a supplier to inspect its terms."));return;}
    panel.append(make("h2",p.label),note(names[p.kind]+(p.commercial_wallet?" · "+p.commercial_wallet:"")),
      make("p",({signed_wallet:"The desk verified this wallet’s bid on its original request. A signed offer identifies a key. The funded agreement identifies the actual payee.",
            unsigned_import:"These terms were entered on this request. The author label is self-reported. A desk wallet executes any funded mandate.",
            desk_reference:"This supplier is a local reference role. Its transactions use disposable fixture accounts."})[p.kind]));
    if(p.commercial_wallet)panel.append(invite(p));
    panel.append(make("h3","Offers ("+p.offers.length+")"));
    p.offers.forEach(o=>panel.append(submitted(o)));
    panel.append(make("h3","Funded terms ("+p.mandates.length+")"),balances(p));p.mandates.forEach(m=>panel.append(mandate(m)));
    panel.append(make("h3","Mined liquidity operations ("+p.operations.length+")"));
    if(!p.operations.length)panel.append(note("No retained management transaction for this supplier."));
    for(const op of p.operations)panel.append(make("p",op.commission_title+" · block "+op.block+" · "+op.gas_used+" gas"),
      note("Execution signer "+op.signer),reqLink(op,"/activity.html","Inspect "+op.hash,{tx:op.hash}));
  }
  function filter(){
    const list=el("list"),rows=data.providers.filter(fits);list.replaceChildren();
    if(!rows.some(p=>p.id===selected))selected=rows[0]?.id||"";
    for(const p of rows){
      const b=make("button",p.label);b.type="button";b.setAttribute("aria-pressed",p.id===selected?"true":"false");
      b.append(make("small",names[p.kind]+" · "+p.offers.length+" offers · "+p.mandates.length+" agreements"));
      b.onclick=()=>{selected=p.id;filter();};list.append(b);
    }
    el("status").textContent=rows.length+" of "+data.providers.length+" saved suppliers.";
    if(!rows.length){
      list.append(make("p",data.providers.length?"No matching suppliers.":"Supplier history starts with an issuer request."));
      if(!data.providers.length)list.append(link("Commission a market","/commissioning.html"));
    }
    show();
  }
  function compare(){
    const target=el("comparison");target.replaceChildren();
    const values=[el("left").value,el("right").value];
    if(!values.every(Boolean))return;
    if(values[0]===values[1]){target.append(note("Choose two different suppliers."));return;}
    for(const id of values){
      const p=data.providers.find(x=>x.id===id),a=make("article");a.className="compare-card";
      a.append(make("h3",p.label),note(names[p.kind]),make("p",p.offers.length+" offers · "+p.mandates.length+" funded agreements · "+p.operations.length+" mined operations"),
        make("p","Closed issuer markets under these terms: "+new Set(p.mandates.filter(m=>m.market_status==="closed").map(m=>m.commission_id)).size),balances(p));
      target.append(a);
    }
  }
  async function load(){
    const previous=[el("left").value,el("right").value];
    data=await api("providers");
    for(const [i,key] of ["left","right"].entries()){
      const field=el(key);field.replaceChildren(new Option("Select a supplier",""),...data.providers.map(p=>new Option(caption(p),p.id)));
      if(previous[i])field.value=previous[i];
    }
    filter();compare();
  }
  for(const k of ["find","kind","capability"])el(k).addEventListener(k==="find"?"input":"change",filter);
  el("left").onchange=el("right").onchange=compare;el("reload").onclick=()=>load().catch(err=>el("status").textContent=err.message);
  load().catch(err=>el("status").textContent=err.message);
})();
