import { additionalMechanismContent } from './research-bunni-angstrom.mjs';
import { zoraCoinRewards } from './research-zora-mechanisms.mjs';
import { activeMechanismContent } from './research-active-mechanisms.mjs';

const phi = {
  family: 'PhiEth',
  summary: 'The hook settles a 1:1 native ETH conversion through its configured PhiEth token.',
  economics: 'The shown conversion settles equal raw input and output with neither a callback charge nor swap fees on a core position. The token contract supplies the backing and redemption.',
  liquidityModel: 'Wrapper conversion without core LP positions',
  fees: ['Zero static pool fee required', 'No hook charge in the conversion path'],
  roles: [],
  routes: [
    ['PoolManager', 'PhiEth token contract', 'The hook supplies native ETH to deposit or returns tokens for withdrawal.', 'settlement'],
    ['PhiEth settlement', 'PoolManager', 'The hook returns the opposite currency in the same raw quantity.', 'settlement'],
  ],
  dependencies: { 'poolManager()': 'PoolManager', 'phiEth()': 'PhiEth deposit and withdrawal contract' },
  findings: [
    ['admission', 'Pool admission', 'Before initialization the hook accepts only native ETH as currency0, its immutable PhiEth token as currency1 and a static fee of zero. It rejects additions through beforeAddLiquidity.', ['init', 'add']],
    ['settlement', 'Wrapper settlement', 'Before each swap the hook takes the full absolute specified amount from PoolManager, calls deposit(0) with native ETH or withdraw(amount) with the token, and settles the same raw amount in the opposite currency.', ['swap', 'direction', 'token']],
    ['pricing', 'Pricing and fee', 'It returns equal and opposite specified and unspecified deltas. The specified delta cancels the entire core swap, so the path requires neither a native LP position nor fee growth from the core swap.', ['swap', 'base']],
  ],
  gaps: ['The 1:1 settlement is conditional on the configured token completing its deposit or redemption. Token-level terms, reserves and receipt-level output require separate evidence.'],
};

function saturn(delegated) {
  return {
    family: 'Saturn Omnichain',
    summary: delegated
      ? 'The hook forwards public initialization to a separate liquidity bootstrapper. Its enabled callback only acknowledges initialization.'
      : 'The hook can initialize a native ETH/token pool directly. Its enabled callback only acknowledges initialization.',
    liquidityModel: delegated ? 'External bootstrapper and core liquidity' : 'Core concentrated liquidity after initialization',
    economics: delegated
      ? 'The callback charges nothing. The bootstrapper and initialized keys determine the actual core fee and rights over positions.'
      : 'The native pool key submitted by initializePool sets a 3,000-pip static LP fee. This hook charges nothing in its one enabled callback.',
    fees: delegated ? ['No hook callback charge'] : ['No hook callback charge', '3,000-pip fee in the initializer key'],
    roles: ['Core liquidity providers'],
    routes: delegated
      ? [['Public initializer', 'Liquidity bootstrapper', 'The hook records the tick returned by the configured bootstrapper.', 'initialization']]
      : [['Public initializer', 'PoolManager', 'The initializer submits the fixed native ETH/token key and starting price.', 'initialization']],
    dependencies: { 'POOL_MANAGER()': 'PoolManager', 'TOKEN()': 'Pool token',
      ...(delegated ? { 'LIQUIDITY_BOOTSTRAPPER()': 'Liquidity bootstrapper' } : {}) },
    findings: [
      ['dispatch', 'Initialization callback', 'The deployment enables afterInitialize alone. It returns the selector without reading the key, collecting fees, granting authority or changing state. Swaps and liquidity changes have their ordinary core semantics.', ['flags', 'after']],
      ['initialization', delegated ? 'Bootstrapper entry' : 'Direct initialization',
        delegated
          ? 'Anyone can call initializePools(). It calls the immutable bootstrapper and, if that call succeeds, records the returned tick and sets poolInitialized. The hook does not use its constants to construct or verify the bootstrapped keys.'
          : 'Anyone can call initializePool(). It sends PoolManager a native ETH/token key with fee 3,000 pips, tick spacing 60 and initial square-root price 2^96, then records the returned tick. Direct PoolManager initialization is a distinct path.',
        ['initializer', 'constants']],
    ],
    gaps: delegated
      ? ['The poolInitialized getter is local to this hook. A true value establishes its own return path and leaves the number and identity of pools, deployed bootstrapper implementation, LP ownership and beneficiary rights to separate evidence.']
      : ['The 0.30% rate applies to the specific initializer’s static key. Any other pool attachment requires its own key witness. LP ownership, protocol charges and settlement need separate evidence.'],
  };
}

