import { mutationGeneric, queryGeneric } from 'convex/server';
import { v } from 'convex/values';
import { authorizeStorage } from './storageWrites.js';
import { storedOriginal } from './atlasFiles.js';

const editor = { key: v.string(), id: v.string() };
const rowById = (ctx, table, id) => ctx.db.query(table).withIndex('id', q => q.eq('id', id)).unique();
const editionRow = (ctx, id) => rowById(ctx, 'atlasEditions', id);
const editionItem = (ctx, table, edition, id) => ctx.db.query(table)
  .withIndex('editionId', q => q.eq('edition', edition).eq('id', id)).unique();
const editionParts = (ctx, edition, after) => ctx.db.query('atlasParts')
  .withIndex('editionSequence', q => q.eq('edition', edition).gt('sequence', after));

async function requireBuild(ctx, id) {
  const row = await editionRow(ctx, id);
  if (!row || row.status !== 'building') throw new Error('This edition is not building.');
  return row;
}

async function readable(ctx, id) {
  const row = await editionRow(ctx, id);
  return row?.status === 'draft' || row?.status === 'published';
}

export const inventory = queryGeneric({
  args: { key: v.string(), compact: v.optional(v.boolean()) },
  handler: async (ctx, { key, compact }) => {
    authorizeStorage(key);
    const [editions, pointer] = await Promise.all([
      ctx.db.query('atlasEditions').order('desc').take(120), rowById(ctx, 'atlasPointer', 'published'),
    ]);
    const published = pointer ? editions.find(row => row.id === pointer.edition) ?? await editionRow(ctx, pointer.edition) : null;
    // Most reads only use edition metadata for the date selector. Dossier-part
    // digests can number in the thousands and belong to a single-edition read.
    function metadata(row) {
      if (!compact || !row?.manifest) return row;
      const {capturedAt,inventoryHash,hash,counts,scope,publication,runtimeOriginals} = row.manifest;
      return {...row,manifest:{capturedAt,inventoryHash,hash,counts,scope,publication,
        ...(runtimeOriginals?{runtimeOriginals}:{}),gapCount:row.manifest.gaps?.length??0}};
    }
    return { editions: editions.map(metadata), published: metadata(published) };
  },
});

export const get = queryGeneric({
  args: editor,
  handler: (ctx, { key, id }) => {
    authorizeStorage(key);
    return editionRow(ctx, id);
  },
});

export const begin = mutationGeneric({
  args: { ...editor, cutoff: v.string(), createdAt: v.string(), seed: v.optional(v.string()),reviewsOnly:v.optional(v.boolean()) },
  handler: async (ctx, { key, id, cutoff, createdAt, seed,reviewsOnly }) => {
    authorizeStorage(key);
    const [previous, inProgress] = await Promise.all([editionRow(ctx, id),
      ctx.db.query('atlasEditions').withIndex('status', q => q.eq('status', 'building')).first()]);
    if (inProgress && inProgress.id !== id) throw new Error(`Edition ${inProgress.id} is already building.`);
    if (previous) {
      if (previous.cutoff !== cutoff || !['building', 'failed'].includes(previous.status)) throw new Error('This edition cannot be rebuilt.');
      if (previous.status === 'failed') await ctx.db.patch(previous._id, { status: 'building', lastError: undefined });
      return;
    }
    await ctx.db.insert('atlasEditions', { id, cutoff, createdAt, ...(seed ? { seed } : {}),...(reviewsOnly?{reviewsOnly:true}:{}), status: 'building', progress: { batches: 0, hooks: 0 } });
  },
});

export const freeze = mutationGeneric({
  args: { ...editor, manifest: v.any(), context: v.any() },
  handler: async (ctx, { key, id, manifest, context }) => {
    authorizeStorage(key);
    const row = await requireBuild(ctx, id);
    if (row.manifest) {
      if (row.manifest.hash !== manifest.hash) throw new Error('The edition inputs are already frozen.');
      return;
    }
    if (manifest.cutoff !== row.cutoff || !Number.isSafeInteger(manifest.batches) || manifest.batches < 0 ||
      !Number.isSafeInteger(manifest.counts.hooks) || manifest.counts.hooks < 0) throw new Error('Invalid edition manifest.');
    await ctx.db.patch(row._id, { manifest });
    await ctx.db.insert('atlasContext', { id, value: context });
  },
});

