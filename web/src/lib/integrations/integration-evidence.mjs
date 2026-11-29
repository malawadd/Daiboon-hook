export const readable = (value) => (typeof value === 'string' ? value.replaceAll('_', ' ') : '');

const digest = (receipt) => receipt?.transaction_hash ?? receipt?.transactionHash;

export function rightsPath(profile, view) {
  const evidence = profile.evidence;
  const replay = evidence.fresh_private_replay;
  const external = profile.mode === 'external_pool_vault';
  if (view === 'protocol') {
    const configured = profile.dependencies?.dependencies || {};
    const secondary = profile.dependencies?.secondary;
    return [
      {
        id: 'manager',
        label: 'PoolManager',
        summary: `Chain ${profile.chain_id}`,
        detail: 'The pool settles inside this deployed Uniswap v4 PoolManager.',
        facts: [
          ['Address', profile.manager],
          ['Pinned fork block', profile.fork_height],
          ['Block hash', profile.fork_hash],
        ],
      },
      {
        id: 'pool',
        via: 'indexes',
        label: 'Exact PoolKey',
        summary: Object.values(profile.tokens)
          .map((token) => token.symbol)
          .join(' / '),
        detail: 'The currencies, fee field, tick spacing and hook together identify this pool.',
        facts: [
          ['Pool ID', profile.pool_id],
          ['Currency 0', profile.pool_key.currency0],
          ['Currency 1', profile.pool_key.currency1],
          ['Fee field', profile.pool_key.fee],
          ['Tick spacing', profile.pool_key.tickSpacing],
          ['Observed LP fee (pips)', profile.observed_lp_fee_pips],
        ],
      },
      {
        id: 'hook',
        via: 'binds',
        label: external ? 'Existing protocol hook' : 'ManagedHook',
        summary: external ? 'Preserved by the vault' : 'Frozen fixture',
        detail: external
          ? 'The adapter identity check pins this hook and the captured configuration.'
          : profile.limits[0],
        facts: [
          ['Address', profile.pool_key.hooks],
          ['Runtime hash', profile.hook_runtime_hash],
          ['Configuration guard', profile.runtime_guard],
        ],
      },
      ...(external
        ? [
            {
              id: 'dependencies',
              via: 'checks',
              label: 'Runtime dependencies',
              summary: secondary ? 'Doppler secondary module' : 'Flaunch modules',
              detail: profile.limits.join(' '),
              facts: secondary
                ? [
                    ['Secondary module', secondary.address],
                    ['Runtime hash', secondary.runtimeHash],
                    ['Source verification', secondary.sourceVerified ? 'Verified' : 'Unavailable'],
                    ['Lifecycle status', profile.dependencies.status],
                    ['Numeraire', profile.dependencies.numeraire],
                    ['Graduation calldata hash', profile.dependencies.graduationCalldataHash],
                  ]
                : Object.entries(configured).flatMap(([name, module]) => [
                    [name, module.address],
                    [name + ' runtime hash', module.runtimeHash],
                  ]),
            },
          ]
        : []),
    ];
  }
  if (view === 'service') {
    const escrow = evidence.service_escrow_quote_raw;
    return external
      ? [
          {
            id: 'issuer',
            label: 'Issuer',
            summary: 'Funds the agreement',
            detail: 'Provider compensation has its own escrow denominated in the pool’s quote currency.',
            facts: [
              ['Issuer wallet', replay?.issuer ?? evidence.issuer_unwind?.payer],
              ['Quote token', profile.tokens.token1?.symbol],
            ],
          },
          {
            id: 'escrow',
            via: 'funds',
            label: 'Service escrow',
            summary: 'Separate from inventory',
            detail:
              'The archived accounting matches the service budget to the providers’ claims and the issuer refund.',
            facts: [
              ['Escrow', evidence.escrow],
              ['Budget (raw)', escrow?.budget],
              ['Issuer refund (raw)', escrow?.refund],
            ],
          },
          {
            id: 'claims',
            via: 'pays',
            label: 'Provider claims',
            summary: 'Primary and successor',
            detail:
              'Each accepted operator claims earned service pay. An operator change preserves earned claims.',
            facts: [
              ['Primary paid (raw)', escrow?.primaryPaid],
              ['Successor paid (raw)', escrow?.successorPaid],
            ],
          },
        ]
      : [
          {
            id: 'manager',
            label: 'Manager fee claim',
            summary: 'Bound to the recipient',
            detail: 'The frozen fixture tracks manager claims through a dedicated redemption helper.',
            facts: [['PoolManager', profile.manager]],
          },
          {
            id: 'recipient',
            via: 'redeems to',
            label: 'Designated fee recipient',
            summary: 'Verified fixture payment',
            detail:
              'The designated recipient withdrew its share claim through the recipient-bound helper.',
            facts: [['Shares paid (raw)', evidence.external_paid_share_raw]],
          },
        ];
  }
  return external
    ? [
        {
          id: 'issuer',
          label: 'Issuer wallet',
          summary: 'Funds and recovers inventory',
          detail:
            'The original issuer funded this vault and signed the recovery. The archive also contains a refused attempt by the operator.',
          facts: [
            ['Issuer', evidence.issuer_unwind?.payer],
            ['Recovery transaction', digest(evidence.issuer_unwind)],
            ['Refused caller', evidence.unauthorized_withdrawal?.payer],
            ['Refused transaction', digest(evidence.unauthorized_withdrawal)],
          ],
        },
        {
          id: 'vault',
          via: 'funds',
          label: 'Issuer vault',
          summary: 'Custodies both currencies',
          detail: 'Recovery removed its liquidity and returned both vault balances to the issuer.',
          facts: [
            ['Vault', evidence.vault],
            ['Funded (raw)', evidence.funded_raw?.join(' / ')],
            ['Recovered (raw)', evidence.issuer_recovered_raw?.join(' / ')],
            ['Fresh fork recovery', replay?.issuer_recovery_hash],
          ],
        },
        {
          id: 'position',
          via: 'owns',
          label: 'Pool position',
          summary: 'Accepted operator manages ranges',
          detail:
            'The accepted successor collected fees into the vault. The archived fee delta was zero for both currencies.',
          facts: [
            ['Pool ID', profile.pool_id],
            ['Successor', evidence.collection?.payer],
            ['Collection transaction', digest(evidence.collection)],
            ['Fee delta (raw)', profile.fee && Object.values(profile.fee).join(' / ')],
          ],
        },
      ]
    : [
        {
          id: 'sponsor',
          label: 'Sponsor Safe',
          summary: 'Immutable inventory authority',
          detail: 'The sponsor recovered inventory using the frozen managed market.',
          facts: [
            ['Safe', evidence.sponsor],
            ['Recovered (raw)', JSON.stringify(evidence.issuer_recovered_raw)],
          ],
        },
        {
          id: 'controller',
          via: 'controls',
          label: 'Managed inventory',
          detail:
            'The controller applies the sponsor’s cash floor and share ceiling at ordinary pool entry.',
          facts: [
            ['Pool ID', profile.pool_id],
            ['Hook', profile.pool_key.hooks],
          ],
        },
      ];
}