function orket(signatureReplay, tracksFeeDeduction) {
  return {
    family: 'Orket',
    summary: 'The hook gates prediction-market swaps with a signed input and charges a separate collateral fee through the configured yield distributor.',
    economics: 'A signed sigma helps determine a collateral-side charge credited to hook custody. The hook grants an allowance and calls the market-selected yield distributor to capture it. Distributor collection, core fee growth and shareholder payouts each require their own evidence.',
    liquidityModel: 'Two core pools paired with prediction-market collateral',
    fees: ['Signed-sigma collateral fee', 'Core pool LP fee independent of callback'],
    roles: ['Market yield distributor', 'Outcome-share yield participants', 'Core liquidity providers'],
    routes: [
      ['Swapper collateral leg', 'Hook custody', 'The amount follows the signed sensitivity rate and before-swap delta.', 'fee'],
      ['Hook custody', 'Market yield distributor', 'The hook authorizes the distributor and calls its capture path.', 'income'],
    ],
    dependencies: { 'poolManager()': 'PoolManager', 'market()': 'Prediction market', 'factory()': 'Pool registration factory',
      'valsSigner()': 'Authorized market fee signer' },
    findings: [
      ['market', 'Market and pool authority', 'The factory can register the outcome pool ids once. The hook asks the market whether swaps and liquidity additions are still allowed. The market can rotate the fee signer.', ['register', 'admission', 'signer']],
      ['signature', 'Swap authorization', signatureReplay
        ? 'The hook checks the pool id and a five-minute signature window, validates a signature over pool id, sigma, timestamp and nonce, and records each used signature hash.'
        : 'The hook checks the pool id and a five-minute signature window. The signed message includes chain id and hook address. A separate replay ledger is keyed by the extracted user and nonce.',
        ['signature', 'before']],
      ['fee', 'Collateral fee calculation', 'The hook computes a capped basis-point rate from an exponential approximation using the signed sigma, lambda, absolute specified amount and core liquidity. It floors the product with the absolute specified amount, assigns the fee to the collateral side through a beforeSwap delta, and returns zero for an LP fee override.', ['before', 'formula']],
      ['income', 'Yield distributor capture call', 'After the swap the hook takes the captured collateral, increases the market-selected yield distributor’s allowance and calls onVALSCapture. The callbacks also update the price and yield accounting and track liquidity changes.', ['after', 'lp', 'remove']],
      ['accounting', 'Collateral balance bookkeeping', tracksFeeDeduction
        ? 'This source also subtracts the captured fee from its pool collateral ledger after applying the swap delta.'
        : 'This source applies the swap delta to its collateral ledger, floors a reduction at zero and has no second subtraction of the captured fee.',
        ['after', 'accounting']],
    ],
    gaps: ['The fee calculation reads the absolute specified quantity directly, including when the specified currency is an outcome token. A trade’s realized units and distribution require its receipt and the deployed yield distributor.'],
  };
}

