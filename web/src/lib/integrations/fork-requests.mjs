/* Durable delivery identity. This module never retries or models chain state. */
const stable=value=>value===null||typeof value!=='object'?value:Array.isArray(value)?value.map(stable):Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])]));
const canonical=value=>JSON.stringify(stable(value));
const JOB_STATUSES=new Set(['queued','running','succeeded','failed','uncertain','reconciled']);
export class RequestTracker {
  constructor({storage,fetcher=globalThis.fetch,base='',key='omo-external-pending-v1'}) {
    this.storage=storage;this.fetcher=fetcher;this.base=base;this.key=key;
    const saved=storage.getItem(key);this.pending=saved?JSON.parse(saved):null;
    if(this.pending&&(!this.pending.request?.requestId||!this.pending.workspaceId))throw Error('The retained request record is malformed. Preserve it before resetting browser storage.');
  }
  retain(value) {
    if(value)this.storage.setItem(this.key,JSON.stringify(value));
    else this.storage.removeItem(this.key);
    this.pending=value;
  }
  sameWorkspace(workspaceId) {return !this.pending||this.pending.workspaceId===workspaceId;}
  assertWorkspace(workspaceId) {
    if(!workspaceId)throw Error('The server has not reported its durable workspace identity.');
    if(!this.sameWorkspace(workspaceId))throw Error('This pending request belongs to another workspace. It will not be delivered to this one.');
  }
  async request(path,options={}) {
    const response=await this.fetcher(this.base+path,{cache:'no-store',...options});
    const body=await response.json();
    if(!response.ok||body.ok===false){const error=Error(body.error?.message||'The request could not be completed.');error.status=response.status;error.code=body.error?.code;throw error;}
    return body;
  }
  async submit(request,{workspaceId,token}) {
    if(this.pending)throw Error('Inspect the retained pending request before creating another request.');
    this.assertWorkspace(workspaceId);
    // The durable record must exist before any request is sent.
    this.retain({workspaceId,request:JSON.parse(JSON.stringify(request)),createdAt:new Date().toISOString(),jobId:null});
    return this.deliver({workspaceId,token});
  }
  async deliver({workspaceId,token}) {
    this.assertWorkspace(workspaceId);
    if(!this.pending)throw Error('There is no pending request to deliver.');
    const result=await this.request('/api/jobs',{method:'POST',headers:{'Content-Type':'application/json','X-OMO-CSRF':token},body:JSON.stringify(this.pending.request)});
    this.remember(result.job);return result;
  }
  remember(job) {
    if(!job||typeof job.id!=='string'||!/^job_[a-f0-9]{20}$/.test(job.id)||!JOB_STATUSES.has(job.status))throw Error('The returned job identity or status is malformed.');
    if(!this.pending||job.requestId!==this.pending.request.requestId||canonical(job.payload)!==canonical(this.pending.request))throw Error('The returned job does not match the complete retained request.');
    this.retain({...this.pending,jobId:job.id,lastObservedStatus:job.status});
    return job;
  }
  async lookup(workspaceId) {
    this.assertWorkspace(workspaceId);
    if(!this.pending)return null;
    try {
      const result=await this.request('/api/requests/'+encodeURIComponent(this.pending.request.requestId));
      return this.remember(result.job);
    }catch(error){if(error.status===404&&error.code==='REQUEST_NOT_FOUND')return null;throw error;}
  }
  acknowledge(job) {
    this.remember(job);
    if(['queued','running'].includes(job.status))throw Error('This request has not reached a retained outcome.');
    this.retain(null);
  }
  archiveForDifferentWorkspace(workspaceId) {
    if(!this.pending||this.sameWorkspace(workspaceId))throw Error('Only a request for another workspace can be archived here.');
    const record={...this.pending,archivedAt:new Date().toISOString(),reason:'Another workspace is open; the original job remains unresolved here.'};
    const historyKey=this.key+'-archive',history=JSON.parse(this.storage.getItem(historyKey)||'[]');
    this.storage.setItem(historyKey,JSON.stringify([...history,record]));
    this.retain(null);return record;
  }
}
