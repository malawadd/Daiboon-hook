import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {AbstractSigner} from './vendor/ethers-6.16.0.mjs';
export async function openWallets(directory,provider){
  const child=spawn(process.execPath,[fileURLToPath(new URL('./wallet.mjs',import.meta.url)),path.join(directory,'test-wallets.json')],{stdio:['pipe','pipe','inherit']});
  const replies=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let tail=Promise.resolve();
  function request(cmd){
    const promise=tail.then(async()=>{
      child.stdin.write(JSON.stringify(cmd,(_,v)=>typeof v==='bigint'?v.toString():v)+'\n');
      const {done,value}=await replies.next();
      if(done) throw new Error('Detached wallet exited');
      const reply=JSON.parse(value);
      if(reply.error)throw new Error(reply.error);
      return reply.value;
    });
    tail=promise.catch(()=>{});
    return promise;
  }
  const roles=await request({action:'addresses'});
  class DetachedSigner extends AbstractSigner{
    constructor(role){super(provider);this.role=role;}
    getAddress(){return Promise.resolve(roles[this.role]);}
    signTransaction(tx){return request({action:'signTransaction',role:this.role,tx});}
    signTypedData(domain,types,message){return request({action:'signTypedData',role:this.role,domain,types,message});}
    signMessage(message){return request({action:'signMessage',role:this.role,message});}
  }
  const signers=Object.fromEntries(Object.keys(roles).map(r=>[r,new DetachedSigner(r)]));
  async function namedIssuer(role,create){
    const address=await request({action:'namedIssuer',role,create});
    roles[role]=address;signers[role]=new DetachedSigner(role);
    return address;
  }
  return {roles,signers,namedIssuer,close(){child.stdin.end();}};
}
