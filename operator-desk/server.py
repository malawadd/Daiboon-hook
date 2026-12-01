"""Loopback commissioning desk for synthetic Uniswap v4 markets."""
import argparse
import json
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from mandates import Conflict

HERE = Path(__file__).resolve().parent
MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
}
STATIC = {
    path.name: path for path in (HERE / "public").iterdir()
    if path.is_file() and path.suffix in MIME
}
MAX_BODY = 96_000

class Desk:
    def __init__(self, db, commission_node=None):
        self.commission_node = commission_node
        self._commissions = None
        self._wallets = None
        self.gateway = None
        self._trials = None
        self._product_lock = threading.RLock()
        self._product_services = {}
        self.examples = None
        self._commission_init = threading.Lock()
        self._commission_db = Path(db).with_name(Path(db).stem + "-commissions.sqlite3")
    def product(self, name):
        with self._product_lock:
            if name not in self._product_services:
                service = self.commission_service()
                if name == "accounts":
                    from issuer_accounts import IssuerAccounts
                    product = IssuerAccounts(self._commission_db,self.commission_node)
                elif name == "activity":
                    from activity_feed import ActivityFeed
                    product = ActivityFeed(self._commission_db,service,self.commission_node)
                elif name == "templates":
                    from issuer_templates import IssuerTemplates
                    product = IssuerTemplates(self._commission_db, service)
                elif name == "trading":
                    from trader_market import TraderMarket
                    product = TraderMarket(service, self.commission_node)
                elif name == "operations":
                    from operations import Operations
                    product = Operations(self._commission_db, service)
                elif name == "finance":
                    from market_finance import MarketFinance
                    product = MarketFinance(self._commission_db)
                elif name == "evaluation":
                    from evaluation_studio import EvaluationStudio
                    product = EvaluationStudio(self._commission_db, service, self.commission_node)
                else:
                    raise KeyError("Unknown product workspace")
                self._product_services[name] = product
            return self._product_services[name]

    def supplier_access(self):
        if self.gateway is None:
            raise ValueError("Start the private commissioning platform to manage supplier invitations.")
        return self.gateway

    def trials(self):
        if self._trials is None:
            from pilot_trial import PilotTrials
            self._trials = PilotTrials(self._commission_db,self.commission_service().get)
        return self._trials

    def commission_service(self):
        with self._commission_init:
            if self._commissions is None:
                from commissioning import Commissioning
                from issuer_wallet import WalletConsent
                node = self.commission_node
                self._wallets = WalletConsent(self._commission_db, node.rpc if node else None)
                self._commissions = Commissioning(self._commission_db, run=node.run if node else None,
                                                  consent_check=self._wallets.check)
            return self._commissions

    def get(self,path,params):
        if path == '/api/market-graph':
            from market_graph import market_graph
            self.commission_service()
            return market_graph(self._commission_db, self.commission_node, params)
        def arg(name):
            values=params.get(name,[])
            if len(values)!=1:raise ValueError("Provide "+name)
            return values[0]
        def optional(name):
            return arg(name) if name in params else None
        if path == "/api/platform-examples":
            return self.examples.status() if self.examples else {"state":"unavailable","commands":0}
        if path == "/api/issuer-accounts":return self.product("accounts").list()
        if path == "/api/activity-markets":return self.product("activity").catalog()
        if path in ("/api/activity", "/api/activity-event"):
            from activity_feed import activity_query
            return activity_query(self.product("activity"), path, params)
        if path == "/api/activity-receipt":return self.product("activity").receipt(arg("id"),arg("hash"))
        if path == "/api/activity-export":return self.product("activity").export(arg("id"))
        if path == "/api/providers":
            self.commission_service()
            from supplier_directory import SupplierDirectory
            return SupplierDirectory(self._commission_db).catalog()
        if path == "/api/issuer-templates":return self.product("templates").list()
        if path == "/api/issuer-template-origin":return self.product("templates").origin(arg("id"))
        if path == "/api/issuer-template":return self.product("templates").get(arg("id"),optional("version"))
        if path == "/api/trader-markets":
            result=self.product("trading").markets()
            return {**result,"customer_url":getattr(getattr(self,"trader_gateway",None),"url",None)}
        if path == "/api/trader-market":return self.product("trading").market(arg("id"))
        if path == "/api/operations":return self.product("operations").overview()
        if path == "/api/operations-history":return self.product("operations").history(arg("id"),optional("before"))
        if path == "/api/operations-case":return self.product("operations").case(arg("id"))
        if path == "/api/finance-markets":return self.product("finance").catalog()
        if path == "/api/finance-statement":
            return self.product("finance").statement(arg("id"),optional("first"),optional("last"),optional("provider"))
        if path == "/api/evaluations":return self.product("evaluation").catalog()
        if path == "/api/evaluation":return self.product("evaluation").get(arg("id"))
        if path == "/api/buyer-trials":return self.trials().list()
        if path == "/api/buyer-trial":return self.trials().get(arg("id"))
        if path == "/api/supplier-invitations":return self.supplier_access().list(arg("id"))
        if path == "/api/commission-comparison":return self.commission_service().comparison(arg("id"),arg("sha256"))
        if path == "/api/commission-portfolio":
            from commission_portfolio import portfolio
            self.commission_service()
            return portfolio(self._commission_db)
        if path == "/api/commissions":return self.commission_service().list()
        if path == "/api/commission":return self.commission_service().get(arg("id"))
        if path == "/api/commission-runtime":
            return {"connected": bool(self.commission_node), "chain_id": 31337 if self.commission_node else None}
        raise KeyError("Unknown endpoint")
    def post(self,path,body):
        if path == "/api/service-check":return self.product("trading").service_check(body)
        if path == "/api/issuer-accounts":return self.product("accounts").create(body)
        if path == "/api/platform-examples":
            if not self.examples:raise ValueError("Start a live commissioning platform to create examples.")
            return self.examples.start(body)
        if path == "/api/issuer-template-save":return self.product("templates").save(body)
        if path == "/api/issuer-template-revise":return self.product("templates").revise(body)
        if path == "/api/issuer-template-duplicate":return self.product("templates").duplicate(body)
        if path == "/api/issuer-template-instantiate":return self.product("templates").instantiate(body)
        if path == "/api/trader-quote":return self.product("trading").quote(body)
        if path == "/api/trader-order":return self.product("trading").order(body)
        if path == "/api/operations-case":return self.product("operations").change(body)
        if path == "/api/operations-review":return self.product("operations").review(body)
        if path == "/api/operations-outage":return self.product("operations").report_outage(body)
        if path == "/api/operations-refresh":return self.product("operations").refresh(body)
        if path == "/api/evaluations":return self.product("evaluation").run(body)
        if path == "/api/buyer-trials":return self.trials().create(body)
        if path == "/api/buyer-trial-observation":return self.trials().observe(body)
        if path == "/api/supplier-invitations":return self.supplier_access().issue(body)
        if path == "/api/supplier-invitation-revoke":return self.supplier_access().revoke(body)
        if path == "/api/commissions":return self.commission_service().create(body)
        if path == "/api/commission-action":return self.commission_service().act(body["id"],body)
        if path == "/api/issuer-challenge":
            workspace = self.commission_service().get(body["id"])
            return self._wallets.issue(workspace, body)
        if path == "/api/issuer-signature":
            self.commission_service()
            return self._wallets.verify(body)
        raise KeyError("Unknown endpoint")

