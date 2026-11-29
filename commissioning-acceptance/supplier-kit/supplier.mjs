#!/usr/bin/env node
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {check,createWallet,getPassword,readInvitation,SupplierAPI,unlock} from './transport.mjs';
import {prepareFile,submit,submitOffer} from './protocol.mjs';

const {values:o,positionals}=parseArgs({
  allowPositionals:true,
  options:{invite:{type:'string'},wallet:{type:'string'},'password-file':{type:'string'},offer:{type:'string'},
           role:{type:'string'},step:{type:'string'},packet:{type:'string'},'agreement-id':{type:'string'},hash:{type:'string'}}
});
const [command]=positionals;
const help='Commands: keygen, status, offer, prepare, submit, receipt. See README.md for the arguments.';
const need=(value,text)=>{check(value,text); return value;};
const load=async path=>JSON.parse(await readFile(path,'utf8'));
async function main() {
  if (!command || command==='help') return help;
  if (command==='keygen') return {address:await createWallet(need(o.wallet,'Supply --wallet'),await getPassword(o['password-file']))};
  const api=new SupplierAPI(await readInvitation(need(o.invite,'Supply --invite')));
  if (command==='status') return await api.request();
  if (command==='submit') return await submit(api,await load(need(o.packet,'Supply --packet')));
  if (command==='receipt') {
    check(/^0x[0-9a-fA-F]{64}$/.test(o.hash),'Supply the expected 32-byte --hash');
    return await api.call('/api/supplier-receipt?hash='+o.hash);
  }
  check(['offer','prepare'].includes(command),help);
  const w=await unlock(need(o.wallet,'Supply --wallet'),await getPassword(o['password-file']));
  const state=await api.request();
  check(state.provider_wallet?.toLowerCase()===w.address.toLowerCase(),'This invitation belongs to another wallet');
  if (command==='offer') {
    const result=await submitOffer(api,w,await load(need(o.offer,'Supply --offer')),o.role||'operator3');
    return {id:result.id,revision:result.revision,own_offers:result.own_offers};
  }
  check(['accept_agreement','accept_mandate','operate','claim'].includes(o.step),'Supply a supported --step');
  const terms=o.step==='operate'?await load(need(o.offer,'Supply the same published --offer file')):undefined;
  return await prepareFile(api,w,o.step,terms,o['agreement-id'],need(o.packet,'Supply a new --packet path'));
}
try {const result=await main();console.log(typeof result==='string'?result:JSON.stringify(result,null,2));}
catch (error) {console.error(error.message);process.exitCode=1;}
