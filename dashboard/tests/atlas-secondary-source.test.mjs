import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {collectSecondarySource} from '../atlas/secondary-source.mjs';

test('new-cohort verification indexes only source matching that deployment’s pinned bytes and resumes offline',async()=>{
  const root=await mkdtemp(join(tmpdir(),'atlas-verifier-'));
  try{
    const contract='contract TestHook { function afterSwap() external pure returns(uint256){return 2;} }';
    const slot='0x'+'a'.repeat(64),address=n=>'0x'+n.repeat(40);
    const state=n=>({runtime:{status:'observed',bytecodeSha256:createHash('sha256').update(Buffer.from(n,'hex')).digest('hex'),
      blockHash:slot,blockNumber:3,timestamp:90}});
    const states={inventoryCapturedAt:'1970-01-01T00:01:35Z',deployments:{
      ['1:'+address('1')]:state('11'),['1:'+address('2')]:state('22'),['20:'+address('3')]:state('33')}};
    let calls=0;
    const request=async url=>{
      calls++;
      if(url.includes('api/chains'))return Response.json({1:{explorers:[{hostedBy:'blockscout',url:'https://example.invalid/'}]}});
      return Response.json({is_verified:true,is_fully_verified:true,name:'TestHook',compiler_version:'0.8.26',
        file_path:'TestHook.sol',source_code:contract,deployed_bytecode:'0x11'});
    };
    const run=()=>collectSecondarySource({root,work:root,states,sourceExport:{positiveMatches:{}},request});
    const result=await run();
    assert.equal(Object.keys(result.exactMatches).length,1);
    assert.equal(Object.keys(result.contractPaths.byCompilation).length,1);
    assert.equal(result.observations['1:'+address('2')].status,'reported-source-differs-from-pinned-runtime');
    assert.equal(result.observations['20:'+address('3')].status,'no-supported-secondary-provider');
    const used=calls;await run();assert.equal(calls,used);
  }finally{await rm(root,{recursive:true,force:true});}
});
