import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm,writeFile } from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {ConvexHttpClient} from 'convex/browser';
import {getFunctionName,makeFunctionReference} from 'convex/server';
import {nativeEvidenceStore} from '../atlas/blob-store.mjs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureCatalog, contentHash } from '../atlas/edition-capture.mjs';
import { createAtlasService } from '../atlas/edition.mjs';
import {publishedReadClient,registerEvidence} from '../atlas/published-reader.mjs';
import { buildParts, familyRelationships, filterCatalog, summarizeCatalog } from '../atlas/edition-model.mjs';
import { claimFingerprint, verifyReview } from '../atlas/review.mjs';
import { runtimeBlobPath, runtimeLedgerName, saveRuntimeOriginal } from '../atlas/runtime-originals.mjs';
import { reportedQueueName } from '../atlas/reported-queue.mjs';
import { openDashboardStore } from '../store.mjs';
import { startLocalConvex } from '../../worker/start-local.mjs';

const cutoff = '2026-11-25T12:00:00.000Z';
const seconds = Date.parse(cutoff) / 1000;
const range = { from: seconds - 60, to: seconds + 60 };
const address = index => '0x' + index.toString(16).padStart(40, '0');
const hook = (index, chainId = 8453) => ({ chainId, address: address(index), name: `Hook ${index}`, family: 'Example family',
  categoryId: 'execution', pools: 2, attached: true, activeDays: 2, swaps: 3, evidenceCount: 1, firstSeen: seconds - 1 });
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