function glue(shield, wrapperLimited) {
  return {
    family: 'Glue',
    summary: shield
      ? 'The hook can fill part of a sale from a funded pot before the core swap and deploy a separate pot-funded purchase after an eligible buy.'
      : 'The hook can harvest LP fees and use a funded pot for a reference-priced buyback after swaps in either direction.',
    liquidityModel: shield ? 'Core position program and optional sale-side pot liquidity' : 'Core position program and separate pot purchases',
    economics: 'The program can reallocate fees earned by a core position toward liquidity, buyback funding and recipient delivery. Pot trades spend dedicated balances. Pending carry and booked deliveries are custody states.',
    fees: [shield && !wrapperLimited ? 'Core pool LP fee' : 'Static pool LP fee', 'Configurable harvest and compounding', 'Pot-funded purchase'],
    roles: ['LP program owner', 'Main-asset fee recipient', 'Secondary-asset fee recipient', 'Pot recipient', 'Burn-intent route'],
    routes: [
      ['Core LP fees', 'Compound carry and buyback pot', 'The pool configuration determines the portion retained for reinvestment and buybacks.', 'income'],
      ['Core LP fees', 'Configured recipients and burn route', 'Recipients receive the remaining fee shares subject to delivery. Burn intent may leave the asset held.', 'income'],
      ['Buyback pot', 'Main-asset acquisition', 'The pot spends secondary assets when the source conditions are met.', 'buyback'],
    ],
    dependencies: { 'NATIVEWRAP()': 'Wrapped native asset excluded as main currency' },
    findings: [
      ['initialization', 'Pool program authority',
        shield && !wrapperLimited
          ? 'Before initialization, the hook records the initializer as pot admin. The program owner controls its configured fee shares and position. The initializer callback accepts the pool key without testing its fee flag.'
          : 'The initializer can declare the pot roles. Initialization rejects the dynamic-fee flag. The program owner controls its configured fee shares and its position under the source rules.', ['init', 'pot', 'program']],
      ...(shield ? [['shield', 'Sale-side pot fill', 'Before a sale of the main asset, the hook can quote and settle a portion from a configured, funded pot. The pot pays the secondary asset and receives the main asset. The returned swap deltas leave the remaining trade to the core pool.', ['shield', 'fill']]] : []),
      ['buyback', 'Post-swap pot spending', shield
        ? 'After a swap the hook can first harvest an eligible program. After a main-asset buy it may use secondary pot funds for another main-asset purchase, sized against the user’s actual input. The isolated purchase returns no charge on the initiating trader.'
        : 'After a swap the hook can first harvest an armed program, then update the price reference. A funded pot can buy the main asset after either trade direction, sized from secondary demand, a reference-based limit and a spend bucket. It returns no charge on the initiating trader.',
        ['after', 'harvest', 'pump']],
      ['income', 'Harvest and delivery', 'GlueLiquidity can direct separately configured shares of accrued LP fees toward compounding, the secondary-asset buyback pot and a main-asset burn route. It routes the residual to configured recipients. A refused send can defer delivery to the ledger.', ['split', 'place', 'claim']],
      ...(wrapperLimited ? [['assets', 'Main-asset constraints', 'This variant passes an immutable wrapped-native address to the pot initializer, which also checks what qualifies as the main asset.', ['pot', 'lib-pot']]] : []),
    ],
    gaps: ['The pool’s pot balance, LP owner, delivery state and recipient shares must be read separately. A buyback budget is custody. Compounding, successful delivery and final burn each require their own evidence.'],
  };
}

const launcher = {
  family: 'Launcher Hook',
  summary: 'The deployment offers a creator-gated launcher that owns a one-sided pool position and routes removal proceeds back to its recorded creator.',
  economics: 'The creator funds the hook-held position with the token side. A successful full removal can return principal and accrued fees in both assets from PoolManager.',
  liquidityModel: 'One-sided creator-funded position held by the launcher',
  fees: ['Ordinary core LP fee', 'No callback fee'],
  roles: ['Recorded token creator', 'Core liquidity providers'],
  routes: [
    ['Token creator', 'Hook-held launch position', 'The recorded creator supplies the token-side principal.', 'position'],
    ['PoolManager', 'Recorded creator', 'Removal can release both principal and position fees.', 'exit'],
  ],
  dependencies: { 'poolManager()': 'PoolManager' },
  findings: [
    ['position', 'Creator-funded launch position', 'initializePool checks the token contract’s owner and stores that caller as creator. The creator can place a fraction of total token supply once, funding a core position held by the launcher. The unlock path requires the initial fill to owe only the token side.', ['init', 'seed', 'unlock']],
    ['fees', 'Liquidity callbacks', 'The address enables afterAddLiquidity and afterRemoveLiquidity. The callbacks check the PoolManager and return zero fee delta. These callbacks impose no pool-wide ban on unrelated liquidity providers.', ['flags', 'add', 'remove']],
    ['exit', 'Creator recovery', 'The stored creator can remove the launcher-held position in full. The PoolManager pays positive removal proceeds in either currency directly to that creator, including accrued position fees.', ['exit', 'withdraw']],
  ],
  gaps: ['Proof of the token owner at launch, actual liquidity and its range, native core fee setting, and realized proceeds requires token state, pool initialization and position receipts.'],
};

