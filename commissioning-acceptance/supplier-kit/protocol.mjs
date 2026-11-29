import {createHash,randomUUID} from 'node:crypto';
import {open,unlink} from 'node:fs/promises';
import {expectedChanges} from './liquidity.mjs';
import {Interface,Transaction,getAddress,keccak256,verifyMessage} from './vendor/ethers-6.16.0.mjs';
import {canonical,check} from './transport.mjs';

const vaultABI=new Interface([
  'function acceptOperator()',
  'function executePlan(bytes32 planId,uint64 epoch,bytes32 terms,uint64 deadline,uint64 nonce,uint24 fee,(int24 lower,int24 upper,int256 liquidityDelta,uint256 max0,uint256 max1,uint256 min0,uint256 min1)[] changes)'
]);
const escrowABI=new Interface(['function acceptAgreement(uint256 id)','function claim(uint256 id)']);
const addressEqual=(a,b)=>typeof a==='string' && typeof b==='string' && getAddress(a)===getAddress(b);
const newToken=()=>randomUUID();
const hashJSON=value=>createHash('sha256').update(canonical(value)).digest('hex');

export async function submitOffer(api,wallet,offer,role='operator3') {
  const w=await api.request();
  const msg={id:w.id,revision:w.revision,role,provider_wallet:wallet.address,execution_mode:'provider_owned',offer,token:newToken()};
  const challenge=await api.call('/api/provider-offer-challenge',msg);
  check(challenge.id===w.id && challenge.revision===w.revision && addressEqual(challenge.provider_wallet,wallet.address) &&
        challenge.role===role && challenge.execution_mode==='provider_owned' && canonical(challenge.offer)===canonical(offer),
        'The returned offer differs from the supplier decision');
  await verifyOfferMessage(challenge,w,offer,role,wallet.address);
  const signature=await wallet.signMessage(challenge.message);
  check(addressEqual(verifyMessage(challenge.message,signature),wallet.address),'Wrong local offer signer');
  return await api.call('/api/provider-offer-submit',{challenge_id:challenge.challenge_id,signature});
}

export async function verifyOfferMessage(challenge,w,offer,role,address) {
  const {message,...fields}=challenge;
  const last=message.trimEnd().split('\n').at(-1);
  const total=(BigInt(offer.daily_price)*BigInt(w.term.term_seconds)+86399n)/86400n;
  const primary=total*8n/10n;
  check(last===canonical(fields) && fields.domain==='Open Market Operators provider bid v1' &&
        fields.challenge_id===challenge.challenge_id && fields.id===w.id && fields.revision===w.revision &&
        fields.execution_mode==='provider_owned' && fields.role===role && addressEqual(fields.execution_wallet,address) &&
        addressEqual(fields.provider_wallet,address) && fields.expires_at>Math.floor(Date.now()/1000) &&
        canonical(fields.term)===canonical(w.term) && canonical(fields.request)===canonical(w.request) &&
        fields.request_sha256===hashJSON(w.request) && canonical(fields.offer)===canonical(offer) && fields.offer_sha256===hashJSON(offer) &&
        BigInt(fields.economics.total_price)===total && BigInt(fields.economics.primary_price)===primary &&
        BigInt(fields.economics.standby_price)===total-primary && fields.economics.fee_claim===offer.fee_claim &&
        fields.economics.max_deploy_bps===offer.max_deploy_bps && fields.economics.term_seconds===w.term.term_seconds,
        'The offer signature message does not bind the published commercial terms, wallet and current request');
}

