import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {getV14Runtime} from '../runtime-v14/bridge.mjs';

const key=Buffer.from(process.env.DAIBOON_EXECUTION_KEY||'');
if(key.length<32)throw Error('Supply a private execution credential.');
const runtime=await getV14Runtime();
const server=createServer(async(req,res)=>{
  const credential=req.headers['x-daiboon-service-key']??req.headers.authorization?.replace(/^Bearer /,'');
  const supplied=Buffer.from(typeof credential==='string'?credential:'');
  if(supplied.length!==key.length||!timingSafeEqual(supplied,key)){res.writeHead(403).end();return;}
  const role=req.headers['x-daiboon-runtime-role']||'issuer';
  if(req.method==='GET'&&req.url==='/internal/roles'){res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(runtime.urls));return;}
  if(!['GET','POST'].includes(req.method)||!['issuer','supplier','trader','base','safe'].includes(role)){res.writeHead(405).end();return;}
  try{
    const headers=new Headers();
    if(req.headers['x-daiboon-service-key']&&req.headers.authorization)headers.set('authorization',req.headers.authorization);
    for(const h of ['content-type','x-omo-csrf'])if(req.headers[h])headers.set(h,req.headers[h]);
    const chunks=[];let size=0;
    for await(const chunk of req){size+=chunk.length;if(size>16*1024*1024){res.writeHead(413).end();return;}chunks.push(chunk);}
    const r=await runtime.request(role,req.url,{method:req.method,headers,body:req.method==='POST'?Buffer.concat(chunks):undefined});
    const out={};
    for(const h of ['content-type','content-disposition','cache-control'])if(r.headers.has(h))out[h]=r.headers.get(h);
    res.writeHead(r.status,out);
    if(r.body)await pipeline(Readable.fromWeb(r.body),res);else res.end();
  }catch(e){if(!res.headersSent)res.writeHead(502);res.end('Execution service unavailable.');}
});
// Run alongside a private TLS ingress or service-mesh proxy. The synthetic signer has no public listener.
server.listen(Number(process.env.DAIBOON_EXECUTION_PORT||8760),'127.0.0.1',
  ()=>console.log(`Private execution ready on port ${server.address().port}`));
let closing=false;
async function close(code){if(closing)return;closing=true;server.close();server.closeAllConnections();await runtime.close();process.exit(code);}
for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>void close(0));
runtime.exited.then(()=>void close(1));
