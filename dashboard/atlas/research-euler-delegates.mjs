import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AbiCoder, Interface } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const codeDigest = value => digest(Buffer.from(value.slice(2),'hex'));
const hex = /^0x(?:[a-f\d]{2})+$/i;
const metaProxy = /^0x363d3d373d3d3d3d60368038038091363936013d73([a-f\d]{40})5af43d3d93803e603457fd5bf3([a-f\d]+)$/;
const epochs = new Set(['1-v1','42161-v1','42161-v2','56-v1','56-v2']);
const abi = AbiCoder.defaultAbiCoder();
const plain = value => JSON.parse(JSON.stringify(value,(_,item)=>typeof item==='bigint'?item.toString():item));

export async function readEulerDelegates(root, observations) {
  const directory = join(root,'independent-review');
  const load = path => readFile(join(directory,path),'utf8').catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
  const report = await load('economics-euler-runtime-proof.json');
  if (!report) return {};
  const bodies = await load('economics-loop-runtime.ndjson');
  const byDeployment = new Map(bodies.trim().split(/\r?\n/).map(JSON.parse).filter(row=>row.code&&row.name==='EulerSwap').map(row=>[row.id,row]));
  const output = {};
  for (const [id, packet] of Object.entries(JSON.parse(report))) {
    if (!epochs.has(id)) continue;
    const [chain, version] = id.split('-');
    const [original, publisher] = await Promise.all([load('euler-implementation-'+id+'.json'),load('euler-publisher-'+chain+'.md')]);
    if (!original || !publisher) continue;
    const verified = JSON.parse(original);
    const target = verified.address?.toLowerCase(), runtime = verified.runtimeBytecode?.onchainBytecode?.toLowerCase();
    const publisherUrl = `https://github.com/euler-xyz/euler-interfaces/blob/master/verify/${chain}.md`;
    const released = publisher.split('\n').find(line=>line.includes(`eulerSwap${version.toUpperCase()}Implementation]`)
      && line.toLowerCase().includes(target));
    if (!released || Number(chain)!==Number(verified.chainId) || target!==packet.target || !hex.test(runtime??'')
      || !['exact_match','match'].includes(verified.runtimeMatch) || codeDigest(runtime)!==packet.implementationRuntimeSha256
      || Number(verified.deployment.blockNumber)>packet.blockNumber) continue;
    const historical = packet.implementationHistoricalWitness;
    const pinned = historical?.header?.hash===packet.blockHash && Number(historical.header.number)===packet.blockNumber
      && Number(historical.header.timestamp)===packet.timestamp && historical.chainId===Number(chain)
      && historical.code?.toLowerCase()===runtime;
    const shape = new Interface(verified.abi);
    const paramsMethod = version==='v1'?'getParams':'getStaticParams';
    const tuple = shape.getFunction(paramsMethod).outputs[0];
    for (const [deployment,row] of Object.entries(packet.deployments)) {
      const witness = byDeployment.get(deployment), rt = observations.deployments[deployment]?.runtime;
      if (!witness || !rt || witness.blockHash!==rt.blockHash || witness.blockNumber!==rt.blockNumber
        || witness.timestamp!==rt.timestamp || witness.rawSha256!==rt.bytecodeSha256 || codeDigest(witness.code)!==rt.bytecodeSha256
        || row.cloneRawSha256!==rt.bytecodeSha256 || packet.blockHash!==rt.blockHash) continue;
      const clone = metaProxy.exec(witness.code.toLowerCase());
      if (!clone || '0x'+clone[1]!==target || '0x'+clone[2]!==row.immutableArgs || clone[2].length!==(version==='v1'?768:384)) continue;
      let decoded;
      try {
        decoded = abi.decode([tuple],row.immutableArgs)[0];
        if (abi.encode([tuple],[decoded])!==row.immutableArgs) continue;
      } catch { continue; }
      const parameters = plain(decoded.toObject());
      const reads = pinned ? (row.reads ?? []).flatMap(({ name, calldata, result })=>{
        if (!['poolManager','poolKey','getParams','getStaticParams','getDynamicParams','protocolFeeConfig'].includes(name)
          || shape.encodeFunctionData(name)!==calldata || !hex.test(result)) return [];
        try {
          const value = shape.decodeFunctionResult(name,result)[0];
          if (name===paramsMethod && result.toLowerCase()!==row.immutableArgs) return [];
          return [{ name,calldata,result,value:plain(value.toObject?.()??value) }];
        } catch { return []; }
      }) : [];
      output[deployment] = { status:pinned?'delegate-implementation-pinned-source':'delegate-historical-implementation-code-unavailable',
        version, url:packet.sourcify, publisherUrl, publisherSha256:digest(publisher), implementation:target,
        implementationRuntimeSha256:packet.implementationRuntimeSha256, implementationRpc:packet.implementationRpc,
        implementationVerificationStatus:verified.runtimeMatch, sourcifySha256:digest(original),
        implementationDeployment:verified.deployment, implementationLatestEqualsVerifier:packet.implementationLatestEqualsVerifier,
        blockNumber:rt.blockNumber, blockHash:rt.blockHash, timestamp:rt.timestamp, runtimeSha256:rt.bytecodeSha256,
        cloneProvider:witness.url, cloneProviderSample:witness.rpcSample??null, parameters, reads,
        ...(pinned?{ files:Object.entries(verified.sources).flatMap(([file,source])=>typeof source.content==='string'?[[file,source.content]]:[]),
          qualifiedName:verified.compilation.fullyQualifiedName, contractName:verified.compilation.name, compiler:verified.compilation.compilerVersion }:{}) };
    }
  }
  return output;
}