export const append = mutationGeneric({
  args: { ...editor, sequence: v.number(), hash: v.string(), items: v.array(v.any()), storedPart:v.optional(v.boolean()) },
  handler: async (ctx, { key, id, sequence, hash, items, storedPart }) => {
    authorizeStorage(key);
    const row = await requireBuild(ctx, id);
    if (row.manifest?.batchHashes[sequence] !== hash || items.length > 45 || !items.length) throw new Error('This edition batch does not match its manifest.');
    if (sequence < row.progress.batches) return;
    if (sequence !== row.progress.batches) throw new Error('Write edition batches in manifest order.');
    if(storedPart&&!await storedOriginal(ctx,hash))
      throw Error('Save the original dossier packet before indexing its deployments.');
    await Promise.all(items.map(async ({ summary, detail }) => {
      const family = summary.family?.trim().toLowerCase();
      await ctx.db.insert('atlasHooks', { edition: id, id: summary.id, address: summary.address, ...(family ? { family } : {}), summary,
        value:storedPart?{atlasPart:sequence}:detail });
    }));
    await ctx.db.insert('atlasParts', { edition: id, sequence, hash, rows: items.map(item => item.summary) });
    await ctx.db.patch(row._id, { progress: { batches: sequence + 1, hooks: row.progress.hooks + items.length } });
  },
});

export const fileProgress = mutationGeneric({
  args: { ...editor, files:v.number(),totalFiles:v.number() },
  handler: async(ctx,{key,id,files,totalFiles})=>{
    authorizeStorage(key);
    const row=await requireBuild(ctx,id);
    if(!Number.isSafeInteger(files)||!Number.isSafeInteger(totalFiles)||files<0||totalFiles<files)throw Error('Invalid file progress');
    await ctx.db.patch(row._id,{progress:{...row.progress,phase:'files',files,totalFiles}});
  },
});

export const prepareEvidence = mutationGeneric({
  args: { ...editor, hashes: v.array(v.string()) },
  handler: async (ctx, { key, id, hashes }) => {
    authorizeStorage(key);
    const row=await requireBuild(ctx,id);
    const current = await rowById(ctx, 'atlasEvidenceIndexes', id);
    if (current) {
      if (JSON.stringify(current.hashes) !== JSON.stringify(hashes)) throw new Error('This edition evidence index is already frozen.');
      return current.offset;
    }
    let offset=0;
    if(row.seed){
      const parent=await editionRow(ctx,row.seed);
      const saved=await rowById(ctx,'atlasEvidenceIndexes',row.seed);
      if(parent&&['published','draft'].includes(parent.status)&&saved?.offset===hashes.length&&
        saved.hashes.length===hashes.length&&hashes.every((hash,i)=>saved.hashes[i]===hash)){
        offset=hashes.length;
        await ctx.db.patch(row._id,{evidenceEdition:parent.evidenceEdition??row.seed});
      }
    }
    await ctx.db.insert('atlasEvidenceIndexes', { id, hashes, offset });
    return offset;
  },
});

export const appendEvidence = mutationGeneric({
  args: { ...editor, sequence: v.number(), hash: v.string(), bucket: v.string(), records: v.array(v.any()), ids:v.optional(v.array(v.string())) },
  handler: async (ctx, { key, id, sequence, hash, bucket, records, ids }) => {
    authorizeStorage(key);
    await requireBuild(ctx, id);
    const index = await rowById(ctx, 'atlasEvidenceIndexes', id);
    if (index?.hashes[sequence] !== hash) throw new Error('This evidence part does not match the frozen index.');
    if (sequence < index.offset) return;
    if (sequence !== index.offset) throw new Error('Write edition evidence in index order.');
    if(ids && (records.length || !ids.length || !await storedOriginal(ctx,hash)))
      throw Error('Save the original evidence packet before indexing its records.');
    await ctx.db.insert('atlasEvidenceParts', { edition: id, bucket, records,...(ids?{packet:{sequence,hash,ids}}:{}) });
    await ctx.db.patch(index._id, { offset: sequence + 1 });
  },
});

