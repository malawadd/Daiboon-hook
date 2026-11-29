"""Execute an authorized local commissioning action under an interprocess request lock."""
from contextlib import contextmanager, nullcontext
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent


@contextmanager
def _lock(path,*,shared=False):
    with path.open("a+b") as stream:
        if os.name == "nt":
            import ctypes
            import msvcrt
            from ctypes import wintypes

            class Overlapped(ctypes.Structure):
                _fields_ = [("internal",ctypes.c_size_t),("internal_high",ctypes.c_size_t),
                            ("offset",wintypes.DWORD),("offset_high",wintypes.DWORD),("event",wintypes.HANDLE)]

            win32=ctypes.WinDLL("kernel32",use_last_error=True)
            handle=wintypes.HANDLE(msvcrt.get_osfhandle(stream.fileno()))
            region=Overlapped()
            if not win32.LockFileEx(handle,0 if shared else 2,0,1,0,ctypes.byref(region)):
                raise ctypes.WinError(ctypes.get_last_error())
            try:
                yield
            finally:
                if not win32.UnlockFileEx(handle,0,1,0,ctypes.byref(region)):
                    raise ctypes.WinError(ctypes.get_last_error())
        else:
            import fcntl
            fcntl.flock(stream,fcntl.LOCK_SH if shared else fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(stream,fcntl.LOCK_UN)


def chain_access(folder,*,readonly=False):
    return _lock(folder/"actions.lock",shared=readonly)


def run_action(payload,data_dir,rpc=None,*,readonly=False):
    """Return the full result or an explicit rolled_back/uncertain outcome."""
    folder=Path(data_dir).resolve()
    folder.mkdir(parents=True,exist_ok=True,mode=0o700)
    endpoint=rpc or os.environ.get("OMO_COMMISSION_RPC")
    if not endpoint:
        return {"ok":False,"outcome":"rolled_back","error":{"code":"COMMISSION_UNCONFIGURED","message":"Start the private commissioning node first."}}
    request_id=payload.get("requestId")
    request_lock=nullcontext()
    if readonly and request_id:
        operations=folder/"ops"
        operations.mkdir(mode=0o700,exist_ok=True)
        request_lock=_lock(operations/(sha256(str(request_id).encode()).hexdigest()+".lock"))
    with chain_access(folder,readonly=readonly), request_lock:
        try:
            args=[os.getenv("OMO_NODE","node"),str(HERE/"chain.mjs"),str(folder)]
            if readonly:
                args.append("--read-only")
            command=subprocess.run(args,
                                   input=json.dumps(payload),encoding="utf-8",capture_output=True,
                                   env={**os.environ,"OMO_COMMISSION_RPC":endpoint},timeout=480)
            if command.returncode:
                raise RuntimeError(command.stderr[-1000:] or "Commissioning process exited unexpectedly")
            return json.loads(command.stdout)
        except (OSError,subprocess.TimeoutExpired,ValueError,RuntimeError) as exc:
            # A detached response can be lost after a successful durable commit.
            outcome="rolled_back" if isinstance(exc,OSError) and not (folder/"inflight.json").exists() else "uncertain"
            return {"ok":False,"outcome":outcome,
                    "error":{"code":"PRIVATE_RUNTIME","message":str(exc)}}
