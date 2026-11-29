"use strict";
(() => {
  const el=id=>document.getElementById(id);
  const node=(tag,text)=>{const element=document.createElement(tag);if(text!==undefined)element.textContent=text;return element;};
  const fmt=raw=>{const n=BigInt(raw), decimals=(n%1000000n).toString().padStart(6,"0").replace(/0+$/,"");return (n/1000000n).toString()+(decimals?"."+decimals:"");};
  const raw=text=>{const v=text.trim();if(!/^\d+(\.\d{1,6})?$/.test(v))throw Error("Enter a positive amount with up to six decimal places.");const [a,b=""]=v.split("."),n=BigInt(a)*1000000n+BigInt(b.padEnd(6,"0"));if(n<=0n||n>=2n**96n)throw Error("The amount is outside the supported range.");return n.toString();};
  const msg=(text,bad=false)=>{el("feedback").textContent=text;el("feedback").classList.toggle("danger",bad);};
  const stamp=v=>new Date(v*1000).toLocaleTimeString();
  function cells(dl,entries){dl.replaceChildren(...entries.map(([a,b])=>{const line=node("div");line.append(node("dt",a),node("dd",b));return line;}));}
  async function api(path,body){
    const res=await fetch("/api/"+path,{method:body?"POST":"GET",headers:body?{"Content-Type":"application/json"}:{},body:body?JSON.stringify(body):undefined,cache:"no-store"});
    const data=await res.json();if(!res.ok)throw Error(data.error||"Request failed.");return data;
  }
  let market=null,ticket=null,generation=0,customerURL=null;
  const customerOnly=document.body.hasAttribute("data-customer-only");
  function customerLink(id){
    if(!customerURL||customerOnly)return;
    const target=new URL(customerURL);if(id)target.searchParams.set("id",id);
    el("customerURL").href=target;el("customerAccess").hidden=false;
  }
  const direction=()=>el("quoteForm").elements.direction.value;
  function symbols(){return direction()==="asset_to_quote"?[market.symbol,market.quote_symbol]:[market.quote_symbol,market.symbol];}
  const receiptFields=r=>[["Transaction",r.tx_hash],["Block",String(r.block)],["Gas used",String(r.gas_used)],["Trader",r.trader],["Block hash",r.block_hash]];
  const orderKey=id=>"omo.trader.pending."+id;
  function clearTicket(){ticket=null;el("quoted").hidden=true;}
  function formChanged(){
    generation++;clearTicket();el("depthResults").replaceChildren();el("execution").replaceChildren();msg("");
    const [input,output]=symbols();el("inputToken").textContent=input;el("outputToken").textContent=output;
    el("walletBalance").textContent="Wallet balance · "+fmt(market.wallet[direction()==="asset_to_quote"?"asset":"quote"])+" "+input+" at recorded block "+market.block;
  }
  function auditLink(id,hash){
    const link=node("a","Trace this transaction");
    link.href="/activity.html?id="+encodeURIComponent(id)+"&tx="+encodeURIComponent(hash);
    return link;
  }
  function receiptDownload(order){
    const save=node("button","Save receipt");save.className="quiet";save.type="button";
    save.onclick=()=>{
      const file=URL.createObjectURL(new Blob([JSON.stringify(order,null,2)],{type:"application/json"}));
      const link=node("a");link.href=file;link.download="trade-"+order.tx_hash+".json";link.click();
      setTimeout(()=>URL.revokeObjectURL(file),1000);
    };
    return save;
  }
  function renderHistory(){
    el("history").replaceChildren();el("ordersCount").textContent=market.orders.length+" settled";
    if(!market.orders.length&&!market.attempts.length&&!market.quote_refusals?.length){el("history").append(node("p","No customer orders recorded."));return;}
    for(const r of market.orders){
      const line=node("article");line.className="order";
      line.append(node("strong",fmt(r.amount_in)+" "+(r.input_token==="asset"?market.symbol:market.quote_symbol)),
        node("span","Received "+fmt(r.amount_out)+" "+(r.output_token==="asset"?market.symbol:market.quote_symbol)),
        node("small","Block "+r.block));
      const details=node("details");details.append(node("summary","Inspect settlement"));const dl=node("dl");cells(dl,receiptFields(r));details.append(dl);
      const actions=node("div");actions.className="market-links";
      if(r.verified_at_execution)actions.append(receiptDownload(r));
      if(!customerOnly)actions.append(auditLink(market.id,r.tx_hash));details.append(actions);
      line.append(details);el("history").append(line);
    }
    for(const q of market.quote_refusals||[]){
      const line=node("details");line.className="quote-refusal";
      line.append(node("summary","Quote refused · "+fmt(q.amount)+" "+(q.direction==="quote_to_asset"?market.quote_symbol:market.symbol)),
        node("p",refusal(q)),node("small",q.recorded_at));el("history").append(line);
    }
    for(const a of market.attempts){
      const line=node("p");line.className=a.status==="refused"?"danger":"";
      line.textContent=(a.status==="pending"?"Pending order":"Refused order")+" · "+(a.reason||a.order_id);el("history").append(line);
    }
  }
  async function showMarket(id,reset=true){
    const sequence=++generation;
    const fresh=await api("trader-market?id="+encodeURIComponent(id));
    if(sequence!==generation)return;
    market=fresh;
    if(reset){
      const url=new URL(location);url.searchParams.set("id",id);history.replaceState(null,"",url);
      el("amount").value=fmt(market.suggested_amount);el("quoteForm").elements.direction.value="asset_to_quote";formChanged();
    }
    if(customerOnly){el("walletAccess").hidden=false;el("ownWallet").href="/wallet-trade.html?id="+encodeURIComponent(id);}
    customerLink(id);el("marketTitle").textContent=market.title;el("objective").textContent=market.objective;
    el("sellLabel").textContent="Sell "+market.symbol;el("buyLabel").textContent="Buy "+market.symbol;
    el("marketStatus").textContent=market.open?"Open":"Unavailable";el("availability").textContent=market.reason||(!market.connected?"Start the private commissioning runtime to enable trading.":"");
    el("preview").disabled=el("checkDepth").disabled=!market.open||!market.connected;
    const [input,output]=symbols();el("inputToken").textContent=input;el("outputToken").textContent=output;
    el("walletBalance").textContent="Wallet balance · "+fmt(market.wallet[direction()==="asset_to_quote"?"asset":"quote"])+" "+input+" at recorded block "+market.block;
    cells(el("details"),[["Pair",market.symbol+" / "+market.quote_symbol],["Recorded block",market.block],["Swap fee",(market.lp_fee/10000)+"%"],["Remaining net quote outflow",fmt(market.remaining_outflow)+" "+market.quote_symbol]]);
    cells(el("addresses"),[["Pool ID",market.pool_id],["Router",market.router],["Input / output asset",market.asset],["Quote token",market.quote_token],["Trader wallet",market.wallet.address]]);
    el("financeLink").href="/finance.html?id="+encodeURIComponent(id);
    el("issuerLink").href="/commissioning.html?id="+encodeURIComponent(id);
    renderHistory();
    if(reset){
      let pending=null;try{pending=JSON.parse(sessionStorage.getItem(orderKey(id)));}catch{}
      if(pending){useQuote(pending.ticket);el("floor").value=fmt(pending.floor);msg("An earlier submission is awaiting its result. Use the same minimum to retrieve its receipt.");}
    }
    el("loading").hidden=true;el("terminal").hidden=false;
  }
  function useQuote(q){
    ticket=q;el("quoteForm").elements.direction.value=q.direction==="quoteOut"?"asset_to_quote":"quote_to_asset";
    el("amount").value=fmt(q.amount);const [input,output]=symbols();el("inputToken").textContent=input;el("outputToken").textContent=output;
    el("walletBalance").textContent="Wallet balance · "+fmt(market.wallet[q.input_token])+" "+input+" at recorded block "+market.block;
    el("floor").value=fmt(q.amount_out);el("out").textContent=fmt(q.amount_out)+" "+output;
    el("expiry").textContent="Quoted at block "+q.block+" · expires "+stamp(q.expires_at)+". Any intervening block can require a new quote.";
    el("quoted").hidden=false;el("execution").replaceChildren();
  }
  function refusal(q){return q.code==="OUTFLOW_LIMIT"?"The order exceeds the hook’s remaining net quote-outflow allowance.":q.reason;}
  el("quoteForm").onsubmit=async e=>{
    e.preventDefault();const seq=++generation;clearTicket();el("execution").replaceChildren();msg("Reading the pool and simulating your order…");
    try{
      const q=await api("trader-quote",{id:market.id,direction:direction(),amount:raw(el("amount").value)});
      if(generation!==seq)return;if(q.status==="refused"){msg(refusal(q),true);return;}useQuote(q);msg("");
    }catch(err){if(generation===seq)msg(err.message,true);}
  };
  el("checkDepth").onclick=async()=>{
    const seq=++generation,id=market.id,side=direction();
    try{
      const target=BigInt(raw(el("amount").value)),sizes=[...new Set([target/2n||1n,target,target*2n].filter(x=>x<2n**96n))];
      const output=el("depthResults");output.replaceChildren(node("p","Checking each size against the pool…"));
      const results=[];
      for(const size of sizes){if(generation!==seq)return;results.push([size,await api("trader-quote",{id,direction:side,amount:String(size)})]);}
      if(generation!==seq)return;output.replaceChildren();
      const [from,to]=symbols();
      for(const [size,q] of results){
        const row=node("div");row.className="depth-line";row.append(node("span",fmt(size)+" "+from));
        if(q.status==="quoted"){
          const choose=node("button",fmt(q.amount_out)+" "+to+" · use");choose.className="quiet";choose.onclick=()=>{useQuote(q);msg("");};row.append(choose);
        }else row.append(node("span",refusal(q)));
        output.append(row);
      }
    }catch(err){if(generation===seq){el("depthResults").replaceChildren();msg(err.message,true);}}
  };
  el("execute").onclick=async()=>{
    if(!ticket)return;const submitted=ticket, id=market.id;
    try{
      const floor=raw(el("floor").value);
      if(BigInt(floor)>BigInt(ticket.amount_out))throw Error("The minimum exceeds the quoted output.");
      el("execute").disabled=true;
      sessionStorage.setItem(orderKey(id),JSON.stringify({ticket:submitted,floor}));
      msg("Settling the order and checking the wallet transfers…");
      const r=await api("trader-order",{quote_id:submitted.id,minimum_out:floor});
      sessionStorage.removeItem(orderKey(id));if(market.id!==id)return;
      clearTicket();await showMarket(id,false);
      if(r.status!=="filled"){msg(r.reason||"Order refused.",true);return;}
      msg("");el("execution").replaceChildren(node("h3","Verified transfer"),node("p","Wallet debited "+fmt(r.input_debited)+" "+(r.input_token==="asset"?market.symbol:market.quote_symbol)+" and credited "+fmt(r.output_credited)+" "+(r.output_token==="asset"?market.symbol:market.quote_symbol)+"."));
      const dl=node("dl");cells(dl,receiptFields(r));el("execution").append(dl);
      const statement=node("a","Open this market’s settlement statement");statement.href="/finance.html?id="+encodeURIComponent(id)+"&tx="+encodeURIComponent(r.tx_hash);
      const links=node("div");links.className="market-links";links.append(receiptDownload(r));if(!customerOnly)links.append(statement,auditLink(id,r.tx_hash));el("execution").append(links);
    }catch(err){if(market.id===id)msg(err.message,true);}finally{el("execute").disabled=false;}
  };
  el("amount").oninput=formChanged;
  el("quoteForm").querySelectorAll('[name="direction"]').forEach(r=>r.onchange=formChanged);
  el("markets").onchange=()=>showMarket(el("markets").value).catch(e=>msg(e.message,true));
  el("refresh").onclick=()=>showMarket(el("markets").value).catch(e=>msg(e.message,true));
  function showDirectory(markets){
    el("catalog").hidden=false;el("loading").hidden=true;el("terminal").hidden=true;
    const draw=()=>{
      const term=el("searchMarket").value.trim().toLowerCase(), filter=el("marketFilter").value;
      const rows=markets.filter(m=>[m.title,m.symbol,m.pool_id].some(k=>k.toLowerCase().includes(term)) &&
        (filter==="all" || m.open===(filter==="open")));
      el("catalogCount").textContent=rows.length+" "+(rows.length===1?"market":"markets");
      el("directory").replaceChildren();
      for(const m of rows){
        const article=node("article");article.className="catalog-entry";
        const about=node("div"), title=node("a",m.title);
        title.href="/trade.html?id="+encodeURIComponent(m.id);
        about.append(title,node("small",m.symbol+" / "+m.quote_symbol));
        const terms=node("div");terms.append(node("span",fmt(m.remaining_outflow)+" "+m.quote_symbol),node("small","remaining outflow at block "+m.block));
        const open=node("a",m.open?"Open ticket":"Inspect market");open.className="catalog-action";open.href=title.href;
        article.append(about,terms,open);el("directory").append(article);
      }
      if(!rows.length)el("directory").append(node("p",markets.length?"No markets match these filters.":"Provision a market to list its pool here."));
    };
    el("searchMarket").oninput=draw;el("marketFilter").onchange=draw;draw();
  }
  (async()=>{
    const catalog=await api("trader-markets"), markets=catalog.markets;customerURL=catalog.customer_url;customerLink();

    for(const m of markets)el("markets").add(new Option(m.title+(m.open?"":" · unavailable"),m.id));
    const id=new URL(location).searchParams.get("id");if(!id){showDirectory(markets);return;}if(!markets.some(m=>m.id===id)){
      el("loading").textContent="This market is unavailable. ";const catalog=node("a","Open the market catalog");catalog.href="/trade.html";el("loading").append(catalog);return;
    }
    el("markets").value=markets.some(m=>m.id===id)?id:markets[0].id;await showMarket(el("markets").value);
  })().catch(e=>{el("loading").textContent=e.message;});
})();