export function observationPaths(venue, record, format) {
  if (venue === 'Maple') {
    return [
      {
        title: 'Redemption and cash delivery',
        steps: [
          {
            id: 'shares',
            label: 'syrupUSDC shares',
            summary: `${format(record.shares)} shares`,
            detail: 'The public read values this quantity of pool shares at the observed block.',
            facts: [
              ['Share token', record.share_token],
              ['Pool manager', record.manager],
            ],
          },
          {
            id: 'queue',
            via: 'requests',
            label: 'Redemption queue',
            summary: 'Asynchronous request',
            detail:
              'The withdrawal manager processes redemption requests. The exit estimate comes from the contract read.',
            facts: [
              ['Queue manager', record.queue?.manager],
              ['Next request ID', record.queue?.next_request_id],
              ['Exit estimate (USDC)', format(record.valuation?.exit_assets)],
            ],
          },
          {
            id: 'cash',
            via: 'may deliver',
            label: 'USDC received',
            summary: 'Delivery unavailable',
            unavailable: true,
            detail: 'The observation contains no cash transfer or observed time to cash.',
            facts: [['Cash token', record.cash_token]],
          },
        ],
      },
    ];
  }
  if (venue === 'Curve' && record.known_two_leg_path_via_yusd) {
    return Object.entries(record.known_two_leg_path_via_yusd).map(([direction, result]) => {
      const selling = direction === 'share_to_cash';
      const [first, second] = result.pools;
      const stages = [result.first_leg, result.second_leg];
      return {
        title: selling ? 'syrupUSDC through yUSD' : 'USDC through yUSD',
        steps: [
          {
            id: 'input',
            label: selling ? 'syrupUSDC' : 'USDC',
            detail: 'Archived exact input for the first pool quote.',
            facts: [['Input', format(result.first_leg?.amount_in)]],
          },
          ...[first, second].map((pool, index) => {
            const leg = stages[index];
            return {
              id: String(pool),
              via: 'quotes into',
              label: index === 0 ? 'yUSD' : selling ? 'USDC' : 'syrupUSDC',
              summary: readable(leg?.status) || 'Second quote unavailable',
              unavailable: leg?.status !== 'quoted',
              detail:
                index === 0
                  ? 'The first quote would supply the intermediate token.'
                  : 'The second quote uses the first pool’s output when available.',
              facts: [
                ['Curve pool', record.pools[pool]?.pool],
                ['Input (raw)', leg?.amount_in],
                ['Output (raw)', leg?.amount_out],
                ['Revert code', leg?.code],
              ],
            };
          }),
        ],
      };
    });
  }
  if (venue === 'Curve') {
    const candidates = record.candidates || [];
    return [
      {
        title: 'Direct Curve discovery',
        steps: [
          {
            id: 'pair',
            label: 'syrupUSDC / USDC',
            detail: 'The search tests direct spot pool membership in the two observed registries.',
            facts: [
              ['Share token', record.pair?.share],
              ['Cash token', record.pair?.cash],
            ],
          },
          {
            id: 'registries',
            via: 'queries',
            label: 'Ethereum registries',
            summary: 'MetaRegistry and StableSwap-NG',
            detail: record.coverage?.mode,
            facts: Object.entries(record.registries || {}).map(([name, value]) => [
              readable(name),
              value.address,
            ]),
          },
          {
            id: 'result',
            via: 'returns',
            label: 'Indexed direct pools',
            summary: `${candidates.length} candidates`,
            unavailable: !candidates.length,
            detail: readable(record.status),
            facts: candidates.map((candidate, index) => [
              `Candidate ${index + 1}`,
              candidate.address ?? candidate.pool,
            ]),
          },
        ],
      },
    ];
  }
  if (venue === 'Arc') {
    const selling = record.direction === 'share_to_cash';
    return [
      {
        title: 'Known-pool Arc quote',
        steps: [
          {
            id: 'input',
            label: selling ? 'syrupUSDC' : 'USDC',
            summary: `${format(record.amount_in)} input`,
            detail: 'The quote uses an exact input and a known pool key.',
            facts: [
              ['Token entered', record.token_in],
              ['Chain ID', record.chain_id],
            ],
          },
          {
            id: 'quote',
            via: 'queries',
            label: 'v4 Quoter',
            summary: readable(record.status),
            unavailable: record.status !== 'quoted',
            detail: record.reason || 'The quote is measured before transaction costs.',
            facts: [
              ['Quoter', record.quoter],
              ['Pool ID', record.pool_id],
              ['PoolManager', record.manager],
              ['First RPC', record.rpc_endpoints?.[0]],
              ['Second RPC', record.rpc_endpoints?.[1]],
            ],
          },
          {
            id: 'output',
            via: 'estimates',
            label: selling ? 'USDC' : 'syrupUSDC',
            summary:
              record.amount_out != null ? `${format(record.amount_out)} quoted` : 'Quote unavailable',
            unavailable: record.amount_out == null,
            detail: 'The returned amount is a read-only estimate.',
            facts: [
              ['Output token', record.token_out],
              ['Quote gas estimate', record.quote_gas_estimate],
            ],
          },
        ],
      },
    ];
  }
  const routing = record.routing;
  return [
    {
      title: 'Hosted pool lookup',
      steps: [
        {
          id: 'key',
          label: 'Exact v4 pool',
          detail:
            'The pool lookup correlates the protocol, currencies and hook with this pool identity.',
          facts: [['Pool ID', record.pool_id]],
        },
        {
          id: 'lookup',
          via: 'queries',
          label: 'Provider lookup',
          summary: readable(record.lookup?.status),
          unavailable: record.lookup?.status !== 'exact_pool_found',
          detail: 'The lookup and the route quote are independent provider responses.',
          facts: [
            ['HTTP status', record.lookup?.http_status],
            ['Transport', readable(record.lookup?.transport)],
            ['Request ID', record.lookup?.request_id],
          ],
        },
      ],
    },
    {
      title: 'Hosted route quote',
      steps: [
        {
          id: 'request',
          label: record.engine === 'guidestar' ? 'Guidestar' : 'Standard',
          summary: 'Exact input',
          detail: 'The submitted v4-only quote allows hooks and asks for the best price.',
          facts: [
            ['Input token', record.request?.tokenIn],
            ['Output token', record.request?.tokenOut],
            ['Amount (raw)', record.request?.amount],
          ],
        },
        {
          id: 'route',
          via: 'returns',
          label: 'Identified route',
          summary: readable(routing?.status),
          unavailable: !routing?.path_pool_ids?.length,
          detail: routing?.identity_basis
            ? readable(routing.identity_basis)
            : 'An identified route depends on correlated provider evidence.',
          facts: [
            ['Provider HTTP status', routing?.http_status],
            ['Provider block', routing?.provider_block],
            ['Pool IDs', routing?.path_pool_ids?.join(', ')],
            ['Quote ID', routing?.quote_id],
            ['Output (raw)', routing?.output?.amount],
          ],
        },
      ],
    },
  ];
}

