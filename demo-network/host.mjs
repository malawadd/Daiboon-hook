import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import {
  Interface,
  Transaction,
  getAddress,
  keccak256,
} from '../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { artifact } from '../commissioning-runtime/artifacts.mjs';

const clean = (value) =>
  JSON.parse(JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
const roles = new Set(['issuer', 'operator', 'standby', 'trader']);
const actions = new Set([
  'issue',
  'fund',
  'accept',
  'launch',
  'liquidity',
  'trade',
  'faucet',
  'handover',
  'fee',
  'proposeStandby',
  'recover',
  'withdraw',
  'claim',
  'refund',
  'pause',
  'resume',
]);
const safeLive = new Set(['trade', 'fee', 'accept', 'handover', 'proposeStandby', 'claim', 'faucet']);
const error = (message) => {
  throw Error(message);
};
const failUnless = (ok, message) => {
  if (!ok) error(message);
};
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const hashPattern = /^0x[\da-f]{64}$/i;
const forkOptions = [
  'network',
  'preset',
  'label',
  'baseToken',
  'quoteToken',
  'openingPrice',
  'assetAmount',
  'quoteAmount',
  'serviceBudget',
  'name',
  'symbol',
  'flowBudget',
  'minFee',
  'initialFee',
  'maxFee',
];
const logInterfaces = [
  'PoolManager',
  'MandateHook',
  'IssuerVault',
  'ServiceEscrow',
  'LaunchAsset',
  'OperatorRegistry',
].flatMap((name) => {
  try {
    return [new Interface(artifact(name).abi)];
  } catch {
    return [];
  }
});
logInterfaces.push(
  new Interface([
    'event MarketRegistered(bytes32 indexed poolId,address indexed issuer,address indexed vault,address hook)',
  ]),
);
function decodeFact(log) {
  for (const abi of logInterfaces) {
    let parsed;
    try {
      parsed = abi.parseLog(log);
    } catch {
      continue;
    }
    if (parsed)
      return {
        name: parsed.name,
        index: log.index,
        source: log.address,
        args: Object.fromEntries(
          parsed.fragment.inputs.map((param, i) => [param.name || String(i), parsed.args[i]]),
        ),
      };
  }
  return null;
}
const fields = (source, names) =>
  Object.fromEntries(names.filter((k) => source?.[k] !== undefined).map((k) => [k, source[k]]));

export function createDemoHost({ root, convex }) {
  const client = new ConvexHttpClient(convex.url);
  const ref = (name) => makeFunctionReference('demo:' + name);
  const query = (n, args) => client.query(ref(n), { key: convex.deskKey, ...args });
  const write = (n, args) => client.mutation(ref(n), { key: convex.deskKey, ...args });
  let moduleCache, runtime, publicProvider;
  const jobs = new Map(),
    locks = new Map(),
    sharedReads = new Map();
  async function serialized(key, fn) {
    const next = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
    locks.set(key, next);
    try {
      return await next;
    } finally {
      if (locks.get(key) === next) locks.delete(key);
    }
  }
  async function modules() {
    if (!moduleCache)
      moduleCache = Promise.all([import('./chain.mjs'), import('./live.mjs'), import('./forks.mjs')]).catch(
        (e) => {
          moduleCache = null;
          throw e;
        },
      );
    return moduleCache;
  }
  async function forks() {
    const [, , f] = await modules();
    return (runtime ??= await f.createForkManager({ dataDir: resolve(root, '.daiboon/meeting-forks') }));
  }
  async function live() {
    const [chain, deploy] = await modules();
    const manifestPath = resolve(root, 'demo-network/base-sepolia.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const provider = (publicProvider ??= deploy.baseSepoliaProvider());
    return { provider, manifest, manifestPath };
  }
  async function owned(session, id) {
    const record = (await query('forks', { session })).find((r) => r.instance === id);
    failUnless(record, 'This fork is unavailable in this browser. Open an existing fork or create one.');
    return record;
  }
  async function operate(session, env, persist, fn, marketId) {
    if (env === 'sepolia') {
      const run = async () => {
        const [ctx, issued] = await Promise.all([live(), query('markets', { environment: env })]);
        return fn({
          ...ctx,
          manifest: { ...ctx.manifest, markets: [...ctx.manifest.markets, ...issued.map((r) => r.entry)] },
        });
      };
      return persist ? serialized('live-write', run) : run();
    }
    await owned(session, env);
    const manager = await forks();
    await manager.resume(env);
    return manager.withFork(env, fn, { persist, marketId });
  }
  async function chainFor(ctx) {
    const [chain] = await modules();
    return chain.createDemoChain(ctx);
  }
  async function catalog(session) {
    const [, , f] = await modules(),
      owners = await query('forks', { session });
    const manager = await forks();
    const instances = await Promise.all(
      owners.map(async (o) => {
        const info = await manager.get(o.instance);
        return { ...publicFork(info), rpcPath: '/wallet-rpc/' + o.capability };
      }),
    );
    return { presets: f.forkNetworks(), instances };
  }
  function publicFork(info) {
    return {
      ...fields(info, [
        'id',
        'name',
        'label',
        'network',
        'mode',
        'chainId',
        'sourceChainId',
        'status',
        'pin',
        'roles',
        'createdAt',
      ]),
      markets: (info.markets ?? []).map((m) => fields(m, ['id', 'name', 'symbol', 'quoteSymbol'])),
    };
  }
  async function snapshot(session, env, role, wallet) {
    failUnless(roles.has(role), 'Choose an active workspace role.');
    const extra =
      env === 'sepolia'
        ? { label: 'Base Sepolia', chainId: 84532, mode: 'live' }
        : {
            ...publicFork(await (await forks()).get((await owned(session, env)).instance)),
            rpcPath: '/wallet-rpc/' + (await owned(session, env)).capability,
          };
    const read = () =>
      operate(session, env, false, async (ctx) => {
        const actor = wallet ? getAddress(wallet) : ctx.manifest.roles[role];
        const chain = await chainFor(ctx);
        const state = await chain.snapshot(actor);
        const { manifest } = ctx;
        return clean({
          actor,
          roles: manifest.roles,
          markets: state.markets,
          environment: { ...extra, id: env },
          state: fields(state, ['block', 'blockNumber', 'blockHash', 'timestamp', 'balances']),
          receipts: (manifest.receipts ?? []).map((r) =>
            fields(r, [
              'transactionHash',
              'hash',
              'blockNumber',
              'label',
              'market',
              'poolId',
              'role',
              'from',
              'to',
              'status',
              'gasUsed',
              'explorerUrl',
            ]),
          ),
        });
      });
    let pending;
    if (env === 'sepolia' && !wallet) {
      let cached = sharedReads.get(role);
      if (!cached || cached.until <= Date.now()) {
        cached = { until: Date.now() + 5000, value: read() };
        sharedReads.set(role, cached);
        cached.value.catch(() => {
          if (sharedReads.get(role) === cached) sharedReads.delete(role);
        });
      }
      pending = cached.value;
    } else pending = read();
    const [data, journal] = await Promise.all([pending, query('recent', { session, environment: env })]);
    return { ...data, journal };
  }
  function startJob(session, task) {
    const pending = [...jobs.values()].find((j) => j.session === session && j.status === 'working');
    if (pending) return { job: pending.id };
    for (const [id, j] of jobs)
      if (j.status !== 'working' && Date.now() - j.created > 3_600_000) jobs.delete(id);
    const job = { session, id: randomBytes(16).toString('hex'), created: Date.now(), status: 'working' };
    jobs.set(job.id, job);
    Promise.resolve()
      .then(task)
      .then(
        (result) => {
          Object.assign(job, { status: 'ready', result: clean(result) });
        },
        (e) => {
          Object.assign(job, { status: 'failed', message: presentError(e) });
        },
      );
    return { job: job.id };
  }
  async function prepare(session, b) {
    const { env, role, mode } = b;
    failUnless(
      roles.has(role) && ['demo', 'wallet'].includes(mode) && actions.has(b.action),
      'Unknown role or action.',
    );
    const request = fields(b, [
      'action',
      'market',
      'side',
      'direction',
      'amount',
      'minimumOut',
      'minOutput',
      'fee',
      'agreementId',
      'name',
      'symbol',
      'assetInventory',
      'quoteInventory',
      'serviceBudget',
      'flowBudget',
      'minFee',
      'initialFee',
      'maxFee',
      'provider',
      'operator',
      'standby',
      'recipient',
      'asset',
      'quote',
      'slippageBps',
      'requestedAmount',
      'originalMinimumOut',
      'token',
      'lower',
      'upper',
      'deployBps',
      'minReceive0',
      'minReceive1',
      'deadline',
    ]);
    return operate(
      session,
      env,
      false,
      async (ctx) => {
        request.actor = mode === 'demo' ? ctx.manifest.roles[role] : getAddress(b.wallet);
        if (b.previous) {
          const previous = await query('intent', { session, id: b.previous });
          failUnless(
            previous.stage === 'confirmed' &&
              previous.environment === env &&
              previous.mode === mode &&
              same(previous.request.market, request.market) &&
              same(previous.request.actor, request.actor) &&
              previous.request.action === request.action,
            'This previous step belongs to another operation.',
          );
          Object.assign(request, previous.request, {
            draft: previous.result?.draft ?? previous.result?.result?.draft ?? previous.request.draft,
          });
        }
        if (env === 'sepolia' && mode === 'demo') {
          const market = ctx.manifest.markets.find((m) => m.id === request.market);
          const allowedGuest =
            market &&
            !market.protected &&
            ['operator', 'standby'].includes(role) &&
            ['accept', 'fee', 'claim', 'liquidity'].includes(request.action) &&
            Number(request.deployBps ?? 8000) <= 8000;
          failUnless(
            (market?.protected && safeLive.has(request.action)) || allowedGuest,
            'Use your own issuer wallet or a personal fork for this action.',
          );
          const approved = new Set(
            Object.entries(ctx.manifest.roles)
              .filter(([k]) => roles.has(k))
              .map(([, v]) => String(v).toLowerCase()),
          );
          for (const k of ['provider', 'operator', 'standby', 'recipient'])
            if (request[k])
              failUnless(approved.has(String(request[k]).toLowerCase()), 'Select a prepared demo role.');
        }
        const chain = await chainFor(ctx);
        const prepared = clean(await chain.prepare(request));
        if (!prepared.transaction) return { prepared };
        const id = await write('prepare', {
          session,
          environment: env,
          request: clean(request),
          prepared,
          role,
          mode,
        });
        return { id, prepared };
      },
      request.market,
    );
  }
  async function submit(session, b) {
    return serialized('tx:' + b.id, async () => {
      const row = await query('intent', { session, id: b.id });
      if (row.stage === 'confirmed') return { stage: row.stage, result: row.result, hash: row.hash };
      if (row.stage === 'reverted') return { stage: row.stage, hash: row.hash, message: row.failure };
      const response = await operate(
        session,
        row.environment,
        true,
        async (ctx) => {
          const chain = await chainFor(ctx),
            p = ctx.provider;
          const tx = row.prepared.transaction,
            actor = row.request.actor,
            chainId = Number(ctx.manifest.chainId);
          let hash = row.hash,
            raw = row.raw;
          if (!hash) {
            if (row.mode === 'wallet') {
              failUnless(hashPattern.test(b.hash), 'Submit the hash from the connected wallet.');
              const seen = await p.getTransaction(b.hash);
              failUnless(
                seen,
                'Waiting for the wallet transaction to reach this network. Retry the same hash.',
              );
              failUnless(
                same(seen.from, actor) &&
                  same(seen.to ?? '', tx.to ?? '') &&
                  same(seen.data, tx.data) &&
                  seen.value === BigInt(tx.value ?? 0) &&
                  Number(seen.chainId) === chainId,
                'Wallet transaction differs from the reviewed action.',
              );
              hash = seen.hash;
              await write('submit', { session, id: b.id, hash, reserve: '0', limit: '0' });
            } else {
              failUnless(
                Date.now() - row.created < 300_000,
                'Review the action again. This preview expired.',
              );
              const [, deploy] = await modules();
              const signers = ctx.signers ?? (await deploy.readLiveSigners(p));
              const signer = signers[row.role];
              failUnless(signer && same(await signer.getAddress(), actor), 'Prepared role address changed.');
              const simulated = await p.call(tx); // Enforce the original calldata, minimum and current chain policy.
              failUnless(typeof simulated === 'string', 'The transaction could not be simulated.');
              const estimate = await p.estimateGas(tx);
              const populated = await signer.populateTransaction({
                ...tx,
                gasLimit: (estimate * 12n) / 10n + 10000n,
                nonce: await p.getTransactionCount(actor, 'pending'),
              });
              failUnless(Number(populated.chainId) === chainId, 'The signer is on the wrong network.');
              const cost =
                BigInt(populated.gasLimit) * BigInt(populated.maxFeePerGas ?? populated.gasPrice ?? 0n);
              const publicRun = row.environment === 'sepolia';
              if (publicRun)
                failUnless(
                  cost <= 200_000_000_000_000n,
                  'This action exceeds the shared test gas allowance.',
                );
              raw = await signer.signTransaction(populated);
              hash = keccak256(raw);
              await write('submit', {
                session,
                id: b.id,
                hash,
                raw,
                reserve: publicRun ? (cost + 10_000_000_000_000n).toString() : '0',
                limit: '3000000000000000',
              });
            }
          }
          let receipt = await p.getTransactionReceipt(hash);
          if (!receipt && raw && !(await p.getTransaction(hash))) {
            const sent = await p.broadcastTransaction(raw);
            failUnless(same(sent.hash, hash), 'Broadcast returned a different transaction hash.');
          }
          receipt ??= await p.waitForTransaction(hash, 1, 15_000).catch(() => null);
          if (!receipt) return { stage: 'submitted', hash, id: b.id };
          if (receipt.status !== 1) {
            return { stage: 'reverted', hash };
          }
          const result = clean(await chain.confirm(row.prepared, hash));
          if (ctx.registerIssued && result.market) await ctx.registerIssued(result.market, result.draft);
          return { stage: 'confirmed', hash, result, id: b.id };
        },
        row.request.market,
      );
      // Publish the journal result only after the fork checkpoint is durable.
      if (response.stage === 'confirmed') {
        await write('settle', { session, id: b.id, hash: response.hash, result: response.result });
        if (row.environment === 'sepolia') sharedReads.clear();
      }
      if (response.stage === 'reverted')
        await write('settle', {
          session,
          id: b.id,
          hash: response.hash,
          failure: 'The chain reverted the transaction.',
        });
      return response;
    });
  }
  async function dispatch(session, route, b) {
    switch (route) {
      case 'catalog':
        return catalog(session);
      case 'state':
        return snapshot(session, b.env ?? 'sepolia', b.role ?? 'issuer', b.wallet);
      case 'create-fork':
        return startJob(session, async () => {
          const info = await (await forks()).start(fields(b, forkOptions));
          await write('attach', { session, instance: info.id, capability: randomBytes(32).toString('hex') });
          return publicFork(info);
        });
      case 'job': {
        const j = jobs.get(b.job);
        failUnless(j?.session === session, 'Preparation job unavailable. Refresh the environment list.');
        return fields(j, ['status', 'message', 'result', 'created']);
      }
      case 'preview-market':
      case 'add-market': {
        if (route === 'preview-market' && !b.env)
          return clean(await (await forks()).previewNew(fields(b, forkOptions)));
        await owned(session, b.env);
        const m = await forks(),
          options = fields(b, forkOptions);
        return route === 'preview-market'
          ? clean(await m.preview(b.env, options))
          : startJob(session, async () => {
              const market = await m.deploy(b.env, options);
              return { id: b.env, marketId: market.id };
            });
      }
      case 'stop-fork':
      case 'resume-fork': {
        await owned(session, b.env);
        const m = await forks();
        if (route === 'stop-fork') {
          await m.stop(b.env);
          return { id: b.env, status: 'stopped' };
        }
        return startJob(session, async () => {
          await m.resume(b.env);
          return { id: b.env, status: 'ready' };
        });
      }
      case 'approve-fork-supplier': {
        await owned(session, b.env);
        return clean(
          await (
            await forks()
          ).approveSupplier(b.env, { marketId: b.market, address: getAddress(b.address) }),
        );
      }
      case 'fund-fork': {
        await owned(session, b.env);
        return clean(
          await (await forks()).fund(b.env, { marketId: b.market, address: getAddress(b.wallet) }),
        );
      }
      case 'quote':
        return operate(
          session,
          b.env,
          false,
          async (ctx) => {
            const chain = await chainFor(ctx);
            const actor = b.wallet ? getAddress(b.wallet) : ctx.manifest.roles.trader;
            const q = await chain.prepare({
              ...fields(b, [
                'market',
                'side',
                'direction',
                'amount',
                'minimumOut',
                'minOutput',
                'originalMinimumOut',
              ]),
              action: 'quote',
              actor,
            });
            return clean(q);
          },
          b.market,
        );
      case 'reference': {
        await owned(session, b.env);
        return clean(await (await forks()).reference(b.env, b.market, { side: b.side, amount: b.amount }));
      }
      case 'prepare':
        return prepare(session, b);
      case 'submit':
        return submit(session, b);
      case 'receipt':
        return operate(session, b.env, false, async (ctx) => {
          failUnless(hashPattern.test(b.hash), 'Supply a transaction hash.');
          const receipt = await ctx.provider.getTransactionReceipt(b.hash);
          failUnless(receipt, 'Receipt unavailable on this network.');
          const block = await ctx.provider.getBlock(receipt.blockNumber);
          return clean({
            canonical: block?.hash === receipt.blockHash,
            network: ctx.manifest.chainId,
            hash: receipt.hash,
            blockNumber: receipt.blockNumber,
            blockHash: receipt.blockHash,
            from: receipt.from,
            to: receipt.to,
            gasUsed: receipt.gasUsed,
            status: receipt.status,
            facts: receipt.logs.map(decodeFact).filter(Boolean),
            logs: receipt.logs.map((log) => ({
              address: log.address,
              index: log.index,
              topics: [...log.topics],
              data: log.data,
            })),
          });
        });
      default:
        error('Unknown demo operation.');
    }
  }
  async function walletRpc(capability, body) {
    failUnless(/^[a-f0-9]{64}$/.test(capability), 'Unknown fork endpoint.');
    const instance = await query('walletFork', { capability });
    failUnless(instance, 'Unknown fork endpoint.');
    const list = Array.isArray(body) ? body : [body];
    failUnless(list.length > 0 && list.length <= 40, 'Invalid JSON-RPC batch.');
    const manager = await forks();
    const replies = await Promise.all(
      list.map(async (call) => {
        const envelope = { jsonrpc: '2.0', id: call?.id ?? null };
        try {
          const method = call?.method;
          failUnless(
            walletMethods.has(method) && Array.isArray(call.params ?? []),
            'Unavailable wallet RPC method.',
          );
          return await manager.withFork(
            instance,
            async (ctx) => {
              if (method === 'eth_sendRawTransaction') {
                const tx = Transaction.from(call.params[0]);
                failUnless(
                  tx.isSigned() && Number(tx.chainId) === Number(ctx.manifest.chainId),
                  'Sign for this fork.',
                );
              }
              return { ...envelope, result: await ctx.provider.send(method, call.params ?? []) };
            },
            { persist: method === 'eth_sendRawTransaction' },
          );
        } catch (e) {
          return { ...envelope, error: { code: -32000, message: presentError(e) } };
        }
      }),
    );
    return Array.isArray(body) ? replies : replies[0];
  }
  return {
    dispatch,
    walletRpc,
    async close() {
      publicProvider?.destroy();
      if (runtime?.close) await runtime.close();
    },
  };
}
const walletMethods = new Set([
  'eth_chainId',
  'net_version',
  'eth_blockNumber',
  'eth_getBlockByNumber',
  'eth_getBlockByHash',
  'eth_getBalance',
  'eth_getCode',
  'eth_getTransactionCount',
  'eth_getTransactionByHash',
  'eth_getTransactionReceipt',
  'eth_call',
  'eth_estimateGas',
  'eth_gasPrice',
  'eth_maxPriorityFeePerGas',
  'eth_feeHistory',
  'eth_getLogs',
  'eth_sendRawTransaction',
  'web3_clientVersion',
  'eth_createAccessList',
]);

export function presentError(error) {
  const message =
    error?.shortMessage ??
    error?.data?.message ??
    error?.message ??
    'The demo could not finish this operation.';
  return String(message)
    .replace(/https?:\/\/[^\s)]+/gi, 'configured RPC')
    .replace(/0x[\da-f]{130,}/gi, '[transaction data]')
    .slice(0, 450);
}
