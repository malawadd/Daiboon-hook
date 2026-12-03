import { id as signature } from '../../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { addressWord, decodeWords, topic } from '../economics/events.mjs';
import { eventTopics } from '../indexer/events.mjs';
import { adjusted, coreSwap, eventCase, transfer, validateReceipt } from './research-cases.mjs';

const SPOT = '130:0x88c9ff9fc0b22cca42265d3f1d1c2c39e41cdacc';
const GLUE = '480:0x03d482cb3ff339c2d29736818d0f72c66dd6a040';
const LIMIT_ORDER = '130:0x2016c0e4f8bb1d6fea777dc791be919e2eda40c0';
const NATIVE = '0x0000000000000000000000000000000000000000';
const REINVESTED = signature('HookFeeReinvested(bytes32,address,uint128,uint128)');
const MANAGER_REINVESTED = signature('FeesReinvested(bytes32,uint256,uint256,uint256)');
const COMPOUNDED = signature('Compounded(bytes32,uint128,uint256,uint256)');
const HARVESTED = signature('Harvested(bytes32,uint256,uint256,uint256,uint256)');
const PUMPED = signature('Pumped(bytes32,uint256,uint256)');
const DELIVERED = signature('Delivered(bytes32,address,uint256,uint8)');
const PAID = signature('Paid(address,address,uint256)');

function eventAt(record, index, address, event) {
  return record.logs.find(log => log.index === index && log.address === address && log.signature === event);
}

function words(log, length) {
  return decodeWords(log?.data, length)?.map(BigInt) ?? [];
}

function receipt(record, chainId) {
  return validateReceipt({ ...record, explorerUrl: (chainId === 130 ? 'https://uniscan.xyz' : 'https://worldscan.org')
    + '/tx/' + record.receipt.transactionHash }, chainId);
}

function erc20(log, from, to, amount) {
  const data = transfer(log);
  return Boolean(data && data.from === from && data.to === to && BigInt(data.amountRaw) === amount);
}

function claim6909(log, operator, from, to, asset, amount) {
  const values = decodeWords(log?.data, 2);
  return Boolean(values && addressWord(values[0]) === operator && BigInt(values[1]) === amount
    && [from, to, asset].every((address, index) => addressWord(log.topics[index + 1]) === address));
}

function flow(asset, amount, fields) {
  return { asset, amountRaw: amount.toString(), proofStatus: 'receipt-reconciled', ...fields };
}

