// Negative fixture sends only setFee(current fee) from the revoked operator to its own active vault.
import {JsonRpcProvider,Interface} from '../vendor/ethers-6.16.0.mjs';
import {openWallets} from '../wallet_client.mjs';
let input='';for await(const part of process.stdin)input+=part;
const {url,data_dir,market}=JSON.parse(input);
const endpoint=new URL(url);
if(endpoint.protocol!=='http:'||!['127.0.0.1','localhost'].includes(endpoint.hostname))throw new Error('Use the private test node');
const rpc=new JsonRpcProvider(url,31337,{staticNetwork:true,cacheTimeout:-1,pollingInterval:35});
let wallets;
try{
  if(await rpc.send('eth_chainId',[])!=='0x7a69'||!(await rpc.send('web3_clientVersion',[])).toLowerCase().includes('anvil'))throw new Error('Wrong private chain');
  wallets=await openWallets(data_dir,rpc);
  if(wallets.roles.operator!==market.vault.operator||market.vault.operatorEligible)throw new Error('Installed test operator must be revoked');
  const target=market.contracts.vault.address;
  const iface=new Interface(['function setFee(uint24 fee)']);
  const tx=await wallets.signers.operator.sendTransaction({to:target,data:iface.encodeFunctionData('setFee',[market.pool.lpFee]),gasLimit:150000});
  let receipt;try{receipt=await tx.wait();}catch(error){receipt=error.receipt;}
  if(receipt?.status!==0||receipt.logs.length)throw new Error('Expected mined refusal with no state-change logs');
  console.log(JSON.stringify({tx:receipt.hash,block:receipt.blockHash,signer:receipt.from,to:receipt.to,status:receipt.status,gasUsed:String(receipt.gasUsed)}));
}finally{wallets?.close();rpc.destroy();}
