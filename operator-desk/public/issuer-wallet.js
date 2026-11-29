"use strict";
const el = id => document.getElementById(id);
const id = new URLSearchParams(location.search).get("commission");
let workspace, instruction, challenge, approved;
let requestedAction = new URLSearchParams(location.search).get("action");
async function api(url, body) {
  const response = await fetch(url, body ? {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)} : {});
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Local request failed.");
  return data;
}
function show(msg) { el("status").textContent = msg; }
function run(fn) {
  return async event => {
    event.preventDefault();
    const target = event.submitter || event.currentTarget;
    target.disabled = true;
    try { await fn(); } catch (error) { show(error.message); } finally { target.disabled = false; }
  };
}
function invalidate() {
  challenge = approved = instruction = null;
  el("review").hidden = el("send").hidden = true;
  el("renewal").hidden = el("action").value !== "renew";
}
async function load() {
  if (!id) throw Error("Open an issuer request from the commissioning desk.");
  workspace = await api("/api/commission?id=" + encodeURIComponent(id));
  el("back").href = "/commissioning.html?commission=" + encodeURIComponent(id);
  const choices = workspace.allowed_actions.filter(x => ["provision","replace","renew"].includes(x.action));
  el("action").replaceChildren(...choices.map(x => new Option(x.action, x.action)));
  if (requestedAction && choices.some(x => x.action === requestedAction)) el("action").value = requestedAction;
  requestedAction = null;
  const recent = workspace.history.slice().reverse().find(x => ["provision","renew","replace"].includes(x.action) && x.receipts?.some(r => r.mined && !r.ephemeral));
  const receipt = recent?.receipts.findLast(r => r.mined && !r.ephemeral);
  const audit = el("auditLink");
  audit.hidden = false;
  audit.href = "/activity.html?id=" + encodeURIComponent(id) + (receipt ? "&tx=" + encodeURIComponent(receipt.transactionHash) : "");
  audit.textContent = receipt ? "Inspect the latest issuer decision and receipt" : "Open issuer activity";
  const eligible = workspace.offers.filter(x=> {
    const q=workspace.qualifications?.[x.id];
    const verdict=q?.offer_sha256===x.sha256?q.decision:x.review?.decision;
    return x.id!=="self" && x.eligible && verdict==="approve";
  });
  el("renewOffer").replaceChildren(...eligible.map(x=>new Option(x.name,x.id)));
  if (eligible.some(x=>x.id===workspace.selection?.offer_id)) el("renewOffer").value=workspace.selection.offer_id;
  el("seconds").value = workspace.term?.term_seconds || workspace.request.term_seconds;
  el("budget").value = workspace.term?.service_budget || workspace.request.service_budget;
  el("market").textContent = workspace.request.title + " · revision " + workspace.revision + " · " + (workspace.request.issuer_wallet || "Local test authority");
  el("prepare").hidden = !workspace.request.issuer_wallet || choices.length === 0;
  if (el("prepare").hidden) show(workspace.request.issuer_wallet ? "There is no issuer decision to sign at this stage." : "This request uses the local fixture issuer. To require your own signature, set the issuer wallet when creating the request.");
  invalidate();
}
el("action").onchange = el("renewOffer").onchange = invalidate;
el("seconds").oninput = el("budget").oninput = invalidate;
el("prepare").onsubmit = run(async () => {
  const action = el("action").value;
  instruction = {id, revision:workspace.revision, action, role:workspace.request.issuer, token:crypto.randomUUID()};
  if (action === "renew") Object.assign(instruction, {term_seconds:Number(el("seconds").value), service_budget:el("budget").value});
  if(action === "renew" && el("renewOffer").value) instruction.offer_id=el("renewOffer").value;
  challenge = await api("/api/issuer-challenge", instruction);
  approved = null; el("send").hidden = true; el("signature").value = "";
  el("message").textContent = challenge.message; el("review").hidden = false;
  show("Review the service terms before signing.");
});
async function verify(signature) {
  const result = await api("/api/issuer-signature", {consent_id:challenge.id, signature});
  approved = result.consent_id; el("send").hidden = false; show("Signature verified for " + result.issuer_wallet);
}
el("browserSign").onclick = run(async () => {
  if (!window.ethereum) throw Error("No browser wallet is connected. Use a separate wallet below.");
  const [address] = await window.ethereum.request({method:"eth_requestAccounts"});
  if (!address || address.toLowerCase() !== challenge.issuer_wallet) throw Error("Select the issuer wallet shown in the terms.");
  const hex = "0x" + Array.from(new TextEncoder().encode(challenge.message), n => n.toString(16).padStart(2,"0")).join("");
  await verify(await window.ethereum.request({method:"personal_sign",params:[hex,address]}));
});
el("download").onclick = () => {
  const url = URL.createObjectURL(new Blob([challenge.message], {type:"text/plain;charset=utf-8"}));
  const a = document.createElement("a"); a.href = url; a.download = "issuer-decision.txt"; a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
};
el("verify").onclick = run(() => verify(el("signature").value.trim()));
el("send").onclick = run(async () => {
  const result = await api("/api/commission-action",{...instruction,consent_id:approved});
  show("Decision executed. Current status: "+result.status); await load();
});
load().catch(error => {el("prepare").hidden = true;show(error.message);});
