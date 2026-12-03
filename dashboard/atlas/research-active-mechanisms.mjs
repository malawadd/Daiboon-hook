export const activeMechanismContent={
  'm0-tick-range':{
    family:'M0 Tick Range',
    summary:'The single enabled callback restricts the tick range of new liquidity additions.',
    liquidityModel:'Core v4 concentrated-liquidity positions within a manager-set tick band',
    economics:'The active callback validates the position’s tick bounds. Liquidity trading uses the core pool fee, and this hook provides no callback fee path.',
    fees:['Core pool fee only'],roles:['Core liquidity providers'],
    dependencies:{'poolManager()':'PoolManager'},
    routes:[['Position addition','PoolManager native liquidity','The hook admits a new range only when the ticks fall within the configured band.','admission']],
    findings:[
      ['admission','Position range admission','The deployed callback delegates beforeAddLiquidity to the base and rejects additions whose lower or upper ticks lie outside the configured band. The address enables neither swap nor liquidity-removal callbacks.',['dispatch','flags','bounds']],
      ['authority','Managed tick band','The manager role can move the tick band and an admin can manage roles. An updated band applies to later additions. It does not supply a hook callback for preventing removal.',['construct','authority']],
    ],
    gaps:['The initialized pool determines the core LP fee, while the position holder and fee redemption are separate facts. A future tick range may differ from the saved block.'],
  },
  'ethgas-lookahead':{
    family:'ETHGas',
    summary:'The hook selects independent LP and callback fees using the active slot of an external ETHGas lookahead contract.',
    liquidityModel:'Core v4 concentrated liquidity with slot-dependent LP fees',
    economics:'The LP override resolves by the input currency. The hook charge resolves by the unspecified currency. Accumulated hook claims can be redeemed through the treasury into a configured collector.',
    fees:['Lookahead-dependent LP fee override','Lookahead-dependent callback fee','Treasury claim redemption'],
    roles:['Core LP','Configured hook fee collector'],
    dependencies:{'poolManager()':'PoolManager','ethgasLookahead()':'Lookahead provider','aclManager()':'External access control','feeCollector()':'Fee collector'},
    routes:[['Swap','PoolManager LP fee growth','The input currency selects the effective LP fee before the core swap.','fees'],
      ['Unspecified side','Hook treasury','A positive after-swap charge mints a claim, and the restricted treasury settlement redeems it.','custody']],
    findings:[
      ['fees','Independent fee configuration','The slot lookahead selects fast or slow settings. LP fees resolve by input currency, and callback fees resolve by the unspecified currency. Token-specific settings can override defaults.',['root','lp','fee']],
      ['custody','Hook charge and treasury','The afterSwap base computes the fee from the swap delta and mints claims to the hook account. Treasury collection burns claims and takes assets to the configured collector or an authorized recipient.',['base','treasury']],
      ['authority','External control','An admin can switch the lookahead and collector. A bookkeeper can change default or token-specific fees under the cap. A treasurer can redeem accrued claims.',['lookahead','lp','fee','treasury']],
    ],
    gaps:['The saved default fee getters do not establish the effective charge on every pool, currency and slot. A transfer from the treasury needs a corresponding receipt before attributing realized earnings.'],
  },
};