export function chooseParameters(w,offer) {
  const market=w.market;
  check(market && w.selection?.offer_id===offer.id,'Selected request is not using this offer');
  const registered=w.own_offers.find(o=>o.id===offer.id);
  for (const k of ['author','daily_price','fee_claim','max_deploy_bps','parameters']) {
    check(canonical(registered?.[k])===canonical(offer[k]),'Signed supplier terms no longer match for '+k);
  }
  const p=offer.parameters;
  const used=BigInt(market.policy.netOutflow);
  const budget=BigInt(market.policy.budget);
  const constrained=budget>0n && used*2n>budget;
  const chosen={...p,deployBps:constrained?Math.min(6000,p.deployBps):p.deployBps};
  return {parameters:chosen,rationale:constrained?'Half of the quote outflow budget has been used. Keep at least 40% idle.':
    'Quote outflow is within half the budget. Apply the supplier’s published range and deployment fraction.'};
}

function normalizeTransaction(raw) {
  const {from,gas,...fields}=raw;
  if (gas!==undefined) {
    check(fields.gasLimit===undefined,'Conflicting transaction gas fields');
    fields.gasLimit=gas;
  }
  return Transaction.from(fields);
}

export function inspectIntent(w,intent,step,walletAddress,parameters,agreementId) {
  const m=w.market;
  check(m && intent.sourceBlock?.hash===m.blockHash && intent.sourceBlock?.number===m.blockNumber && intent.step===step && addressEqual(intent.providerWallet,walletAddress) &&
        intent.marketId===m.id && intent.poolId===m.poolId && intent.networkIdentity===m.networkIdentity &&
        intent.termsHash===m.vault.termsHash && BigInt(intent.operatorEpoch)===BigInt(m.vault.epoch) &&
        BigInt(intent.planNonce)===BigInt(m.vault.planNonce) && intent.expiresAt>Math.floor(Date.now()/1000) &&
        intent.rehearsal?.executable===true && intent.rehearsal.canonicalTransactions===0,
        'Prepared transaction does not bind the observed market, authority, rehearsal and provider');
  const raw=intent.unsignedTransaction;
  if (raw.from) check(addressEqual(raw.from,walletAddress),'Unsigned transaction sender differs');
  const tx=normalizeTransaction(raw);
  check(!tx.isSigned() && tx.unsignedHash.toLowerCase()===intent.unsignedHash.toLowerCase(),'Unsigned transaction hash differs');
  check(tx.chainId===31337n && tx.value===0n && tx.gasLimit>0n && tx.gasLimit<=8000000n &&
        tx.gasLimit*(tx.maxFeePerGas??tx.gasPrice??0n)<=50000000000000000n,
        'Transaction exceeds the local chain, value or fee bounds');
  const escrow=['accept_agreement','claim'].includes(step);
  check(addressEqual(tx.to,m.contracts[escrow?'escrow':'vault'].address),'Transaction target differs from the request contract');
  const call=(escrow?escrowABI:vaultABI).parseTransaction({data:tx.data});
  const expected={accept_agreement:'acceptAgreement',accept_mandate:'acceptOperator',operate:'executePlan',claim:'claim'};
  check(call?.name===expected[step],'Unexpected contract function');
  if (escrow) {
    const agreement=w.service.agreements.find(a=>BigInt(a.id)===call.args[0]);
    check(agreement && addressEqual(agreement.provider,walletAddress),'Agreement does not belong to this wallet');
    if (agreementId!==undefined) check(BigInt(agreementId)===call.args[0],'Wrong requested agreement');
    if (step==='accept_agreement') check(!agreement.cancelled && !agreement.accepted,'Agreement already ended or accepted');
  }
  if (step==='operate') {
    const p=intent.proposal;
    check(p && canonical(p.parameters)===canonical(parameters) && addressEqual(p.operator,walletAddress) &&
          addressEqual(p.vault,tx.to) && p.calldata.toLowerCase()===tx.data.toLowerCase() && p.marketId===m.id &&
          p.poolId.toLowerCase()===m.poolId.toLowerCase() && call.args.planId===p.planId &&
          call.args.epoch===BigInt(m.vault.epoch) && call.args.terms===m.vault.termsHash &&
          call.args.nonce===BigInt(m.vault.planNonce) && call.args.fee===BigInt(parameters.fee),
          'The generated management call differs from the supplier decision or observed mandate');
    const changes=call.args.changes;
    const localChanges=expectedChanges(m,parameters);
    check(changes.length===localChanges.length && changes.every((actual,i)=>
          localChanges[i].length===actual.length && localChanges[i].every((word,j)=>actual[j]===word)),
          'The change in liquidity, range, token limits or removal of an existing position differs from the supplier calculation');
    check(BigInt(p.expiry)===call.args.deadline && p.expiry>=(m.blockTimestamp??0),'Expired supplier plan');
  }
  return tx;
}

