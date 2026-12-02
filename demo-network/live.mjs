import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { formatEther, JsonRpcProvider, Wallet } from '../commissioning-runtime/vendor/ethers-6.16.0.mjs';
import { check, LIVE_CHAIN_ID, LIVE_MANAGER, readJson, ROLE_NAMES, saveJson } from './primitives.mjs';
import { deployDemo, forecastLiveDeployment } from './deploy.mjs';

export const LIVE_RPC = 'https://sepolia.base.org';
export const LIVE_MANIFEST_PATH = fileURLToPath(new URL('./base-sepolia.json', import.meta.url));
const privatePath = fileURLToPath(new URL('../.daiboon/demo-network/', import.meta.url));
const liveRolesPath = resolve(privatePath, 'base-sepolia-roles.key');
const pendingPath = resolve(privatePath, 'base-sepolia-pending.key');

export function baseSepoliaProvider(rpc = process.env.DAIBOON_BASE_SEPOLIA_RPC || LIVE_RPC) {
  const endpoint = new URL(rpc);
  check(endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password && !endpoint.hash, 'Configure an HTTPS Base Sepolia RPC.');
  return new JsonRpcProvider(endpoint.href, LIVE_CHAIN_ID, { staticNetwork: true, cacheTimeout: -1, batchMaxCount: 1, pollingInterval: 1250 });
}

function deploymentWallet(provider) {
  let secret = process.env.WALLET_SECRET;
  if (!secret && typeof process.loadEnvFile === 'function') {
    try { process.loadEnvFile(fileURLToPath(new URL('../.env.local', import.meta.url))); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    secret = process.env.WALLET_SECRET;
  }
  check(secret, 'Configure the authorized deployment signer in .env.local.');
  try {
    const value = secret.trim();
    return value.includes(' ') ? Wallet.fromPhrase(value, provider) : new Wallet(value, provider);
  } catch {
    throw new Error('WALLET_SECRET does not identify a usable deployment signer.');
  }
}

function encryptionKey(passphrase, salt) {
  check(typeof passphrase === 'string' && passphrase.length >= 32, 'The keystore unlock secret must contain at least 32 characters.');
  return Buffer.from(hkdfSync('sha256', passphrase, salt, 'daiboon-base-sepolia-demo-roles/v1', 32));
}

function encryptKeys(keys, passphrase) {
  const salt = randomBytes(32), iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(passphrase, salt), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(keys), 'utf8'), cipher.final()]);
  return { version: 1, salt: salt.toString('hex'), iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), ciphertext: ciphertext.toString('hex') };
}

function decryptKeys(record, passphrase) {
  try {
    check(record.version === 1, 'Unknown role keystore version.');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(passphrase, Buffer.from(record.salt, 'hex')), Buffer.from(record.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(record.tag, 'hex'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(record.ciphertext, 'hex')), decipher.final()]).toString('utf8'));
  } catch {
    throw new Error('The private Base Sepolia role keystore could not be unlocked.');
  }
}

async function roleWallets(provider, passphrase, filename, create = false) {
  let record = await readJson(filename, true);
  if (!record && create) {
    check(!await readJson(LIVE_MANIFEST_PATH, true), 'Restore the original private roles before resuming an existing deployment.');
    record = encryptKeys(Object.fromEntries(ROLE_NAMES.map(role => [role, Wallet.createRandom().privateKey])), passphrase);
    await saveJson(filename, record);
  }
  check(record, 'The private Base Sepolia role keystore is missing.');
  const keys = decryptKeys(record, passphrase);
  return Object.fromEntries(ROLE_NAMES.map(role => [role, new Wallet(keys[role], provider)]));
}

/** The web server can unlock the four demo accounts without loading the deployer. */
export async function readLiveSigners(provider, {
  secret = process.env.DAIBOON_DEMO_ROLE_KEYSTORE_SECRET,
  path = process.env.DAIBOON_DEMO_ROLE_KEYSTORE_PATH || liveRolesPath,
} = {}) {
  if (!secret && path === liveRolesPath) {
    const localKeyFile = await readJson(resolve(privatePath, 'local-role-unlock.key'), true);
    secret = localKeyFile?.secret;
  }
  return roleWallets(provider, secret, path);
}

async function setupRoles(provider) {
  let secret = process.env.DAIBOON_DEMO_ROLE_KEYSTORE_SECRET;
  if (!secret) {
    const filename = resolve(privatePath, 'local-role-unlock.key');
    const previous = await readJson(filename, true);
    secret = previous?.secret ?? randomBytes(32).toString('hex');
    if (!previous) await saveJson(filename, { secret });
  }
  return roleWallets(provider, secret, process.env.DAIBOON_DEMO_ROLE_KEYSTORE_PATH || liveRolesPath, true);
}

async function main() {
  const broadcast = process.argv.includes('--broadcast');
  const unknownArgument = process.argv.slice(2).find(arg => arg !== '--broadcast');
  check(!unknownArgument, 'Use only --broadcast to authorize the configured Base Sepolia deployment.');
  const provider = baseSepoliaProvider();
  let lock;
  const lockPath = resolve(privatePath, 'live-deploy.lock');
  try {
    const deployer = deploymentWallet(provider);
    const existing = await readJson(LIVE_MANIFEST_PATH, true);
    if (!existing) {
      const forecast = await forecastLiveDeployment(provider, deployer.address, LIVE_MANAGER);
      console.log(`Base Sepolia signer ${deployer.address} has ${formatEther(forecast.balance)} test ETH. Funding and gas envelope ${formatEther(forecast.forecast)} test ETH.`);
    }
    if (!broadcast) return;
    await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
    lock = await open(lockPath, 'wx', 0o600).catch(error => {
      if (error.code === 'EEXIST') throw new Error('A deployment process lock exists. Confirm that process stopped before removing the stale lock.');
      throw error;
    });
    await lock.writeFile(String(process.pid));
    const signers = { deployer, ...await setupRoles(provider) };
    const { issuerMarketBuild } = await import('../contracts/scripts/issuer-market.mjs');
    const record = await deployDemo({ provider, signers, chainId: LIVE_CHAIN_ID, manager: LIVE_MANAGER,
      manifestPath: LIVE_MANIFEST_PATH, pendingPath, mode: 'live', issuerFactoryBuild: issuerMarketBuild });
    console.log(`Base Sepolia ${record.status} market ${record.markets[0].poolId} with ${record.receipts.length} confirmed transactions. Manifest ${LIVE_MANIFEST_PATH}`);
  } finally {
    if (lock) {
      await lock.close();
      await unlink(lockPath);
    }
    provider.destroy();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    // RPC exceptions can include an endpoint, signed packet and transaction calldata.
    const safe = error.constructor === Error && !error.code ? error.message : (error.shortMessage || error.code || 'Deployment RPC failed');
    console.error(safe.replace(/https?:\/\/\S+/g, '[RPC endpoint]').replace(/0x[\da-f]{130,}/gi, '[transaction data]'));
    process.exitCode = 1;
  });
}
