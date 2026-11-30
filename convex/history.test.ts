import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import { api } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/!(*.test.*)*.*s');
const desk = { key: 'desk-key'.repeat(5), workspace: 'desk' };
const worker = { key: 'worker-key'.repeat(5), workspace: 'desk' };
const marketId = '1'.repeat(32);
const txHash = '0x' + '2'.repeat(64);
const blockHash = '0x' + '3'.repeat(64);
const wallet = '0x' + '4'.repeat(40);
const at = 1_797_000_000_000;
const blockNumber = 7;
const event = {
  key: 'tx:' + txHash, revision: 1, at, txHash, block: blockNumber,
  kind: 'compensation', label: 'Provider paid', description: 'Provider received 19 dUSD.', status: 'retained',
  relationships: [{ id: 'wallet:' + wallet, label: 'Operator wallet', role: 'recipient' }],
  evidence: [{ label: 'Receipt', href: '/desk/activity?tx=' + txHash }, { label: 'Transfer', logIndex: 4 }],
  amounts: [{ label: 'Payment', raw: '19000000', decimals: 6, symbol: 'dUSD' }],
};
const checkpoint = { at, revision: 1, label: 'Provider obligations', value: '19', unit: 'dUSD', metric: 'service.due', blockHash, blockNumber };

describe('Commission history receipt verification', () => {
  beforeEach(() => {
    vi.stubEnv('DAIBOON_DESK_KEY', desk.key);
    vi.stubEnv('DAIBOON_WORKER_KEY', worker.key);
  });
  afterEach(() => vi.unstubAllEnvs());

  it('retains a short obligation peak when a denser measure in the same market is sampled', async () => {
    const t = convexTest(schema, modules);
    const dense = Array.from({length:170}, (_,i) => ({...checkpoint, at:at+i*1000,revision:i+1,metric:'reserve'}));
    const sparse = ['16','44','0'].map((value,i) => ({...checkpoint,at:at+1000+i,revision:i+1,value}));
    await t.mutation(api.history.ingest,{...worker,marketId,label:'Desk',status:'active',latestRevision:170,
      indexedRevision:170,events:[],checkpoints:[...dense,...sparse]});
    const {markets} = await t.query(api.history.overview,{...desk,marketIds:[marketId],from:at,to:at+169000});
    expect(markets[0].checkpoints.filter(p=>p.metric==='service.due').map(p=>p.value)).toEqual(['16','44','0']);
    expect(markets[0].checkpoints.filter(p=>p.metric==='reserve').length).toBeLessThanOrEqual(36);
  });

  it('withdraws unproven transfers and checkpoints across roles and restores them on verification', async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.workspace.bootstrap, desk);
    const index = { ...worker, marketId };
    await t.mutation(api.indexer.observe, { ...index, revision: 1, title: 'Test market', issuer: 'issuer', status: 'active', snapshot: {} });
    const record = (verification: 'canonical' | 'mismatch' | 'unverified') => t.mutation(api.indexer.recordReceiptBatch, { ...index,
      receipts: [{ revision: 1, transactionHash: txHash, blockHash, blockNumber, verification, receipt: {},
        logs: [0,4].map(logIndex => ({logIndex, address: wallet, topics: [], data: '0x'})) }] });
    const supplier = 'desk:supplier:' + wallet;
    const ingest = (workspace: string) => t.mutation(api.history.ingest, { ...index, workspace, verificationWorkspace: 'desk',
      label: 'Test market', status: 'active', latestRevision: 1, indexedRevision: 1,
      events: [event], checkpoints: workspace === 'desk' ? [checkpoint] : [] });
    const detail = (workspace: string) => t.query(api.history.event, { ...desk, workspace, marketId, event: event.key });
    const overview = async (workspace: string) => (await t.query(api.history.overview, { ...desk, workspace, marketIds: [marketId] })).markets[0];

    // The supplier projection can commit independently before the issuer backfill or receipt index.
    await ingest(supplier);
    await expect(detail(supplier)).resolves.toMatchObject({ event: { status: 'unavailable', amounts: [] } });
    await record('canonical');
    await ingest('desk');
    const proof = (workspace: string, logIndex: number) => t.query(api.history.proof, {
      ...desk, workspace, marketId, receiptWorkspace: 'desk', event: event.key, logIndex, restricted: workspace !== 'desk',
    });
    await expect(proof('desk',0)).resolves.toMatchObject({verification:'canonical',selectedLog:{logIndex:0}});
    await expect(proof(supplier,0)).resolves.toBeNull();
    await expect(proof(supplier,4)).resolves.toMatchObject({selectedLog:{logIndex:4},logs:[{logIndex:4}]});
    await expect(proof('desk',5)).resolves.toBeNull();
    const outside = await t.query(api.history.overview,{...desk,marketIds:[marketId],from:at+1,to:at+10});
    expect(outside.markets[0].series.every(bucket => bucket.status === 'unavailable' && bucket.receipts === 0)).toBe(true);
    await expect(detail(supplier)).resolves.toMatchObject({ event: { status: 'canonical', amounts: event.amounts } });
    await expect(overview('desk')).resolves.toMatchObject({ receipts: 1, totals: { compensation: 1 }, checkpoints: [{ value: '19' }] });
    await record('mismatch');
    await record('mismatch');
    await expect(proof('desk',0)).resolves.toBeNull();
    await ingest('desk');
    await ingest(supplier);
    await expect(t.query(api.indexer.cursor, index)).resolves.toMatchObject({ recheck: [{ transactionHash: txHash, revision: 1 }] });
    await expect(detail('desk')).resolves.toMatchObject({ event: { status: 'mismatch', kind: 'unknown', amounts: [], relationships: [],
      evidence: [{ label: 'Retained receipt record' }] } });
    await expect(detail(supplier)).resolves.toMatchObject({ event: { status: 'mismatch', kind: 'unknown', amounts: [] } });
    await expect(overview('desk')).resolves.toMatchObject({ receipts: 0, totals: { compensation: 0, unknown: 1 },
      checkpoints: [], relationships: [], coverage: { status: 'unavailable' } });
    await record('unverified');
    await expect(detail(supplier)).resolves.toMatchObject({ event: { status: 'unavailable', amounts: [] } });
    await record('canonical');
    await expect(detail(supplier)).resolves.toMatchObject({ event: { status: 'canonical', kind: 'compensation', amounts: event.amounts } });
    await expect(overview('desk')).resolves.toMatchObject({ receipts: 1, totals: { compensation: 1, unknown: 0 },
      checkpoints: [{ value: '19' }], coverage: { status: 'complete' } });
  });
});