function spotEconomics(packet) {
  const charge = receipt(packet.receipt, 130);
  const custody = receipt(packet.custodyReceipt, 130);
  if (!charge || !custody || packet.config.header.hash !== charge.blockHash) return null;
  const address = SPOT.split(':')[1];
  const { manager, pool, frlm } = packet;
  const read = name => packet.config.reads.find(row => row.name === name)?.result;
  if (addressWord(read('liquidityManager()')) !== frlm.address || addressWord(read('poolManager()')) !== manager) return null;
  const pol = BigInt(read('getPoolPOLShare(bytes32)'));
  const protocol = (BigInt(read('PoolManager slot0')) >> 184n) & 0xfffn;
  const [mint, hookFee, core] = [eventAt(charge, 104, manager, topic.claimsTransfer), eventAt(charge, 105, address, REINVESTED),
    eventAt(charge, 106, manager, eventTopics.Swap)];
  const swap = coreSwap(core);
  const [fee, fee1] = words(hookFee, 2);
  if (!mint || !swap || protocol !== 0n || swap.poolId !== pool.poolId || hookFee?.topics[1] !== pool.poolId
    || fee <= 0n || fee1 !== 0n || !claim6909(mint, address, NATIVE, frlm.address, NATIVE, fee)
    || addressWord(hookFee.topics[2]) !== swap.sender || BigInt(swap.amount0) >= 0n) return null;
  const inputRaw = -BigInt(swap.amount0) + fee;
  const ceilPpm = (value, ppm) => (value * ppm + 999999n) / 1000000n;
  const pricedBase = ceilPpm(inputRaw, BigInt(swap.feePips));
  if (ceilPpm(pricedBase, pol) !== fee) return null;
  const first = eventCase(charge, {
    title: 'Spot callback fee mints an ETH claim to its liquidity manager',
    summary: 'The Spot hook applies two rounded-up ratios to this exact-input leg. A same-pool hook event and a PoolManager claim mint reconcile the result. The event name alone leaves the liquidity reinvestment outcome open.',
    proof: [adjusted(mint, 'ERC-6909 mint', { operator: address, from: NATIVE, to: frlm.address, asset: NATIVE, amountRaw: fee.toString() }),
      adjusted(hookFee, 'HookFeeReinvested', { poolId: pool.poolId, fee0Raw: fee.toString(), fee1Raw: '0' }),
      adjusted(core, 'PoolManager.Swap', swap)],
    sourceReferents: ['source', 'activity-state', 'activity-liquidity-manager'],
    flows: [flow(NATIVE, fee, { stage: 'charge', role: 'Spot input callback fee', assetSymbol: 'ETH',
      economicPayer: 'Swap taker, from this leg’s specified ETH input', recipient: frlm.address, poolId: pool.poolId,
      scope: 'One pool leg. PoolManager mints the asset claim to the liquidity manager.', logIndexes: [104, 105, 106],
      formula: `ceil(ceil(${inputRaw} × ${swap.feePips} / 1,000,000) × ${pol} / 1,000,000) = ${fee} wei.` })],
  });

  const burn0 = eventAt(custody, 73, manager, topic.claimsTransfer);
  const movement = eventAt(custody, 74, pool.currency1, topic.transfer);
  const burn1 = eventAt(custody, 75, manager, topic.claimsTransfer);
  const reinvested = eventAt(custody, 77, frlm.address, MANAGER_REINVESTED);
  const [, amount0] = words(burn0, 2), [, amount1] = words(burn1, 2);
  const native = packet.traces.find(trace => trace.blockHash === custody.blockHash && trace.txHash === custody.txHash
    && trace.from === manager && trace.to === frlm.address && trace.amountRaw === amount0?.toString());
  const reinvestedAmounts = words(reinvested, 3);
  if (!amount0 || !amount1 || !native || !erc20(movement, manager, frlm.address, amount1)
    || !claim6909(burn0, frlm.address, frlm.address, NATIVE, NATIVE, amount0)
    || !claim6909(burn1, frlm.address, frlm.address, NATIVE, pool.currency1, amount1)
    || reinvested?.topics[1] !== pool.poolId || reinvestedAmounts.length !== 3 || reinvestedAmounts.some(x => x !== 0n)) return { cases: [first] };
  const second = eventCase(custody, {
    title: 'Spot liquidity manager redeems accrued claims without positive reinvestment',
    summary: 'The manager converts existing ETH and AG claims into asset custody. Its separate pool reinvestment event records zero amounts and zero liquidity. The redeemed claim inventory can include earlier accruals and does not establish owner withdrawal.',
    proof: [adjusted(burn0, 'ERC-6909 burn', { asset: NATIVE, amountRaw: amount0.toString() }),
      adjusted(movement, 'ERC-20 Transfer', transfer(movement)), adjusted(burn1, 'ERC-6909 burn', { asset: pool.currency1, amountRaw: amount1.toString() }),
      adjusted(reinvested, 'Liquidity manager FeesReinvested', { poolId: pool.poolId, amount0Raw: '0', amount1Raw: '0', liquidity: '0' })],
    traces: [native], sourceReferents: ['source', 'activity-liquidity-manager'],
    flows: [flow(NATIVE, amount0, { stage: 'retained', role: 'Liquidity manager receives redeemed ETH claims', assetSymbol: 'ETH',
      payer: manager, recipient: frlm.address, poolId: pool.poolId, scope: 'Liquidity manager custody in this receipt', logIndexes: [73, 77] }),
    flow(pool.currency1, amount1, { stage: 'retained', role: 'Liquidity manager receives redeemed AG claims', assetSymbol: 'AG',
      payer: manager, recipient: frlm.address, poolId: pool.poolId, scope: 'Liquidity manager custody in this receipt', logIndexes: [74, 75, 77] }),
    flow(null, 0n, { stage: 'zero', role: 'New liquidity in the manager reinvestment event', amount: '0 liquidity units',
      poolId: pool.poolId, scope: 'One manager event. Redemption amounts are visible separately.', logIndexes: [77] })],
  });
  return { cases: [first, second] };
}

