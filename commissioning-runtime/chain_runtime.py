"""Execute an authorized local commissioning action under an interprocess request lock."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent


@contextmanager
def _lock(path):
    with path.open("a+b") as stream:
        if os.name == "nt":
            import msvcrt
            stream.seek(0,2)
            if stream.tell() == 0:
                stream.write(b"0")
                stream.flush()
            stream.seek(0)
            msvcrt.locking(stream.fileno(),msvcrt.LK_LOCK,1)
            try:
                yield
            finally:
                stream.seek(0)
                msvcrt.locking(stream.fileno(),msvcrt.LK_UNLCK,1)
        else:
            import fcntl
            fcntl.flock(stream,fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(stream,fcntl.LOCK_UN)


def run_action(payload,data_dir,rpc=None):
    """Return the full result or an explicit rolled_back/uncertain outcome."""
    folder=Path(data_dir).resolve()
    folder.mkdir(parents=True,exist_ok=True,mode=0o700)
    endpoint=rpc or os.environ.get("OMO_COMMISSION_RPC")
    if not endpoint:
        return {"ok":False,"outcome":"rolled_back","error":{"code":"COMMISSION_UNCONFIGURED","message":"Start the private commissioning node first."}}
    with _lock(folder/"actions.lock"):
        try:
            command=subprocess.run([os.getenv("OMO_NODE","node"),str(HERE/"chain.mjs"),str(folder)],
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
