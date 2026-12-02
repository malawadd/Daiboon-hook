import {
  AbiCoder, Contract, Interface, ZeroAddress, formatUnits, getAddress, keccak256, parseUnits, toBeHex,
} from '../commissioning-runtime/vendor/ethers-6.16.0.mjs';

const weth = '0x4200000000000000000000000000000000000006';
const baseUsdc = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const uniUsdc = '0x078d782b760474a361dda0af3839290b0ef57ad6';
const token = (address, symbol, decimals) => ({address: getAddress(address), symbol, decimals});
const preset = (asset, quote, sample, inventory, route) => ({
  id: `${asset.symbol}-${quote.symbol}`.toLowerCase(),
  label: `${asset.symbol} / ${quote.symbol}`,
  baseToken: asset, quoteToken: quote, sample, inventory, route,
});

const baseTokens = {
  aero: token('0x940181a94a35a4569e4529a3cdfb74e38fd98631', 'AERO', 18),
  usdbc: token('0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca', 'USDbC', 6),
  cbeth: token('0x2ae3f1ec7f1f5012cfeab0185bfc7aa3cf0dec22', 'cbETH', 18),
  weth: token(weth, 'WETH', 18),
  usdc: token(baseUsdc, 'USDC', 6),
};
const uniTokens = {
  uni: token('0x8f187aa05619a017077f5308904739877ce9ea21', 'UNI', 18),
  usdt: token('0x9151434b16b9763660705744891fa906f660ecc5', 'USDT0', 6),
  wbtc: token('0x0555e30da8f98308edb960aa94c0db47230d2b9c', 'WBTC', 8),
  weth: token(weth, 'WETH', 18),
  usdc: token(uniUsdc, 'USDC', 6),
};
const aeroRouter = getAddress('0xcf77a3ba9a5ca399b7c97c74d54e5b1beb874e43');
const aeroFactory = getAddress('0x420dd381b31aef6683db6b902084cb0ffece40da');

// Pin hashes were checked against two independent archive endpoints per network.
// Token deployments and venue addresses come from the protocol deployment lists.
export const forkProfiles = {
  base: {
    id: 'base', name: 'Base', chainId: 8453,
    pin: {number: 65042892, hash: '0xe757bbada250011adf909ee52fdb1fd78d1531f5184b040eefaf4f4fe8b06594'},
    manager: getAddress('0x498581ff718922c3f8e6a244956af099b2652b2b'),
    v3Factory: getAddress('0x33128a8fc17869897dce68ed026d694621f6fdfd'),
    v3Quoter: getAddress('0x3d4e44eb1374240ce5f1b871ab261cd16335b76a'),
    v4Quoter: getAddress('0xe1a6c5803e3c44368b171bd680c7d32dfc92ca47'),
    rpc: 'https://base.gateway.tenderly.co',
    presets: [
      preset(baseTokens.aero, baseTokens.usdc, '10', '100000', {venue: 'Aerodrome', stable: false}),
      preset(baseTokens.usdbc, baseTokens.usdc, '10', '100000', {venue: 'Aerodrome', stable: true}),
      preset(baseTokens.cbeth, baseTokens.weth, '0.05', '25', {venue: 'Uniswap v3', fee: 100}),
      preset(baseTokens.weth, baseTokens.usdc, '0.05', '100000', {venue: 'Uniswap v3', fee: 500}),
    ],
  },
  unichain: {
    id: 'unichain', name: 'Unichain', chainId: 130,
    pin: {number: 65450002, hash: '0x8df489c773ac9629979da35cdd7344080840f9e1b6e6f4c2e346ec68532a7e5a'},
    manager: getAddress('0x1f98400000000000000000000000000000000004'),
    v3Factory: getAddress('0x1f98400000000000000000000000000000000003'),
    v3Quoter: getAddress('0x385a5cf5f83e99f7bb2852b6a19c3538b9fa7658'),
    v4Quoter: getAddress('0xf885781cb68a0be66aa2ac7eda5fe72bde7da907'),
    rpc: 'https://unichain.gateway.tenderly.co',
    presets: [
      preset(uniTokens.uni, uniTokens.usdc, '5', '100000', {venue: 'Uniswap v3', fee: 3000}),
      preset(uniTokens.usdt, uniTokens.usdc, '10', '100000', {venue: 'Uniswap v3', fee: 100}),
      {...preset(uniTokens.wbtc, uniTokens.usdc, '0.001', '100000', {venue: 'Uniswap v4', fee: 3000, tickSpacing: 60}),
        label: 'WBTC OFT / USDC'},
      preset(uniTokens.weth, uniTokens.usdc, '0.05', '100000', {venue: 'Uniswap v3', fee: 500}),
    ],
  },
};

