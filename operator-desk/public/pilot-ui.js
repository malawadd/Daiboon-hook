"use strict";
const el=id=>document.getElementById(id);
const asText=value=>String(value??"");
const esc=value=>asText(value).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const words=value=>asText(value).replaceAll("_"," ");
const query=value=>encodeURIComponent(value);
function jsonHeaders(body, bearer){
  const headers={};
  if(body!==undefined)headers["Content-Type"]="application/json";
  if(bearer)headers.Authorization="Bearer "+bearer;
  return headers;
}
async function api(path,body,bearer){
  const response=await fetch("/api/"+path,{method:body===undefined?"GET":"POST",headers:jsonHeaders(body,bearer),body:body===undefined?undefined:JSON.stringify(body),cache:"no-store"});
  const data=await response.json();
  if(!response.ok)throw Error(data.error||"Request failed ("+response.status+").");
  return data;
}
function status(text,bad=false){el("feedback").textContent=text;el("feedback").className="notice"+(bad?" bad":"");}
function run(fn){
  return async event=>{
    event.preventDefault();
    const button=event.submitter||event.currentTarget;
    if(button.disabled)return;
    button.disabled=true;
    try{await fn(event);}catch(e){status(e.message,true);}finally{button.disabled=false;}
  };
}
function download(name,text,type="application/json"){
  const url=URL.createObjectURL(new Blob([text],{type}));
  const a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
}
function options(target,rows,first){
  target.replaceChildren(...(first?[new Option(first,"")]:[]),...rows.map(([value,label])=>new Option(label,value)));
}