class Handler(BaseHTTPRequestHandler):
    server_version="OperatorDesk/1"
    def send_data(self,status,data,ctype="application/json; charset=utf-8",attachment=None):
        raw=data if isinstance(data,bytes) else json.dumps(data,ensure_ascii=False,allow_nan=False).encode()
        self.send_response(status)
        for k,v in {"Content-Type":ctype,"Content-Length":str(len(raw)),"Cache-Control":"no-store",
                    "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer",
                    "Content-Security-Policy":"default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}.items():
            self.send_header(k,v)
        if attachment:self.send_header("Content-Disposition", f'attachment; filename="{attachment}"')
        self.end_headers()
        self.wfile.write(raw)
    def handle_request(self,post):
        port=self.server.server_port
        host=self.headers.get("Host","")
        if host not in (f"localhost:{port}",f"127.0.0.1:{port}"):
            return self.send_data(403,{"error":"Local access only"})
        if post and (self.headers.get("Origin") not in (None,"http://"+host) or
                     self.headers.get("Sec-Fetch-Site")=="cross-site"):
            return self.send_data(403,{"error":"Cross-origin request rejected"})
        url=urlsplit(self.path)
        try:
            if post:
                if self.headers.get_content_type()!="application/json":raise ValueError("Send application/json")
                length=int(self.headers.get("Content-Length","-1"))
                if not 1 <= length <= MAX_BODY:raise ValueError("Invalid JSON body length")
                body=json.loads(self.rfile.read(length))
                if not isinstance(body,dict):raise ValueError("Request body must be an object")
                result=self.server.app.post(url.path,body)
            elif url.path == "/api/market-handoff":
                query=parse_qs(url.query,max_num_fields=1)
                if set(query)!={"id"} or len(query["id"])!=1:
                    raise ValueError("Choose one funded market")
                identifier=query["id"][0]
                if len(identifier)!=32 or any(c not in "0123456789abcdef" for c in identifier):raise ValueError("Invalid commission ID")
                from market_handoff import build_handoff
                bundle=build_handoff(self.server.app,identifier)
                return self.send_data(200,bundle,"application/zip","market-handoff-"+identifier+".zip")
            elif url.path.startswith("/api/"):
                result=self.server.app.get(url.path,parse_qs(url.query,max_num_fields=8))
            else:
                name = url.path[1:] or "welcome.html"
                if name == "issuer_client.py":
                    return self.send_data(200, (HERE / "product-review" / name).read_bytes(), "text/plain; charset=utf-8")
                asset = STATIC.get(name)
                if asset is None:
                    raise KeyError("Unknown page")
                content_type = MIME[asset.suffix]
                return self.send_data(200, asset.read_bytes(), content_type)
            self.send_data(200,result)
        except Conflict as exc:self.send_data(409,{"error":str(exc)})
        except KeyError as exc:self.send_data(404,{"error":str(exc.args[0])})
        except (ValueError,TypeError,OverflowError) as exc:self.send_data(400,{"error":str(exc)})
        except (BrokenPipeError,ConnectionResetError):pass
        except Exception:
            import traceback
            traceback.print_exc()
            self.send_data(500,{"error":"Operation failed. See the local server log."})
    def do_GET(self):self.handle_request(False)
    def do_POST(self):self.handle_request(True)
    def log_message(self,fmt,*args):pass

def saved_listener_port(directory, filename, port):
    path = directory / filename
    if port is None:
        port = int(path.read_text(encoding="utf-8")) if path.exists() else 0
    if not 0 <= port <= 65535:
        raise ValueError("Choose a listener port between 0 and 65535")
    return path, port


def main():
    from commission_node import commissioning_node
    from example_markets import ExampleMarkets
    from supplier_gateway import supplier_listener
    from trader_gateway import trader_listener

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8788)
    parser.add_argument("--data-dir", type=Path, default=Path.home() / ".daiboon")
    parser.add_argument("--open", action="store_true")
    parser.add_argument("--anvil", help="Path to the Anvil executable")
    parser.add_argument("--platform", "--commissioning", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--guided-platform", action="store_true", help="Create the two synthetic walkthrough markets")
    parser.add_argument("--supplier-port", type=int)
    parser.add_argument("--trader-port", type=int)
    args = parser.parse_args()

    args.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    with commissioning_node(args.data_dir / "commissioning-chain", args.anvil, install_missing=True) as node:
        with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
            server.app = Desk(args.data_dir / "desk.sqlite3", commission_node=node)
            server.app.examples = ExampleMarkets(server.app.commission_service(), args.data_dir)
            if args.guided_platform:
                from platform_tour import build
                build(server.app.commission_service(), args.data_dir / "tour.json")
            supplier_file, supplier_port = saved_listener_port(args.data_dir, "supplier-port.txt", args.supplier_port)
            trader_file, trader_port = saved_listener_port(args.data_dir, "trader-port.txt", args.trader_port)
            with supplier_listener(server.app, supplier_port) as supplier, trader_listener(server.app, trader_port) as trader:
                supplier_file.write_text(str(supplier.port), encoding="utf-8")
                trader_file.write_text(str(trader.port), encoding="utf-8")
                url = f"http://127.0.0.1:{server.server_port}/platform.html"
                print(f"Operator desk ready at {url}", flush=True)
                if args.open:
                    webbrowser.open(url)
                server.serve_forever()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (RuntimeError, OSError, ValueError) as exc:
        sys.exit(str(exc))
