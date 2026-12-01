import { createServer } from 'node:http';
import { budgetPreview } from './budget-preview.mjs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { createWorkspaceClient } from '../worker/client.ts';

const root=fileURLToPath(new URL('../',import.meta.url));
const env=process.env;
function required(key){if(!env[key])throw Error('Missing '+key);return env[key];}
function httpsOrigin(key){
  const url=new URL(required(key));
  if(url.protocol!=='https:'||url.origin!==url.href.replace(/\/$/,''))throw Error(key+' requires an HTTPS origin.');
  return url.origin;
}
const roles=['issuer','supplier','trader'];
const origins=Object.fromEntries(roles.map(role=>[role,httpsOrigin('DAIBOON_'+role.toUpperCase()+'_ORIGIN')]));
if(new Set(Object.values(origins)).size!==3)throw Error('Provide three distinct portal origins.');
const access=JSON.parse(required('DAIBOON_OIDC_SUBJECTS'));
for(const role of roles)if(!Array.isArray(access[role])||access[role].some(s=>typeof s!=='string'||!s))throw Error('Provide the permitted OIDC subjects for each portal.');
const issuer=required('DAIBOON_OIDC_ISSUER'),audience=required('DAIBOON_OIDC_AUDIENCE');
const issuerURL=new URL(issuer);
const jwksURL=new URL(required('DAIBOON_JWKS_URL'));
if(issuerURL.protocol!=='https:'||issuerURL.username||issuerURL.password||issuerURL.search||issuerURL.hash||
  jwksURL.protocol!=='https:'||jwksURL.username||jwksURL.password)throw Error('Use an HTTPS identity provider.');
const keys=createRemoteJWKSet(jwksURL);
const backend=httpsOrigin('DAIBOON_EXECUTION_ORIGIN');
const serviceKey=required('DAIBOON_EXECUTION_KEY');
if(serviceKey.length<32)throw Error('Provide a private service credential.');
const convex={url:httpsOrigin('DAIBOON_CONVEX_URL'),deskKey:required('DAIBOON_DESK_KEY')};
if(convex.deskKey===serviceKey)throw Error('Convex and private execution require separate service credentials.');
const workspace=createWorkspaceClient({url:convex.url,key:convex.deskKey,allowHttps:true});
await workspace.bootstrap();
const serviceHeaders={'x-daiboon-service-key':serviceKey};
const identity=await fetch(backend+'/internal/roles',{headers:serviceHeaders,redirect:'error',signal:AbortSignal.timeout(12000)});
if(!identity.ok)throw Error('Private execution service refused discovery.');
const runtime={urls:await identity.json(),async request(role,path,options={}){
  if(!['issuer','supplier','trader','base','safe'].includes(role)||!path.startsWith('/')||new URL(path,backend).origin!==backend)throw Error('Invalid private execution target.');
  const headers=new Headers(options.headers);
  headers.set('x-daiboon-service-key',serviceKey);headers.set('x-daiboon-runtime-role',role);
  return fetch(new URL(path,backend),{...options,headers,redirect:'manual'});
}};
globalThis[Symbol.for('daiboon.desktop')]={root,origins,runtime,convex,workspace,staging:true,budgetPreview};
process.env.PROTOCOL_HEADER='x-daiboon-protocol';
process.env.BODY_SIZE_LIMIT='17M';
const {handler}=await import(pathToFileURL(resolve(root,'web/build/handler.js')).href);
const server=createServer(async(req,res)=>{
  const role=roles.find(r=>new URL(origins[r]).host===req.headers.host);
  if(!role){res.writeHead(403).end();return;}
  try{
    // The ingress authenticates the browser and attaches an ID token on its private upstream hop.
    const jwt=req.headers['x-daiboon-identity'];
    if(typeof jwt!=='string')throw Error('Missing identity');
    const {payload}=await jwtVerify(jwt,keys,{issuer,audience,algorithms:['RS256','ES256'],requiredClaims:['sub','exp']});
    if(!access[role].includes(payload.sub)){res.writeHead(403).end();return;}
  }catch{res.writeHead(401,{'cache-control':'no-store'}).end('Sign in through the workspace gateway.');return;}
  delete req.headers['x-daiboon-identity'];
  req.headers['x-daiboon-protocol']='https';
  await handler(req,res);
});
server.listen(Number(env.PORT||3000),env.HOST||'127.0.0.1',()=>console.log(`Staging web ready on port ${server.address().port}`));
for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>{server.close();server.closeAllConnections();});