export function forkNetworks() {
  return Object.values(forkProfiles).map(({id, name, chainId, pin, manager, presets}) => ({
    id, name, chainId, pin: {...pin}, manager,
    presets: structuredClone(presets),
  }));
}

const tokenAbi = [
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
];
const v3FactoryAbi = ['function getPool(address,address,uint24) view returns (address)'];
const v3QuoterAbi = [
  'function quoteExactInputSingle(tuple(address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256,uint160,uint32,uint256)',
];
const poolKeyType = 'tuple(address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks)';
const v4QuoterAbi = [
  `function quoteExactInputSingle(tuple(${poolKeyType} poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData)) returns (uint256,uint256)`,
];
const aerodromeFactoryAbi = ['function getPool(address,address,bool) view returns (address)'];
const aerodromeRouterAbi = ['function getAmountsOut(uint256,tuple(address,address,bool,address)[]) view returns (uint256[])'];
const fees = [100, 500, 3000, 10000];
const tickSpacings = [1, 10, 60, 200];
const coder = AbiCoder.defaultAbiCoder();
const q96 = 2n ** 96n;
const priceScale = 10n ** 18n;
const amountLimit = 2n ** 96n - 1n;

function decimalAmount(value, decimals, name, {zero = false} = {}) {
  if (typeof value !== 'string' || !/^\d{1,30}(?:\.\d{1,24})?$/.test(value)) {
    throw new Error(`${name} must be a positive decimal amount.`);
  }
  let amount;
  try { amount = parseUnits(value, decimals); }
  catch { throw new Error(`${name} supports up to ${decimals} decimal places.`); }
  if (amount < (zero ? 0n : 1n) || amount > amountLimit) throw new Error(`${name} is outside the supported range.`);
  return amount;
}

