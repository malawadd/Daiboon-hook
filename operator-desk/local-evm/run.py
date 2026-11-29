"""Anvil executable discovery and loopback JSON-RPC transport."""
import importlib.util
import http.client
import itertools
import json
from pathlib import Path
import platform
import shutil
import time

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def get_anvil(explicit):
    if explicit:
        return [str(Path(explicit).resolve())]
    spec = importlib.util.spec_from_file_location("verified_anvil_install", HERE / "install_anvil.py")
    installer = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(installer)
    try:
        verified = installer.cached()
    except ValueError:
        verified = None
    if verified:
        return [str(verified)]
    if shutil.which("anvil"):
        return [shutil.which("anvil")]
    # Launch the native binary directly so closing the application also closes
    # its node on Windows and Unix, including npm optional-dependency installs.
    system = {"Darwin": "darwin", "Linux": "linux", "Windows": "win32"}.get(platform.system())
    machine = {"x86_64": "amd64", "amd64": "amd64", "aarch64": "arm64",
               "arm64": "arm64"}.get(platform.machine().lower())
    if system and machine:
        packages = PROJECT / "contracts/node_modules/@foundry-rs"
        executable = "anvil.exe" if system == "win32" else "anvil"
        for binary in (packages / f"anvil-{system}-{machine}/bin" / executable,
                       packages / "anvil" / executable):
            if binary.is_file():
                return [str(binary)]
    raise RuntimeError("Run python operator-desk/local-evm/install_anvil.py, install Anvil, or pass --anvil /path/to/anvil")


class RPC:
    def __init__(self, port):
        self.port = port
        self.counter = itertools.count(1)

    def __call__(self, method, *params):
        # The destination is hardwired to the newly spawned local node.
        request_id = next(self.counter)
        payload = json.dumps(dict(jsonrpc="2.0", method=method, params=params, id=request_id))
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.request("POST", "/", payload, {"Content-Type": "application/json"})
            response = conn.getresponse()
            require(response.status == 200, "Unexpected local HTTP response")
            result = json.load(response)
        finally:
            conn.close()
        require(result.get("id") == request_id, "Unexpected RPC id")
        if "error" in result:
            raise RuntimeError(f"{method}: {result['error']}")
        return result["result"]

    def read(self, to, data, sender=None):
        tx = {"to": to, "data": data}
        if sender:
            tx["from"] = sender
        return self("eth_call", tx, "latest")

    def send(self, tx):
        tx_hash = self("eth_sendTransaction", tx)
        for _ in range(200):
            receipt = self("eth_getTransactionReceipt", tx_hash)
            if receipt is not None:
                return receipt
            time.sleep(.05)
        raise RuntimeError("Local transaction timed out: " + tx_hash)

    def digest(self, data):
        return self("web3_sha3", data)

    def signature_hash(self, signature):
        return self.digest("0x" + signature.encode("ascii").hex())
