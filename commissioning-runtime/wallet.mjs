// Offline software wallet process. No provider or RPC keys enter this process.
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import {Wallet} from './vendor/ethers-6.16.0.mjs';
const roles=['curator','issuer','operator','fallback','trader','issuer2','operator3','trader2'];
const filepath=process.argv[2];
if(!fs.existsSync(filepath)){
  const keys=Object.fromEntries(roles.map(role=>[role,Wallet.createRandom().privateKey]));
  fs.writeFileSync(filepath,JSON.stringify(keys),{mode:0o600,flag:'wx'});
}
const keys=JSON.parse(fs.readFileSync(filepath,'utf8'));
const wallets=Object.fromEntries(roles.map(role=>[role,new Wallet(keys[role])]));
for await (const line of readline.createInterface({input:process.stdin,terminal:false})){
  try{
    const {action,role,tx,message,domain,types,create}=JSON.parse(line);let value;
    if(action==='addresses')value=Object.fromEntries(roles.map(r=>[r,wallets[r].address]));
    else if(action==='namedIssuer'){
      if(typeof role!=='string'||!/^issuer_[0-9a-f]{24}$/.test(role))throw new Error('Invalid named issuer role');
      const folder=path.join(path.dirname(filepath),'named-issuer-wallets'),file=path.join(folder,role+'.json');
      if(!fs.existsSync(file)){
        if(create!==true)throw new Error('Restore the registered local issuer wallet from backup.');
        fs.mkdirSync(folder,{recursive:true,mode:0o700});
        const temp=file+'.pending',fd=fs.openSync(temp,'w',0o600);
        try{fs.writeFileSync(fd,JSON.stringify({key:Wallet.createRandom().privateKey}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        fs.renameSync(temp,file);
      }
      wallets[role]=new Wallet(JSON.parse(fs.readFileSync(file,'utf8')).key);
      value=wallets[role].address;
    }
    else if(action==='signTransaction'){
      if(BigInt(tx.chainId)!==31337n)throw new Error('Only the private commissioning chain is supported');
      value=await wallets[role].signTransaction(tx);
    }else if(action==='signTypedData'){
      if(BigInt(domain.chainId)!==31337n)throw new Error('Only the local typed domain is supported');
      value=await wallets[role].signTypedData(domain,types,message);
    }else if(action==='signMessage'){value=await wallets[role].signMessage(message);}
    else throw new Error('Unknown wallet operation');
    process.stdout.write(JSON.stringify({value})+'\n');
  }catch(error){process.stdout.write(JSON.stringify({error:error.shortMessage||error.message})+'\n');}
}
