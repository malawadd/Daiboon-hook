import {Transaction} from '../vendor/ethers-6.16.0.mjs';
let input='';
for await(const part of process.stdin)input+=part;
const samples=JSON.parse(input);
for(const record of samples){
  const tx=Transaction.from(record.raw);
  if(!tx.isSigned()||tx.hash!==record.hash||tx.type!==2||tx.chainId!==31337n
      ||tx.from.toLowerCase()!==record.signer.toLowerCase())throw new Error('Signature or transaction mismatch: '+record.hash);
}
console.log(JSON.stringify({verified:samples.length,method:'Recovered signer and transaction hash from each mined serialized EIP-1559 envelope.'}));
