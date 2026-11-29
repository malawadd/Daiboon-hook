"use strict";
let bearer,record,challenge,prepared;
const accessKey="omo.supplier.invitation";
const fragment=location.hash.slice(1);
if(fragment){bearer=fragment;sessionStorage.setItem(accessKey,bearer);history.replaceState(null,"",location.pathname);}
else bearer=sessionStorage.getItem(accessKey);
const post=(path,body)=>api(path,body,bearer);
const units=raw=>{if(raw==null)return "Unknown";const s=BigInt(raw);return (s/1000000n).toLocaleString("en-US")+"."+String(s%1000000n).padStart(6,"0");};
function parseUnits(value){
  if(!/^\d+(\.\d{1,6})?$/.test(value))throw Error("Use a positive price with at most six decimal places.");
  const [n,f=""]=value.split(".");return String(BigInt(n)*1000000n+BigInt(f.padEnd(6,"0")));
}
function paramFields(id){
  el(id).innerHTML=[["lower","Lower tick",-2400],["upper","Upper tick",2400],["fee","Swap fee · millionths",3000],["deployBps","Deploy · bps",8000]].map(([k,v,initial])=>'<label>'+v+'<input name="'+k+'" type="number" required value="'+initial+'"></label>').join("");
}
paramFields("offerParams");paramFields("operatingParams");
function parameters(form){return Object.fromEntries(["lower","upper","fee","deployBps"].map(k=>[k,Number(form.elements[k].value)]));}
function resetChallenge(){challenge=null;el("signPanel").hidden=true;el("submitSignature").reset();}
el("offerForm").oninput=resetChallenge;
async function refresh(){
  if(!bearer)throw Error("Open the private invitation URL supplied by the issuer.");
  record=await post("supplier-request");el("workspace").hidden=false;
  const r=record.request;
  el("title").textContent=r.title;el("objective").textContent=r.objective;
  el("terms").textContent="Service budget "+units(record.term?.service_budget??r.service_budget)+" dUSD · "+(record.term?.term_seconds??r.term_seconds)+" seconds · "+words(record.status);
  el("wallet").textContent="Invited wallet · "+record.provider_wallet;
  el("requestBody").textContent=JSON.stringify(r,null,2);
  el("intake").hidden=record.status!=="requested";
  el("offers").innerHTML=(record.own_offers||[]).map(o=>'<article><h3>'+esc(o.name)+'</h3><p>'+esc(words(o.provider_identity?.execution_mode))+' · '+esc(o.review?.decision||"Awaiting curator review")+(record.selection?.offer_id===o.id?" · Selected":"")+'</p><details><summary>Signed terms and eligibility</summary><pre>'+esc(JSON.stringify(o,null,2))+'</pre></details></article>').join("")||"No signed offers recorded for this wallet.";
  const choices=record.allowed_provider_steps||[],agreements=record.service?.agreements||[];
  const oldStep=el("step").value,stepNames={accept_agreement:"Accept service agreement",accept_mandate:"Accept operating mandate",operate:"Propose and execute a liquidity position",claim:"Claim earned service pay"};
  options(el("step"),[...new Set(choices.map(c=>c.step))].map(k=>[k,stepNames[k]||words(k)]));
  if(choices.some(c=>c.step===oldStep))el("step").value=oldStep;
  options(el("claimControl").querySelector("select"),choices.filter(c=>c.step==="claim").map(c=>{
    const ag=agreements.find(a=>String(a.id)===String(c.agreement_id));
    return [c.agreement_id,c.agreement_id+" · "+units(ag?.claimable)+" dUSD claimable"];
  }));
  el("step").onchange();
  const t=record.provider_transaction,own=(record.own_offers||[]).find(o=>o.id===record.selection?.offer_id);
  el("controls").hidden=!(choices.length||t||agreements.length||(own?.provider_identity?.execution_mode==="provider_owned"&&record.market));
  el("prepare").hidden=!choices.length;
  el("supplierState").innerHTML=(agreements.length?'<h3>Funded service agreements</h3><div class="scroll"><table><thead><tr><th>Agreement</th><th>Paid · dUSD</th><th>Claimable · dUSD</th></tr></thead><tbody>'+
    agreements.map(a=>'<tr><td>'+esc(a.id)+'</td><td>'+esc(units(a.paid))+'</td><td>'+esc(units(a.claimable))+'</td></tr>').join("")+'</tbody></table></div>':"")+
    (!choices.length?'<p>There are no supplier actions available for this wallet at the latest recorded block.</p>':"");
  if(t)showTransaction(t);else {prepared=null;el("prepared").hidden=true;el("receipt").replaceChildren();}
}
async function submitSignature(signature){
  await post("provider-offer-submit",{challenge_id:challenge.challenge_id,signature});
  resetChallenge();await refresh();status("Signed offer delivered for curator review.");
}
el("offerForm").onsubmit=run(async()=>{
  const form=el("offerForm"),f=form.elements;
  const offer={id:f.offerId.value.trim(),name:f.name.value.trim(),author:f.author.value.trim(),policy:f.policy.value.trim(),daily_price:parseUnits(f.price.value.trim()),
    max_deploy_bps:Number(f.maxDeployment.value),fee_claim:f.feeClaim.value,parameters:parameters(form)};
  challenge=await post("provider-offer-challenge",{id:record.id,revision:record.revision,token:crypto.randomUUID(),role:f.role.value,provider_wallet:record.provider_wallet,execution_mode:f.mode.value,offer});
  el("signMessage").textContent=challenge.message;el("signPanel").hidden=false;status("Review the offer before signing.");
});
el("browserSign").onclick=run(async()=>{
  if(!window.ethereum)throw Error("A browser wallet is unavailable. Download the message and sign it in your own wallet.");
  const [address]=await window.ethereum.request({method:"eth_requestAccounts"});
  if(!address||address.toLowerCase()!==record.provider_wallet.toLowerCase())throw Error("Select the wallet named in the invitation.");
  const hex="0x"+Array.from(new TextEncoder().encode(challenge.message),v=>v.toString(16).padStart(2,"0")).join("");
  await submitSignature(await window.ethereum.request({method:"personal_sign",params:[hex,address]}));
});
el("downloadMessage").onclick=()=>download("supplier-offer-message.txt",challenge.message,"text/plain;charset=utf-8");
el("submitSignature").onsubmit=run(()=>submitSignature(el("submitSignature").elements.signature.value.trim()));
el("step").onchange=()=>{
  const step=el("step").value;
  el("policyControls").hidden=step!=="operate";el("claimControl").hidden=step!=="claim";
  el("prepare").elements.rationale.required=step==="operate";
};
function showTransaction(t){
  prepared=t;const confirmed=t.transactionHash||t.receipt;
  el("prepared").hidden=!!confirmed||!t.unsignedTransaction;
  el("intent").textContent=words(t.step||el("step").value)+" · hash "+(t.unsignedHash||"")+" · expires "+(t.expiresAt||"unknown");
  el("unsigned").textContent=JSON.stringify(t,null,2);
  el("receipt").innerHTML=confirmed?'<h3>Supplier transaction recorded</h3><p class="word">'+esc(t.transactionHash||t.receipt?.transactionHash)+'</p><details><summary>Settlement evidence</summary><pre>'+esc(JSON.stringify(t,null,2))+'</pre></details>':"";
}
el("prepare").onsubmit=run(async()=>{
  const f=el("prepare").elements,step=f.step.value;
  const body={id:record.id,revision:record.revision,token:crypto.randomUUID(),provider_wallet:record.provider_wallet,step};
  if(step==="operate")Object.assign(body,{parameters:parameters(el("prepare")),rationale:f.rationale.value.trim()});
  if(step==="claim" && f.agreement.value.trim())body.agreement_id=f.agreement.value.trim();
  const response=await post("commission/provider-prepare",body);record.revision=response.revision;showTransaction(response.provider_transaction);status("Unsigned transaction prepared.");
});
el("exportUnsigned").onclick=()=>download("supplier-"+prepared.intentId+"-unsigned.json",JSON.stringify(prepared,null,2));
el("broadcast").onsubmit=run(async()=>{
  const response=await post("commission/provider-submit",{id:record.id,revision:record.revision,token:crypto.randomUUID(),provider_wallet:record.provider_wallet,intent_id:prepared.intentId,raw_transaction:el("broadcast").elements.raw.value.trim()});
  el("broadcast").reset();await refresh();showTransaction(response.provider_transaction);status("Signed transaction relayed. Inspect the settlement evidence.");
});
el("reload").onclick=run(async()=>{resetChallenge();await refresh();status("Supplier request refreshed.");});
refresh().catch(e=>{el("workspace").hidden=true;status(e.message,true);});