export const complete = mutationGeneric({
  args: { ...editor, completedAt: v.string() },
  handler: async (ctx, { key, id, completedAt }) => {
    authorizeStorage(key);
    const row = await requireBuild(ctx, id);
    const evidence = await rowById(ctx, 'atlasEvidenceIndexes', id);
    if (!row.manifest || row.manifest.batches !== row.progress.batches || row.manifest.counts.hooks !== row.progress.hooks) {
      throw new Error('This edition is missing frozen records.');
    }
    if (!evidence || evidence.offset !== evidence.hashes.length) throw new Error('This edition is missing frozen evidence.');
    await ctx.db.patch(row._id, { status: 'draft', completedAt });
  },
});

export const fail = mutationGeneric({
  args: { ...editor, message: v.string() },
  handler: async (ctx, { key, id, message }) => {
    authorizeStorage(key);
    const row = await editionRow(ctx, id);
    if (row?.status === 'building') await ctx.db.patch(row._id, { status: 'failed', lastError: message });
  },
});

export const publish = mutationGeneric({
  args: { ...editor, publishedAt: v.string() },
  handler: async (ctx, { key, id, publishedAt }) => {
    authorizeStorage(key);
    const [row, pointer] = await Promise.all([editionRow(ctx, id), rowById(ctx, 'atlasPointer', 'published')]);
    const counts = row?.manifest?.counts, publication = row?.manifest?.publication;
    if (!row || !['draft', 'published'].includes(row.status) || !publication?.eligible || counts.hooks < 1 ||
      publication.required !== counts.hooks || publication.ready !== counts.hooks || counts.reviewed !== counts.hooks) {
      throw new Error('Build and independently review a complete draft before publishing.');
    }
    if (row.status === 'draft') await ctx.db.patch(row._id, { status: 'published', publishedAt });
    if (!pointer) await ctx.db.insert('atlasPointer', { id: 'published', edition: id });
    else if (pointer.edition !== id) await ctx.db.patch(pointer._id, { edition: id });
  },
});

export const directory = queryGeneric({
  args: { ...editor, after: v.number() },
  handler: async (ctx, { key, id, after }) => {
    authorizeStorage(key);
    if (!await readable(ctx, id)) return null;
    const parts = await editionParts(ctx, id, after).take(12);
    return { rows: parts.flatMap(part => part.rows), next: parts.length === 12 ? parts.at(-1).sequence : null };
  },
});

export const context = queryGeneric({
  args: editor,
  handler: async (ctx, { key, id }) => {
    authorizeStorage(key);
    return await readable(ctx, id) ? (await rowById(ctx, 'atlasContext', id))?.value ?? null : null;
  },
});

export const item = queryGeneric({
  args: { ...editor, kind: v.string(), item: v.string(), bucket: v.optional(v.string()) },
  handler: async (ctx, { key, id, kind, item, bucket }) => {
    authorizeStorage(key);
    const row=await editionRow(ctx,id);
    if (!['hook', 'detail', 'evidence'].includes(kind) || !row || !['published','draft'].includes(row.status)) return null;
    if (kind === 'evidence') {
      const evidenceEdition=row.evidenceEdition??id;
      if (bucket) {
        for await (const page of ctx.db.query('atlasEvidenceParts').withIndex('editionBucket', query => query.eq('edition', evidenceEdition).eq('bucket', bucket))) {
          if(page.packet?.ids.includes(item))
            return {atlasEvidencePacket:{edition:evidenceEdition,sequence:page.packet.sequence,hash:page.packet.hash}};
          const record = page.records.find(candidate => candidate.id === item);
          if (record) return record;
        }
      }
      return (await editionItem(ctx, 'atlasEvidence', evidenceEdition, item))?.value ?? null;
    }
    const hook = await editionItem(ctx, 'atlasHooks', id, item);
    if (!hook) return null;
    if (kind === 'detail') return { detail:hook.value, peers:[] };
    const [family, deployments] = await Promise.all([
      hook.family ? ctx.db.query('atlasHooks').withIndex('editionFamily', q => q.eq('edition', id).eq('family', hook.family)).take(41) : [],
      hook.address ? ctx.db.query('atlasHooks').withIndex('editionAddress', q => q.eq('edition', id).eq('address', hook.address)).take(41) : [],
    ]);
    const peers = new Map([hook, ...family, ...deployments].filter(row => row.summary).map(row => [row.id, row.summary]));
    return { detail: hook.value, peers: [...peers.values()] };
  },
});