async function checkNativePacks(backend,legacyHash){
  const key=backend.workerKey;
  const client=()=>new ConvexHttpClient(backend.url,{logger:false});
  const api=client();
  const query=(name,args)=>api.query(makeFunctionReference('atlasFiles:'+name),{key,...args});
  const save=(files,progress)=>nativeEvidenceStore(client(),key).save(files,undefined,progress);
  const store=nativeEvidenceStore(api,key);
  const receipts=new Map();
  for(let index=0;receipts.size<260;index++){
    const bytes=Buffer.from(JSON.stringify({receipt:index,amountRaw:'9083270319670116735260749'}));
    const hash=digest(bytes);
    if(hash.startsWith('8d'))receipts.set(hash,{bytes});
  }
  const entries=[...receipts];
  const first=new Map(entries.slice(0,50)),second=new Map(entries.slice(25,90));
  const overlappingLegacy=new Map([entries[70]]);
  const [firstCount,secondCount,legacyCount]=await Promise.all([
    save(first),save(second),nativeEvidenceStore(client(),key,{pack:false}).save(overlappingLegacy),
  ]);
  assert.equal(firstCount,first.size);
  assert.equal(secondCount,second.size);
  assert.equal(legacyCount,overlappingLegacy.size);
  assert.equal(await save(receipts),receipts.size);
  const progress=[];
  assert.equal(await save(new Map(entries.map(([hash])=>[hash,{}])),(...counts)=>progress.push(counts)),receipts.size);
  assert.deepEqual(progress,[[receipts.size,receipts.size]]);
  assert.deepEqual(await api.mutation(makeFunctionReference('atlasFiles:prepare'),{key,hashes:entries.slice(0,6).map(([hash])=>hash)}),[]);

  const hashes=[];
  let after=null;
  do{
    const page=await query('inventory',{after});
    hashes.push(...page.hashes);
    after=page.next;
  }while(after!==null);
  assert.deepEqual(hashes,[legacyHash,...receipts.keys()].sort());
  const firstLocation=await query('locateOriginal',{sha:entries[0][0]});
  const neighbor=await query('locateOriginal',{sha:entries[1][0]});
  const legacy=await query('locateOriginal',{sha:legacyHash});
  assert.equal(firstLocation.url,neighbor.url);
  assert.notEqual(firstLocation.offset,neighbor.offset);
  assert.equal(legacy.offset,undefined);
  assert.deepEqual(await store.bytes(entries[0][0]),entries[0][1].bytes);
  assert.deepEqual(await store.bytes(entries.at(-1)[0]),entries.at(-1)[1].bytes);
  const wrongIndex=nativeEvidenceStore({query:async()=>neighbor},key);
  await assert.rejects(wrongIndex.bytes(entries[0][0]),/different evidence digest/);
  const badOffset=nativeEvidenceStore({query:async()=>({...neighbor,offset:-1})},key);
  await assert.rejects(badOffset.bytes(entries[1][0]),/invalid evidence location/);

  const good=Buffer.from('An unindexed original'),bad=Buffer.from('An altered original');
  const falseHash=digest(Buffer.from('A different original'));
  const concatenate=Uint8Array.from(Buffer.concat([good,bad])).buffer;
  await assert.rejects(api.mutation(makeFunctionReference('atlasFiles:savePack'),{key,data:concatenate,members:[
    {sha:digest(good),bytes:good.length},{sha:falseHash,bytes:bad.length},
  ]}),/pack member digest disagrees/);
  assert.equal(await store.bytes(digest(good)),null);
  assert.equal(await store.bytes(falseHash),null);
  const failedProgress=[];
  await assert.rejects(save(new Map([[falseHash,{bytes:bad}]]),(...counts)=>failedProgress.push(counts)),/differs from its edition digest/);
  assert.deepEqual(failedProgress,[[0,1]]);

  const raw=Buffer.from(' { "amountRaw": "9083270319670116735260749", "logs": [] }\n');
  const clean=Buffer.from(JSON.stringify(JSON.parse(raw))),cleanHash=digest(clean);
  const empty=Buffer.alloc(0),emptyHash=digest(empty);
  await save(new Map([[cleanHash,{bytes:raw,json:true}],[emptyHash,{bytes:empty}]]));
  assert.deepEqual(await store.bytes(cleanHash),clean);
  assert.deepEqual(await store.bytes(emptyHash),empty);

  const pages=[Buffer.alloc(650*1024,53),Buffer.alloc(650*1024,75)];
  await save(new Map(pages.map(bytes=>[digest(bytes),{bytes}])));
  const locations=await Promise.all(pages.map(bytes=>query('locateOriginal',{sha:digest(bytes)})));
  assert.equal(locations[0].url,locations[1].url);
  for(const bytes of pages)assert.deepEqual(await store.bytes(digest(bytes)),bytes);
  const large=Buffer.alloc(800*1024,195),largeHash=digest(large);
  await save(new Map([[largeHash,{bytes:large}]]));
  assert.equal((await query('locateOriginal',{sha:largeHash})).offset,undefined);
  assert.deepEqual(await store.bytes(largeHash),large);
  return entries[0];
}

test('catalog capture retries a changed projection and retains every unique local row', async () => {
  const hooks = Array.from({ length: 121 }, (_, index) => hook(index + 1));
  let beginning = 0;
  const capture = await captureCatalog(async params => {
    assert.equal(params.get('scope'), 'all');
    const offset = Number(params.get('cursor') ?? 0);
    if (!offset) beginning++;
    return { range, asOf: seconds, projectionAsOf: seconds + (beginning === 1 && offset ? 1 : 0), total: hooks.length,
      hooks: hooks.slice(offset, offset + 100), nextCursor: offset === 0 ? '100' : null };
  }, { cutoff: cutoff.slice(0, 10) });
  assert.equal(beginning, 2);
  assert.equal(capture.total, hooks.length);
  assert.equal(capture.inventoryHash, contentHash(hooks));
  assert.deepEqual(capture.hooks, hooks);
});