function glueEconomics(packet) {
  const trade = receipt(packet.receipt, 480);
  if (!trade || trade.blockHash !== packet.config.header.hash) return null;
  const address = GLUE.split(':')[1];
  const { pool, config } = packet;
  const manager = pool.manager, poolId = pool.poolId;
  const [, main, , secondaryAsset, recipient, configured] = decodeWords(config.replies.potOf.result, 10) ?? [];
  const potPayee = addressWord(recipient);
  const program = decodeWords(config.replies.programOf.result, 20);
  if (!potPayee || !program || addressWord(main) !== pool.currency0 || addressWord(secondaryAsset) !== pool.currency1
    || BigInt(configured) !== 1n) return null;
  const secondaryPayee = addressWord(program[9]);
  const share = 500000000000000000n;
  if (BigInt(program[8]) !== share || BigInt(program[12]) !== share || BigInt(program[10]) !== 0n) return null;
  const evidence = [], flows = [];
  for (const offset of [0, 19]) {
    const at = (index, emitter, sig) => eventAt(trade, index + offset, emitter, sig);
    const trigger = at(15, manager, eventTopics.Swap), position = at(16, manager, eventTopics.ModifyLiquidity);
    const compound = at(19, address, COMPOUNDED), harvest = at(20, address, HARVESTED), potSwap = at(21, manager, eventTopics.Swap);
    const spendMovement = at(22, pool.currency1, topic.transfer), proceedsMovement = at(23, pool.currency0, topic.transfer);
    const pump = at(24, address, PUMPED), deliveryMovement = at(25, pool.currency0, topic.transfer), delivery = at(26, address, DELIVERED);
    const residual = at(27, pool.currency1, topic.transfer), paid = at(28, address, PAID);
    if ([trigger, position, compound, harvest, potSwap, pump, delivery].some(log => log?.topics[1] !== poolId)) return null;
    const [liquidity, used0, used1] = words(compound, 3), [main, secondary, burned, fueled] = words(harvest, 4);
    const [spent, bought] = words(pump, 2), [delivered, mode] = words(delivery, 2), [paidAmount] = words(paid, 1);
    if (!liquidity || !secondary || main !== 0n || burned !== 0n || fueled !== secondary / 2n || !spent || !bought
      || words(position, 4)[2] !== liquidity || addressWord(position.topics[2]) !== address
      || BigInt(coreSwap(potSwap).amount0) !== bought || BigInt(coreSwap(potSwap).amount1) !== -spent
      || coreSwap(potSwap).sender !== address || delivered !== bought || mode !== 0n || paidAmount !== 1n
      || addressWord(delivery.topics[2]) !== potPayee || addressWord(paid?.topics[1]) !== secondaryPayee
      || addressWord(paid?.topics[2]) !== pool.currency1 || !erc20(spendMovement, address, manager, spent)
      || !erc20(proceedsMovement, manager, address, bought) || !erc20(deliveryMovement, address, potPayee, bought)
      || !erc20(residual, address, secondaryPayee, paidAmount)) return null;
    const proof = [[trigger, 'PoolManager.Swap (trigger)', coreSwap(trigger)], [position, 'PoolManager.ModifyLiquidity', { liquidity: liquidity.toString() }],
      [compound, 'Compounded', { liquidity: liquidity.toString(), amount0Raw: used0.toString(), amount1Raw: used1.toString() }],
      [harvest, 'Harvested', { mainRaw: main.toString(), secondaryRaw: secondary.toString(), burnedRaw: burned.toString(), fueledRaw: fueled.toString() }],
      [potSwap, 'PoolManager.Swap (pot purchase)', coreSwap(potSwap)], [spendMovement, 'ERC-20 Transfer', transfer(spendMovement)],
      [proceedsMovement, 'ERC-20 Transfer', transfer(proceedsMovement)], [pump, 'Pumped', { spentRaw: spent.toString(), boughtRaw: bought.toString() }],
      [deliveryMovement, 'ERC-20 Transfer', transfer(deliveryMovement)], [delivery, 'Delivered', { amountRaw: delivered.toString(), recipient: potPayee, mode: 0 }],
      [residual, 'ERC-20 Transfer', transfer(residual)], [paid, 'Paid', { amountRaw: paidAmount.toString(), recipient: secondaryPayee }]];
    evidence.push(...proof.map(([log, event, data]) => adjusted(log, event, { poolId, ...data })));
    const staged = (asset, amount, fields) => flow(asset, amount, { poolId, ...fields,
      logIndexes: fields.logIndexes.map(index => index + offset) });
    flows.push(
      staged(pool.currency1, secondary, { stage: 'accumulation', role: 'Harvested core position fees', scope: 'This harvest in the program', logIndexes: [16, 19, 20] }),
      staged(pool.currency1, fueled, { stage: 'allocation', role: 'Secondary fees allocated to the purchase pot',
        scope: 'This harvest. The pot could already have funds.', formula: `floor(${secondary} × 50%) = ${fueled} raw units.`, logIndexes: [20, 24] }),
      staged(pool.currency0, used0, { stage: 'reinvestment', role: 'Main asset used for compounding', scope: 'New liquidity in the program-owned position. Carry can contribute.', logIndexes: [16, 19] }),
      staged(pool.currency1, used1, { stage: 'reinvestment', role: 'Secondary asset used for compounding', scope: 'New liquidity in the program-owned position. Carry can contribute.', logIndexes: [16, 19] }),
      staged(pool.currency1, spent, { stage: 'transfer', role: 'Separate pot-funded swap input', payer: address, recipient: manager,
        economicPayer: 'The hook’s configured purchase pot', scope: 'Purchase principal', logIndexes: [21, 22, 24] }),
      staged(pool.currency0, bought, { stage: 'transfer', role: 'Purchased tokens delivered directly', payer: address, recipient: potPayee,
        scope: 'Direct delivery of purchase output, distinct from the trader settlement and from a burn', logIndexes: [23, 24, 25, 26] }),
      staged(pool.currency1, paidAmount, { stage: 'transfer', role: 'One raw unit paid to the program’s secondary-asset recipient',
        payer: address, recipient: secondaryPayee, scope: 'Residual distribution in this harvest', logIndexes: [27, 28] }),
    );
  }
  return { economics: 'The observed program harvests position fees into its liquidity and buyback paths. The receipt shows both separate pot-funded swaps and the exact token transfers to the configured recipients.', cases: [eventCase(trade, {
    title: 'Glue harvest, LP compounding, pot trades and direct delivery',
    summary: 'Two triggering swaps each precede a separate hook-funded purchase. Raw position updates bind the compounding amounts to the pool. Each pot swap and same-asset transfer reconcile the purchased amount and its final delivery. The position-fee events give the denominator for each pot allocation.',
    proof: evidence, flows, assets: packet.assets, sourceReferents: ['source', 'mechanism-source', 'activity-state',
      `proof-pool:480:${pool.transactionHash}:${pool.logIndex}`],
  })] };
}

