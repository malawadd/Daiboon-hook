"""Verify the public launcher, seeded tour, live portfolio, reader and persistence."""
from contextlib import contextmanager
from pathlib import Path
import subprocess
import sys
import threading
import time

ROOT=Path(__file__).resolve().parents[2]


@contextmanager
def run(folder):
    server=subprocess.Popen([sys.executable,str(ROOT/"operator-desk/server.py"),"--guided-platform","--data-dir",str(folder),"--port","0"],
                            stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
    import queue
    messages=queue.Queue()
    def monitor():
        for line in server.stdout: messages.put(line)
        messages.put(None)
    thread=threading.Thread(target=monitor,daemon=True)
    thread.start()
    deadline=time.monotonic()+480
    lines=[]
    try:
        while time.monotonic()<deadline:
            try: line=messages.get(timeout=1)
            except queue.Empty:continue
            if line is None: raise RuntimeError("Launch failed: "+ "".join(lines[-8:]))
            lines.append(line)
            if line.startswith("Operator desk ready at "):
                yield line.split()[-1]
                return
        raise TimeoutError("Portfolio launch timed out")
    finally:
        import signal
        if sys.platform != "win32" and server.poll() is None:server.send_signal(signal.SIGINT)
        elif server.poll() is None:
            subprocess.run(["taskkill", "/PID", str(server.pid), "/T", "/F"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
        try:server.wait(timeout=10)
        except subprocess.TimeoutExpired:server.kill();server.wait()
        thread.join(timeout=2)
