import { zeroAddress } from './manifest.mjs';

export const eventTopics = {
  Initialize: '0xdd466e674ea557f56295e2d0218a125ea4b4f0f6f3307b95f85e6110838d6438',
  Swap: '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f',
  ModifyLiquidity: '0xf208f4912782fd25c7f114ca3723a2d5dd6f3bcc3ac8db5af63baa85f711d5ec',
  Donate: '0x29ef05caaff9404b7cb6d1c0e9bbae9eaa7ab2541feba1a9c4248594c08156cb',
};
export const topicsFor = {
  initialize: [eventTopics.Initialize],
  activity: [eventTopics.Swap, eventTopics.ModifyLiquidity, eventTopics.Donate],
};

const eventNames = new Map(Object.entries(eventTopics).map(([name, topic]) => [topic, name]));
const lengths = {
  Initialize: [4, 5],
  Swap: [3, 6],
  ModifyLiquidity: [3, 4],
  Donate: [3, 2],
};
const hashPattern = /^0x[\da-f]{64}$/i;
const dataPattern = /^0x(?:[\da-f]{64})+$/i;
const signedSignificant = (bits, value) => {
  const raw = BigInt(`0x${value}`);
  const signed = BigInt.asIntN(bits, raw);
  if (BigInt.asUintN(256, signed) !== raw) throw Error('Malformed signed event word');
  return signed;
};
const unsignedSignificant = (bits, value) => {
  const raw = BigInt(`0x${value}`);
  if (BigInt.asUintN(bits, raw) !== raw) throw Error('Malformed unsigned event word');
  return raw;
};
const addressWord = (value) => {
  if (!/^0{24}[\da-f]{40}$/i.test(value)) throw Error('Malformed event address');
  return `0x${value.slice(24).toLowerCase()}`;
};

export function readQuantity(value, label = 'quantity') {
  if (!(typeof value === 'number' || (typeof value === 'string' && /^(?:0x[\da-f]+|\d+)$/i.test(value)))) {
    throw Error(`Malformed ${label}`);
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw Error(`Malformed ${label}`);
  return number;
}

const flagNames = [
  'beforeInitialize', 'afterInitialize', 'beforeAddLiquidity', 'afterAddLiquidity',
  'beforeRemoveLiquidity', 'afterRemoveLiquidity', 'beforeSwap', 'afterSwap', 'beforeDonate',
  'afterDonate', 'beforeSwapReturnDelta', 'afterSwapReturnDelta', 'afterAddLiquidityReturnDelta',
  'afterRemoveLiquidityReturnDelta',
];

export function hookFlags(hook) {
  const number = Number.parseInt(hook.slice(-4), 16) & 0x3fff;
  return flagNames.filter((_, index) => number & (1 << (13 - index)));
}

// Preserve the ABI words as emitted and the quantities that require full
// precision. Number is used only for small integers and chain coordinates.
export function decodeLog(log, manager, kind) {
  if (log.removed === true || log.address?.toLowerCase() !== manager.toLowerCase()) {
    throw Error('Log points to a different manager or a removed block');
  }
  if (!hashPattern.test(log.blockHash) || !hashPattern.test(log.transactionHash)
      || !Array.isArray(log.topics) || !log.topics.every((topic) => hashPattern.test(topic))
      || !dataPattern.test(log.data)) {
    throw Error('Malformed PoolManager log');
  }
  const rawTopics = log.topics.map((topic) => topic.toLowerCase());
  const rawData = log.data.toLowerCase();
  const event = eventNames.get(rawTopics[0]);
  if (!event || !topicsFor[kind].includes(rawTopics[0])) throw Error('Unexpected PoolManager event');
  const words = rawData.slice(2).match(/.{64}/g);
  const [expectedTopics, expectedWords] = lengths[event];
  if (rawTopics.length !== expectedTopics || words.length !== expectedWords) throw Error('Unexpected PoolManager event shape');
  const base = {
    poolId: rawTopics[1],
    blockNumber: readQuantity(log.blockNumber, 'log block'),
    blockHash: log.blockHash.toLowerCase(),
    transactionHash: log.transactionHash.toLowerCase(),
    logIndex: readQuantity(log.logIndex, 'log index'),
    rawTopics,
    rawData,
    ...(log.blockTimestamp !== undefined && log.blockTimestamp !== null
      ? { timestamp: readQuantity(log.blockTimestamp, 'log block timestamp') } : {}),
  };
  const [first, second, third, fourth, fifth, sixth] = words;
  if (event === 'Initialize') {
    const fee = Number(unsignedSignificant(24, first));
    const hook = addressWord(third);
    return {
      ...base,
      currency0: addressWord(rawTopics[2].slice(2)),
      currency1: addressWord(rawTopics[3].slice(2)),
      hook,
      hookless: hook === zeroAddress,
      permissions: hookFlags(hook),
      dynamicFee: fee === 0x800000,
      fee,
      tickSpacing: Number(signedSignificant(24, second)),
      sqrtPriceX96: unsignedSignificant(160, fourth).toString(),
      tick: Number(signedSignificant(24, fifth)),
    };
  }
  const action = { ...base, event, sender: addressWord(rawTopics[2].slice(2)) };
  if (event === 'Swap') {
    return {
      ...action,
      amount0: signedSignificant(128, first).toString(),
      amount1: signedSignificant(128, second).toString(),
      sqrtPriceX96: unsignedSignificant(160, third).toString(),
      liquidity: unsignedSignificant(128, fourth).toString(),
      tick: Number(signedSignificant(24, fifth)),
      fee: Number(unsignedSignificant(24, sixth)),
    };
  }
  if (event === 'ModifyLiquidity') {
    return {
      ...action,
      tickLower: Number(signedSignificant(24, first)),
      tickUpper: Number(signedSignificant(24, second)),
      liquidityDelta: signedSignificant(256, third).toString(),
      salt: `0x${fourth}`,
    };
  }
  return {
    ...action,
    amount0: unsignedSignificant(256, first).toString(),
    amount1: unsignedSignificant(256, second).toString(),
  };
}

export const recordIdentity = (record) => `${record.blockHash}:${record.transactionHash}:${record.logIndex}`;

export function normalizeLogs(logs, manager, kind, fromBlock, toBlock) {
  const records = new Map();
  for (const log of logs) {
    const record = decodeLog(log, manager, kind);
    if (record.blockNumber < fromBlock || record.blockNumber > toBlock) throw Error('Provider returned log outside requested blocks');
    const key = recordIdentity(record);
    const previous = records.get(key);
    if (previous && (previous.rawData !== record.rawData || previous.rawTopics.join() !== record.rawTopics.join())) {
      throw Error('Provider returned contradictory copies of a log');
    }
    records.set(key, record);
  }
  return [...records.values()].sort((first, second) => first.blockNumber - second.blockNumber || first.logIndex - second.logIndex);
}

export function sameRecords(left, right) {
  return left.length === right.length && left.every((record, index) => {
    const match = right[index];
    return recordIdentity(record) === recordIdentity(match)
      && record.rawData === match.rawData
      && record.rawTopics.join() === match.rawTopics.join();
  });
}
