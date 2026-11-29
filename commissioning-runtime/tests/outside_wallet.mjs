// Test wallet process. It receives only an unsigned transaction, never a node URL.
import {Wallet} from '../vendor/ethers-6.16.0.mjs';
import {createInterface} from 'node:readline';
const wallet=Wallet.createRandom();
console.log(wallet.address);
for await(const line of createInterface({input:process.stdin})){
  console.log(await wallet.signTransaction(JSON.parse(line)));
}
