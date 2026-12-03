import { createHash } from 'node:crypto';
import { eventTopics } from '../indexer/events.mjs';
import { addressWord, decodeWords, parseLog, topic } from '../economics/events.mjs';
import { id as eventSignature } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';

const NATIVE = '0x0000000000000000000000000000000000000000';
const DEPOSIT = eventSignature('Deposit(address,uint256)');
const WITHDRAW = eventSignature('Withdrawal(address,uint256)');
const digest = value => createHash('sha256').update(value).digest('hex');

function sourceMatch(reference, deployment) {
  if (!/^0x(?:[\da-f]{2})+$/i.test(deployment.runtimeBytecode)) return false;
  const bytes = Buffer.from(deployment.runtimeBytecode.slice(2), 'hex');
  if (bytes.length !== deployment.states.codeSize || digest(bytes) !== deployment.states.codeSha256) return false;
  for (const [name, key] of Object.entries(reference.referenceFields)) {
    const value = deployment.parameters[name];
    const expected = '0x' + (typeof value === 'boolean' ? (value ? '1' : '0') : value.slice(2)).padStart(64, '0');
    for (const { start, length } of reference.immutableReferences[key] ?? []) {
      if ('0x' + bytes.subarray(start, start + length).toString('hex') !== expected) return false;
      bytes.fill(0, start, start + length);
    }
  }
  return digest(bytes) === reference.normalizedSha256 && deployment.parameters.underlyingCurrency === NATIVE
    && deployment.parameters.wrapperCurrency === deployment.parameters.weth && deployment.parameters.wrapZeroForOne
    && reference.files.every(file => digest(file.content) === file.sha256);
}

function wrapperPool(pool, address, { poolManager, weth }) {
  const [fee, , hook] = decodeWords(pool?.rawData, 5) ?? [];
  return pool?.manager === poolManager && pool.rawTopics?.[0] === eventTopics.Initialize
    && pool.rawTopics[1] === pool.poolId && addressWord(pool.rawTopics[2]) === NATIVE
    && addressWord(pool.rawTopics[3]) === weth && hook && addressWord(hook) === address && BigInt(fee) === 0n;
}

function wrapperCase(direction, record, pool, address, { poolManager, weth }, nativeSymbol, wrappedSymbol) {
  const { receipt, header, chainId } = record;
  if (Number(receipt.status) !== 1 || receipt.blockHash !== header.hash || receipt.blockNumber !== header.number) return null;
  const txHash = receipt.transactionHash;
  const logs = receipt.logs.map(parseLog);
  if (logs.some(log => !log || log.transactionHash !== txHash || log.blockHash !== header.hash || log.blockNumber !== header.number)) return null;
  const { poolId } = pool;
  const core = logs.find(log => log.signature === eventTopics.Swap && log.address === poolManager && log.topics[1] === poolId);
  const [amount0, amount1, , liquidity, , fee] = decodeWords(core?.data, 6) ?? [];
  if ([amount0, amount1, liquidity, fee].some(word => !word || BigInt(word) !== 0n)) return null;

  const wrap = direction === 'wrap';
  const conversionLog = logs.find(log => log.address === weth && log.signature === (wrap ? DEPOSIT : WITHDRAW)
    && addressWord(log.topics[1]) === (wrap ? poolManager : address));
  const [principal] = decodeWords(conversionLog?.data, 1) ?? [];
  if (!principal || BigInt(principal) === 0n || conversionLog.index >= core.index) return null;
  const principalRaw = BigInt(principal).toString();
  const erc20 = logs.find(log => log.address === weth && log.signature === topic.transfer
    && addressWord(log.topics[1]) === poolManager && (wrap ? log.index > core.index : log.index < conversionLog.index)
    && (wrap || addressWord(log.topics[2]) === address) && decodeWords(log.data, 1)?.[0] === principal);
  const tracePaths = wrap ? [[poolManager, weth]] : [[weth, address], [address, poolManager]];
  const traces = tracePaths.map(([from, to]) => record.traces.find(trace => trace.txHash === txHash && trace.blockHash === header.hash
    && trace.blockNumber === Number(header.number) && trace.from === from && trace.to === to && trace.amountRaw === principalRaw));
  if (!erc20 || traces.some(trace => !trace)) return null;

  const txCaseId = `logcase:${chainId}:${txHash}`;
  const logIndexes = [conversionLog.index, core.index, erc20.index].sort((left, right) => left - right);
  const native = wrap ? nativeSymbol : wrappedSymbol;
  const wrapped = wrap ? wrappedSymbol : nativeSymbol;
  const names = wrap ? ['Native wrap', 'Wrapped principal issued to manager', 'Wrapped principal transferred to route']
    : ['Native unwrap', 'Wrapped principal withdrawn', 'Native principal returned to manager'];
  const title = `${names[0]} with 1:1 settlement and zero core swap amounts`;
  const amount = `${principalRaw} raw units`;
  const proofStatus = 'receipt-reconciled';
  return {
    id: txCaseId, chainId, txHash, blockNumber: Number(header.number), blockHash: header.hash,
    timestamp: Number(header.timestamp), title, url: record.explorerUrl, provider: record.source, poolId,
    summary: `The booked conversion of ${amount} in ${native} yields the same raw amount in ${wrapped}. The core swap logs zero deltas, liquidity and fee because the wrapper settles the conversion. The witness covers this leg of a route.`,
    receiptLogCount: logs.length, traces, sourceReferents: ['wrapper-runtime-proof', `proof-pool:${chainId}:${pool.transactionHash}:${pool.logIndex}`],
    logs: [conversionLog, core, erc20].sort((left, right) => left.index - right.index).map(log => ({
      logIndex: log.index, address: log.address, topics: log.topics, data: log.data,
      event: log === core ? 'PoolManager.Swap' : log === conversionLog ? (wrap ? 'WETH.Deposit' : 'WETH.Withdrawal') : 'ERC-20 Transfer',
      decoded: log === core ? { poolId, amount0: '0', amount1: '0', feePips: 0, liquidity: '0' }
        : { amountRaw: principalRaw, ...(log === erc20 ? { from: poolManager, to: addressWord(log.topics[2]) }
          : { account: addressWord(log.topics[1]) }) },
    })),
    flows: [
      { id: `${txCaseId}:principal`, caseId: txCaseId, claimId: `${txCaseId}:principal`,
        stage: 'transfer', stageLabel: 'Conversion principal', role: names[2], amountRaw: principalRaw,
        asset: wrap ? weth : NATIVE, assetSymbol: wrapped, recipient: wrap ? addressWord(erc20.topics[2]) : poolManager,
        payer: wrap ? poolManager : address, formula: `${principalRaw} ${native} raw units → ${principalRaw} ${wrapped} raw units.`,
        poolId, scope: 'Principal on the wrapper leg only', proofStatus, logIndexes },
      { id: `${txCaseId}:fee`, caseId: txCaseId, claimId: `${txCaseId}:fee`, stage: 'zero', stageLabel: 'Zero observed',
        role: 'Wrapper fee on observed conversion', amount: '0', amountRaw: '0', asset: wrap ? weth : NATIVE,
        assetSymbol: wrapped, formula: 'The input and output principal match at a 1:1 wrap rate. The full receipt and native traces reconcile this conversion.',
        poolId, scope: 'Wrapper leg with positive conversion principal', proofStatus, logIndexes },
    ],
  };
}