export async function prepare(api,wallet,step,offer,agreementId) {
  const w=await api.request();
  const choice=step==='operate'?chooseParameters(w,offer):{};
  const body={id:w.id,revision:w.revision,token:newToken(),provider_wallet:wallet.address,step,...choice};
  if (agreementId!==undefined) body.agreement_id=String(agreementId);
  const next=await api.call('/api/commission/provider-prepare',body);
  const intent=next.provider_transaction;
  check(intent?.intentId,'Missing external transaction intent');
  const tx=inspectIntent(next,intent,step,wallet.address,choice.parameters,agreementId);
  const signed=await wallet.signTransaction(tx.toJSON());
  const signedTransaction=Transaction.from(signed);
  check(addressEqual(signedTransaction.from,wallet.address) && signedTransaction.unsignedHash===tx.unsignedHash,
        'Signed transaction does not match the locally checked draft');
  return {id:next.id,revision:next.revision,token:newToken(),provider_wallet:wallet.address,
          intent_id:intent.intentId,raw_transaction:signed};
}

export async function submit(api,packet) {
  const tx=Transaction.from(packet.raw_transaction);
  check(tx.hash===keccak256(packet.raw_transaction) && addressEqual(tx.from,packet.provider_wallet),
        'The retry packet does not contain the expected signed transaction');
  const result=await api.call('/api/commission/provider-submit',packet);
  const proof=await api.call('/api/supplier-receipt?hash='+encodeURIComponent(tx.hash));
  const network=proof.transaction,r=proof.receipt,b=proof.block;
  check(BigInt(proof.chain_id)===31337n && tx.hash===network.hash && tx.hash===r.transactionHash &&
        addressEqual(network.from,tx.from) && addressEqual(r.from,tx.from) && addressEqual(network.to,tx.to) &&
        addressEqual(r.to,tx.to) && network.input.toLowerCase()===tx.data.toLowerCase() &&
        BigInt(network.nonce)===BigInt(tx.nonce) && BigInt(network.value)===tx.value &&
        r.blockHash===b.hash && network.blockHash===b.hash && BigInt(r.blockNumber)===BigInt(b.number) &&
        BigInt(r.status)===1n,'The scoped canonical transaction or receipt differs from the signed packet');
  return {id:result.id,revision:result.revision,status:result.status,hash:tx.hash,signer:tx.from,
          gas_payer:r.from,block_hash:b.hash,block:Number(BigInt(r.blockNumber)),target:tx.to,selector:tx.data.slice(0,10),
          gas_used:Number(BigInt(r.gasUsed)),execution_fee_wei:String(BigInt(r.gasUsed)*BigInt(r.effectiveGasPrice)),
          logs:r.logs.map(l=>({address:l.address,topics:l.topics,data:l.data}))};
}

export async function prepareFile(api,wallet,step,offer,agreementId,path) {
  const file=await open(path,'wx',0o600);
  try {
    const packet=await prepare(api,wallet,step,offer,agreementId);
    await file.writeFile(JSON.stringify(packet,null,2)+'\n');
    await file.sync();
    return {intent_id:packet.intent_id,signed_hash:keccak256(packet.raw_transaction),file:path};
  } catch (error) {
    await unlink(path);
    throw error;
  } finally {await file.close();}
}
