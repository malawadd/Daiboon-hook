"use strict";
const byId=id=>document.getElementById(id);
function node(tag,text,style) {
  const result=document.createElement(tag);
  if(text!==undefined) result.textContent=text;
  if(style) result.className=style;
  return result;
}
function link(label,path,commission) {
  const anchor=node("a",label);
  anchor.href=commission?path+"?id="+encodeURIComponent(commission):path;
  return anchor;
}
function formatUnits(raw) {
  const value=BigInt(raw);
  return (value/1000000n).toLocaleString("en-US")+"."+(value%1000000n).toString().padStart(6,"0");
}
function human(value){return String(value||"").replaceAll("_"," ");}
const stageNames={requested:"Requested",selected:"Selected",awaiting_acceptance:"Awaiting acceptance",ready:"Ready to open",
  active:"In service",outage:"Service interrupted",ended:"Ended",recovered:"Capital recovered",closed:"Closed",self_managed:"Self managed"};
const stopped=new Set(["ended","closed","self_managed","recovered"]);
const commissioning=new Set(["requested","selected","awaiting_acceptance","ready"]);
function workItems(overview){
  const work=[];
  const extraPriority={pending:0,outage:1,handover:1,coverage:1,renewal:2,close:2,claim:2,refresh:4};
  const marketNames=new Map(overview.markets.map(m=>[m.id,m.title]));
  for(const market of overview.markets){
    for(const signal of market.signals){
      const issuerAction=["pending","fund","selection","accept","launch","close","claim"].includes(signal.kind);
      const query=new URLSearchParams({id:market.id});
      const path=issuerAction?"/commissioning.html?"+query+"#"+encodeURIComponent(signal.section):"/operations.html?"+query;
      work.push({id:market.id,title:market.title,task:signal.label,reason:signal.detail,path,
        priority:extraPriority[signal.kind]??3});
    }
  }
  const pendingBids=new Map();
  for(const offer of overview.offers){
    if(!offer.review)pendingBids.set(offer.commission_id,(pendingBids.get(offer.commission_id)||0)+1);
  }
  for(const [id,count] of pendingBids){
    work.push({id,title:marketNames.get(id),task:"Review provider offers",
      reason:count+" offer"+(count===1?" needs":"s need")+" a curator decision.",
      path:"/operations.html?"+new URLSearchParams({id,view:"offers"}),priority:3});
  }
  for(const incident of overview.cases){
    if(incident.status==="resolved")continue;
    work.push({id:incident.commission_id,title:marketNames.get(incident.commission_id),
      task:"Open incident cases",reason:incident.title+" · "+incident.severity+" · "+incident.status,
      path:"/operations.html?"+new URLSearchParams({id:incident.commission_id,view:"cases"}),
      priority:incident.severity==="critical"?0:incident.severity==="urgent"?1:2});
  }
  return work.sort((a,b)=>a.priority-b.priority);
}
function marketDescription(c){
  const task=queueItems.find(item=>item.id===c.id);
  if(task)return task.reason;
  if(c.status==="closed")return "Service closed. The commission keeps its settlements, payments and final balances.";
  if(c.status==="self_managed")return "The issuer chose its existing operating process.";
  if(c.status==="active")return "The market is open for quotes and orders, subject to its onchain limits.";
  return "Review the latest commission record.";
}
function issuerLabel(role){return ({issuer:"Issuer 1",issuer2:"Issuer 2"})[role]||human(role);}
let saved={commissions:[],provider_balances:[]},queueItems=[],evaluationMarkets=new Set(),exampleState="",pollTimer=null;
function renderMetrics(){
  const c=saved.commissions,targets=byId("metrics"),nodes=[];
  const values=[[c.length,"Issuer markets"],[c.filter(i=>i.status==="active").length,"In service"],
    [c.filter(i=>commissioning.has(i.status)).length,"In commissioning"],[new Set(queueItems.map(item=>item.id)).size,"Markets needing action"]];
  for(const [v,label] of values){const item=node("div",undefined,"metric");item.append(node("b",String(v)),node("span",label));nodes.push(item);}
  targets.replaceChildren(...nodes);
}
function renderMarkets(){
  const filter=byId("marketFilter").value;
  const rows=saved.commissions.filter(c=>filter==="all" || (filter==="in_service"?c.status==="active":
    filter==="commissioning"?commissioning.has(c.status):stopped.has(c.status)));
  const outlets=[];
  for(const c of rows){
    const article=node("article",undefined,"market-row"), meta=node("div",undefined,"row-meta");
    const status=node("span",stageNames[c.status]||human(c.status),"status");
    status.dataset.active=String(c.status==="active");
    meta.append(status,node("span",c.capital_owner_name||issuerLabel(c.issuer_role)),node("span","Revision "+c.revision));
    if(c.block!==null) meta.append(node("span","Block "+Number(c.block).toLocaleString("en-US")));
    const title=node("h3");title.append(link(c.title,"/commissioning.html",c.id));
    const actions=node("div",undefined,"market-links");
    if(c.status==="active")actions.append(link("Open trading","/trade.html",c.id));
    actions.append(link("Operations","/operations.html",c.id),link("Activity log","/activity.html",c.id));
    if(evaluationMarkets.has(c.id))actions.append(link("Compare policies","/evaluation.html",c.id));
    if(c.pool_id)actions.append(link("Financial record","/finance.html",c.id));
    article.append(meta,title,node("p",marketDescription(c)),actions);
    outlets.push(article);
  }
  if(!rows.length)outlets.push(node("p",saved.commissions.length?"No markets match this filter.":"Your portfolio is empty. Commission a market to compare offers, fund its service and open it for trading.","empty"));
  byId("markets").replaceChildren(...outlets);
}
function renderQueue(){
  const items=queueItems.slice(0,6).map(task=>{
    const row=node("div",undefined,"queue-item");
    row.append(node("h3",task.title),node("p",task.reason),link(task.task,task.path));return row;
  });
  if(queueItems.length>items.length)items.push(node("p","Showing the first six of "+queueItems.length+" tasks. The operations workspace has the complete record.","empty"));
  if(!items.length)items.push(node("p","No pending issuer decisions in the saved market records.","empty"));
  byId("queue").replaceChildren(...items);
}
function renderPayments(){
  const target=byId("payments");
  target.hidden=!saved.provider_balances.length;
  const items=saved.provider_balances.map(b=>{
    const article=node("div",undefined,"payment-row"),top=node("div",undefined,"payment-top");
    top.append(node("strong",formatUnits(b.claimable_raw)+" payable"),node("span",formatUnits(b.paid_raw)+" paid · "+formatUnits(b.earned_raw)+" earned"));
    const metadata=node("details");
    metadata.append(node("summary","Payee "+b.provider.slice(0,8)+"…"+b.provider.slice(-5)));
    for(const [key,value] of Object.entries({Provider:b.provider,"Quote token":b.quote_token,Network:b.network})){
      const p=node("p");p.append(node("strong",key+" "),node("code",value));metadata.append(p);
    }
    article.append(top,metadata);return article;
  });
  byId("balances").replaceChildren(...items);
}
async function load(path){
  const r=await fetch("/api/"+path,{cache:"no-store"}),body=await r.json();
  if(!r.ok)throw new Error(body.error||"Unable to read the desk");return body;
}
function showExamples(example,connected) {
  clearTimeout(pollTimer);
  const box=byId("examples"),button=byId("createExamples"),progress=byId("exampleProgress");
  const finished=exampleState==="running" && example.state==="completed";
  exampleState=example.state;
  box.hidden=!connected || (example.state==="completed"&&!finished);
  button.hidden=example.state==="completed";button.disabled=example.state==="running";
  button.textContent=example.state==="error"?"Retry example markets":"Create two example markets";
  if(example.state==="running"){
    progress.textContent="Building examples · "+example.commands+" completed commands.";
    pollTimer=setTimeout(pollExamples,1800);
  }else if(example.state==="completed"){
    progress.textContent="Both example markets are ready in the register.";
    if(finished)refresh();
  }else if(example.state==="error"){
    progress.textContent=example.detail||"The examples could not finish. Review the local launcher.";
  }else progress.textContent="";
}
async function pollExamples(){
  try{showExamples(await load("platform-examples"),true);}
  catch(e){byId("exampleProgress").textContent="Connection interrupted. Refresh records to check progress.";}
}
async function startExamples(){
  byId("createExamples").disabled=true;
  try{
    const response=await fetch("/api/platform-examples",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
    const result=await response.json();
    if(!response.ok)throw new Error(result.error||"Could not start the examples.");
    showExamples(result,true);
  }catch(e){byId("exampleProgress").textContent=e.message;byId("createExamples").disabled=false;}
}
async function refresh(){
  const button=byId("reload"),error=byId("loadError");
  button.disabled=true;
  try{
    const [portfolio,state,overview,policies]=await Promise.all([load("commission-portfolio"),load("commission-runtime"),load("operations"),load("evaluations")]);
    saved=portfolio;queueItems=workItems(overview);evaluationMarkets=new Set(policies.markets.map(m=>m.id));error.hidden=true;
    byId("runtime").textContent=state.connected?"Private chain connected · synthetic assets":"Saved portfolio · private execution is offline";
    renderMetrics();renderMarkets();renderQueue();renderPayments();
    if(state.connected) {
      try {showExamples(await load("platform-examples"),true);}
      catch(e){byId("examples").hidden=true;}
    } else {byId("examples").hidden=true;clearTimeout(pollTimer);}
  }catch(e){
    error.textContent="Could not refresh the portfolio. "+e.message;error.hidden=false;
    byId("runtime").textContent="Connection unavailable";
  }finally{button.disabled=false;}
}
byId("createExamples").addEventListener("click",startExamples);
byId("marketFilter").addEventListener("change",renderMarkets);
byId("reload").addEventListener("click",refresh);
refresh();
