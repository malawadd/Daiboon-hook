"""Expose the committed private chain without publishing Anvil's snapshot methods."""

from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading


READ_METHODS = {
    "web3_clientVersion", "web3_sha3", "net_version", "eth_accounts", "eth_blockNumber", "eth_call",
    "eth_chainId", "eth_estimateGas", "eth_feeHistory", "eth_gasPrice", "eth_getBalance", "eth_getBlockByHash",
    "eth_getBlockByNumber", "eth_getCode", "eth_getLogs", "eth_getStorageAt", "eth_getTransactionByHash",
    "eth_getTransactionCount", "eth_getTransactionReceipt", "eth_maxPriorityFeePerGas",
}
WRITE_METHODS = {"eth_sendRawTransaction", "evm_setNextBlockTimestamp", "evm_mine"}


@contextmanager
def committed_rpc(node):
    from chain_runtime import chain_access

    class Handler(BaseHTTPRequestHandler):
        def reply(self, status, raw):
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def error(self, status, code, message, request_id=None):
            self.reply(status, json.dumps({"jsonrpc": "2.0", "id": request_id,
                                           "error": {"code": code, "message": message}}).encode())

        def do_POST(self):
            try:
                port = self.server.server_port
                if (self.path != "/" or self.headers.get("Origin") is not None or
                        self.headers.get("Host") not in {f"127.0.0.1:{port}", f"localhost:{port}"}):
                    return self.error(403, -32600, "Use the local commissioning RPC client.")
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 1_048_576:
                    return self.error(413, -32600, "Invalid commissioning RPC request length.")
                raw = self.rfile.read(length)
                packet = json.loads(raw)
                calls = packet if isinstance(packet, list) else [packet]
                if not calls or any(not isinstance(call, dict) or not isinstance(call.get("method"), str) for call in calls):
                    raise ValueError("Invalid JSON-RPC request")
                methods = {call["method"] for call in calls}
                write = isinstance(packet, dict) and methods <= WRITE_METHODS
                if not write and not methods <= READ_METHODS:
                    request_id = packet.get("id") if isinstance(packet, dict) else None
                    return self.error(200, -32601, "This method is unavailable on the committed chain listener.", request_id)
                with (node.lock if write else node.lock.read()), chain_access(node.directory, readonly=not write):
                    if node.unhealthy or (node.directory / "inflight.json").exists():
                        return self.error(503, -32000, "Reconcile the outstanding private-chain checkpoint.")
                    upstream = HTTPConnection("127.0.0.1", node.rpc.port, timeout=20)
                    try:
                        upstream.request("POST", "/", raw, {"Content-Type": "application/json"})
                        response = upstream.getresponse()
                        status, result = response.status, response.read()
                    finally:
                        upstream.close()
                        if write and methods != {"evm_setNextBlockTimestamp"}:
                            try:
                                node.checkpoint()
                            except Exception:
                                node.unhealthy = True
                                raise
                return self.reply(status, result)
            except (ValueError, TypeError):
                return self.error(400, -32600, "Invalid commissioning RPC request.")
            except (BrokenPipeError, ConnectionResetError):
                return
            except (OSError, RuntimeError):
                return self.error(503, -32000, "The committed commissioning chain is unavailable.")

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        serving = threading.Thread(target=server.serve_forever, daemon=True)
        serving.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}"
        finally:
            server.shutdown()
            serving.join()
