function bunni(curator) {
  return {
    family:'Bunni',
    summary:'Bunni computes a swap through its custom liquidity distribution and BunniHub accounting. PoolManager settles the returned deltas.',
    liquidityModel:'Custom Bunni liquidity distribution and hub-managed balances',
    economics:curator?
      'The hook can allocate fees to its protocol branch, a pool curator, and either the am-AMM manager or LP balances depending on the fee mode. The protocol claim excludes both manager and curator accruals.':
      'The pool’s fee mode determines whether the residual swap fee accrues to the am-AMM manager or stays with LPs in BunniHub. Source can allocate a portion of the hook fee to referrers.',
    fees:curator?['Bunni swap fee','Protocol fee modifier','Optional am-AMM and curator accrual']:
      ['Bunni swap fee','Protocol fee modifier','Optional am-AMM and referral accrual'],
    roles:curator?['Bunni LP','am-AMM manager','Pool curator','Configured protocol recipient']:
      ['Bunni LP','am-AMM manager','Configured referrer','Configured protocol recipient'],
    dependencies:{'poolManager()':'PoolManager','owner()':'Governance owner','getHookFeeRecipient()':'Configured protocol recipient'},
    routes:[
      ['Swap input','BunniHook claim balance','The hook mints a temporary claim and sends swap accounting to BunniHub.','settlement'],
      ['Hook claim balance','Configured protocol recipient','A claim burns the available protocol balance after excluding other accrued shares.','claim'],
    ],
    findings:[
      ['settlement','Custom swap settlement','The PoolManager-only beforeSwap calls BunniHookLogic, returns its balance delta, and supplies no LP fee override. The library mints input claims, invokes BunniHub swap accounting, then burns the output claim.',['before','settlement']],
      ['allocation','Fee attribution',curator?
        'The linked logic separately computes curator fees and keeps per-pool curator accrual, while beforeSwap can book a manager share when am-AMM is enabled. Otherwise the residual swap fee remains part of BunniHub’s LP accounting.':
        'The linked logic chooses whether the residual swap fee goes to BunniHub LPs or the am-AMM manager. A nonzero referral modifier can distribute part of the hook fee through the Bunni token.',['before','allocation','settlement']],
      ['claim','Protocol claim custody',curator?
        'The protocol claim burns the hook’s ERC-6909 balance after subtracting both manager and curator amounts in that currency. A native amount is wrapped and sent to the configured recipient.':
        'The protocol claim burns the hook’s ERC-6909 balance after subtracting the accrued am-AMM amounts in that currency. A native amount is wrapped and sent to the configured recipient.',['claim']],
      ['authority','Fee authority',curator?
        'The recipient controller can set the protocol recipient, and the owner may set it after 180 days if it remains unset. Once a nonzero recipient is set, this setter will reject another update. The owner also controls the hook fee modifier within source bounds.':
        'The owner controls the fee recipient and bounded hook fee and referral modifiers. BunniHub and am-AMM participate in settlement and reward accounting under separate contracts.',['authority','before']],
    ],
    gaps:['Pool-specific fee configuration, the actual collector, funded LP positions and realized recipient amounts require their own historical state and receipt. ERC-6909 claims and recipient withdrawals are distinct stages.'],
  };
}

const angstrom={
  family:'Angstrom',
  summary:'An authorized node submits an Ethereum Angstrom bundle. It executes signed orders and settles the net balances through PoolManager.',
  liquidityModel:'Native v4 positions with bundle-mediated settlement and position reward accounting',
  economics:'A bundle can account for node gas in asset0, allocate separate LP reward growth, and preserve a controller collection path. A bundle fee hash alone does not expose per-asset amounts.',
  fees:['Bundle gas fee in asset0','Position reward growth in currency0','Controller-operated fee collection'],
  roles:['Node or validator','Position reward beneficiary','Configured controller'],
  dependencies:{},
  routes:[
    ['Authorized node','Angstrom bundle entry','A node submits the encoded bundle at most once per block.','authorization'],
    ['Bundle accounting','LP position delta','Accrued currency0 reward is settled for the position sender in the liquidity callback.','position'],
  ],
  findings:[
    ['authorization','Bundle authority','The entry point requires an enabled node and limits bundle execution to one per block. The controller can toggle nodes and authorize fee collection.',['execute','auth','collector']],
    ['orders','Signed settlement','The bundle takes assets, updates pools, verifies top-of-block and ordinary EIP-712 orders, then enforces that each asset’s net bundle delta clears before final settlement. Top-of-block gas is bounded by the signed maximum in asset0.',['execute','gas','orders','settle']],
    ['position','Separate LP reward path','Pool updates can debit asset0 for rewards. Before removing liquidity, the position reward is calculated from growth inside the range and settled to the PoolManager delta of the position sender.',['pool-update','position']],
    ['collection','Controller fee custody','The controller can pull a selected asset from the contract and can direct a separate unlock-swap fee collector. The bundle produces a fee summary hash and calls to settle by asset.',['collector','auth','settle']],
  ],
  gaps:['The authority and reward paths are verified in this deployment’s source. A given bundle’s asset-level actual reward, gas quantity and cash payout require separately decoded calldata and matched settlement.'],
};

export const additionalMechanismContent={
  'bunni-manager':bunni(false),
  'bunni-curator':bunni(true),
  'angstrom-ethereum':angstrom,
};
