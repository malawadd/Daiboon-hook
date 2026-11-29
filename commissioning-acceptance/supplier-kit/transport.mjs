import {chmod, readFile, writeFile} from 'node:fs/promises';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {Wallet} from './vendor/ethers-6.16.0.mjs';

export function check(ok, message) {
  if (!ok) throw new Error(message);
}

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export async function savePrivate(path, value) {
  await writeFile(path, typeof value==='string' ? value : JSON.stringify(value,null,2)+'\n', {mode:0o600,flag:'wx'});
  await chmod(path,0o600);
}

export async function getPassword(file) {
  if (file) {
    const password=(await readFile(file,'utf8')).replace(/\r?\n$/,'');
    check(password.length>0,'Empty wallet passphrase file');
    return password;
  }
  check(process.stdin.isTTY,'Use --password-file on a noninteractive terminal');
  const sink=new Writable({write(_chunk,_enc,done){done();}});
  const prompt=createInterface({input:process.stdin,output:sink,terminal:true});
  try {
    process.stderr.write('Wallet passphrase: ');
    const password=await prompt.question('');
    process.stderr.write('\n');
    check(password.length>0,'Empty wallet passphrase');
    return password;
  } finally {prompt.close();}
}

export async function createWallet(path, password) {
  const wallet=Wallet.createRandom();
  await savePrivate(path,await wallet.encrypt(password));
  return wallet.address;
}

export async function unlock(path,password) {
  return await Wallet.fromEncryptedJson(await readFile(path,'utf8'),password);
}

export async function readInvitation(path) {
  const contents=(await readFile(path,'utf8')).trim();
  const value=contents.startsWith('{') ? JSON.parse(contents).url : contents;
  const u=new URL(value);
  check(u.protocol==='https:' || (u.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(u.hostname)),
        'Use an HTTPS supplier URL, or HTTP on loopback');
  check(!u.username && !u.password && u.pathname==='/supplier.html' && u.hash.length>1,'Invalid supplier invitation URL');
  return {origin:u.origin,token:u.hash.slice(1)};
}

export class SupplierAPI {
  constructor(invitation) {this.origin=invitation.origin;this.token=invitation.token;}
  async call(path, body) {
    const url=new URL(path,this.origin);
    check(url.origin===this.origin && url.pathname.startsWith('/api/'),'Invalid supplier endpoint');
    const headers={'Authorization':'Bearer '+this.token,'Accept':'application/json'};
    if (body!==undefined) headers['Content-Type']='application/json';
    const res=await fetch(url,{
      method:body===undefined?'GET':'POST',headers,redirect:'error',
      body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(120000)});
    let data;
    try { data=await res.json(); } catch { throw new Error('Supplier gateway returned HTTP '+res.status); }
    if (!res.ok) {
      const error=new Error('HTTP '+res.status+' '+String(data.error||'Supplier request refused').slice(0,400));
      error.status=res.status;
      throw error;
    }
    return data;
  }
  async request() {return await this.call('/api/supplier-request');}
}