export function safeExecutionPath(plan, read, safeAddress) {
  const payload = plan.payload;
  const result = read?.payload;
  const approval = result?.safe_execution;
  const caller = payload.plan.sender;
  const threshold = safeAddress && caller.toLowerCase() === safeAddress.toLowerCase();
  const transactions = payload.preflight.transactions;
  return [
    {
      id: 'caller',
      label: threshold ? 'Sponsor Safe' : 'Transaction caller',
      summary: threshold ? 'Two-of-three authority' : 'Private-chain wallet',
      detail:
        'The prepared plan binds each unsigned transaction to this caller and the observed chain state.',
      facts: [
        ['Caller address', caller],
        ['Prepared at block', payload.block.number],
        ['Prepared observation', plan.id],
      ],
    },
    ...(threshold
      ? [
          {
            id: 'signers',
            via: 'requires',
            label: 'Threshold approval',
            summary: approval
              ? approval.signers.length + ' signatures recorded'
              : 'Awaiting local signatures',
            detail: approval
              ? 'The local signers approved the same typed Safe transaction and nonce.'
              : 'The local Safe requires two signatures for the exact sponsor action.',
            facts: [
              ['Safe nonce', approval?.nonce],
              ['Safe transaction hash', approval?.safe_tx_hash],
              ...(approval?.signers ?? []).map((signer, index) => [`Signer ${index + 1}`, signer]),
            ],
          },
        ]
      : []),
    {
      id: 'calls',
      via: threshold ? 'authorizes' : 'prepares',
      label: 'Ordered calls',
      summary: `${transactions.length} prepared`,
      unavailable: !transactions.length,
      detail:
        payload.preflight.blockers.join('. ') ||
        'The selected action determines which contracts and calls appear in this batch.',
      facts: transactions.map((entry) => [entry.label, entry.tx?.to]),
    },
    ...(result
      ? [
          {
            id: 'receipts',
            via: 'mines',
            label: 'Canonical receipts',
            summary: `${result.receipts.length} verified`,
            detail: approval
              ? 'The mined Safe receipt contains ExecutionSuccess for the approved Safe transaction hash.'
              : 'The private chain accepted the prepared transactions.',
            facts: [
              ['Relayer', approval?.outer_transaction.from],
              ['Mined observation', read.id],
              ...result.receipts.map(({ step, receipt }) => [
                step,
                `Block ${Number(receipt.blockNumber)} · ${receipt.transactionHash}`,
              ]),
            ],
          },
        ]
      : []),
  ];
}

