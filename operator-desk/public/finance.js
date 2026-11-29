"use strict";
const el=id=>document.getElementById(id);
const words=value=>String(value).replaceAll("_"," ");
function item(tag,text){const e=document.createElement(tag);if(text!=null)e.textContent=text;return e;}
function link(text,href){const a=item("a",text);a.href=href;return a;}
function options(select,rows,preferred){select.replaceChildren(...rows.map(([value,title])=>new Option(title,value)));if(rows.some(([value])=>value===preferred))select.value=preferred;}
function fmt(raw){const n=BigInt(raw),s=n<0n?-n:n;return (n<0n?"−":"")+(s/1000000n).toLocaleString("en-US")+"."+String(s%1000000n).padStart(6,"0");}
function time(sec){return new Date(sec*1000).toISOString().slice(0,19).replace("T"," ")+" UTC";}
async function get(url){const response=await fetch(url,{cache:"no-store"});const data=await response.json();if(!response.ok)throw Error(data.error||"Could not load the statement");return data;}
function error(err){el("feedback").textContent=err.message;}
let markets=[],statement=null,sequence=0;
function clear(){statement=null;el("handoff").hidden=true;el("handoff").removeAttribute("href");el("statement").hidden=true;el("csv").disabled=el("json").disabled=true;}
function marketOptions(selected){
 const rows=markets.filter(m=>!el("issuer").value||m.issuer===el("issuer").value);
 options(el("market"),rows.map(m=>[m.id,m.title]),selected);
}
function dateOptions(keep=false){
 const m=markets.find(m=>m.id===el("market").value);
 const rows=(m?.periods||[]).map(p=>[String(p.revision),p.revision+" · "+words(p.action)]);
 options(el("first"),rows,keep?el("first").value:rows[0]?.[0]);
 options(el("last"),rows,keep?el("last").value:rows.at(-1)?.[0]);
 options(el("provider"),[["","All payees"],...Object.entries(m?.payees||{}).map(([a,r])=>[a,(r.startsWith("external_")?"Supplier wallet":r)+" · "+a.slice(0,8)+"…"+a.slice(-4)])],el("provider").value);
}
async function loadCatalog(){
 const previous=el("market").value||new URLSearchParams(location.search).get("id");
 markets=(await get("/api/finance-markets")).markets;
 options(el("issuer"),[["","All issuers"],...Array.from(new Set(markets.map(m=>m.issuer))).map(x=>[x,x])],el("issuer").value);
 marketOptions(previous);
 if(previous && markets.length && !markets.some(m=>m.id===previous)){
  const select=el("market");
  select.prepend(new Option("Choose a market",""));select.value="";
  dateOptions();clear();el("empty").hidden=true;
  el("feedback").textContent="Requested market is unavailable. Select a funded market to open its statement.";
  return;
 }
 dateOptions();
 el("empty").hidden=!!markets.length;
 if(markets.length)await loadStatement();else{clear();el("feedback").textContent="";}
}
async function loadStatement(){
 const ticket=++sequence;clear();if(!el("market").value)return;
 const params=new URLSearchParams({id:el("market").value,first:el("first").value,last:el("last").value});
 if(el("provider").value)params.set("provider",el("provider").value);
 el("feedback").textContent="Loading recorded balances…";
 try{const s=await get("/api/finance-statement?"+params);if(ticket!==sequence)return;statement=s;render(s);el("feedback").textContent="";}catch(err){if(ticket===sequence)error(err);}
}
function render(s){
 const b=s.closing,p=s.period,qt=s.symbols.quote;
 const current="/commissioning.html?id="+encodeURIComponent(s.request_id);
 el("marketTitle").textContent=s.title;
 el("handoff").href="/api/market-handoff?"+new URLSearchParams({id:s.request_id});el("handoff").hidden=false;
 el("range").textContent="Revisions "+p.first_revision+"–"+p.last_revision+" · closing block "+b.block.toLocaleString()+" · "+time(b.chain_timestamp);
 el("evidence").textContent="Issuer "+s.issuer_role+" · private chain · synthetic tokens";
 const metrics=[["Held in service escrow",b.escrow_raw],["Earned and unpaid",b.due_raw],["Reserved for unearned service",b.unvested_reserved_raw],["Available to refund",b.refundable_raw]];
 el("summary").replaceChildren(...metrics.map(([label,value])=>{const d=item("div");d.append(item("b",fmt(value)),item("span",label));return d;}));
 el("scope").textContent="Whole-market balances in "+qt+". Service escrow is held separately from capital in the issuer vault.";
 el("assetHead").textContent=s.symbols.asset;el("quoteHead").textContent=qt;
 const inv=b.inventory;
 const grid=[["Idle in vault","idleAsset","idleQuote"],["In liquidity positions","positionAsset","positionQuote"],["Total current holdings","totalAsset","totalQuote"],["Cumulative collected fees","collectedAssetFees","collectedQuoteFees"]];
 el("inventory").replaceChildren(...grid.map(([name,a,q])=>{const tr=item("tr"),head=item("th",name);head.scope="row";tr.append(head,item("td",fmt(inv[a])),item("td",fmt(inv[q])));return tr;}));
 el("recall").href=current+"#servicePanel";
 const totals=s.payee_totals;
 el("payeeTotal").textContent=(s.provider_filter?"Selected payee":"All payees")+" · "+fmt(totals.period_earned_raw)+" "+qt+" earned and "+fmt(totals.period_paid_raw)+" paid during this period. "+fmt(totals.due_raw)+" outstanding at close.";
 el("agreements").replaceChildren(...s.agreements.map(a=>{
  const d=item("article");d.className="agreement";
  const role=a.role.startsWith("external_")?"Supplier wallet":a.role;
  d.append(item("h3","Agreement "+a.id+" · "+(a.role_in_term||"service")+" · "+role),item("p","Term "+time(a.start)+" to "+time(a.end)+(a.cancelled?" · cancelled "+time(a.cancelledAt):a.covers?" · in coverage":a.accepted?" · accepted":" · awaiting acceptance")));
  const address=item("p",a.provider);address.className="small word";d.append(address);
  d.append(item("p","Contracted "+fmt(a.total)+" "+qt+" · earned "+fmt(a.earned)+" · paid "+fmt(a.paid)+" · claimable "+fmt(a.claimable)));
  d.append(item("p","Paid in period "+fmt(a.period_paid_raw)+" · "+a.payment_receipts.length+" matched payment receipt"+(a.payment_receipts.length===1?"":"s")));
  if(BigInt(a.claimable)>0n){if(a.role.startsWith("external_"))d.append(item("p","Provider-owned wallet. The payee signs its claim from the supplier invitation."),link("Manage supplier invitation",current+"#supplierInvites"));else d.append(link("Review claim in commissioning",current+"#servicePanel"));}
  return d;
 }));
 const requested=new URLSearchParams(location.search).get("tx"),fills=el("customerFills");
 let focused=null;
 fills.replaceChildren(...s.customer_settlements.slice().reverse().map(f=>{
  const d=item("details");d.className="entry";d.dataset.tx=f.tx_hash;
  d.append(item("summary",fmt(f.input_debited_raw)+" "+s.symbols[f.input_unit]+" for "+fmt(f.output_credited_raw)+" "+s.symbols[f.output_unit]+" · block "+f.block));
  const body=item("div");body.className="word";
  for(const [title,value] of [["Customer wallet",f.wallet],["Received by",f.recipient],["Order minimum",fmt(f.minimum_out_raw)+" "+s.symbols[f.output_unit]],["Input token",f.input_token],["Output token",f.output_token],["Order ID",f.order_id],["Transaction",f.tx_hash],["Pool swap log",f.swap_log_index]])if(value!=null)body.append(item("p",title+" · "+value));
  for(const move of f.transfers)body.append(item("p","Transfer log "+move.log_index+" · "+move.from+" to "+move.to+" · "+move.amount_raw+" base units"));
  body.append(link("Open receipt in activity","/activity.html?"+new URLSearchParams({id:s.request_id,tx:f.tx_hash})));d.append(body);
  if(requested?.toLowerCase()===f.tx_hash.toLowerCase()){d.open=true;focused=d;}return d;
 }));
 if(!s.customer_settlements.length)fills.append(item("p","No settled customer orders in this period."));
 if(requested&&!focused)fills.prepend(item("p","The requested customer receipt does not appear in this market and revision range."));
 const flows=el("flows");flows.replaceChildren();
 if(!s.provider_filter && s.market_flow_totals.length){
  const wrapper=item("details"),list=item("ul");
  wrapper.append(item("summary","Period totals by movement and token"));
  for(const f of s.market_flow_totals)list.append(item("li",words(f.kind)+" · "+fmt(f.amount_raw)+" "+s.symbols[f.unit]));
  wrapper.append(list);flows.append(wrapper);
 }
 el("entries").replaceChildren(...s.entries.slice().reverse().map(e=>{
  const d=item("details");d.className="entry";d.append(item("summary",words(e.kind)+" · "+fmt(e.amount_raw)+" "+s.symbols[e.unit]+" · block "+e.block));
  const content=item("div");content.className="word";
  for(const [label,value] of [["Transaction",e.tx_hash],["Block hash",e.block_hash],["From",e.from],["To",e.to],["Agreement",e.agreement_id],["Receipt log",e.log_index],["Matched claim log",e.claim_log_index]])if(value!=null)content.append(item("p",label+" · "+value));
  content.append(link("Open receipt in activity","/activity.html?"+new URLSearchParams({id:s.request_id,tx:e.tx_hash})));
  d.append(content);return d;
 }));
 if(!s.entries.length)el("entries").append(item("p","No matching token or fee movements were recorded in this period."));
 const rec=s.reconciliation;
 el("residual").textContent="Observed escrow change "+fmt(rec.market_escrow_change_raw)+" "+qt+" · net escrow transfers "+fmt(rec.market_escrow_net_transfer_raw)+" · difference "+fmt(rec.market_escrow_residual_raw)+". "+(rec.all_selected_payments_matched?"Every selected agreement’s change in paid balance matches its escrow-to-payee transfer evidence.":"Some paid balances do not match the retained transfer evidence.");
 el("identities").textContent=JSON.stringify({network:s.network,pool:s.pool_id,contracts:s.contracts,closing_block:b.block_hash,statement_sha256:s.sha256},null,2);
 el("statement").hidden=false;if(focused)focused.scrollIntoView({block:"center"});el("csv").disabled=el("json").disabled=false;
}
function download(text,type,ext){const u=URL.createObjectURL(new Blob([text],{type}));const a=link("",u);a.download="market-statement-"+statement.request_id+"-"+statement.period.first_revision+"-"+statement.period.last_revision+"."+ext;a.click();setTimeout(()=>URL.revokeObjectURL(u),1500);}
function asCsv(s){
 const header=["record","description","market","network","pool","agreement","payee","token","amount_raw","scale_decimals","revision","block","tx_hash","log_index","from","to"];
 const rows=[header];
 function add(record,name,unit,amount,meta={}){rows.push([record,name,s.request_id,s.network,s.pool_id,meta.id,meta.payee,s.contracts[unit],amount,s.decimals[unit],meta.rev,meta.block,meta.tx,meta.log,meta.from,meta.to]);}
 for(const [side,b] of [["opening",s.opening],["closing",s.closing]])if(b){
  const meta={rev:side==="opening"?s.period.first_revision-1:s.period.last_revision,block:b.block};
  for(const key of ["escrow_raw","earned_raw","paid_raw","due_raw","reserved_raw","refundable_raw","unvested_reserved_raw"])add(side,key,"quote",b[key],meta);
  for(const unit of ["asset","quote"]){const suffix=unit==="asset"?"Asset":"Quote";for(const prefix of ["idle","position","total"])add(side,prefix+"_inventory",unit,b.inventory[prefix+suffix],meta);add(side,"collected_lp_fees",unit,b.inventory["collected"+suffix+"Fees"],meta);}
 }
 for(const a of s.agreements)for(const k of ["total","earned","paid","claimable","period_paid_raw","period_earned_raw","matched_payments_raw"])add("agreement",k,"quote",a[k],{id:a.id,payee:a.provider,rev:s.period.last_revision,block:s.closing.block});
 for(const f of s.customer_settlements){
  const meta={rev:f.revision,block:f.block,tx:f.tx_hash,log:f.swap_log_index};
  add("customer_settlement","wallet_input_debit",f.input_unit,f.input_debited_raw,{...meta,from:f.wallet});
  add("customer_settlement","wallet_output_credit",f.output_unit,f.output_credited_raw,{...meta,to:f.recipient});
  add("order_term","minimum_output",f.output_unit,f.minimum_out_raw,meta);
 }
 for(const e of s.entries)add("movement",e.kind,e.unit,e.amount_raw,{id:e.agreement_id,payee:e.kind==="provider_payment"?e.to:null,rev:e.revision,block:e.block,tx:e.tx_hash,log:e.log_index,from:e.from,to:e.to});
 return rows.map(row=>row.map(v=>{let t=String(v??"");if(/^[=+@\t\r]/.test(t))t="'"+t;return '"'+t.replaceAll('"','""')+'"';}).join(",")).join("\r\n")+"\r\n";
}
function setMarketUrl(){const params=new URLSearchParams({id:el("market").value});history.replaceState(null,"",location.pathname+"?"+params);}
el("market").onchange=()=>{setMarketUrl();dateOptions();loadStatement();};
el("issuer").onchange=()=>{marketOptions(el("market").value);setMarketUrl();dateOptions();loadStatement();};
el("provider").onchange=loadStatement;
el("filters").onsubmit=e=>{e.preventDefault();loadStatement();};
el("reload").onclick=()=>loadCatalog().catch(error);
el("json").onclick=()=>download(JSON.stringify(statement,null,2),"application/json","json");
el("csv").onclick=()=>download(asCsv(statement),"text/csv;charset=utf-8","csv");
loadCatalog().catch(error);
