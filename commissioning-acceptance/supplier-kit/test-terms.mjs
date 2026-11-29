import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {canonical} from './transport.mjs';
import {verifyOfferMessage} from './protocol.mjs';

const address='0x0000000000000000000000000000000000000001';
const hash=obj=>createHash('sha256').update(canonical(obj)).digest('hex');
const offer={author:'Local fixture owner',name:'Even coverage',daily_price:'32000000',max_deploy_bps:9000,fee_claim:'retainer'};
const w={id:'test-request',revision:3,request:{title:'Test issuer request'},term:{term_seconds:86400,service_budget:'100000000'}};
const raw={domain:'Open Market Operators provider bid v1',challenge_id:'offline-fixture',id:w.id,revision:w.revision,
  provider_wallet:address,execution_wallet:address,role:'operator3',execution_mode:'provider_owned',request:w.request,
  request_sha256:hash(w.request),term:w.term,offer,offer_sha256:hash(offer),economics:{term_seconds:86400,
    total_price:'32000000',primary_price:'25600000',standby_price:'6400000',fee_claim:'retainer',max_deploy_bps:9000},
  expires_at:Math.floor(Date.now()/1000)+300};
const make=values=>({...values,message:'Open Market Operators provider offer\n'+canonical(values)});
const verify=fields=>verifyOfferMessage(make(fields),w,offer,'operator3',address);
await verify(raw);
for (const difference of [
  {offer:{...offer,author:'A different author'}},{offer:{...offer,name:'A different operating service'}},
  {request_sha256:'0'.repeat(64)},{id:'different-request'},{revision:4},{request:{title:'Another issuer'}},
  {execution_mode:'desk_relay'},{execution_wallet:'0x0000000000000000000000000000000000000002'},
  {expires_at:0},{economics:{...raw.economics,primary_price:'25500000'}},
  {term:{...w.term,term_seconds:43200}}
]) await assert.rejects(verify({...raw,...difference}));
console.log('Passed exact commercial message binding and 11 mismatched or expired cases.');
