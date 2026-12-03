import { setTimeout as delay } from 'node:timers/promises';

const port = Number(process.env.DAIBOON_DASHBOARD_PORT || 5193);
const endpoint = new URL(`http://127.0.0.1:${port}/api/dashboard?atlas=1&view=operations`);

async function request(command) {
  const options = { signal: AbortSignal.timeout(command?.action==='publish'?180_000:25_000) };
  if (command) Object.assign(options, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(command) });
  const response = await fetch(endpoint, options);
  const value = await response.json().catch(() => null);
  if (!response.ok || !value) throw new Error(value?.error ?? `Dashboard returned HTTP ${response.status}.`);
  return value;
}

async function waitForDraft(id) {
  while (true) {
    await delay(2000);
    const status = await request();
    const edition = status.editions.find(item => item.id === id);
    if (!edition) throw new Error(`Edition ${id} has no saved status.`);
    if (edition.status === 'failed') throw new Error(edition.error ?? `Edition ${id} failed. Run resume ${id} to retry.`);
    if (['draft', 'published'].includes(edition.status)) return edition;
    if (edition.status === 'building' && status.running !== id) throw new Error(`Edition ${id} was interrupted. Run resume ${id} to continue.`);
  }
}

async function main([action = 'status', ...args]) {
  if (action === 'status') return request();
  if (['help', '--help', '-h'].includes(action)) {
    console.log('Usage: npm run atlas -- status | build [UTC cutoff] [--from edition] [--detach] | review edition [--detach] | resume edition [--detach] | publish edition');
    return null;
  }
  const detached = args.includes('--detach');
  const from = args.indexOf('--from');
  const snapshot = from >= 0 ? args[from + 1] : action === 'build' ? undefined : args[0];
  const cutoff = action === 'build' && args[0] && !args[0].startsWith('--') ? args[0] : undefined;
  if (!['build', 'review','resume', 'publish'].includes(action) || action !== 'build' && !snapshot || from >= 0 && (!snapshot || action !== 'build')) {
    throw new Error('Run npm run atlas -- help for edition commands.');
  }
  const { edition } = await request({ action, cutoff, snapshot });
  if (!edition || detached || action === 'publish') return edition;
  console.log(`Edition ${edition.id} is building.`);
  return waitForDraft(edition.id);
}

try {
  const result = await main(process.argv.slice(2));
  if (result) console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.cause?.code === 'ECONNREFUSED' ? 'Start the local dashboard with npm run dashboard.' : error.message);
  process.exitCode = 1;
}
