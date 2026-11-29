"use strict";
(() => {
  const $=id=>document.getElementById(id), id=new URL(location).searchParams.get("id");
  const elem=(tag,text)=>{const n=document.createElement(tag);n.textContent=text;return n;};
  const fmt=v=>{const n=BigInt(v),d=(n%1000000n).toString().padStart(6,"0").replace(/0+$/,"");return String(n/1000000n)+(d?"."+d:"");};
  const raw=x=>{if(!/^\d+(\.\d{1,6})?$/.test(x))throw Error("Enter a token amount with up to six decimal places.");const [i,f=""]=x.split("."),n=BigInt(i)*1000000n+BigInt(f.padEnd(6,"0"));if(n<=0n)throw Error("Enter a positive amount.");return String(n);};
  let state,market,intent;
  const say=(text,error=false)=>{$("feedback").textContent=text;$("feedback").className=error?"danger":"";};
  function download(name,value){const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:"application/json"}));const link=document.createElement("a");link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  async function packet(control){const file=$(control).files[0];if(!file||file.size>24000)throw Error("Select the small JSON signature or signed packet produced by the offline signer.");const v=JSON.parse(await file.text());if(v.wallet?.toLowerCase()!==state.customer.toLowerCase())throw Error("This signed file belongs to a different wallet.");return v;}
  async function send(action,fields={}){
    const wallet=$("address").value.trim();if(!/^0x[0-9a-fA-F]{40}$/.test(wallet))throw Error("Enter the public test wallet address.");
    const r=await fetch("/api/customer-wallet/"+action,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id,wallet,...fields})});const d=await r.json();if(!r.ok)throw Error(d.error||"Wallet request failed.");return d;
  }
  function bind(button,fn){$(button).onclick=async()=>{const b=$(button);if(b.disabled)return;b.disabled=true;try{await fn();}catch(err){say(err.message,true);}finally{b.disabled=false;}};}
  function dl(id,rows){$(id).replaceChildren(...rows.map(([k,v])=>{const d=document.createElement("div");d.append(elem("dt",k),elem("dd",v));return d;}));}
  function reset() {intent=null;$("preview").hidden=true;$("packet").value="";const buy=$("side").value==="quote_to_asset";$("inSymbol").textContent=buy?"dUSD":market?.symbol;$("outSymbol").textContent=buy?market?.symbol:"dUSD";}
  async function refresh(){
    state=await send("state");$("work").hidden=false;
    $("pair").textContent=market.title+" · "+market.symbol+" / dUSD";
    dl("balances",[[market.symbol,fmt(state.balances.asset)],["dUSD",fmt(state.balances.quote)],["Test ETH · wei",state.balances.gas_wei],
      ["Router allowance · "+market.symbol,fmt(state.balances.asset_allowance)],["Router allowance · dUSD",fmt(state.balances.quote_allowance)]]);
    dl("identity",[["Customer",state.customer],["Chain",state.chainId],["Network identity",state.network],["Pool",state.poolId],["Router",state.router],["Asset",state.asset],["dUSD",state.quoteToken]]);
    $("faucetHelp").textContent=state.funded?"This address has received its one-time grant.":"Sign the grant request to receive 1,000 synthetic dUSD and 0.01 private test ETH. Use the offline signer to create your wallet and keep the keystore there.";
    $("grant").hidden=state.funded;
    $("history").replaceChildren(...state.orders.map(r=>{const line=elem("article","");line.className="order";line.append(elem("strong",fmt(r.amount_in)+" "+(r.input_token==="quote"?"dUSD":market.symbol)),elem("span","Received "+fmt(r.amount_out)+" "+(r.output_token==="quote"?"dUSD":market.symbol)),elem("small","Block "+r.block));const details=elem("details","");details.append(elem("summary","Receipt "+r.tx_hash),elem("pre",JSON.stringify(r,null,2)));line.append(details);return line;}));
    if(!state.orders.length)$("history").append(elem("p","No settled orders from this wallet in this market."));
  }
  bind("connect",async()=>{await refresh();reset();say("Customer wallet loaded.");});
  bind("refresh",async()=>{await refresh();say("Balances refreshed.");});
  bind("descriptor",async()=>download("market.json",state));
  bind("fund",async()=>{const file=await packet("faucetFile");say("Funding the test wallet…");const grant=await send("fund",{signature:file.signature});await refresh();say("Faucet transfer confirmed · "+grant.grant.quoteHash);});
  bind("prepare",async()=>{reset();say("Preparing and simulating the wallet transaction…");const fields={direction:$("side").value,amount:raw($("amount").value.trim())};if($("minimum").value.trim())fields.minimum_out=raw($("minimum").value.trim());intent=await send("prepare",fields);
    $("preview").hidden=false;$("stepName").textContent=intent.step==="approve"?"Approve exact input":"Sign the swap";
    $("intentText").textContent=intent.step==="approve"?"Allow this router to spend exactly "+fmt(intent.amount)+" "+$("inSymbol").textContent+" for the next order.":"Expected "+fmt(intent.output)+" "+$("outSymbol").textContent+" · minimum "+fmt(intent.minimum)+".";
    const side=intent.direction==="quoteIn"?"buy":"sell";
    $("command").textContent="node customer.mjs sign --wallet customer.json --market market.json --ticket ticket.json --side "+side+" --step "+intent.step+" --amount "+intent.amount+(intent.minimum?" --minimum "+intent.minimum:"")+" --out signed-"+intent.id+".json";
    say("Prepared for "+state.customer+". Review the ticket on your signer.");});
  bind("downloadIntent",async()=>download("ticket.json",intent));
  bind("submit",async()=>{const file=await packet("packet");if(intent&&file.intent_id!==intent.id)throw Error("The signed packet must match the current preparation. Refresh the page to retry a previously submitted packet.");
    say("Relaying the signed bytes and checking the receipt…");const r=await send("submit",{intent_id:file.intent_id,raw_transaction:file.raw_transaction});
    $("result").textContent=r.status==="approved"?"Exact allowance confirmed · "+r.tx_hash:"Wallet transfer verified · "+r.tx_hash;reset();await refresh();say(r.status==="approved"?"Prepare the swap using the approved amount.":"Order settled.");});
  for(const control of ["side","amount","minimum"])$(control).oninput=reset;
  $("address").oninput=()=>{$("work").hidden=true;intent=null;state=null;};
  (async()=>{if(!id)throw Error("Choose a commissioned market.");const r=await fetch("/api/trader-market?id="+encodeURIComponent(id));market=await r.json();if(!r.ok)throw Error(market.error);$("back").href="/trade.html?id="+encodeURIComponent(id);say("Use the public address of a wallet you control.");})().catch(e=>say(e.message,true));
})();