function limitOrderEconomics(packet) {
  const leg = receipt(packet.receipt, 130);
  if (!leg || leg.blockHash !== packet.config.header.hash) return null;
  const { pool, managerState } = packet;
  const manager = addressWord(managerState.reads.find(row => row.name === 'poolManager()')?.result);
  const operator = addressWord(managerState.reads.find(row => row.name === 'limitOrderManager()')?.result);
  const value = packet.config.reads.find(row => row.name === 'PoolManager slot0')?.result;
  const log = eventAt(leg, packet.caseLog, manager, eventTopics.Swap);
  const swap = coreSwap(log);
  if (!swap || manager !== pool.manager || !operator || !pool.dynamicFee || swap.poolId !== pool.poolId
    || BigInt(swap.amount0) >= 0n || BigInt(swap.amount1) <= 0n || !decodeWords(value, 1)) return null;
  const slot = BigInt(value), pips = Number((slot >> 208n) & 0xffffffn);
  const protocol = (slot >> 184n) & 0xfffn;
  if (pips !== swap.feePips || protocol !== 0n) return null;
  const sources = ['source', 'activity-state', 'activity-limit-manager', `proof-pool:130:${pool.transactionHash}:${pool.logIndex}`];
  const before = packet.protocolHistory;
  const historyProved = before?.chainId === 130 && before.parent?.hash === packet.config.header.parentHash
    && Number(before.parent.number) === Number(packet.config.header.number) - 1
    && before.parentSlot0?.to === manager && before.parentSlot0.calldata === packet.receipt.slot0.calldata
    && decodeWords(before.parentSlot0.result, 1) && ((BigInt(before.parentSlot0.result) >> 184n) & 0xffffffn) === 0n
    && before.filter?.address === manager && before.filter.blockHash === leg.blockHash
    && before.filter.topics?.join(':') === `0xe9c42593e71f84403b84352cd168d693e2c9fcd1fdbcc3feb21d92b43e6696f9:${pool.poolId}`
    && Array.isArray(before.logs) && before.logs.length === 0;
  const explanation = historyProved ? `The Swap event gives ${pips} pips. Parent-block slot0 has zero protocol fee and the receipt block has no ProtocolFeeUpdated event for this pool.`
    : `The Swap event gives ${pips} total core pips. Block-end slot0 shows the same LP rate and zero directional protocol fee.`;
  const provenance = [{ id: 'activity-limit-manager', kind: 'rpc-state', status: 'observed', label: 'Configured order manager',
    details: `The hook’s limitOrderManager getter returns ${operator}.`, address: operator,
    blockNumber: managerState.blockNumber, blockHash: managerState.blockHash, url: managerState.url, results: managerState.reads }];
  if (historyProved) {
    sources.push('activity-limit-protocol-history');
    provenance.push({ id: 'activity-limit-protocol-history', kind: 'rpc-state', status: 'observed', label: 'Protocol fee at the swap',
      details: 'Zero protocol fee in parent-block slot0 and zero successful updates for the exact pool in the swap block.',
      url: before.url, blockNumber: Number(packet.config.header.number), blockHash: leg.blockHash,
      results: [{ parent: before.parent, slot0: before.parentSlot0 }, { filter: before.filter, logs: before.logs }] });
  }
  return {
    economics: `${explanation} The matched hook can update a dynamic pool’s stored fee under an explicit role and hands swap tick movement to its configured limit-order manager.`,
    provenance,
    cases: [eventCase(leg, {
      title: `Role-adjustable Unichain limit-order hook with ${pips} ${historyProved ? 'core LP' : 'total core'} pips`,
      summary: `${explanation} Position earnings and delegated order fees remain open.`,
      proof: [adjusted(log, 'PoolManager.Swap', swap)], sourceReferents: sources,
      flows: [{ stage: 'charge', role: historyProved ? 'Core LP fee rate' : 'Total core fee rate', rateValue: String(pips), rateUnit: 'pips', amount: `${pips} pips`,
        formula: explanation,
        economicPayer: 'Swap taker on the selected core pool leg', scope: 'Rate in the sampled pool leg. An LP’s underlying earnings need position-level accounting.',
        poolId: pool.poolId, logIndexes: [log.index], proofStatus: 'receipt-reconciled' }],
    })],
  };
}

