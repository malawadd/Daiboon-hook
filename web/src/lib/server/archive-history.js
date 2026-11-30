import { countObject, emptyCounts, kinds, slotFor, timeBins } from '../../../../convex/historyMath.ts';
import connectors from '../../../../runtime-v14/evidence/read-connectors.json';
const retained = new WeakMap();
const ref = (id,label,role) => ({id,label,role});
const timestamp = value => Date.parse(value);
const ids = {base:'Base fork operations',safe:'Safe conversion rehearsal',routes:'External route observations'};

async function read(runtime,path) {
  const response=await runtime.request('issuer','/api/'+path);
  if(!response.ok) throw Error('Archive unavailable.');
  return response.json();
}

export async function archiveProof(runtime, event) {
  const query = new URLSearchParams({ event });
  const response = await runtime.request('issuer', '/api/history-archive?' + query);
  const headers = new Headers();
  const contentType = response.headers.get('content-type');
  if (contentType) headers.set('content-type', contentType);
  return new Response(response.body, { status: response.status, headers });
}
const row = (key,at,kind,label,description,status,relationships,href) => ({
  key,at,revision:null,kind,label,description,status,relationships,amounts:[],evidence:[{label:'Source record',href}]
});
const venue = {primary_redemption_reference:['Maple','primary-sample'],direct_curve_comparison:['Curve','incumbent-sample'],arc_incumbent_quote:['Arc','arc-sample']};
const baseKinds = {
  accept: 'authority', activate: 'authority', approve: 'authority', endService: 'authority',
  pause: 'authority', replace: 'authority',
  fund: 'capital', recover: 'capital', refund: 'capital', withdraw: 'capital',
  claim: 'compensation', execute: 'policy', plan: 'policy', rehearse: 'policy', sign: 'policy',
  adopt: 'lifecycle', advanceTime: 'lifecycle', commission: 'lifecycle', prepare: 'lifecycle',
};

async function baseRecords(runtime) {
  const jobs = await read(runtime, 'history-archive?source=base');
  return jobs.flatMap((job) => {
    const title = job.profile || 'Shared deployment';
    const relationships = [ref(title, title, 'deployment'), ref(job.id, job.action, 'fork job')];
    const link = '/api/integration-step?' + new URLSearchParams({ id: job.id });
    const time = timestamp(job.finished || job.started);
    const failed = ['failed', 'reverted', 'cancelled', 'canceled'].includes(job.status);
    const kind = baseKinds[job.action] ?? 'unknown';
    const decisions = failed || !job.receipts.length ? [row(job.id, time, failed ? 'failure' : kind, job.action,
      `${job.status} · ${title}`, failed ? 'Archived job failed' : 'Archived job record', relationships, link)] : [];
    const transactions = job.receipts.map((receipt) => {
      const reverted = [0, '0', '0x0', false].includes(receipt.status);
      const status = receipt.ephemeral ? (reverted ? 'Reverted rehearsal' : 'Ephemeral rehearsal') :
        reverted ? 'Archived fork transaction reverted' : 'Archived fork receipt';
      const event = row(`${job.id}:${receipt.hash}`, time, reverted ? 'failure' : kind, receipt.description,
        `${job.action} · ${title}`, status,
        [...relationships, ref(receipt.signer, receipt.signer, receipt.role || 'signer')], link);
      if (!receipt.ephemeral) event.txHash = receipt.hash;
      event.block = receipt.block;
      return event;
    });
    return [...decisions, ...transactions];
  });
}

async function load(runtime,source) {
  if(source==='safe') return read(runtime,'history-archive');
  if(source==='routes') return connectors.observations.map(o=>{
    const [name,archive]=venue[o.kind] || [o.kind,''];
    const p=o.payload;
    return row(o.id,timestamp(p.observed_at_utc || p.observed_utc || o.saved),'lifecycle',name+' route observation',
      'Recorded external read · '+String(p.source || o.kind).replaceAll('_',' '),'archived observation',
      [ref(name,name,'venue')],'/desk/connections?'+new URLSearchParams({venue:name,archive}));
  });
  return baseRecords(runtime);
}

export async function archiveHistory(runtime,source,view,p) {
  if(!retained.has(runtime)) retained.set(runtime,new Map());
  const cache=retained.get(runtime);
  if(!cache.has(source)) cache.set(source,load(runtime,source).catch(e=>{cache.delete(source);throw e;}));
  const retainedRows = await cache.get(source);
  const all=retainedRows.filter(e=>Number.isFinite(e.at));
  const id='archive-'+source;
  const market=p.get('market') || p.get('id');
  const visible=market && market!==id ? [] : all;
  const observed = visible.map((event) => event.at);
  const firstObserved = observed.length ? Math.min(...observed) : null;
  const lastObserved = observed.length ? Math.max(...observed) : null;
  const entity=p.get('entity'), kind=p.get('kind');
  const members=visible.filter(e=>!entity || e.relationships.some(r=>r.id===entity));
  const from=p.has('from')?Number(p.get('from')):Math.min(...(members.length?members.map(e=>e.at):[0]));
  const to=p.has('to')?Number(p.get('to')):Math.max(from,...members.map(e=>e.at));
  const filtered=members.filter(e=>e.at>=from && e.at<=to && (!kind || e.kind===kind)).sort((a,b)=>b.at-a.at || a.key.localeCompare(b.key));
  if(view==='event') {
    const event = visible.find((record) => record.key === p.get('event'));
    return { event: event ? { ...event, marketId: id } : null };
  }
  if(view==='records'){
    const ix=p.get('cursor') ? filtered.findIndex(e=>e.key===p.get('cursor'))+1 : 0;
    if(p.get('cursor') && !ix) throw Error('Invalid archive cursor');
    const events=filtered.slice(ix,ix+40).map(e=>({...e,marketId:id}));
    return {events,nextCursor:ix+40<filtered.length ? events.at(-1).key : null};
  }
  const rels=[...new Map(visible.flatMap(e=>e.relationships).map(r=>[r.id,r])).values()];
  if(view==='relationships'){
    const term=(p.get('search') || '').toLowerCase();
    return {relationships:rels.filter(r=>r.label.toLowerCase().includes(term)||r.id.toLowerCase().includes(term)),nextCursor:null};
  }
  const bins=timeBins(from,to),vec=bins.map(emptyCounts),total=emptyCounts();
  const seen=new Set();
  for(const e of filtered){
    const k=kinds.indexOf(e.kind),b=vec[slotFor(e.at,bins)];b[k]++;total[k]++;
    const identity=e.receiptId || e.txHash;
    if(identity && !seen.has(identity)){seen.add(identity);b[kinds.length]++;total[kinds.length]++;}
  }
  return {surface:'issuer',scopeLabel:ids[source],from,to,bins,markets:[{id,label:ids[source],status:'archived',coverage:{
    status: !observed.length ? 'unavailable' : all.length < retainedRows.length ? 'partial' : 'complete',
    source:source==='safe'?'Archived private rehearsal · branch-local block times':source==='base'?'Pinned Base fork capture · archived job times':'Dated external observations',
    indexedRevision:0,latestRevision:0,firstObserved,lastObserved},receipts:total[kinds.length],totals:countObject(total),
    series:vec.map((v, index) => ({ counts: countObject(v), receipts: v[kinds.length],
      ...(firstObserved == null || lastObserved == null || bins[index].to < firstObserved || bins[index].from > lastObserved
        ? { status: 'unavailable', reason: 'outside recorded history' } : {}) })),checkpoints:[],relationships:rels}]};
}
