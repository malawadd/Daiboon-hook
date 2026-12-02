import {spawn} from 'node:child_process';
import {randomInt, randomUUID} from 'node:crypto';
import {mkdir, readFile, readdir, rename, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {
  FetchRequest, formatUnits, getAddress, HDNodeWallet, JsonRpcProvider, keccak256, parseEther, toQuantity,
} from '../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import {foundryBinary} from '../contracts/scripts/foundry-path.mjs';
import {forkNetworks, forkProfiles, previewForkMarket, provisionForkToken, quoteForkReference} from './fork-markets.mjs';
import {bind, evidence, equalAddress, verifyChain} from './primitives.mjs';

export {forkNetworks};

const forkIdPattern = /^(base|unichain)-[0-9a-f]{12}$/;
const localChainMin = 0x44410000;
const localChainEnd = 0x44420000;
const roles = ['deployer', 'issuer', 'operator', 'standby', 'trader'];
const providerOptions = {staticNetwork: true, cacheTimeout: -1, pollingInterval: 100, batchMaxCount: 1};
const nativeRoleFunding = parseEther('1000');
const nativeWalletFunding = parseEther('1');
const tokenBalanceMultiplier = 2n;

async function readRecord(filename, fallback) {
  try { return JSON.parse(await readFile(filename, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw error;
  }
}

async function saveRecord(filename, value) {
  const temporary = `${filename}.tmp`;
  await writeFile(temporary, JSON.stringify(value) + '\n', {mode: 0o600, flush: true});
  await rename(temporary, filename);
}

async function freePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  const {port} = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

function providerAt(rpc, chainId, timeout = 20000) {
  const connection = new FetchRequest(rpc);
  connection.timeout = timeout;
  return new JsonRpcProvider(connection, chainId, providerOptions);
}

function walletRoles(phrase, provider) {
  const wallet = HDNodeWallet.fromPhrase(phrase, undefined, "m/44'/60'/0'/0");
  return Object.fromEntries(roles.map((role, i) => [role, wallet.deriveChild(i).connect(provider ?? null)]));
}

function roleAddresses(signers) {
  return Object.fromEntries(Object.entries(signers).map(([role, wallet]) => [role, wallet.address]));
}

function assertPin(network, block) {
  if (Number(block?.number) !== network.pin.number || block.hash !== network.pin.hash) {
    throw new Error(`The RPC did not return the pinned ${network.name} block ${network.pin.number}.`);
  }
}

async function verifyArchive(archive, profile) {
  try {
    const [chain, block, managerCode] = await Promise.all([
      archive.send('eth_chainId', []),
      archive.send('eth_getBlockByNumber', [toQuantity(profile.pin.number), false]),
      archive.getCode(profile.manager, profile.pin.number),
    ]);
    if (Number(chain) !== profile.chainId || managerCode === '0x') throw new Error('Wrong chain or PoolManager.');
    assertPin(profile, block);
    return managerCode;
  } catch {
    throw new Error(`The ${profile.name} archive RPC must serve chain ${profile.chainId}, block ${profile.pin.number}, and the canonical PoolManager.`);
  }
}

async function terminate(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const done = new Promise(resolve => {
    child.once('exit', resolve);
    child.once('error', resolve);
  });
  child.kill();
  await Promise.race([done, delay(1500, undefined, {ref: false})]);
}

function publicMarket(row) {
  const entry = row.manifest.markets[0];
  const {router, lens, registry} = row.manifest.contracts;
  const contracts = {...entry.contracts, router, lens, registry};
  return {
    ...entry, router: router.address, lens: lens.address, registry: registry.address, contracts,
    baseToken: row.preview.asset, quoteToken: row.preview.quote, capital: row.preview.capital,
    preset: row.preview.preset, openingPrice: row.preview.price, priceSource: row.preview.priceSource,
    reference: row.preview.reference, funding: row.funding,
  };
}

export function createForkManager({
  dataDir = path.join(process.cwd(), '.daiboon', 'demo-forks'),
  anvil = process.env.DAIBOON_V14_ANVIL,
  archiveRpcs = {},
} = {}) {
  const root = path.resolve(dataDir);
  const active = new Map();
  const operations = new Map();
  let closed = false;

  function location(id) {
    if (typeof id !== 'string' || !forkIdPattern.test(id)) throw new Error('Choose a saved fork.');
    return path.join(root, id);
  }

  const metadataPath = id => path.join(location(id), 'fork.json');
  const checkpointPath = id => path.join(location(id), 'checkpoint.json');

  async function metadata(id) {
    const info = await readRecord(metadataPath(id), null);
    if (!info || info.id !== id || !Object.hasOwn(forkProfiles, info.network)) {
      throw new Error('The selected fork does not exist.');
    }
    if (!Number.isSafeInteger(info.chainId) || info.chainId < localChainMin || info.chainId >= localChainEnd) {
      throw new Error('The saved fork does not have a valid local signing chain ID.');
    }
    return info;
  }

  async function savedIds() {
    await mkdir(root, {recursive: true, mode: 0o700});
    return (await readdir(root, {withFileTypes: true}))
      .filter(item => item.isDirectory() && forkIdPattern.test(item.name)).map(item => item.name);
  }

  function serialize(id, operation, {allowClosed = false} = {}) {
    if (closed && !allowClosed) throw new Error('The fork service is shutting down.');
    const pending = operations.get(id) ?? Promise.resolve();
    const next = pending.catch(() => {}).then(operation);
    operations.set(id, next);
    const remove = () => { if (operations.get(id) === next) operations.delete(id); };
    next.then(remove, remove);
    return next;
  }

  function running(id) {
    location(id);
    const session = active.get(id);
    if (!session || session.child.exitCode !== null || session.child.signalCode !== null) {
      throw new Error('Resume this fork before using its local market.');
    }
    return session;
  }

  function archiveEndpoint(profile) {
    const envName = `DAIBOON_${profile.id.toUpperCase()}_FORK_RPC`;
    const forkUrl = archiveRpcs[profile.id] ?? process.env[envName] ?? profile.rpc;
    let target;
    try { target = new URL(forkUrl); }
    catch { throw new Error(`Configure a valid HTTPS archive URL with ${envName}.`); }
    if (target.protocol !== 'https:' || target.username || target.password) {
      throw new Error(`Configure an HTTPS archive URL with ${envName}.`);
    }
    return target.href;
  }

  function rowFor(session, marketId) {
    const row = session.rows.find(item => {
      const market = item.manifest.markets[0];
      return market.id === marketId || market.poolId === marketId || market.slug === marketId;
    });
    if (!row) throw new Error('Choose a market deployed on this fork.');
    return row;
  }

  function context(id, marketId) {
    const session = running(id);
    const {provider, rpc, signers, info, profile, rows} = session;
    const row = marketId ? rowFor(session, marketId) : rows[0];
    const manifest = {
      contracts: {manager: {artifact: 'PoolManager', address: profile.manager, codeHash: session.managerHash}},
      anchorBlock: profile.pin.number, anchorHash: profile.pin.hash,
      ...row?.manifest, schemaVersion: 1, mode: 'fork', chainId: info.chainId, manager: profile.manager,
      status: 'active', roles: info.roles, markets: (marketId ? [row] : rows).map(publicMarket),
      receipts: (marketId ? [row] : rows).flatMap(item => item.manifest.receipts.map(receipt=>({
        ...receipt, market:item.manifest.markets[0].id, poolId:item.manifest.markets[0].poolId,
      }))),
    };
    return {provider, signers, rpc, manifest, manifestPath: checkpointPath(id), chainId: info.chainId, info: publicInfo(session)};
  }

  function publicInfo({info, profile, rows, head, child}) {
    const ready = !!child && child.exitCode === null && child.signalCode === null;
    return {
      id: info.id, network: info.network, name: profile.name, label: info.label, mode: 'fork',
      status: ready ? 'ready' : 'stopped', running: ready, sourceChainId: profile.chainId,
      chainId: info.chainId, walletChainId: info.chainId, pin: {...profile.pin}, manager: profile.manager,
      createdAt: info.createdAt, roles: {...info.roles}, head: head ?? null, markets: rows.map(publicMarket),
    };
  }

  async function get(id) {
    if (active.has(id)) return publicInfo(active.get(id));
    const info = await metadata(id);
    const saved = await readRecord(checkpointPath(id), null);
    return publicInfo({info, profile: forkProfiles[info.network], rows: saved?.rows ?? [], head: saved?.head});
  }

  async function list() {
    const forks = await Promise.all((await savedIds()).map(get));
    return forks.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async function checkpoint(session) {
    const [state, head] = await Promise.all([
      session.provider.send('anvil_dumpState', []), session.provider.getBlock('latest'),
    ]);
    if (typeof state !== 'string' || !/^0x[0-9a-f]+$/i.test(state) || !head?.hash) {
      throw new Error('Anvil did not return a usable fork checkpoint.');
    }
    const identity = {number: head.number, hash: head.hash};
    await saveRecord(checkpointPath(session.info.id), {
      schemaVersion: 1, forkId: session.info.id, chainId: session.info.chainId, pinHash: session.profile.pin.hash,
      state, head: identity, rows: session.rows,
    });
    session.head = identity;
  }

  async function launch(id) {
    if (active.has(id)) return get(id);
    const info = await metadata(id);
    const profile = forkProfiles[info.network];
    const target = archiveEndpoint(profile);
    const saved = await readRecord(checkpointPath(id), null);
    const archive = providerAt(target, profile.chainId);
    let child, provider;
    try {
      const managerCode = await verifyArchive(archive, profile);
      const port = await freePort();
      const rpc = `http://127.0.0.1:${port}`;
      const binary = anvil ?? foundryBinary('anvil');
      child = spawn(binary, [
        '--host', '127.0.0.1', '--port', String(port), '--chain-id', String(info.chainId),
        '--network', 'optimism', '--fork-url', target, '--fork-block-number', String(profile.pin.number),
        '--accounts', '0', '--silent',
      ], {stdio: 'ignore', windowsHide: true});
      let launchError;
      child.on('error', error => { launchError = error; });
      let ready = false;
      for (let attempt = 0; attempt < 120 && !ready; attempt++) {
        if (launchError || child.exitCode !== null || child.signalCode !== null) break;
        try {
          const response = await fetch(rpc, {method: 'POST', headers: {'content-type': 'application/json'},
            body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: []}),
            signal: AbortSignal.timeout(600)});
          ready = Number((await response.json()).result) === info.chainId;
        } catch { /* Wait for the loopback listener. */ }
        if (!ready) await delay(200);
      }
      if (!ready) throw new Error(`Local Anvil could not start the ${profile.name} fork.`);
      provider = providerAt(rpc, info.chainId);
      const [client, localPin, localManager] = await Promise.all([
        provider.send('web3_clientVersion', []),
        provider.send('eth_getBlockByNumber', [toQuantity(profile.pin.number), false]),
        provider.getCode(profile.manager),
      ]);
      assertPin(profile, localPin);
      if (!String(client).toLowerCase().includes('anvil') || localManager !== managerCode) {
        throw new Error('The local node does not match the expected Anvil fork and canonical PoolManager.');
      }
      const signers = walletRoles(info.phrase, provider);
      if (JSON.stringify(roleAddresses(signers)) !== JSON.stringify(info.roles)) throw new Error('The saved fork wallet identities changed.');
      const session = {info, profile, provider, archive, child, rpc, signers, managerHash: keccak256(managerCode),
        rows: saved?.rows ?? [], head: saved?.head};
      if (saved) {
        if (saved.schemaVersion !== 1 || (saved.forkId && (
          saved.forkId !== id || saved.chainId !== info.chainId || saved.pinHash !== profile.pin.hash
        ))) throw new Error('The saved checkpoint belongs to a different fork.');
        if (await provider.send('anvil_loadState', [saved.state]) !== true) throw new Error('Anvil rejected the saved fork checkpoint.');
        const head = await provider.getBlock('latest');
        if (head?.hash !== saved.head.hash || head.number !== saved.head.number) {
          throw new Error('The restored fork block does not match its checkpoint.');
        }
      } else {
        for (const wallet of Object.values(signers)) {
          await provider.send('anvil_setBalance', [wallet.address, toQuantity(nativeRoleFunding)]);
        }
        await checkpoint(session);
      }
      active.set(id, session);
      child.once('exit', () => {
        if (active.get(id) === session) active.delete(id);
        provider.destroy();
        archive.destroy();
      });
      return publicInfo(session);
    } catch (error) {
      provider?.destroy();
      archive.destroy();
      if (child) await terminate(child);
      throw error;
    }
  }

  function resume(id) {
    location(id);
    return serialize(id, () => launch(id));
  }

  async function newFork(request) {
    const profile = Object.hasOwn(forkProfiles, request.network) ? forkProfiles[request.network] : null;
    if (!profile) throw new Error('Choose a Base or Unichain fork.');
    const label = String(request.label ?? '').trim() || `${profile.name} rehearsal`;
    if (label.length > 70 || /[\p{C}\p{Zl}\p{Zp}]/u.test(label)) {
      throw new Error('Use a fork label between 1 and 70 characters.');
    }
    const id = await serialize('new-fork', async () => {
      const ids = await savedIds();
      const existing = new Set((await Promise.all(ids.map(metadata))).map(info => info.chainId));
      if (existing.size >= localChainEnd - localChainMin) throw new Error('The local fork chain ID range is full.');
      let chainId;
      do { chainId = randomInt(localChainMin, localChainEnd); } while (existing.has(chainId));
      const forkId = `${profile.id}-${randomUUID().slice(0, 8)}${randomUUID().slice(0, 4)}`;
      const phrase = HDNodeWallet.createRandom().mnemonic.phrase;
      const info = {schemaVersion: 1, id: forkId, network: profile.id, label, chainId, phrase,
        createdAt: new Date().toISOString(), roles: roleAddresses(walletRoles(phrase))};
      await mkdir(location(forkId), {mode: 0o700});
      await saveRecord(metadataPath(forkId), info);
      return forkId;
    });
    await resume(id);
    try {
      if (request.preset || request.presetId || request.baseToken || request.quoteToken || request.market) {
        await deploy(id, request.market ?? request);
      }
    } catch (error) {
      await stop(id).catch(() => {});
      throw error;
    }
    return get(id);
  }

  async function withFork(id, operation, {persist = false, marketId} = {}) {
    location(id);
    return serialize(id, async () => {
      const session = running(id);
      if (!persist) return operation(context(id, marketId));
      const snapshot = await session.provider.send('evm_snapshot', []);
      const previous = session.rows.slice();
      try {
        const result = await operation({...context(id, marketId), registerIssued: (market, draft) => registerIssued(session, market, draft)});
        await checkpoint(session);
        return result;
      } catch (error) {
        session.rows = previous;
        const reverted = await session.provider.send('evm_revert', [snapshot]).catch(() => false);
        if (reverted !== true) {
          active.delete(id);
          await terminate(session.child);
          throw new Error('The fork was stopped. Resume its last saved checkpoint before retrying the operation.');
        }
        throw error;
      }
    });
  }

  async function registerIssued(session, entry, draft) {
    const existing = session.rows.find(row => row.manifest.markets[0].id === entry.id);
    if (existing) return publicMarket(existing);
    const source = rowFor(session, entry.sourceMarket);
    const {provider, info} = session;
    if (!entry.testAsset || entry.testQuote || entry.id !== entry.poolId || !equalAddress(source.preview.quote.address, entry.quote)) {
      throw new Error('The new issue does not match its selected fork market and quote token.');
    }
    if (!Array.isArray(draft?.receipts) || draft.receipts.length !== 5 || new Set(draft.receipts).size !== 5) {
      throw new Error('The fork issue must have five independently confirmed transaction steps.');
    }
    const labels = ['Issue finite test asset', 'Deploy market hook', 'Deploy issuer vault', 'Deploy service escrow', 'Register issuer policy'];
    const receipts = await Promise.all(draft.receipts.map(async (hash, i) => {
      const receipt = await provider.getTransactionReceipt(hash);
      if (receipt?.status !== 1 || !equalAddress(receipt.from, entry.issuer)
        || (await provider.getBlock(receipt.blockNumber))?.hash !== receipt.blockHash) {
        throw new Error('A fork issuance step has no matching canonical receipt.');
      }
      return {...evidence(receipt, {label: labels[i], role: 'issuer', chainId: info.chainId}), market: entry.id, poolId: entry.poolId};
    }));
    const {config} = entry;
    const asset = {address: getAddress(entry.asset), symbol: entry.symbol, decimals: entry.assetDecimals};
    const quote = source.preview.quote;
    const preview = {
      preset: null, asset, quote, price: entry.openingPrice ?? '1', priceSource: 'issuer-configured',
      reference: null, newAsset: true, assetInventory: config.assetInventory, quoteInventory: config.quoteInventory,
      serviceBudget: config.serviceBudget, flowBudget: config.flowBudget,
      capital: {
        asset: formatUnits(config.assetInventory, asset.decimals), quote: formatUnits(config.quoteInventory, quote.decimals),
        service: formatUnits(config.serviceBudget, quote.decimals), flowBudget: formatUnits(config.flowBudget, quote.decimals),
        totalQuote: formatUnits(BigInt(config.quoteInventory) + BigInt(config.serviceBudget), quote.decimals),
      },
    };
    const row = {manifest: {...source.manifest, markets: [entry], receipts}, preview, funding: []};
    session.rows.push(row);
    return publicMarket(row);
  }

  function preview(id, request) {
    const session = running(id);
    return previewForkMarket(session.archive, session.profile, request);
  }

  async function previewNew(request) {
    const profile = Object.hasOwn(forkProfiles, request.network) ? forkProfiles[request.network] : null;
    if (!profile) throw new Error('Choose a Base or Unichain fork.');
    const archive = providerAt(archiveEndpoint(profile), profile.chainId);
    try {
      await verifyArchive(archive, profile);
      return await previewForkMarket(archive, profile, request);
    } finally { archive.destroy(); }
  }

  async function advanceClock(provider, timestamp) {
    await provider.send('evm_setNextBlockTimestamp', [timestamp]);
    await provider.send('evm_mine', []);
  }

  async function deploy(id, request) {
    const market = await preview(id, request);
    return withFork(id, async ({provider, chainId, signers}) => {
      const session = running(id);
      const {profile} = session;
      const manifestPath = path.join(location(id), `deployment-${randomUUID()}.json`);
      const funding = [];
      const {deployDemo} = await import('./deploy.mjs');
      const deploymentSymbol = /^[A-Za-z][A-Za-z0-9]{1,11}$/.test(market.symbol) ? market.symbol : 'ASSET';
      const manifest = await deployDemo({
        provider, chainId, signers, manager: profile.manager, manifestPath, mode: 'fork',
        market: {...market, symbol: deploymentSymbol},
        advanceClock: timestamp => advanceClock(provider, timestamp),
        provisionInventory: async ({roles: localRoles}) => {
          const assetInventory = BigInt(market.assetInventory);
          const quoteInventory = BigInt(market.quoteInventory);
          const planned = [
            [market.asset, localRoles.issuer, assetInventory],
            [market.quote, localRoles.issuer, quoteInventory + BigInt(market.serviceBudget)],
            [market.asset, localRoles.trader, assetInventory * tokenBalanceMultiplier],
            [market.quote, localRoles.trader, quoteInventory * tokenBalanceMultiplier],
          ];
          for (const [token, wallet, amount] of planned) funding.push(await provisionForkToken(provider, token, wallet, amount));
        },
      });
      const entry = manifest.markets[0];
      entry.id = entry.poolId;
      entry.symbol = market.symbol;
      const row = {manifest, preview: market, funding};
      session.rows.push(row);
      return publicMarket(row);
    }, {persist: true});
  }

  function reference(id, marketId, request) {
    const session = running(id);
    const {preview} = rowFor(session, marketId);
    if (preview.newAsset) throw new Error('This asset was issued on the fork and has no public reference at the source block.');
    return quoteForkReference(session.archive, session.profile, preview, request);
  }

  function fund(id, {market, marketId = market, address, account = address} = {}) {
    let recipient;
    try { recipient = getAddress(account); }
    catch { throw new Error('Enter a valid wallet address for fork funding.'); }
    if (BigInt(recipient) < 65536n) throw new Error('Use a regular wallet address for fork funding.');
    return withFork(id, async ({provider}) => {
      const session = running(id);
      const {preview: terms, manifest} = rowFor(session, marketId);
      const market = manifest.markets[0];
      if (await provider.getCode(recipient) !== '0x') throw new Error('Fork funding is available to wallet accounts.');
      const nativeBefore = await provider.getBalance(recipient);
      if (nativeBefore < nativeWalletFunding) {
        await provider.send('anvil_setBalance', [recipient, toQuantity(nativeWalletFunding)]);
      }
      const balances = [];
      if (!terms.newAsset) {
        balances.push(await provisionForkToken(provider, terms.asset, recipient, BigInt(terms.assetInventory) / 10n || 1n));
      }
      const quoteAmount = terms.newAsset && equalAddress(market.issuer, recipient)
        ? BigInt(terms.quoteInventory) + BigInt(terms.serviceBudget) : BigInt(terms.quoteInventory) / 10n || 1n;
      balances.push(await provisionForkToken(provider, terms.quote, recipient, quoteAmount));
      return {address: recipient, market: marketId, balances, native: (await provider.getBalance(recipient)).toString(), mode: 'fork'};
    }, {persist: true, marketId});
  }

  function approveSupplier(id, {marketId, address} = {}) {
    let supplier;
    try { supplier = getAddress(address); }
    catch { throw new Error('Enter a valid supplier wallet address.'); }
    if (BigInt(supplier) === 0n) throw new Error('Use a nonzero supplier wallet address.');
    return withFork(id, async ({provider, chainId, signers}) => {
      const session = running(id);
      const row = rowFor(session, marketId);
      const definition = row.manifest.contracts.registry;
      const market = row.manifest.markets[0];
      await verifyChain(provider, chainId, 'fork', session.profile.manager);
      assertPin(session.profile, await provider.send('eth_getBlockByNumber', [toQuantity(session.profile.pin.number), false]));
      const registry = bind(signers.deployer, 'OperatorRegistry', definition.address);
      const [runtime, curator, alreadyApproved] = await Promise.all([
        provider.getCode(registry.target), registry.curator(), registry.approved(supplier),
      ]);
      if (runtime === '0x' || keccak256(runtime) !== definition.codeHash || !equalAddress(curator, signers.deployer.address)) {
        throw new Error('The selected market registry does not match this fork’s deployment and curator.');
      }

      let receipt;
      if (alreadyApproved) {
        const approvals = await registry.queryFilter(registry.filters.OperatorApproval(supplier), definition.blockNumber);
        const approval = approvals.at(-1);
        if (approval?.args.approved) receipt = await provider.getTransactionReceipt(approval.transactionHash);
      } else {
        const transaction = await registry.setApproved(supplier, true);
        receipt = await transaction.wait();
      }
      const confirmed = receipt?.status === 1 && equalAddress(receipt.from, signers.deployer.address)
        && equalAddress(receipt.to, registry.target)
        && (await provider.getBlock(receipt.blockNumber))?.hash === receipt.blockHash;
      const matchingLog = confirmed && receipt.logs.some(log => {
        if (!equalAddress(log.address, registry.target)) return false;
        const decoded = registry.interface.parseLog(log);
        return decoded?.name === 'OperatorApproval' && equalAddress(decoded.args.operator, supplier) && decoded.args.approved;
      });
      if (!matchingLog || !await registry.approved(supplier)) {
        throw new Error('The supplier approval has no matching canonical registry receipt.');
      }
      if (!row.manifest.receipts.some(item => item.transactionHash === receipt.hash)) {
        const approval = {
          ...evidence(receipt, {label: 'Approve a supplier in the fork registry', role: 'deployer', chainId}),
          market: market.id, poolId: market.poolId, supplier,
        };
        session.rows[session.rows.indexOf(row)] = {
          ...row, manifest: {...row.manifest, receipts: [...row.manifest.receipts, approval]},
        };
      }
      return {address: supplier, marketId: market.id, registry: registry.target, approved: true,
        receiptHash: receipt.hash, alreadyApproved};
    }, {persist: true, marketId});
  }

  function stop(id) {
    location(id);
    return serialize(id, async () => {
      const session = active.get(id);
      if (!session) return get(id);
      try { await checkpoint(session); }
      finally {
        active.delete(id);
        await terminate(session.child);
        session.provider.destroy();
        session.archive.destroy();
      }
      return get(id);
    }, {allowClosed: true});
  }

  async function close() {
    closed = true;
    await Promise.allSettled(operations.values());
    const outcomes = await Promise.allSettled([...active.keys()].map(stop));
    const failures = outcomes.filter(item => item.status === 'rejected');
    if (failures.length) throw new AggregateError(failures.map(item => item.reason), 'A fork could not save its final checkpoint.');
  }

  return {
    networks: forkNetworks, get, list, start: newFork, resume, stop, close, context, withFork, preview, previewNew, deploy, reference, fund,
    approveSupplier,
    market: (id, marketId) => publicMarket(rowFor(running(id), marketId)),
  };
}
