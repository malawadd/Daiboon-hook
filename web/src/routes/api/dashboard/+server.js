import { json } from '@sveltejs/kit';

const dashboardOrigin=()=>'http://127.0.0.1:'+Number(process.env.DAIBOON_DASHBOARD_PORT || 5193);

export async function POST({request,url}) {
  const origin=request.headers.get('origin');
  if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname) || (origin && origin!==url.origin)){
    return json({error:'Open Operations on the local dashboard to manage editions.'},{status:403});
  }
  if(request.headers.get('content-type')?.split(';')[0]!=='application/json'){
    return json({error:'Send a JSON snapshot command.'},{status:415});
  }
  const command=await request.json().catch(()=>null);
  if(!command || !['build','review','resume','publish'].includes(command.action) ||
    (command.snapshot!==undefined && (typeof command.snapshot!=='string'||command.snapshot.length>160)) ||
    (command.cutoff!==undefined && (typeof command.cutoff!=='string'||!Number.isFinite(Date.parse(command.cutoff))))) {
    return json({error:'Choose a valid snapshot command and UTC cutoff.'},{status:400});
  }
  const local=globalThis[Symbol.for('daiboon.dashboard')];
  try {
    if(local)return json(await local.command(command),{status:command.action==='publish'?200:202});
    const upstream=await fetch(dashboardOrigin()+'/api/dashboard',{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify(command),
      signal:AbortSignal.timeout(command.action==='publish'?180000:30000)});
    return new Response(upstream.body,{status:upstream.status,headers:{'content-type':'application/json'}});
  } catch(error) {
    const status=error.status||503;
    return json({error:error.status?error.message:'The local edition service is unavailable.'},{status});
  }
}

export async function GET({url}) {
  const local=globalThis[Symbol.for('daiboon.dashboard')];
  if (local) {
    try {
      const result=await local.read(url.searchParams);
      const view=url.searchParams.get('view');
      const pinned=result.edition?.status==='published' && result.edition.id===url.searchParams.get('snapshot') &&
        !['operations','overview','editions'].includes(view);
      const headers=pinned?{'cache-control':'private, max-age=3600'}:{};
      if(url.searchParams.get('view')==='runtime' && url.searchParams.get('download')==='1'){
        return new Response(Buffer.from(result.hex.slice(2),'hex'),{headers:{
          ...headers,
          'content-type':'application/octet-stream',
          'content-disposition':`attachment; filename="runtime-${result.deployment.replace(':','-')}-${result.sha.slice(0,12)}.bin"`,
          'x-content-type-options':'nosniff',
        }});
      }
      return json(result,{headers});
    }
    catch(error) {
      if (!error.status) console.error('Dashboard read failed',error.message);
      const status=error.status || 503;
      return json({error:error.status ? error.message : 'The local edition is temporarily unavailable.'},{status});
    }
  }
  const timeout=url.searchParams.get('view')==='comparison'?60000:url.searchParams.get('reserves')==='1'?25000:20000;
  try {
    const upstream=await fetch(dashboardOrigin()+'/api/dashboard'+url.search,{signal:AbortSignal.timeout(timeout),redirect:'error'});
    const headers=new Headers();
    for(const name of ['content-type','content-disposition','x-content-type-options','retry-after']){
      const value=upstream.headers.get(name);
      if(value)headers.set(name,value);
    }
    return new Response(upstream.body,{status:upstream.status,headers});
  } catch {
    return json({error:'Start the ecosystem index with npm run dashboard.'},{status:503});
  }
}