function wholeAmount(value, fallback, min, max, name) {
  if (value === undefined || value === '') return fallback;
  const parsed = typeof value === 'string' && /^\d{1,8}$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be between ${min} and ${max}.`);
  }
  return parsed;
}

async function readToken(provider, address, blockTag, expected) {
  let target;
  try { target = getAddress(String(address ?? '').trim()); }
  catch { throw new Error('Enter two ERC-20 contract addresses on the selected source network.'); }
  if (target === ZeroAddress || await provider.getCode(target, blockTag) === '0x') {
    throw new Error(`No ERC-20 code at ${target} at the fork pin.`);
  }
  const contract = new Contract(target, tokenAbi, provider);
  let symbol, decimals;
  try {
    [symbol, decimals] = await Promise.all([contract.symbol({blockTag}), contract.decimals({blockTag})]);
  } catch {
    throw new Error(`The token at ${target} must expose standard ERC-20 symbol and decimals methods.`);
  }
  if (symbol.length < 1 || symbol.length > 32 || /[\p{C}\p{Zl}\p{Zp}]/u.test(symbol) || decimals > 24n) {
    throw new Error(`The token at ${target} has unsupported ERC-20 metadata.`);
  }
  const verifiedSymbol = symbol === 'USD₮0' ? 'USDT0' : symbol;
  if (expected && (Number(decimals) !== expected.decimals || verifiedSymbol.toLowerCase() !== expected.symbol.toLowerCase())) {
    throw new Error(`Pinned token metadata differs from the ${expected.symbol} preset.`);
  }
  return token(target, expected?.symbol ?? verifiedSymbol, Number(decimals));
}

async function quoteAtPin(provider, profile, asset, quote, amount, preferred, stable) {
  const blockTag = profile.pin.number;
  const v3Factory = new Contract(profile.v3Factory, v3FactoryAbi, provider);
  const v3Quoter = new Contract(profile.v3Quoter, v3QuoterAbi, provider);
  const v4Quoter = new Contract(profile.v4Quoter, v4QuoterAbi, provider);
  const [currency0, currency1] = [asset.address, quote.address].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  const a = asset.address, q = quote.address;
  const candidates = [];
  async function v3(fee) {
    const pool = await v3Factory.getPool(a, q, fee, {blockTag});
    if (pool === ZeroAddress) return null;
    const [amountOut] = await v3Quoter.quoteExactInputSingle.staticCall([a, q, amount, fee, 0], {blockTag});
    return {venue: 'Uniswap v3', quoter: v3Quoter.target, pool, fee, amountOut};
  }
  async function v4(fee, spacing) {
    const poolKey = [currency0, currency1, fee, spacing, ZeroAddress];
    const [amountOut] = await v4Quoter.quoteExactInputSingle.staticCall([poolKey, a === currency0, amount, '0x'], {blockTag});
    const pool = keccak256(coder.encode([poolKeyType], [poolKey]));
    return {venue: 'Uniswap v4', quoter: v4Quoter.target, pool, poolKey, fee, amountOut};
  }
  async function aerodrome(isStable) {
    const factory = new Contract(aeroFactory, aerodromeFactoryAbi, provider);
    const pool = await factory.getPool(a, q, isStable, {blockTag});
    if (pool === ZeroAddress) return null;
    const router = new Contract(aeroRouter, aerodromeRouterAbi, provider);
    const [, amountOut] = await router.getAmountsOut(amount, [[a, q, isStable, aeroFactory]], {blockTag});
    return {venue: 'Aerodrome', quoter: router.target, pool, stable: isStable, amountOut};
  }
  if (preferred?.venue === 'Uniswap v3') candidates.push(() => v3(preferred.fee));
  if (preferred?.venue === 'Aerodrome') candidates.push(() => aerodrome(preferred.stable));
  if (preferred?.venue === 'Uniswap v4') candidates.push(() => v4(preferred.fee, preferred.tickSpacing ?? preferred.poolKey[3]));
  for (const fee of stable ? fees : [500, 3000, 100, 10000]) {
    if (fee !== preferred?.fee) candidates.push(() => v3(fee));
  }
  for (const [index, fee] of fees.entries()) candidates.push(() => v4(fee, tickSpacings[index]));
  if (profile.id === 'base' && preferred?.venue !== 'Aerodrome') {
    candidates.push(() => aerodrome(stable), () => aerodrome(!stable));
  }
  for (const check of candidates) {
    try {
      const result = await check();
      if (result?.amountOut > 0n) {
        return {...result, amountOut: result.amountOut.toString(), amountIn: amount.toString(),
          asset: asset.address, quote: quote.address, chainId: profile.chainId, block: profile.pin.number,
          blockHash: profile.pin.hash};
      }
    } catch (error) {
      if (error.code !== 'CALL_EXCEPTION') throw error;
    }
  }
  return null;
}

function squareRoot(value) {
  if (!value) return value;
  let estimate = 1n << BigInt(Math.ceil(value.toString(2).length / 2));
  for (;;) {
    const next = (estimate + value / estimate) / 2n;
    if (next >= estimate) return estimate;
    estimate = next;
  }
}

function openingRange(asset, quote, price) {
  const denominator = priceScale * 10n ** BigInt(asset.decimals);
  const numerator = price * 10n ** BigInt(quote.decimals);
  const assetFirst = BigInt(asset.address) < BigInt(quote.address);
  const squared = assetFirst ? q96 * q96 * numerator / denominator : q96 * q96 * denominator / numerator;
  const sqrt = squareRoot(squared);
  const tick = 2 * Math.log(Number(sqrt) / Number(q96)) / Math.log(1.0001);
  if (!Number.isFinite(tick) || Math.abs(tick) >= 887100) {
    throw new Error('Opening price cannot support a two-sided Uniswap v4 position.');
  }
  const center = Math.round(tick / 60) * 60;
  return {sqrtPriceX96: sqrt.toString(), minTick: Math.max(-887220, center - 12000),
    maxTick: Math.min(887220, center + 12000), lower: Math.max(-887220, center - 6000),
    upper: Math.min(887220, center + 6000)};
}

export async function previewForkMarket(provider, profile, request = {}) {
  const requestedPreset = request.preset ?? request.presetId;
  const selected = profile.presets.find(item => item.id === String(requestedPreset).toLowerCase()
    || item.label.toLowerCase() === String(requestedPreset).toLowerCase());
  if (requestedPreset && !selected) throw new Error('Choose a preset for the selected source network.');
  const address = value => typeof value === 'object' ? value?.address : value;
  const baseAddress = selected?.baseToken.address ?? address(request.baseToken ?? request.asset);
  const quoteAddress = selected?.quoteToken.address ?? address(request.quoteToken ?? request.quote);
  if (String(baseAddress).toLowerCase() === String(quoteAddress).toLowerCase()) {
    throw new Error('Choose different asset and quote ERC-20 contracts.');
  }
  const [asset, quote] = await Promise.all([
    readToken(provider, baseAddress, profile.pin.number, selected?.baseToken),
    readToken(provider, quoteAddress, profile.pin.number, selected?.quoteToken),
  ]);
  const sample = decimalAmount(request.referenceAmount ?? selected?.sample ??
    (asset.decimals < 2 ? '1' : '0.01'), asset.decimals, 'Reference sample');
  const explicit = request.openingPrice !== undefined && request.openingPrice !== '';
  const explicitPrice = explicit ? decimalAmount(request.openingPrice, 18, 'Opening price') : null;
  const readReference = () => quoteAtPin(provider, profile, asset, quote, sample, selected?.route,
    asset.decimals === 6 && quote.decimals === 6);
  const reference = explicit ? await readReference().catch(() => null) : await readReference();
  const assetScale = 10n ** BigInt(asset.decimals);
  const quoteScale = 10n ** BigInt(quote.decimals);
  const referencePrice = reference ? BigInt(reference.amountOut) * assetScale * priceScale / (sample * quoteScale) : null;
  const price = explicitPrice ?? referencePrice;
  if (!price) {
    throw new Error('No executable direct reference was found at the fork pin. Enter an explicit opening price in quote tokens per asset token.');
  }
  const quoteInventory = decimalAmount(request.quoteAmount ?? request.quoteInventory ?? selected?.inventory ?? '100000',
    quote.decimals, 'Quote inventory');
  const baseDefault = quoteInventory * assetScale * priceScale / (quoteScale * price);
  const assetInventory = decimalAmount(request.assetAmount ?? request.assetInventory ??
    formatUnits(baseDefault, asset.decimals), asset.decimals, 'Asset inventory');
  const serviceBudget = decimalAmount(request.serviceBudget ??
    formatUnits(quoteInventory / 100n || 1n, quote.decimals), quote.decimals, 'Service budget');
  if (serviceBudget < 10n) throw new Error('Service budget must fund both the operator and standby.');
  const flowBudget = decimalAmount(request.flowBudget ??
    formatUnits(quoteInventory / 5n || 1n, quote.decimals), quote.decimals, 'Quote outflow cap', {zero: true});
  if (flowBudget > quoteInventory) throw new Error('Quote outflow cap cannot exceed quote inventory.');
  const name = String(request.name ?? selected?.label ?? `${asset.symbol} / ${quote.symbol}`).trim();
  if (name.length < 2 || name.length > 60 || /[\p{C}\p{Zl}\p{Zp}]/u.test(name)) {
    throw new Error('Use a market name between 2 and 60 characters.');
  }
  const minFee = wholeAmount(request.minFee, 2500, 0, 100000, 'Minimum LP fee');
  const maxFee = wholeAmount(request.maxFee, Math.max(minFee, 3500), minFee, 100000, 'Maximum LP fee');
  const initialFee = wholeAmount(request.initialFee, Math.max(minFee, Math.min(3000, maxFee)), minFee, maxFee, 'Initial LP fee');
  const serviceSeconds = wholeAmount(request.serviceSeconds, 28 * 86400, 600, 31536000, 'Coverage duration in seconds');
  return {
    preset: selected?.id ?? null, name, symbol: asset.symbol, asset, baseToken: asset, quote, quoteToken: quote,
    price: formatUnits(price, 18), priceSource: explicit ? 'explicit' : 'pinned-reference',
    reference: reference ? {...reference, price: formatUnits(referencePrice, 18)} : null,
    capital: {
      asset: formatUnits(assetInventory, asset.decimals), quote: formatUnits(quoteInventory, quote.decimals),
      service: formatUnits(serviceBudget, quote.decimals), flowBudget: formatUnits(flowBudget, quote.decimals),
      totalQuote: formatUnits(quoteInventory + serviceBudget, quote.decimals),
    },
    assetInventory: assetInventory.toString(), quoteInventory: quoteInventory.toString(),
    serviceBudget: serviceBudget.toString(), flowBudget: flowBudget.toString(), minFee, maxFee, initialFee, serviceSeconds,
    ...openingRange(asset, quote, price),
  };
}

export async function quoteForkReference(provider, profile, market, {side, amount, amountBaseUnits} = {}) {
  if (side !== 'sell' && side !== 'buy') throw new Error('Choose buy or sell for the reference quote.');
  const [input, output] = side === 'sell' ? [market.asset, market.quote] : [market.quote, market.asset];
  const units = amountBaseUnits === undefined ? decimalAmount(amount, input.decimals, 'Reference amount')
    : decimalAmount(amountBaseUnits, 0, 'Reference amount in base units');
  const reference = await quoteAtPin(provider, profile, input, output, units, market.reference,
    input.decimals === 6 && output.decimals === 6);
  if (!reference) throw new Error('No executable direct reference was found at the fork pin.');
  return {...reference, side, input, output, inputAmount: formatUnits(units, input.decimals),
    outputAmount: formatUnits(reference.amountOut, output.decimals)};
}

const knownSlots = new Map([
  [baseUsdc, 9], [baseTokens.usdbc.address.toLowerCase(), 51], [baseTokens.cbeth.address.toLowerCase(), 51],
  [baseTokens.aero.address.toLowerCase(), 0], [weth, 3], [uniUsdc, 9],
]);
const balances = new Interface(tokenAbi);

export async function provisionForkToken(provider, metadata, recipient, amount) {
  const address = getAddress(recipient);
  const tokenAddress = metadata.address.toLowerCase();
  const contract = new Contract(metadata.address, tokenAbi, provider);
  const before = await contract.balanceOf(address);
  if (before >= amount) return {token: metadata.address, address, before: before.toString(), after: before.toString()};
  const proposed = toBeHex(amount, 32);
  const calldata = balances.encodeFunctionData('balanceOf', [address]);
  const tx = {to: metadata.address, data: calldata};
  const candidateKeys = [];
  const known = knownSlots.get(tokenAddress);
  const mappingKey = slot => keccak256(coder.encode(['address', 'uint256'], [address, slot]));
  if (known !== undefined) candidateKeys.push(mappingKey(known));
  try {
    const trace = await provider.send('debug_traceCall', [tx, 'latest', {disableMemory: true, disableStorage: true}]);
    for (const frame of trace.structLogs) {
      if (frame.op === 'SLOAD') candidateKeys.push(toBeHex(BigInt('0x' + frame.stack.at(-1).replace(/^0x/, '')), 32));
    }
  } catch { /* Known mapping locations can still be validated with the read-only override. */ }
  for (const key of new Set(candidateKeys)) {
    if (BigInt(await provider.getStorage(metadata.address, key)) !== before) continue;
    let simulated;
    try {
      const raw = await provider.send('eth_call', [tx, 'latest', {
        [metadata.address]: {stateDiff: {[key]: proposed}},
      }]);
      simulated = balances.decodeFunctionResult('balanceOf', raw)[0];
    } catch { continue; }
    if (simulated !== amount) continue;
    const other = '0x0000000000000000000000000000000000000001';
    const otherBefore = await contract.balanceOf(other);
    const otherResult = await provider.send('eth_call', [{to: metadata.address, data: balances.encodeFunctionData('balanceOf', [other])},
      'latest', {[metadata.address]: {stateDiff: {[key]: proposed}}}]);
    if (balances.decodeFunctionResult('balanceOf', otherResult)[0] !== otherBefore) continue;
    await provider.send('anvil_setStorageAt', [metadata.address, key, proposed]);
    const after = await contract.balanceOf(address);
    if (after !== amount) throw new Error(`Fork balance verification failed for ${metadata.symbol}.`);
    return {token: metadata.address, address, before: before.toString(), after: after.toString(), method: 'verified Anvil balance override'};
  }
  throw new Error(`Unable to provision ${metadata.symbol} in the isolated fork. The token's balance layout is unsupported.`);
}
