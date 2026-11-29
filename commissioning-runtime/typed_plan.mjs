import {TypedDataEncoder,keccak256,verifyTypedData} from './vendor/ethers-6.16.0.mjs';
const types={OperatingPlan:[
  {name:'poolId',type:'bytes32'},{name:'operator',type:'address'},{name:'termsHash',type:'bytes32'},
  {name:'epoch',type:'uint64'},{name:'nonce',type:'uint64'},{name:'deadline',type:'uint64'},
  {name:'sourceBlockHash',type:'bytes32'},{name:'planId',type:'bytes32'},{name:'calldataHash',type:'bytes32'},
]};
export async function typedPlan(proposal,signer){
  const domain={name:'Open Market Operators',version:'1',chainId:proposal.chainId,verifyingContract:proposal.vault};
  const message={poolId:proposal.poolId,operator:proposal.operator,termsHash:proposal.termsHash,epoch:proposal.operatorEpoch,
    nonce:proposal.planNonce,deadline:proposal.expiry,sourceBlockHash:proposal.source.blockHash,
    planId:proposal.planId,calldataHash:keccak256(proposal.calldata)};
  const signature=await signer.signTypedData(domain,types,message);
  const recovered=verifyTypedData(domain,types,message,signature);
  if(recovered.toLowerCase()!==proposal.operator.toLowerCase())throw new Error('The typed plan signer differs from the active operator');
  return {domain,types,message,signature,recovered,digest:TypedDataEncoder.hash(domain,types,message),
    verification:'Detached wallet EIP-712 signature checked by the adapter. The vault independently enforces transaction sender, epoch, terms, nonce and deadline.'};
}