export function wrapperResearch(id, evidence) {
  const deployment = evidence?.deployments?.[id];
  const reference = evidence?.reference;
  if (!deployment || !reference || !sourceMatch(reference, deployment)) return null;
  const { nativeSymbol, wrappedSymbol, parameters, states, runtimeMatch } = deployment;
  const address = id.split(':')[1];
  const pool = id === reference.id && wrapperPool(evidence.pool, address, parameters) ? evidence.pool : null;
  const cases = pool ? Object.entries(evidence.receipts).map(([direction, record]) =>
    wrapperCase(direction, record, pool, address, parameters, nativeSymbol, wrappedSymbol)).filter(Boolean) : [];
  const variant = runtimeMatch ? 'Sourcify matches the deployed runtime.'
    : 'The pinned bytes match the compiled reference after substituting only the compiler-defined immutable slots.';
  const summary = `The wrapper handles ${nativeSymbol} ↔ ${wrappedSymbol} at 1:1 using the configured wrapping contract.`;
  return {
    states, cases, pool,
    source: { status: runtimeMatch ? 'runtime-match' : 'immutable-runtime-peer', url: deployment.codeSource,
      contractName: 'WETHHook', qualifiedName: reference.compilation.fullyQualifiedName,
      compiler: reference.compilation.compilerVersion, deployment: deployment.sourceDeployment, files: reference.files },
    provenance: {
      id: 'wrapper-runtime-proof', label: 'Wrapper executable comparison', kind: 'verified-source',
      status: 'verified-immutable-comparison', details: `${variant} SHA-256 ${reference.normalizedSha256} after blanking runtime immutables.`,
      url: runtimeMatch ? deployment.codeSource : reference.url, stateProvider: states.url, blockNumber: states.blockNumber,
      blockHash: states.blockHash, timestamp: states.timestamp, sourceDeployment: reference.id,
      runtimeSha256: states.codeSha256, referenceSha256: reference.normalizedSha256, parameters,
      path: 'dashboard/atlas/research-wrapper-evidence.json',
      sources: reference.files.map(({file,sha256})=>({file,sha256})),
    },
    content: {
      name: 'WETHHook', family: 'Uniswap Labs', summary,
      architecture: [
        `The wrapper initializes only a zero-fee pool for native ${nativeSymbol} and ${wrappedSymbol} and refuses concentrated-liquidity additions.`,
        'BeforeSwap returns a delta that consumes the entire specified amount while taking, wrapping or unwrapping, and settling through PoolManager.',
        'Exact-input and exact-output paths use the same raw principal on both sides of the wrapper conversion.',
      ],
      liquidity: ['The underlying wrapping contract supplies conversion and redemption. The hook blocks adding v4 LP liquidity.'],
      liquidityModel: 'Native asset wrapping and redemption',
      fees: ['Zero wrapper charge', 'Zero-fee pool key'], roles: [],
      economics: `${summary} The source charges no separate wrapper fee.` + (cases.length ? ' Both directions were reconciled in retained Ethereum receipts.' : ''),
      gaps: cases.length ? ['The observed wrapper conversions are route legs. Other legs and transaction gas have separate costs.']
        : ['The implementation matches this deployment. Executed conversion quantities and route-level costs were not observed here.'],
      unknowns: ['Transactions can pair the wrapper with other venues and costs. Volume and total route charges require separate evidence.'],
    },
  };
}