export function buildEconomicCases(id, evidence) {
  const packet = evidence?.deployments?.[id];
  if (!packet) return null;
  const result = id === SPOT ? spotEconomics(packet) : id === GLUE ? glueEconomics(packet)
    : id===LIMIT_ORDER?limitOrderEconomics(packet):null;
  if (!result?.cases.length) return null;
  const { config } = packet;
  const provenance = [{ id: 'activity-state', kind: 'rpc-state', status: 'observed', label: 'Pool economics at the receipt block',
    details: 'Pinned PoolManager and contract configuration used to interpret this receipt.', url: config.url,
    blockNumber: Number(config.header.number), blockHash: config.header.hash, timestamp: Number(config.header.timestamp),
    results: config.reads ?? Object.values(config.replies) }];
  if(result.provenance)provenance.push(...result.provenance);
  if (packet.frlm) provenance.push({ id: 'activity-liquidity-manager', kind: 'verified-source', status: 'exact-runtime-match',
    label: 'FullRangeLiquidityManager custody and reinvestment', details: 'The paired manager has an exact Sourcify runtime match at the selected historical block.',
    url: packet.frlm.url, address: packet.frlm.address, runtimeSha256: packet.frlm.runtimeSha256,
    sourceExcerpts: packet.frlm.files.flatMap(file => file.excerpts.map(excerpt => ({ ...excerpt, sha256: file.sha256 }))),
    blockNumber: Number(config.header.number), blockHash: config.header.hash, timestamp: Number(config.header.timestamp) });
  const content = id === SPOT ? {
    name: 'Spot', family: 'Spot', summary: 'The Spot hook quotes a dynamic or manual core rate and can direct a separate input charge to its full-range liquidity manager.',
    architecture: [
      'The configured policy can select a manual fee. Otherwise Spot composes the dynamic manager’s base and surge fee for its core override.',
      'Spot uses the beforeSwap delta for exact input and the afterSwap delta for exact output. Each can mint claims to its configured liquidity manager.',
      'The liquidity manager can redeem pending claims and try to increase position liquidity. The hook and the manager emit distinct events.',
    ],
    liquidityModel: 'Core concentrated liquidity and managed full-range positions',
    economics: 'A sampled swap exacts a distinct input callback charge and mints ETH claims to the liquidity manager. A separate receipt shows redeemed ETH and AG held in manager custody while the manager’s reinvestment event reports zero new liquidity.',
    gaps: ['The receipts establish claim issuance and custody in different transactions. A protocol-share withdrawal or total earnings requires other transactions.',
      'The positive charge uses one pool’s historical fee and POL policy. Rates, royalties and LP proceeds can vary across other pools and directions.'],
    fees: ['Dynamic core LP fee', 'Input callback charge', 'Liquidity manager claim redemption'], roles: ['Core liquidity providers', 'FullRangeLiquidityManager'],
  } : id===LIMIT_ORDER?{
    name:'LimitOrderHook',family:'Limit-order execution',
    summary:'The hook forwards before-and-after swap ticks to an external limit-order manager and provides role-controlled dynamic LP fee updates.',
    architecture:[
      'BeforeSwap records the pre-swap tick. AfterSwap forwards the tick movement and direction to the configured limit-order manager. Both return zero hook balance delta.',
      'The holder of FEE_MANAGER_ROLE can call the hook’s fee-update function for a dynamic pool. Source caps this input at 50,000 pips.',
    ],
    liquidityModel:'Core concentrated liquidity with delegated limit-order execution',
    fees:['Role-controlled dynamic LP fee'],roles:['Core liquidity providers','Fee manager role'],
    gaps:['The selected core pool leg provides a fee rate. Position-level earnings, order execution fees and recipients require separate evidence from the manager and its settlement.'],
  }:null;
  return { ...result, content, provenance, pool: packet.pool, source: packet.source };
}