export function eulerEconomics(peer) {
  if (!peer || peer.status!=='delegate-implementation-pinned-source') return null;
  const v1=peer.version==='v1', parameters=peer.parameters;
  const dynamic=peer.reads.find(read=>read.name==='getDynamicParams')?.value;
  const key=peer.reads.find(read=>read.name==='poolKey')?.value;
  const wad = value=>String(value)+' / 10¹⁸';
  const details = v1
    ? `The clone encodes an input fee of ${wad(parameters.fee)} and a protocol share of ${wad(parameters.protocolFee)} of that fee. The encoded protocol recipient is ${parameters.protocolFeeRecipient}.`
    : dynamic ? `The stored input fee parameters are ${wad(dynamic.fee0)} for asset0 and ${wad(dynamic.fee1)} for asset1. A configured swap hook can affect the quote. The static fee recipient is ${parameters.feeRecipient}.`
      : `The static fee recipient is ${parameters.feeRecipient}. Directional input fees depend on mutable pool parameters.`;
  const poolKey = key ? `At the pinned block the proxy returned a pool key with v4 fee ${key.fee} pips and tick spacing ${key.tickSpacing}.` : null;
  return { name:'EulerSwap', family:'EulerSwap', variant:'euler-delegate-'+peer.version,
    summary:`ERC-3448 proxy with a historically matched EulerSwap ${peer.version} implementation and deployment-specific vault parameters.`,
    architecture: [
      `This ERC-3448 clone delegates to the chain’s verified EulerSwap ${peer.version} implementation and supplies its own immutable parameters.`,
      'The beforeSwap callback prices the trade against its Euler vault-backed liquidity, collects input through the PoolManager and returns a delta that accounts for the trade.',
      ...(poolKey?[poolKey]:[]),
    ],
    economics: details,
    fees: v1?['Immutable input fee','Protocol share of input fee']:['Directional input fee','Configured protocol fee share'],
    liquidityModel:'Euler vault supply and borrowing behind a v4 hook',
    roles:v1?['Euler account','Configured protocol fee recipient']:['Euler account','Configured fee recipient','Protocol fee configuration'],
    gaps:['Code and configuration establish the fee path and configured addresses. Exact token transfers, accrued earnings and the pool’s lifetime activity require receipts.'],
  };
}