export function settlementComparisonPath(outcome, exit, format) {
  return [
    {
      id: 'request',
      label: 'Exact-input request',
      summary: `${format(outcome.amountIn)} input`,
      detail: 'Each archived arm received the same request and minimum output.',
      facts: [
        ['Direction', readable(outcome.direction)],
        ['Minimum output', format(outcome.minimumOut)],
      ],
    },
    {
      id: 'attempt',
      via: 'runs',
      label: 'Settlement attempt',
      summary: outcome.success ? `${format(outcome.actualOutput)} delivered` : 'Refused',
      unavailable: !outcome.success,
      detail: outcome.success ? 'The archive records the delivered output.' : readable(outcome.reason),
      facts: [['Gas used', outcome.gas_used]],
    },
    {
      id: 'inventory',
      via: 'records',
      label: 'Owner inventory',
      summary: 'After the request',
      facts: [
        ['Shares', format(outcome.after.ledger.owner0)],
        ['Cash', format(outcome.after.ledger.owner1)],
      ],
    },
    {
      id: 'withdrawal',
      via: 'withdraws',
      label: 'Owner recovery',
      summary: exit.reconciled ? 'Reconciled' : 'Review required',
      unavailable: !exit.reconciled,
      facts: [
        ['Shares returned', format(exit.received[0])],
        ['Cash returned', format(exit.received[1])],
      ],
    },
  ];
}
