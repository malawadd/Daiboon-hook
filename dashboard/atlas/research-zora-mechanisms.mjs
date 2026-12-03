export function zoraCoinRewards(mode) {
  const joint=mode==='two-assets';
  const reinvesting=mode==='position-and-vesting';
  const fees=joint?'Fees from registered liquidity positions are paid in both pool currencies.':
    reinvesting?'Part of the collected fees is assigned to a new position, with the remainder converted to the selected payout currency.':
      'Fees from the registered positions are converted to a single coin-selected payout currency.';
  const reward=reinvesting?
    'After the LP allocation and conversion, the creator receives 50% of the market reward amount and the protocol receives the remainder. The hook also calls the coin’s vesting claim separately.':
    joint?'For each currency, the creator receives 50% and the Doppler role 5% of fees. A configured platform and trade referral receive 15% and 10% respectively. The protocol receives the remainder.':
      'The converted amount funds a 50% creator allocation, a 5% Doppler allocation and separate 15% allocations for configured platform and trade referrers. The protocol receives the remainder.';
  return {
    family:'Zora',
    summary:fees,
    liquidityModel:reinvesting?'Coin-seeded v4 positions with separately minted LP rewards':'Coin-seeded v4 concentrated liquidity',
    economics:reward,
    fees:['Registered position fee collection',joint?'Two-currency market rewards':'Converted payout-currency rewards',
      ...(reinvesting?['LP reward positions','Creator vesting claim']:[])],
    roles:reinvesting?['Creator payout recipient','Protocol reward recipient','LP reward position']:
      ['Creator payout recipient','Protocol reward recipient','Platform referrer','Trade referrer','Doppler recipient'],
    dependencies:{'poolManager()':'PoolManager','coinVersionLookup()':'Coin version registry'},
    routes:[
      ['Registered launch positions',joint?'Payout in both currencies':'Coin-selected payout route','AfterSwap collects accrued LP fees from the positions registered by the hook.','collection'],
      ['Market reward base','Coin-defined recipient roles','The reward formulas use precise fractions of the collected or converted fee base.','rewards'],
    ],
    findings:[
      ['admission','Coin and position binding',joint?'After initialization, the hook checks that the initiating sender is a coin, calculates the coin’s position set and locks and mints that set for the exact pool key.':
        'After initialization, the hook checks the initiating coin’s deployed version, then computes, records and locks and mints positions for that pool key.',['admission']],
      ['collection','AfterSwap fee custody',joint?'AfterSwap collects and takes the registered positions’ accrued LP fees before distributing in both assets. It returns a zero after-swap delta.':
        reinvesting?'AfterSwap collects both position fee currencies and attempts to mint one-sided LP positions funded with a 3,333-basis-point fraction of each positive balance. It then converts the remaining reward amount to the payout currency.':
          'AfterSwap collects the positions’ accrued fee amounts, can swap through a coin-defined backing route, takes the final payout asset into the hook and returns a zero after-swap delta.',
        ['after','conversion']],
      ['rewards','Disbursement rules',reward,['split','rates','recipient']],
    ],
    gaps:['These percentages apply to accrued fees from the recorded positions or to the converted market reward amount. The exact swap charges, payer flows and reward transfers require a dated receipt for this deployment.'],
  };
}