test('frozen dossiers keep pending reviews, enforce the cutoff on samples, and filter on dossier dimensions', async () => {
  const hooks = [hook(1), hook(1, 1)];
  const catalog = { hooks, range, cutoff, capturedAt: cutoff, asOf: seconds, inventoryHash: contentHash(hooks) };
  const pool = { chainId: 8453, id: 'retained-log', timestamp: seconds - 1, blockNumber: 2, blockHash: 'before' };
  const later = { chainId: 8453, id: 'later-log', timestamp: seconds + 10, blockNumber: 3, blockHash: 'after' };
  const details = { details: { [`8453/${address(1)}`]: { pools: [pool, later] } } };
  const buildDossier = (row, _evidence, { localProfile }) => ({ id: `${row.chainId}:${row.address}`, deployment: row,
    dimensions: { feeMechanisms: ['Callback fee'] },
    provenance: [{ id: 'runtime', kind: 'rpc' }], review: { status: 'pending-independent-review', required: true },
    claims: [], cases: [], observed: localProfile?.pools?.length ?? 0 });
  const options = { cutoff, boundaries: new Map([[8453, { status: 'finalized', number: 2, hash: 'before' }]]) };
  const parts = [];
  for await (const part of buildParts(catalog, details, buildDossier, options)) parts.push(...part);
  const rows = parts.map(part => part.summary);
  assert.deepEqual(parts[0].detail.pools.map(item => item.id), ['retained-log']);
  assert(parts[0].evidence.some(item => item.id === `provenance:8453:${address(1)}:runtime`));
  assert(!parts[0].evidence.some(item => item.id === 'later-log'));
  assert.equal(summarizeCatalog(catalog, rows).counts.pending, 2);
  assert.equal(rows[0].reviewRequired, true);
  assert.equal(rows[0].deployment.chainId, 8453);
  assert.deepEqual(rows[0].deployment.dimensions.feeMechanisms, ['Callback fee']);
  assert.equal(filterCatalog(rows, new URLSearchParams({ mechanism: 'feeMechanisms:callback fee' }), 8453).length, 1);
  assert.equal(filterCatalog(rows, new URLSearchParams({ mechanism: 'feeMechanisms:LP fee' }), null).length, 0);
  assert(familyRelationships(rows, rows[0].id).edges.some(edge => edge.type === 'same-address'));
});