const launchZero = {
  family: 'Zero creator-fee launch variant',
  summary: 'This launch hook enables an after-swap creator fee calculation with a fee constant of zero.',
  economics: 'The source sets the creator fee rate to zero in both trade directions. Core pool fees remain governed by the pool key and protocol state.',
  liquidityModel: 'Core concentrated liquidity',
  fees: ['Zero callback charge by code'],
  roles: ['Configured creator', 'Core liquidity providers'],
  routes: [['Swapper currency0 leg', 'Creator fee path', 'The source’s fixed zero rate makes this callback charge zero.', 'fee']],
  dependencies: { 'poolManager()': 'PoolManager', 'creator()': 'Constructor-recorded creator' },
  findings: [
    ['configuration', 'Fixed zero fee', 'The creator address is set from the deployment transaction’s origin. The fee constant is zero. The only enabled action is afterSwap with permission to return a delta.', ['settings', 'flags']],
    ['fee', 'Zero-fee swap path', 'A currency0-to-currency1 swap returns immediately with zero callback delta. The other direction computes the charge from the absolute currency0 delta and the zero fee constant. Both directions return a zero callback charge.', ['after', 'settings']],
  ],
  gaps: ['The callback rate of zero leaves the core LP fee, core protocol fee, token-level transfer rules and actual settlement to the pool and its receipts.'],
};

const launchEscrow = {
  family: 'Quote-tax launch with fee escrow',
  summary: 'The factory registers isolated launch pools with decaying quote-asset charges. The hook books fees to a separate recipient escrow.',
  economics: 'The quote-asset fee is minted into escrow. Creator and eligible referrer shares come from the base rate and the platform gets the remainder, which includes the launch surcharge.',
  liquidityModel: 'Hook-owned native launch liquidity seeded by factory',
  fees: ['Quote-asset callback charge', 'Decaying launch surcharge', 'ERC-6909 escrow credit'],
  roles: ['Creator', 'Valid referrer', 'Platform treasury'],
  routes: [
    ['Swapper quote leg', 'FeeEscrow claim custody', 'Uniswap v4 ERC-6909 claims represent the callback charge.', 'fee'],
    ['FeeEscrow', 'Creator, referrer and treasury', 'Credits are allocated by the fee split. A claim redeems the credit into an underlying asset transfer.', 'income'],
  ],
  dependencies: { 'poolManager()': 'PoolManager', 'factory()': 'Launch factory', 'feeEscrow()': 'Claim custody and fee escrow' },
  findings: [
    ['admission', 'Factory and liquidity lock', 'The wired factory controls pool registration and initial liquidity seeding. Manager callbacks reject outside additions or removals. The hook’s own seed uses the manager self-call skip.', ['wire', 'register', 'liquidity']],
    ['fee', 'Quote-side launch charge', 'The specified quote charge is captured before the swap. The unspecified quote charge is captured after it. Exact-output swaps are refused while the decaying launch surcharge exceeds the base rate.', ['before', 'after', 'rate']],
    ['income', 'Escrow split', 'The hook mints a quote-asset claim to FeeEscrow and credits creator and eligible referrer shares calculated from the base fee. The platform gets the remainder, including the launch surcharge. Escrow claims later redeem underlying funds.', ['distribute', 'capture', 'claim']],
  ],
  gaps: ['Pool rates, creator and treasury must be identified from the exact pool configuration. Credits, claim redemption and payout are different evidence points.'],
};

