#!/usr/bin/env node
import {spawn} from 'node:child_process';
import {foundryBinary} from './foundry-path.mjs';
const [tool,...args]=process.argv.slice(2);
try {
  const child=spawn(foundryBinary(tool),args,{stdio:'inherit'});
  child.on('error',error=>{console.error(error.message);process.exitCode=1;});
  child.on('exit',(code,signal)=>{ if(signal) process.kill(process.pid,signal); else process.exitCode=code??1; });
  for(const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>child.kill(signal));
} catch(error) { console.error(error.message); process.exitCode=1; }