test('native editions preserve the unpublished draft and manual publication across a restart', { timeout: 180_000 }, async () => {
  const temp = await realpath(tmpdir());
  const dataDir = await mkdtemp(join(temp, 'atlas-edition-test-'));
  const cwd = fileURLToPath(new URL('../../', import.meta.url));
  const env = { ...process.env, DAIBOON_DASHBOARD_DATA_DIR: dataDir, DAIBOON_DASHBOARD_CONVEX_PORT: '0' };
  const instant = new Date(Date.now() - 86_400_000).toISOString();
  const asOf = Math.floor(Date.parse(instant) / 1000);
  const row = hook(1);
  const originalRuntime=Buffer.from('6001600055','hex');
  const observation={status:'observed',codeSize:originalRuntime.length,
    bytecodeSha256:createHash('sha256').update(originalRuntime).digest('hex'),blockNumber:18,blockHash:'0x'+'a'.repeat(64)};
  const atlasRoot=join(dataDir,'atlas');
  const external = { name: 'UniHooks', url: 'https://unihooks.com/api', reportedTotal: 54,
    reportedTotalAt: asOf - 3600, collected: 3, fetchedAt: asOf + 30 };
  const report = (address, chainId, asOf, name) => ({ chainId, chain: chainId === 8453 ? 'base' : 'ethereum', address, name, asOf,
    reportedPools: 0, firstSeenAt: asOf - 60, url: `https://unihooks.com/hook/${chainId}/${address}` });
  const inAtlas = report(row.address, row.chainId, asOf, 'Primary hook');
  const externalOnly = report(row.address, 1, asOf - 10, 'Second-chain hook');
  const newer = report(address(3), row.chainId, asOf + 30, 'Later registry observation');
  let useReview = false, sourceReads = 0, backend, store;
  const sourceRead = async params => {
    sourceReads++;
    switch (params.get('view')) {
      case 'directory': return { hooks: [row], nextCursor: null, total: 1, asOf, projectionAsOf: asOf, range };
      case 'hook': return { hook: row, asOf, pools: [], facts: [], recent: [] };
      case 'overview': return { asOf, totals: { hooks: 1 } };
      case 'coverage': return { asOf, chains: [], external };
      default: throw new Error('Unexpected source read in the edition test.');
    }
  };
  const loadResearch = async () => ({ buildDossier: catalog => ({ id: `${catalog.chainId}:${catalog.address}`, deployment: catalog,
    cases: [{ id: 'fixture-case', blockNumber: 1 }], provenance: [], claims: [{ id: 'fixture-claim',caseIds:['fixture-case'] }],
    state:{runtime:observation},
    review: { status: 'pending-independent-review', required: false } }) });
  const loadReview = async (_directory, dossier) => {
    if (!useReview) return null;
    const roles = Object.fromEntries(['engineering', 'economics', 'reviewer'].map(role => [role, {
      model: 'gpt-6.2-sol', effort: 'high', agent: 'synthetic-fixture-' + role, finding: 'Synthetic review fixture',
    }]));
    return verifyReview(dossier, { id: dossier.id, fingerprint: claimFingerprint(dossier), roles, reviewedAt: instant,
      decisions: [{ claimId: 'fixture-claim', challenge: 'Check fixture', verdict: 'accepted', reason: 'Fixture matched', proofIds: ['fixture-case'] }],
      limit: 'Synthetic data only', coverage:{verdict:'bounded-gap',reason:'The only receipt fixture is attributed explicitly.'} });
  };
  const connect = () => startLocalConvex({ cwd, env, project: 'dashboard' });
  const blobs=()=>nativeEvidenceStore(new ConvexHttpClient(backend.url,{logger:false}),backend.workerKey);
  const service = () => createAtlasService({ dataDir, convex: backend, store, sourceRead, loadResearch, loadReview, blobStore:blobs(),usePublishedPackets:true });
  const get = (app, view, args = {}) => app.read(new URLSearchParams({ view, ...args }));
  try {
    backend = await connect();
    store = await openDashboardStore(backend.url, backend.workerKey, { prepareProjection: false });
    await store.putReported([inAtlas, externalOnly, newer], external);
    const bytes=Buffer.from('contract ArchivedHook {}\n');
    const sha=createHash('sha256').update(bytes).digest('hex'),path=join(dataDir,'test-source.sol');
    await writeFile(path,bytes);
    const files=new Map([[sha,{path}]]);
    await nativeEvidenceStore(new ConvexHttpClient(backend.url,{logger:false}),backend.workerKey,{pack:false}).save(files);
    await blobs().save(files);
    assert.deepEqual(await blobs().bytes(sha),bytes);
    const [packedHash,packed]=await checkNativePacks(backend,sha);
    let app = service();
    const original = await app.command({ action: 'build', cutoff: instant });
    await app.close();
    const draft = (await get(app, 'operations')).latest;
    assert.equal(draft.status, 'draft', draft.error);
    assert.equal(draft.publication.eligible, false);
    assert.equal(draft.runtimeOriginals.available,0);
    const registry = { scope: 'reported', snapshot: draft.id };
    const queue = await get(app, 'directory', { ...registry, limit: '1' });
    assert.equal(queue.total, 2);
    assert.equal(queue.registry.snapshotted, 2);
    assert.equal(queue.registry.overlap, 1);
    assert.equal(queue.registry.externalOnly, 1);
    assert.equal(queue.registry.remaining, 52);
    assert.equal(queue.registry.excludedLaterVersions, 1);
    assert.deepEqual(queue.external, external);
    assert.deepEqual(queue.hooks[0].external, externalOnly);
    assert.equal(queue.hooks[0].inPrimaryCohort, false);
    const next = await get(app, 'directory', { ...registry, cursor: queue.nextCursor, limit: '1' });
    assert.deepEqual(next.hooks[0].external, inAtlas);
    assert.equal(next.hooks[0].inPrimaryCohort, true);
    const search = await get(app, 'directory', { ...registry, q: 'second-CHAIN', chain: '1' });
    assert.deepEqual(search.hooks[0].external, externalOnly);
    await assert.rejects(get(app, 'directory', { ...registry, cursor: queue.nextCursor, chain: '1' }), { status: 400 });
    const profile = { chain: '1', address: externalOnly.address };
    const saved = await get(app, 'directory', { ...registry, ...profile });
    assert.equal(saved.registryReport.inPrimaryCohort, false);
    assert.deepEqual(saved.registryReport.external, externalOnly);
    await assert.rejects(get(app, 'hook', { snapshot: draft.id, ...profile }), { status: 404 });
    await store.putReported([{ ...externalOnly, name: 'Updated external profile', asOf: asOf + 60 }], { fetchedAt: asOf + 60 });
    assert.equal((await get(app, 'overview')).edition, null);
    await assert.rejects(app.command({ action: 'publish', snapshot: draft.id }), { status: 409 });

    const readsBeforeRevision = sourceReads;
    useReview = true;
    await saveRuntimeOriginal(atlasRoot,`${row.chainId}:${row.address}`,observation,originalRuntime,{
      method:'pinned-block',endpoint:'https://example.com',retrievedBlockNumber:observation.blockNumber,retrievedBlockHash:observation.blockHash,
    });
    const revised = await app.command({ action: 'build', snapshot: draft.id });
    await app.close();
    assert.equal(sourceReads, readsBeforeRevision);
    const accepted = (await get(app, 'operations')).latest;
    assert.equal(accepted.status, 'draft', accepted.error);
    assert.equal(accepted.publication.ready, 1);
    assert.equal(accepted.runtimeOriginals.available,1);
    assert.equal(accepted.inventoryHash, draft.inventoryHash);
    const refreshed=await app.command({action:'review',snapshot:accepted.id});
    await app.close();
    const exactReview=(await get(app,'operations')).latest;
    assert.equal(exactReview.id,refreshed.edition.id);
    assert.equal(exactReview.status,'draft',exactReview.error);
    assert.equal(exactReview.publication.ready,1);
    assert.equal(exactReview.inventoryHash,accepted.inventoryHash);
    const nativeReader=new ConvexHttpClient(backend.url,{logger:false});
    const nativeEdition=id=>nativeReader.query(makeFunctionReference('atlas:get'),{key:backend.workerKey,id});
    const parentNative=await nativeEdition(accepted.id),reviewNative=await nativeEdition(exactReview.id);
    assert.equal(reviewNative.evidenceEdition,parentNative.evidenceEdition??parentNative.id);
    const locator=await nativeReader.query(makeFunctionReference('atlas:item'),{key:backend.workerKey,id:exactReview.id,
      kind:'evidence',item:'fixture-case',bucket:contentHash('fixture-case').slice(0,2)});
    assert.equal(locator.atlasEvidencePacket.edition,reviewNative.evidenceEdition);
    assert.equal((await get(app,'evidence',{snapshot:exactReview.id,id:'fixture-case'})).evidence.id,'fixture-case');
    const reviewedQueue = await get(app, 'directory', { ...registry, snapshot: exactReview.id, ...profile });
    assert.deepEqual(reviewedQueue.registryReport.external, externalOnly);
    assert.equal(reviewedQueue.registry.digest, queue.registry.digest);
    assert.equal(sourceReads,readsBeforeRevision);
    assert.equal((await get(app, 'evidence', { snapshot: accepted.id, id: 'fixture-case' })).evidence.id, 'fixture-case');
    await app.command({ action: 'publish', snapshot: revised.edition.id });

    const reads=[];
    const cached=createAtlasService({dataDir,convex:backend,usePublishedPackets:true,client:{query(ref,args){
      reads.push(getFunctionName(ref));
      return nativeReader.query(ref,args);
    }}});
    assert.equal((await get(cached,'evidence',{snapshot:revised.edition.id,id:'fixture-case'})).evidence.id,'fixture-case');
    assert.equal(reads.includes('atlas:get'),true);
    assert.equal(reads.includes('atlas:item'),false);

    await backend.stop();
    store.storage.stop();
    const boot=createAtlasService({dataDir,client:await publishedReadClient(atlasRoot)});
    assert.equal((await get(boot,'overview')).edition.id,revised.edition.id);
    assert.deepEqual((await get(boot, 'directory', { scope: 'reported', ...profile })).registryReport.external, externalOnly);
    assert.equal((await get(boot,'hook',{chain:String(row.chainId),address:row.address})).dossier.review.status,'reviewed');
    assert.equal((await get(boot,'evidence',{id:'fixture-case'})).evidence.id,'fixture-case');
    await assert.rejects(get(boot,'hook',{chain:String(row.chainId),address:row.address,snapshot:original.edition.id}),{status:404});
    const bootIndex=join(atlasRoot,'editions',revised.edition.id,'publication-read-index.json');
    const originalIndex=await readFile(bootIndex);
    await writeFile(bootIndex,JSON.stringify({...JSON.parse(originalIndex),buckets:{}}));
    await assert.rejects(publishedReadClient(atlasRoot),/does not match/);
    await writeFile(bootIndex,originalIndex);
    await writeFile(join(atlasRoot,'editions',revised.edition.id,'part-0.json'),'[]');
    const packet=locator.atlasEvidencePacket;
    await writeFile(join(atlasRoot,'editions',packet.edition,'evidence-'+packet.sequence+'.json'),'{}');
    await rm(runtimeBlobPath(atlasRoot,observation.bytecodeSha256));
    await rm(join(atlasRoot,'editions',revised.edition.id,runtimeLedgerName));
    await rm(join(atlasRoot,'editions',revised.edition.id,`${reportedQueueName}.json`));
    backend = await connect();
    app = service();
    const restored = await get(app, 'operations');
    assert.deepEqual(await blobs().bytes(sha),bytes);
    assert.deepEqual(await blobs().bytes(packedHash),packed.bytes);
    assert.equal(restored.published.id, revised.edition.id);
    assert.equal((await get(app,'evidence',{id:'fixture-case'})).evidence.id,'fixture-case');
    const restoredQueue = await get(app, 'directory', { scope: 'reported', ...profile });
    assert.deepEqual(restoredQueue.registryReport.external, externalOnly);
    assert.equal(restoredQueue.registry.digest, queue.registry.digest);
    const args = { chain: String(row.chainId), address: row.address };
    assert.equal((await get(app, 'hook', args)).dossier.review.status, 'reviewed');
    assert.equal((await get(app, 'hook', args)).runtimeOriginal.sha,observation.bytecodeSha256);
    const coords={...args,sha:observation.bytecodeSha256};
    assert.equal((await get(app,'runtime',coords)).hex,'0x'+originalRuntime.toString('hex'));
    await assert.rejects(get(app,'runtime',{...coords,sha}),{status:404});
    await assert.rejects(get(app,'runtime',{...coords,snapshot:original.edition.id}),{status:404});
    assert.equal((await get(app, 'hook', { ...args, snapshot: original.edition.id })).dossier.review.status, 'pending-independent-review');
    assert.equal(sourceReads, readsBeforeRevision);
  } finally {
    store?.storage.stop();
    await backend?.stop();
    const checked = await realpath(dataDir);
    if (dirname(checked) === temp && basename(checked).startsWith('atlas-edition-test-')) await rm(checked, { recursive: true, force: true });
  }
});
test('a citation reused across deployments must resolve to the same evidence',()=>{
  const originals=new Map();
  const proof={id:'same-transfer',amountRaw:'12',logIndex:16};
  assert.equal(registerEvidence(originals,proof),true);
  assert.equal(registerEvidence(originals,{...proof}),false);
  assert.throws(()=>registerEvidence(originals,{...proof,amountRaw:'13'}),/Conflicting evidence/);
});

