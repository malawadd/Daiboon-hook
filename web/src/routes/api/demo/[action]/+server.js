import { randomBytes } from 'node:crypto';
import { json } from '@sveltejs/kit';
import { desktop } from '#lib/server/host.js';

export async function POST({params,request,locals,url,cookies}) {
  if (locals.surface!=='issuer'||!desktop().demo) return json({error:'Use the local meeting desk.'},{status:403});
  if(!request.headers.get('content-type')?.startsWith('application/json')) return json({error:'Expected a JSON request.'},{status:415});
  let session=cookies.get('daiboon_meeting');
  if(!/^[a-f0-9]{64}$/.test(session??'')) {
    session=randomBytes(32).toString('hex');
    cookies.set('daiboon_meeting',session,{path:'/',httpOnly:true,sameSite:'strict',secure:url.protocol==='https:',maxAge:30*86400});
  }
  try {
    const raw=await request.text();
    if(raw.length>24000) return json({error:'Demo request too large.'},{status:413});
    const result=await desktop().demo.dispatch(session,params.action,JSON.parse(raw));
    return json(result);
  } catch(e) {
    // SDK errors may include RPC credentials, signed bytes or an entire serialized request.
    const message=String(e?.shortMessage??e?.data?.message??e?.message??'Action unavailable.').replace(/https?:\/\/[^\s)]+/gi,'configured RPC').replace(/0x[\da-f]{130,}/gi,'[transaction data]').slice(0,450);
    return json({error:message},{status:400});
  }
}
