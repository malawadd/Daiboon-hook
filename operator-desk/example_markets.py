"""Create optional example markets while the live issuer desk remains available."""
import json
from pathlib import Path
import threading
from platform_tour import build


class ExampleMarkets:
    def __init__(self, service, folder):
        self.service = service
        self.file = Path(folder) / "tour.json"
        self.lock = threading.RLock()
        self.thread = None
        self.error = None

    def status(self):
        with self.lock:
            data = json.loads(self.file.read_bytes()) if self.file.exists() else {}
            if self.thread and self.thread.is_alive():
                state = "running"
            elif data.get("completed"):
                state = "completed"
            elif self.error:
                state = "error"
            else:
                state = "available"
            return {"state":state,"commands":len(data.get("commands",{})),"detail":self.error}

    def start(self, body):
        if body:
            raise ValueError("The built-in walkthrough accepts no parameters.")
        with self.lock:
            status = self.status()
            if status["state"] in ("completed","running"):
                return status
            self.error = None
            def run():
                try:
                    build(self.service, self.file)
                except Exception as exc:
                    with self.lock:
                        self.error = str(exc)
            self.thread = threading.Thread(target=run,name="example-markets",daemon=True)
            self.thread.start()
            return self.status()
