"""Owned, loopback-only, persistent Anvil and guarded commissioning runtime."""
from contextlib import contextmanager
import gzip
import importlib.util
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import threading
import time


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@contextmanager
def workspace_lock(directory):
    lock = (directory / "workspace.lock").open("a+b")
    try:
        if os.name == "nt":
            import msvcrt
            if not lock.tell():
                lock.write(b"0")
                lock.flush()
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as error:
        lock.close()
        raise RuntimeError("This commissioning workspace is already running. Close its other server first.") from error
    try:
        yield
    finally:
        lock.close()


class ChainAccess:
    """Allow readers to share a committed head and reserve snapshots for one writer."""

    def __init__(self):
        self.condition = threading.Condition()
        self.readers = 0
        self.writer = None
        self.depth = 0
        self.waiting_writers = 0

    def __enter__(self):
        identity = threading.get_ident()
        with self.condition:
            if self.writer != identity:
                self.waiting_writers += 1
                try:
                    self.condition.wait_for(lambda: self.writer is None and self.readers == 0)
                    self.writer = identity
                finally:
                    self.waiting_writers -= 1
            self.depth += 1
        return self

    def __exit__(self, *_):
        with self.condition:
            self.depth -= 1
            if self.depth == 0:
                self.writer = None
                self.condition.notify_all()

    @contextmanager
    def read(self):
        with self.condition:
            if self.writer != threading.get_ident():
                self.condition.wait_for(lambda: self.writer is None and not self.waiting_writers)
            self.readers += 1
        try:
            yield
        finally:
            with self.condition:
                self.readers -= 1
                if not self.readers:
                    self.condition.notify_all()


class CommissionNode:
    def __init__(self, directory, rpc):
        self.directory = directory
        self.rpc = rpc
        self.url = f"http://127.0.0.1:{rpc.port}"
        self.lock = ChainAccess()
        self.unhealthy = False

    def checkpoint(self):
        dump = bytes.fromhex(self.rpc("anvil_dumpState")[2:])
        if dump[:2] == b"\x1f\x8b":
            dump = gzip.decompress(dump)
        json.loads(dump)
        tmp = self.directory / "chain.pending"
        with tmp.open("wb") as handle:
            handle.write(dump)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, self.directory / "chain.json")

    def run(self, payload):
        from chain_runtime import run_action
        if payload.get("action") in {"state", "quote", "serviceCheck", "capSaleQuote"}:
            with self.lock.read():
                if self.unhealthy:
                    raise RuntimeError("Chain checkpoint failed. Restart and reconcile the previous action.")
                if (self.directory / "network.json").is_file() and not (self.directory / "inflight.json").exists():
                    return run_action(payload, self.directory, self.url, readonly=True)
                if payload.get("action") in {"serviceCheck", "capSaleQuote"}:
                    raise RuntimeError("A committed private-chain checkpoint is required for this observation.")
        with self.lock:
            if self.unhealthy:
                raise RuntimeError("Chain checkpoint failed. Restart and reconcile the previous action.")
            return run_action(payload, self.directory, self.url)


@contextmanager
def commissioning_node(directory, binary=None, install_missing=False):
    here = Path(__file__).resolve().parent
    runtime_path = here.parent / "commissioning-runtime"
    if not shutil.which("node"):
        raise RuntimeError("Install Node.js 22 or later and restart the commissioning desk.")
    version = subprocess.check_output(["node", "-p", "process.versions.node.split('.')[0]"], text=True).strip()
    if int(version) < 22:
        raise RuntimeError("The commissioning desk requires Node.js 22 or later.")
    directory = Path(directory)
    directory.mkdir(exist_ok=True, parents=True, mode=0o700)
    runner = load_module("commission_anvil", here / "local-evm/run.py")
    with workspace_lock(directory):
        with socket.socket() as port:
            port.bind(("127.0.0.1", 0))
            selected_port = port.getsockname()[1]
        try:
            executable = runner.get_anvil(binary)
        except RuntimeError:
            if binary or not install_missing:
                raise
            installer = load_module("platform_anvil_installer", here / "local-evm/install_anvil.py")
            system, arch = installer.target()
            spec = installer.resolve(system, arch)
            cache = installer.cache_root() / installer.VERSION / f"{system}-{arch}"
            executable = [str(installer.acquire(cache, spec))]
        command = [*executable, "--host", "127.0.0.1", "--port", str(selected_port),
                   "--chain-id", "31337", "--hardfork", "cancun", "--gas-limit", "90000000",
                   "--accounts", "0", "--no-cors", "--silent"]
        state = directory / "chain.json"
        if state.exists():
            command.extend(["--load-state", str(state)])
        with (directory / "anvil.log").open("ab") as log:
            process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
            previous = os.environ.get("OMO_COMMISSION_RPC")
            sys.path.insert(0, str(runtime_path))
            try:
                rpc = runner.RPC(selected_port)
                for _ in range(150):
                    if process.poll() is not None:
                        raise RuntimeError("Commissioning Anvil exited. See " + str(directory / "anvil.log"))
                    try:
                        if int(rpc("eth_chainId"), 16) == 31337:
                            break
                    except OSError:
                        pass
                    time.sleep(0.1)
                else:
                    raise RuntimeError("Commissioning Anvil did not become ready")
                node = CommissionNode(directory, rpc)
                os.environ["OMO_COMMISSION_RPC"] = node.url
                yield node
            finally:
                if previous is None:
                    os.environ.pop("OMO_COMMISSION_RPC", None)
                else:
                    os.environ["OMO_COMMISSION_RPC"] = previous
                sys.path.remove(str(runtime_path))
                process.terminate()
                try:
                    process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