const launchStock = {
  family: 'Stock-asset launch fee variant',
  summary: 'The hook collects a currency0 charge on supported launch swap paths and keeps separate treasury, creator and holder ledgers.',
  economics: 'The charge accrues to treasury, creator and holder balances in the collected currency0. The authorized distributor can pull the holder allocation. An actual distributor receipt or holder-level payout requires its own evidence.',
  liquidityModel: 'Core liquidity with factory and seed-locker integration',
  fees: ['Currency0 callback charge', 'Hook fee custody', 'Holder distribution pull'],
  roles: ['Treasury', 'Creator recipient', 'Holder fee distributor'],
  routes: [
    ['Swapper currency0 leg', 'Hook custody', 'The before- and after-swap paths collect the charge on supported trade types.', 'fee'],
    ['Hook custody', 'Treasury, creator and holder ledgers', 'The hook books three entitlements. The distributor alone can pull the holder allocation.', 'income'],
  ],
  dependencies: { 'poolManager()': 'PoolManager', 'factory()': 'Launch factory', 'distributor()': 'Holder fee distributor',
    'treasury()': 'Platform fee recipient' },
  findings: [
    ['fee', 'Currency0 swap charge', 'Exact-input purchases charge currency0 in beforeSwap. Exact-output purchases and exact-input sales charge it in afterSwap. Exact-output sales are rejected, and the beforeSwap requires a registered key.', ['before', 'after']],
    ['income', 'Treasury, creator and holder accounting', 'The hook takes the charged currency0 into its own custody. It credits the treasury’s share, then credits the creator’s share and books the residue to the holders’ ledger. Only the distributor can pull the holder accrual.', ['split', 'holder', 'claim']],
    ['authority', 'Future fee recipient rotation', 'The current creator recipient can change its own future destination. The current treasury can rotate the treasury address. Earlier creator credits remain with the previous address.', ['creator', 'treasury']],
  ],
  gaps: ['The pool key, rates and distribution receipt establish the asset and realized amounts. A distributor pull is upstream of a holder payout.'],
};

const launchLP = {
  family: 'Launch with managed LP fees',
  summary: 'The hook runs token launches with a fee that decays toward a base rate. Creator and protocol credits are funded by the launch position’s core LP fees.',
  economics: 'The protocol and creator split LP fees collected from the launch position. Their credits are accounted separately for native ETH and the launch token, with distinct claim authority.',
  liquidityModel: 'Hook-owned one-sided native launch position',
  fees: ['Dynamic LP fee override', 'Native LP fee harvest', 'Creator and treasury claim ledgers'],
  roles: ['Recorded token creator', 'Protocol treasury'],
  routes: [
    ['Swapper', 'Launch position’s fee growth', 'The callback supplies the current core LP fee override.', 'pricing'],
    ['Launch position fees', 'Creator and protocol ledgers', 'Harvest collects native ETH and token fees, then credits each role before claims.', 'income'],
  ],
  dependencies: { 'poolManager()': 'PoolManager', 'owner()': 'Launch defaults and administration', 'treasury()': 'Protocol treasury' },
  findings: [
    ['admission', 'Launch and seed path', 'The hook launches and seeds its own position. The manager callbacks reject outside initialization and additions, while the hook’s own calls use v4’s self-call skip.', ['launch', 'seed', 'admission']],
    ['pricing', 'Core fee override', 'Before a swap the hook can accrue tick-time for its price observation and returns a native LP fee override with a zero balance delta. The fee moves linearly from its launch rate to the pool’s configured base rate over the launch window.', ['before', 'rate']],
    ['income', 'Native LP fee collection', 'A collect call harvests the hook-owned position fees in ETH and token. Each fee is split by that token’s configured protocol basis points. Creator credits and treasury-only credits can be claimed separately.', ['collect', 'credit', 'claim']],
    ['authority', 'Role changes', 'The owner manages defaults and can pause launches. A creator transfer first collects earned fees for the outgoing creator, then changes the future beneficiary.', ['owner', 'creator']],
  ],
  gaps: ['Each launch has its own stored terms, including the fee window and protocol share. The defaults or raw swap fee alone do not establish either party’s realized claim.'],
};

