#!/usr/bin/env python3
"""Local HTTP workspace for OMO's external-pool integration.

The runtime owns the fork and its checkpoints. This layer stores commands and
observations, never an independent model of balances, positions or earnings.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import queue
import re
import secrets
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import threading
import time
from urllib.parse import urlsplit,unquote

ROOT=Path(__file__).resolve().parents[2]
HERE=Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "operator-desk"))
from product_journal import connect as connect_product_journal
from mandates import Conflict
ACTIONS={"prepare","state","adopt","fund","approve","commission","accept","activate","plan","sign","rehearse","execute","replace","pause","resume","recover","withdraw","claim","refund","advanceTime","endService","setFee","setOperatorApproval","reconcile"}
READ_ACTIONS={"state","plan","sign"}
RECOVERY_ACTIONS={"resolveUncertain","reconcile"}
UNCERTAIN_CODES={"UNKNOWN_OUTCOME","SUBMISSION_UNKNOWN","RECEIPT_UNKNOWN","SNAPSHOT_RESTORE_FAILED","RESTORATION_FAILED","RESTORE_FAILED","SETTLEMENT_UNVERIFIED","CHECKPOINT_FAILURE","CHECKPOINT_FAILED","BRIDGE_INTERRUPTED","BRIDGE_TIMEOUT","BRIDGE_PROTOCOL","POST_STATE_UNAVAILABLE"}
MAX_BODY=2*1024*1024

def now():return datetime.now(timezone.utc).isoformat(timespec="milliseconds")
def encode(x):return json.dumps(x,sort_keys=True,separators=(",",":"),ensure_ascii=False)
def digest(x):return hashlib.sha256(encode(x).encode()).hexdigest()

class WorkbenchError(Exception):
    def __init__(self,code,message,status=400):super().__init__(message);self.code=code;self.status=status

class EvidenceStore:
    def __init__(self,path):
        self.lock=threading.RLock()
        self.db=connect_product_journal(path, tables=("jobs", "records", "meta", "proposals"), check_same_thread=False)
        self.db.row_factory=sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript("""
        CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,request_id TEXT UNIQUE NOT NULL,fingerprint TEXT NOT NULL,action TEXT NOT NULL,market_id TEXT,status TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,payload TEXT NOT NULL,result TEXT,error TEXT,progress TEXT);
        CREATE TABLE IF NOT EXISTS records(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,job_id TEXT,market_id TEXT,created_at TEXT NOT NULL,payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS proposals(id TEXT PRIMARY KEY,market_id TEXT,updated_at TEXT NOT NULL,payload TEXT NOT NULL);
        """)
        self.db.execute("UPDATE jobs SET status='uncertain',updated_at=?,error=?,progress=? WHERE status='running'",(now(),encode({"code":"INTERRUPTED","message":"The HTTP process stopped during this request. Inspect the retained runtime journal and refreshed fork state; it has not been resubmitted."}),"Interrupted; chain reconciliation is required"))
        self.db.commit()

    def rows(self,sql,args=()):
        with self.lock, self.db:return [dict(r) for r in self.db.execute(sql,args).fetchall()]

    @staticmethod
    def decode_job(row):
        x=dict(row)
        for name in ("payload","result","error"):x[name]=json.loads(x[name]) if x[name] else None
        for old,new in (("request_id","requestId"),("market_id","marketId"),("created_at","createdAt"),("updated_at","updatedAt")):x[new]=x.pop(old)
        x.pop("fingerprint",None)
        return x

    def job(self,identity):
        rows=self.rows("SELECT * FROM jobs WHERE id=?",(identity,))
        if not rows:raise WorkbenchError("JOB_NOT_FOUND","This job is not present in this workspace.",404)
        return self.decode_job(rows[0])

    def request_job(self,request_id):
        rows=self.rows("SELECT * FROM jobs WHERE request_id=?",(request_id,))
        if not rows:raise WorkbenchError("REQUEST_NOT_FOUND","This request identity is not present in this workspace.",404)
        return self.decode_job(rows[0])

    def uncertain(self):return self.rows("SELECT id FROM jobs WHERE status='uncertain' ORDER BY created_at")

    def submit(self,payload):
        if not isinstance(payload,dict):raise WorkbenchError("REQUEST","Send a JSON object.")
        request_id=payload.get("requestId")
        if not isinstance(request_id,str) or not re.fullmatch(r"[A-Za-z0-9_.:-]{8,128}",request_id):raise WorkbenchError("REQUEST_ID","Use a unique requestId of 8 to 128 letters, numbers or ._:- characters.")
        if set(payload)-{"requestId","action","marketId","params"}:raise WorkbenchError("REQUEST_FIELDS","Inputs belong under params; the envelope is requestId, action, marketId and params.")
        action=payload.get("action")
        if action not in ACTIONS|{"resolveUncertain"}:raise WorkbenchError("ACTION","Select a supported external-pool operation.")
        if not isinstance(payload.get("params",{}),dict):raise WorkbenchError("PARAMS","params must be a JSON object.")
        if payload.get("marketId") is not None and (not isinstance(payload["marketId"],str) or len(payload["marketId"])>128):raise WorkbenchError("MARKET_ID","Use a valid market identity.")
        canonical=encode(payload);fingerprint=digest(payload)
        with self.lock, self.db:
            old=self.db.execute("SELECT * FROM jobs WHERE request_id=?",(request_id,)).fetchone()
            if old:
                if old["fingerprint"]!=fingerprint:raise WorkbenchError("REQUEST_CONFLICT","This requestId already belongs to different inputs.",409)
                result=self.decode_job(old);result["replayed"]=True;return result
            if self.uncertain() and action not in READ_ACTIONS|RECOVERY_ACTIONS:raise WorkbenchError("UNRESOLVED_JOB","An uncertain result blocks further writes. Refresh and reconcile that job first.",409)
            identity="job_"+secrets.token_hex(10);stamp=now()
            self.db.execute("INSERT INTO jobs(id,request_id,fingerprint,action,market_id,status,created_at,updated_at,payload,progress) VALUES(?,?,?,?,?,'queued',?,?,?,?)",(identity,request_id,fingerprint,action,payload.get("marketId"),stamp,stamp,canonical,"Waiting for the serialized runtime"))
        return self.job(identity)

    def next_job(self):
        with self.lock, self.db:
            rows=self.db.execute("SELECT * FROM jobs WHERE status='queued' ORDER BY rowid").fetchall()
            blocked=bool(self.uncertain())
            row=next((r for r in rows if not blocked or r["action"] in READ_ACTIONS|RECOVERY_ACTIONS),None)
            if row is None:return None
            self.db.execute("UPDATE jobs SET status='running',updated_at=?,progress=? WHERE id=?",(now(),"Executing against the owned local fork",row["id"]))
        return self.job(row["id"])

    def progress(self,job_id,message):
        with self.lock, self.db:
            self.db.execute("UPDATE jobs SET progress=?,updated_at=? WHERE id=?",(str(message)[:1000],now(),job_id))

    def record(self,kind,value,job_id=None,market_id=None):
        with self.lock, self.db:self._record(kind,value,job_id,market_id)

    def _record(self,kind,value,job_id,market_id):
        self.db.execute("INSERT INTO records(kind,job_id,market_id,created_at,payload) VALUES(?,?,?,?,?)",(kind,job_id,market_id,now(),encode(value)))

    def meta(self,key,default=None):
        rows=self.rows("SELECT value FROM meta WHERE key=?",(key,));return json.loads(rows[0]["value"]) if rows else default

    def set_meta(self,key,value):
        with self.lock, self.db:
            self.db.execute("INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)",(key,encode(value)))

    def finish(self,job,body,uncertain=False):
        status="uncertain" if uncertain else "succeeded" if body.get("ok") else "failed"
        error=body.get("error")
        with self.lock, self.db:
            self.db.execute("UPDATE jobs SET status=?,result=?,error=?,updated_at=?,progress=? WHERE id=?",(status,encode(body),encode(error) if error else None,now(),"Uncertain; inspect chain evidence" if uncertain else "Confirmed result retained" if body.get("ok") else "Refused; result retained",job["id"]))
            self._record("workflow",body,job["id"],job.get("marketId"))
            for receipt in body.get("receipts",[]):self._record("receipt",receipt,job["id"],job.get("marketId"))
            result=body.get("result") or {}
            if isinstance(result,dict):
                proposal=result.get("proposal") or result.get("plan")
                if isinstance(proposal,dict):
                    identity=str(proposal.get("id") or proposal.get("planId") or digest(proposal))
                    stored={"id":identity,"marketId":job.get("marketId") or proposal.get("marketId"),"proposal":proposal,"signature":result.get("signature"),"jobId":job["id"],"action":job["action"],"result":result,"updatedAt":now()}
                    old=self.db.execute("SELECT payload FROM proposals WHERE id=?",(identity,)).fetchone()
                    if old and not stored["signature"]:stored["signature"]=json.loads(old["payload"]).get("signature")
                    self.db.execute("INSERT OR REPLACE INTO proposals(id,market_id,updated_at,payload) VALUES(?,?,?,?)",(identity,stored["marketId"],stored["updatedAt"],encode(stored)))

    def observe(self,body):
        result=body.get("result")
        state=body.get("state")
        if state is None and isinstance(result,dict):state=result.get("state") or result
        if state is None:state={k:body[k] for k in ("network","markets","market","catalog") if k in body}
        if state is not None:self.set_meta("observation",{"observedAt":now(),"state":state,"provenance":body.get("provenance")})

    def workspace(self,complete=False):
        jobs=[self.decode_job(r) for r in self.rows("SELECT * FROM jobs ORDER BY rowid DESC"+("" if complete else " LIMIT 80"))]
        records=[{"id":r["id"],"kind":r["kind"],"jobId":r["job_id"],"marketId":r["market_id"],"createdAt":r["created_at"],"data":json.loads(r["payload"])} for r in self.rows("SELECT * FROM records ORDER BY id DESC"+("" if complete else " LIMIT 250"))]
        return {"ok":True,"mode":"external-pools-on-owned-local-fork","observation":self.meta("observation"),"jobs":jobs,"journal":records,"proposals":[json.loads(r["payload"]) for r in self.rows("SELECT payload FROM proposals ORDER BY updated_at DESC")],"uncertainJobs":self.uncertain(),"persistence":"Commands and evidence are durable. Displayed balances and positions come only from runtime observations."}

class Bridge:
    def __init__(self,data_dir,rpc_port):
        self.data_dir=data_dir;self.rpc_port=rpc_port;self.process=None;self.lines=queue.Queue();self.lock=threading.Lock();self.log=None

    def start(self):
        if self.process is not None:
            if self.process.poll() is None:return
            raise WorkbenchError("BRIDGE_INTERRUPTED","The owned runtime exited. Restart this workspace and reconcile it before another write.",409)
        script=ROOT/"external-integrations/runtime/bridge.mjs"
        if not shutil.which("node") or not script.is_file() or not (ROOT/"contracts/node_modules").is_dir():raise WorkbenchError("SETUP_REQUIRED","Install the pinned contracts dependencies and provide the external integration runtime before preparing the fork.",409)
        env=os.environ.copy();env["OMO_EXTERNAL_DATA_DIR"]=str(self.data_dir/"runtime");env["OMO_EXTERNAL_RPC_PORT"]=str(self.rpc_port);env["OMO_EXTERNAL_FORK_BLOCK"]="61216337"
        self.log=open(self.data_dir/"runtime.log","a")
        self.process=subprocess.Popen([shutil.which("node"),str(script)],cwd=ROOT,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=self.log,text=True,bufsize=1,start_new_session=True)
        def reader():
            try:
                for line in self.process.stdout:self.lines.put(line)
            finally:self.lines.put(None)
        threading.Thread(target=reader,name="external-runtime-output",daemon=True).start()

    def call(self,payload,progress=None,timeout=900):
        with self.lock:
            self.start();identity=payload["id"]
            try:self.process.stdin.write(encode(payload)+"\n");self.process.stdin.flush()
            except Exception as exc:raise WorkbenchError("BRIDGE_INTERRUPTED","The runtime connection broke while submitting the request. Its outcome needs reconciliation.",409) from exc
            deadline=time.monotonic()+timeout
            while True:
                try:line=self.lines.get(timeout=max(0.01,deadline-time.monotonic()))
                except queue.Empty:raise WorkbenchError("BRIDGE_TIMEOUT","The runtime did not finish within the bounded wait. Do not resubmit before inspecting its journal.",409)
                if line is None:raise WorkbenchError("BRIDGE_INTERRUPTED","The runtime stopped before returning this request's outcome.",409)
                try:body=json.loads(line)
                except json.JSONDecodeError as exc:raise WorkbenchError("BRIDGE_PROTOCOL","The runtime returned non-JSON output. Its outcome requires inspection.",409) from exc
                if not isinstance(body,dict):raise WorkbenchError("BRIDGE_PROTOCOL","The runtime response is not an object.",409)
                if body.get("event")=="progress":
                    if progress:progress(body.get("message","Working on the fork"))
                    continue
                if body.get("id")!=identity or not isinstance(body.get("ok"),bool):raise WorkbenchError("BRIDGE_PROTOCOL","The runtime response identity did not match this work request.",409)
                return body

    def close(self):
        if self.process and self.process.poll() is None:
            try:
                self.process.stdin.write(encode({"id":"server-shutdown","action":"shutdown","params":{}})+"\n");self.process.stdin.flush();self.process.wait(timeout=15)
            except Exception:
                try:os.killpg(self.process.pid,signal.SIGTERM);self.process.wait(timeout=5)
                except Exception:
                    try:os.killpg(self.process.pid,signal.SIGKILL)
                    except ProcessLookupError:pass
        if self.log:self.log.close()

class Workbench:
    def __init__(self,data_dir,rpc_port):
        self.data_dir=Path(data_dir).resolve();self.data_dir.mkdir(parents=True,exist_ok=True)
        self.lock_file=open(self.data_dir/"workspace.lock","a+")
        try:
            import fcntl
            fcntl.flock(self.lock_file.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
        except ImportError:pass
        except BlockingIOError:raise WorkbenchError("DATA_DIR_BUSY","Another server owns this workspace.",409)
        self.store=EvidenceStore(self.data_dir/"evidence.sqlite3");self.bridge=Bridge(self.data_dir,rpc_port)
        self.workspace_id=self.store.meta("workspaceId")
        if not self.workspace_id:
            self.workspace_id="workspace_"+secrets.token_hex(16);self.store.set_meta("workspaceId",self.workspace_id)
        self.token=secrets.token_urlsafe(32);self.stop=threading.Event();self.wake=threading.Event();self.current_job=None;self.error=None
        self.thread=threading.Thread(target=self.worker,name="external-job-worker",daemon=True);self.thread.start()

    def resolve(self,job):
        params=job["payload"].get("params",{});target=self.store.job(params.get("jobId"));note=params.get("note","")
        if target["status"]!="uncertain" or not isinstance(note,str) or len(note.strip())<20:raise WorkbenchError("RECONCILIATION_REQUIRED","Select an uncertain job and record at least 20 characters explaining the retained receipts and state you checked.")
        response=self.bridge.call({"id":job["id"]+":reconcile","action":"state","params":{}})
        if not response["ok"]:return response
        self.store.observe(response)
        state=response.get("state") or (response.get("result") or {}).get("state") or response.get("result") or {}
        if state.get("interrupted") is not None:raise WorkbenchError("RUNTIME_RECONCILIATION_REQUIRED","The runtime still retains an interrupted command. Its checkpoint and transaction journal must be resolved before this HTTP job can be cleared. No runtime marker has been changed.",409)
        with self.store.lock, self.store.db:
            self.store.db.execute("UPDATE jobs SET status='reconciled',updated_at=?,progress=? WHERE id=?",(now(),"Explicitly reconciled; the original action was not retried",target["id"]))
        self.store.record("manual-reconciliation",{"jobId":target["id"],"note":note,"originalResult":target.get("result"),"resubmitted":False},job["id"],target.get("marketId"))
        return {"id":job["id"],"ok":True,"receipts":[],"result":{"resolvedJobId":target["id"],"note":note,"resubmitted":False}}

    def sign(self,job):
        params=job["payload"].get("params",{});proposal_id=params.get("proposalId")
        response=self.bridge.call({"id":job["id"]+":sign-state","action":"state","params":{}})
        if not response.get("ok"):return response
        self.store.observe(response)
        state=response.get("state") or (response.get("result") or {}).get("state") or response.get("result") or {}
        market=next((m for m in state.get("markets",[]) if m.get("id")==job.get("marketId")),None)
        proposal=next((p for p in (market or {}).get("proposals",[]) if (p.get("id") or p.get("planId"))==proposal_id),None)
        if not proposal:raise WorkbenchError("PROPOSAL_NOT_FOUND","Select a retained proposal from this market.",404)
        client=ROOT/"external-integrations/runtime/operator-client.mjs"
        if not client.is_file():raise WorkbenchError("SETUP_REQUIRED","The separate operator client is missing.",409)
        payload={"mode":"sign","proposal":proposal,"role":params.get("role") or proposal.get("role"),"localRpc":(state.get("network") or {}).get("localRpc")}
        proc=subprocess.run([shutil.which("node"),str(client)],cwd=ROOT,input=encode(payload),text=True,capture_output=True,timeout=60)
        if proc.stderr:
            with open(self.data_dir/"operator-client.log","a") as log:log.write(now()+"\n"+proc.stderr[-16000:]+"\n")
        try:body=json.loads(proc.stdout)
        except json.JSONDecodeError:raise WorkbenchError("OPERATOR_CLIENT","The operator process did not return a valid result.",409)
        if not isinstance(body,dict) or not isinstance(body.get("ok"),bool):raise WorkbenchError("OPERATOR_CLIENT","The operator process result is malformed.",409)
        if proc.returncode and body.get("ok"):raise WorkbenchError("OPERATOR_CLIENT","The operator process exited unsuccessfully.",409)
        result=body.get("result") or {}
        if body.get("ok") and (result.get("proposalId")!=proposal_id or not isinstance(result.get("signature"),str)):raise WorkbenchError("OPERATOR_CLIENT","The returned signature does not identify this proposal.",409)
        if body.get("ok"):result["proposal"]=proposal
        return {"id":job["id"],"ok":body["ok"],"result":result,"error":body.get("error"),"receipts":[],"operatorClient":str(client.relative_to(ROOT))}

    def worker(self):
        while not self.stop.is_set():
            job=self.store.next_job()
            if not job:self.wake.wait(0.5);self.wake.clear();continue
            self.current_job=job["id"];body=None;started=False;uncertain=False
            try:
                if job["action"]=="resolveUncertain":body=self.resolve(job)
                elif job["action"]=="sign":body=self.sign(job)
                else:
                    p=job["payload"];command={"id":job["id"],"action":p["action"],"params":p.get("params",{})}
                    if p.get("marketId"):command["marketId"]=p["marketId"]
                    started=True
                    body=self.bridge.call(command,lambda message:self.store.progress(job["id"],message))
                    error=body.get("error") or {};uncertain=body.get("outcome")=="uncertain" or error.get("uncertain") is True or error.get("code") in UNCERTAIN_CODES
                    if isinstance(body.get("state"),dict):
                        self.store.observe(body)
                        if body["state"].get("unavailable") and p["action"] not in READ_ACTIONS:uncertain=True
                    elif not uncertain:
                        observed=self.bridge.call({"id":job["id"]+":observe","action":"state","params":{}},lambda message:self.store.progress(job["id"],message),timeout=180)
                        if observed.get("ok"):self.store.observe(observed)
                        else:body["reconciliationError"]=observed.get("error");uncertain=p["action"] not in READ_ACTIONS
            except WorkbenchError as exc:
                previous=body;body={"id":job["id"],"ok":False,"receipts":(previous or {}).get("receipts",[]),"error":{"code":exc.code,"message":str(exc)},"priorResult":previous}
                uncertain=started and job["action"] not in READ_ACTIONS and exc.code not in {"SETUP_REQUIRED"}
                self.error=str(exc)
            except Exception as exc:
                previous=body;body={"id":job["id"],"ok":False,"receipts":(previous or {}).get("receipts",[]),"error":{"code":"HTTP_WORKER_FAILURE","message":str(exc)},"priorResult":previous};uncertain=started and job["action"] not in READ_ACTIONS;self.error=str(exc)
            body["outcome"]="uncertain" if uncertain else "settled"
            try:self.store.finish(job,body,uncertain)
            except Exception as exc:self.error="Evidence persistence failed: "+str(exc);self.stop.set()
            self.current_job=None

    def status(self):
        return {"ok":True,"version":"external-pool-workbench/0.1","workspaceId":self.workspace_id,"csrfToken":self.token,"mode":"external-pools-on-owned-local-fork","forkBlock":61216337,"chainId":8453,
          "setup":{"available":bool(shutil.which("node") and (ROOT/"contracts/node_modules").is_dir()),"command":"cd contracts && npm ci"},
          "worker":{"busy":self.current_job is not None,"jobId":self.current_job,"error":self.error,"running":self.thread.is_alive()},"runtime":{"running":bool(self.bridge.process and self.bridge.process.poll() is None),"rpcPort":self.bridge.rpc_port},
          "uncertainJobs":self.store.uncertain(),"scope":"Deployed Base pools on an owned local fork. Local actor balances are synthetic. This mode governs the vault's own capital, not other users' pool activity."}

    def close(self):
        self.stop.set();self.wake.set();self.thread.join(timeout=20);self.bridge.close();self.lock_file.close()

class Handler(BaseHTTPRequestHandler):
    server_version="OMOExternalWorkbench/0.1"
    @property
    def workbench(self):return self.server.workbench
    def headers_common(self):
        self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff");self.send_header("Referrer-Policy","no-referrer");self.send_header("X-Frame-Options","DENY")
    def send_json(self,body,status=200,attachment=False):
        raw=encode(body).encode();self.send_response(status);self.send_header("Content-Type","application/json; charset=utf-8");self.send_header("Content-Length",str(len(raw)));self.headers_common()
        if attachment:self.send_header("Content-Disposition",'attachment; filename="omo-external-pool-evidence.json"')
        self.end_headers();self.wfile.write(raw)
    def local_host(self):
        host=self.headers.get("Host","").lower();return host in {f"127.0.0.1:{self.server.server_port}",f"localhost:{self.server.server_port}"}
    def do_GET(self):
        try:
            if not self.local_host():raise WorkbenchError("LOCAL_HOST","Use the displayed loopback address.",403)
            route=urlsplit(self.path).path
            if route=="/api/status":return self.send_json(self.workbench.status())
            if route=="/api/workspace":return self.send_json(self.workbench.store.workspace())
            if route=="/api/export":return self.send_json(self.workbench.store.workspace(complete=True),attachment=True)
            if route.startswith("/api/jobs/"):return self.send_json({"ok":True,"job":self.workbench.store.job(route.rsplit("/",1)[1])})
            if route.startswith("/api/requests/"):return self.send_json({"ok":True,"job":self.workbench.store.request_job(unquote(route.rsplit("/",1)[1]))})
            files={"/":"index.html","/app/":"index.html","/app.js":"app.js","/requests.mjs":"requests.mjs","/style.css":"style.css"}
            if route not in files:raise WorkbenchError("NOT_FOUND","This resource does not exist.",404)
            p=HERE/"public"/files[route];raw=p.read_bytes();self.send_response(200);self.send_header("Content-Type",(mimetypes.guess_type(p.name)[0] or "application/octet-stream")+"; charset=utf-8");self.send_header("Content-Length",str(len(raw)));self.headers_common();self.send_header("Content-Security-Policy","default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'");self.end_headers();self.wfile.write(raw)
        except WorkbenchError as exc:self.send_json({"ok":False,"error":{"code":exc.code,"message":str(exc)}},exc.status)
        except Conflict as exc:self.send_json({"ok":False,"error":{"code":"CONFLICT","message":str(exc)}},409)
        except Exception as exc:self.send_json({"ok":False,"error":{"code":"SERVER","message":str(exc)}},500)
    def do_POST(self):
        try:
            if not self.local_host():raise WorkbenchError("LOCAL_HOST","Use the displayed loopback address.",403)
            origin=self.headers.get("Origin")
            if origin and origin not in {f"http://127.0.0.1:{self.server.server_port}",f"http://localhost:{self.server.server_port}"}:raise WorkbenchError("ORIGIN","Cross-origin writes are not accepted.",403)
            if self.headers.get("X-OMO-CSRF")!=self.workbench.token:raise WorkbenchError("CSRF","Refresh this workspace before submitting a request.",403)
            if urlsplit(self.path).path!="/api/jobs":raise WorkbenchError("NOT_FOUND","This endpoint does not exist.",404)
            if self.headers.get("Content-Type","").split(";",1)[0]!="application/json":raise WorkbenchError("CONTENT_TYPE","Send application/json.",415)
            size=int(self.headers.get("Content-Length","0"))
            if not 0<size<=MAX_BODY:raise WorkbenchError("BODY_SIZE","The JSON request must be between 1 byte and 2 MiB.",413)
            try:payload=json.loads(self.rfile.read(size))
            except (json.JSONDecodeError,UnicodeDecodeError):raise WorkbenchError("JSON","Send a valid UTF-8 JSON object.")
            job=self.workbench.store.submit(payload);self.workbench.wake.set();self.send_json({"ok":True,"job":job},200 if job.get("replayed") else 202)
        except WorkbenchError as exc:self.send_json({"ok":False,"error":{"code":exc.code,"message":str(exc)}},exc.status)
        except Conflict as exc:self.send_json({"ok":False,"error":{"code":"CONFLICT","message":str(exc)}},409)
        except (ValueError,TypeError):self.send_json({"ok":False,"error":{"code":"REQUEST","message":"Invalid request body or content length."}},400)
        except Exception as exc:self.send_json({"ok":False,"error":{"code":"SERVER","message":str(exc)}},500)
    def log_message(self,fmt,*args):
        with open(self.workbench.data_dir/"http.log","a") as log:log.write(now()+" "+fmt%args+"\n")

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--data-dir",default=str(HERE/"data"));p.add_argument("--port",type=int,default=8791);p.add_argument("--rpc-port",type=int,default=18761);p.add_argument("--open",action="store_true");a=p.parse_args()
    if not 1024<=a.port<=65535 or not 1024<=a.rpc_port<=65535 or a.port==a.rpc_port:raise SystemExit("Choose distinct local HTTP and RPC ports from 1024 to 65535.")
    server=ThreadingHTTPServer(("127.0.0.1",a.port),Handler)
    try:server.workbench=Workbench(a.data_dir,a.rpc_port)
    except Exception:server.server_close();raise
    print(f"External-pool workbench: http://127.0.0.1:{a.port}",flush=True)
    if a.open:
        import webbrowser
        webbrowser.open(f"http://127.0.0.1:{a.port}")
    try:server.serve_forever(poll_interval=.3)
    except KeyboardInterrupt:pass
    finally:server.server_close();server.workbench.close()

if __name__=="__main__":main()
