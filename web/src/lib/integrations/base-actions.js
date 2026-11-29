// Each field maps to a V14 external-pool command parameter. Amounts remain raw integers.
export const actions = {
  prepare: { label: 'Prepare pinned fork', fields: [] },
  state: { label: 'Refresh fork state', fields: [] },
  adopt: {
    label: 'Adopt an existing pool',
    fields: [
      ['protocol', 'Pool profile', ['flaunch', 'doppler']],
      ['issuerRole', 'Issuer account', ['issuer', 'issuer2']],
      ['name', 'Mandate name', ''],
    ],
  },
  fund: {
    label: 'Fund inventory and service',
    fields: [
      ['quoteAmount', 'Vault quote amount', '1000000000000000'],
      ['inventoryQuote', 'Quote used to acquire the asset', '100000000000000'],
      ['serviceBudget', 'Service escrow budget', '10000000000000'],
      ['minAssetOut', 'Minimum acquired asset (optional)', '', 'optional'],
    ],
  },
  approve: {
    label: 'Review vault eligibility',
    fields: [['allowed', 'Configuration approval', ['true', 'false'], 'boolean']],
  },
  setOperatorApproval: {
    label: 'Change provider eligibility',
    fields: [
      ['operatorRole', 'Provider', ['operator', 'standby']],
      ['allowed', 'Eligible', ['true', 'false'], 'boolean'],
    ],
  },
  commission: {
    label: 'Offer service terms',
    fields: [
      ['primaryRole', 'Primary provider', ['operator', 'standby']],
      ['standbyRole', 'Standby provider', ['standby', 'operator']],
      ['duration', 'Service duration in seconds', '3600', 'number'],
    ],
  },
  accept: { label: 'Accept assigned terms', fields: [['role', 'Signing provider', ['operator', 'standby']]] },
  activate: { label: 'Activate accepted service', fields: [] },
  plan: {
    label: 'Prepare operator plan',
    fields: [
      ['role', 'Signing provider', ['operator', 'standby']],
      ['mode', 'Position action', ['open', 'collect', 'rebalance', 'custom']],
      ['strategy', 'Range strategy', ['centered', 'wider']],
      ['liquidity', 'Liquidity in raw units', '1000000000000'],
    ],
  },
  sign: { label: 'Sign exact proposal', fields: [['proposalId', 'Saved proposal', '', 'proposal']] },
  rehearse: { label: 'Rehearse exact proposal', fields: [['proposalId', 'Saved proposal', '', 'proposal']] },
  execute: {
    label: 'Execute rehearsed proposal',
    fields: [
      ['proposalId', 'Saved proposal', '', 'proposal'],
      ['signature', 'Operator signature', '', 'long'],
    ],
  },
  replace: { label: 'Activate accepted standby', fields: [] },
  pause: { label: 'Pause operator actions', fields: [] },
  resume: { label: 'Resume operator actions', fields: [] },
  endService: { label: 'End operating service', fields: [] },
  recover: {
    label: 'Recover vault positions',
    fields: [
      ['minReceive0', 'Minimum token 0 proceeds', '0'],
      ['minReceive1', 'Minimum token 1 proceeds', '0'],
    ],
  },
  withdraw: {
    label: 'Withdraw idle issuer inventory',
    fields: [
      ['recipient', 'Recipient (defaults to the issuer)', '', 'optional'],
      ['token0', 'Token 0 amount (defaults to all)', '', 'optional'],
      ['token1', 'Token 1 amount (defaults to all)', '', 'optional'],
    ],
  },
  claim: { label: 'Claim earned retainer', fields: [['role', 'Agreement payee', ['operator', 'standby']]] },
  refund: {
    label: 'Refund unreserved escrow',
    fields: [['amount', 'Amount (defaults to all unreserved funds)', '', 'optional']],
  },
  advanceTime: { label: 'Advance private fork time', fields: [['seconds', 'Seconds', '300', 'number']] },
  reconcile: {
    label: 'Restore trusted fork checkpoint',
    fields: [['acceptCheckpoint', 'Restore the last committed checkpoint', ['false', 'true'], 'boolean']],
  },
  resolveUncertain: {
    label: 'Record a reviewed resolution',
    fields: [
      ['jobId', 'Uncertain job ID', ''],
      ['note', 'Evidence reviewed', '', 'long'],
    ],
  },
};

export const workspaceActions = new Set([
  'prepare',
  'state',
  'adopt',
  'reconcile',
  'resolveUncertain',
  'advanceTime',
  'setOperatorApproval',
]);

export const policyFields = [
  ['minimumTick', 'Minimum tick', 'number'],
  ['maximumTick', 'Maximum tick', 'number'],
  ['liquidityLimit', 'Total liquidity ceiling', 'raw'],
  ['spendLimit0', 'Token 0 lifetime spend ceiling', 'raw'],
  ['spendLimit1', 'Token 1 lifetime spend ceiling', 'raw'],
  ['maxPositions', 'Maximum active positions', 'number'],
  ['maxObservationAge', 'Maximum observation age in blocks', 'number'],
  ['maxTickDeviation', 'Maximum tick deviation', 'number'],
];

export const changeFields = [
  ['lower', 'Lower tick', 'number'],
  ['upper', 'Upper tick', 'number'],
  ['liquidityDelta', 'Liquidity change (signed raw units)', 'raw'],
  ['maxSpend0', 'Maximum token 0 spend', 'raw'],
  ['maxSpend1', 'Maximum token 1 spend', 'raw'],
  ['minReceive0', 'Minimum token 0 received', 'raw'],
  ['minReceive1', 'Minimum token 1 received', 'raw'],
];
export const sections = {
  setup: ['prepare', 'adopt', 'state'],
  service: ['fund', 'approve', 'setOperatorApproval', 'commission', 'accept', 'activate'],
  operation: ['plan', 'sign', 'rehearse', 'execute', 'replace', 'pause', 'resume', 'advanceTime'],
  recovery: ['endService', 'recover', 'withdraw', 'claim', 'refund', 'reconcile', 'resolveUncertain'],
};
