import { json } from '@sveltejs/kit';
import { desktop } from '#lib/server/host.js';
const headers={'access-control-allow-origin':'*','access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'content-type'};
export function OPTIONS(){return new Response(null,{status:204,headers});}
export async function POST({params,request,locals}) {
  if(locals.surface!=='issuer'||!desktop().demo) return json({error:'Unknown endpoint.'},{status:404,headers});
  try {
    const text=await request.text();
    if(text.length>200000) return json({error:'Batch is too large.'},{status:413,headers});
    return json(await desktop().demo.walletRpc(params.capability,JSON.parse(text)),{headers});
  } catch {return json({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Unknown fork or invalid request.'}},{status:400,headers});}
}