const aggregate = {
  family: 'Uniswap v3 Fee Aggregator',
  summary: 'The hook routes the v4 key to pre-approved external v3 liquidity and accounts for both the author fee and a separate conditional protocol charge.',
  economics: 'The external v3 venue charges on its own curve. The author can receive an output-side ERC-6909 claim of up to 500 pips. An activated protocol charge goes separately to the token jar.',
  liquidityModel: 'External v3 liquidity behind a v4 pool key',
  fees: ['External v3 pool fee', 'Output-denominated author fee', 'Conditional v4-side protocol charge'],
  roles: ['External liquidity providers', 'Author fee recipient', 'Protocol token jar'],
  routes: [
    ['Swapper input', 'Mapped external v3 pool', 'The v3 callback takes input from PoolManager to pay the external settlement.', 'routing'],
    ['External pool output', 'Author claim beneficiary', 'A positive output-side share mints an ERC-6909 claim.', 'author'],
    ['Swapper’s unspecified leg', 'Protocol token jar', 'A directional protocol rate and a resolved token jar activate this payment.', 'protocol'],
  ],
  dependencies: { 'poolManager()': 'PoolManager', 'factory()': 'External concentrated-liquidity factory',
    'feeRecipient()': 'Author claim beneficiary', 'tokenJar()': 'Protocol fee token jar' },
  findings: [
    ['admission', 'External pool binding', 'Construction verifies a fixed set against the external factory. v4 initialization records a canonical ERC-20 pair and tick spacing per approved external pool and requires the dynamic fee flag. The base hook refuses core liquidity additions.', ['factory', 'init', 'add']],
    ['routing', 'Exact-in and exact-out execution', 'The hook executes a swap on the mapped external pool. Its v3 callback pays the actual input from PoolManager to the checked external pool, whose output settles back into PoolManager. Full-fill checks precede returning deltas that replace the core swap.', ['swap', 'callback', 'base']],
    ['author', 'Author fee formula and custody', 'On exact input the author fee is the floor of gross output times feePips divided by 1,000,000. Exact output requests gross output sufficient for the user’s specified net. A positive author fee mints an ERC-6909 claim to the immutable recipient, with a rate capped at 500 pips.', ['factory', 'fee', 'gross']],
    ['protocol', 'Separate protocol leg', 'The base can take a protocol fee in the unspecified currency to the token jar when a directional protocol rate is set and the jar resolves. It uses distinct rounding for exact-input output and exact-output input.', ['base', 'protocol', 'protocol-math']],
  ],
  gaps: ['An author claim is distinct from withdrawal. Pool-specific protocol settings, external venue fees and actual amounts require transaction evidence. The local routing evidence alone leaves the realized fee total open.'],
};

export const mechanismContent = {
  ...additionalMechanismContent,
  ...activeMechanismContent,
  'zora-two-assets': zoraCoinRewards('two-assets'),
  'zora-position-vesting': zoraCoinRewards('position-and-vesting'),
  'zora-converted': zoraCoinRewards('converted'),
  phi,
  'saturn-delegated': saturn(true),
  'saturn-direct': saturn(false),
  'orket-signature': orket(true, true),
  'orket-deduct': orket(false, true),
  'orket-floor': orket(false, false),
  'glue-shield': glue(true, false),
  'glue-shield-wrapper': glue(true, true),
  'glue-reference': glue(false, true),
  launcher,
  'launch-zero': launchZero,
  'launch-escrow': launchEscrow,
  'launch-stock': launchStock,
  'launch-lp': launchLP,
  'v3-aggregate': aggregate,
};
