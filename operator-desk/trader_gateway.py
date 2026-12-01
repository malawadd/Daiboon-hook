"""Local customer-only HTTP surface for the private funded test trader."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import threading
from urllib.parse import parse_qs, urlsplit

from mandates import Conflict
from trader_market import PAIR_FIELDS
from wallet_kits import customer_kit


PUBLIC = Path(__file__).resolve().parent / 'public'
ASSETS = {'/trade.css': 'text/css; charset=utf-8', '/trade.js': 'text/javascript; charset=utf-8','/wallet-trade.html':'text/html; charset=utf-8','/wallet-trade.js':'text/javascript; charset=utf-8'}
CHROME = '<header class="customer-bar"><a href="/trade.html">Open Market Operators</a><span>Customer portal</span></header>'


class TraderHandler(BaseHTTPRequestHandler):
    def reply(self, status, body, content_type='application/json; charset=utf-8'):
        data=body if isinstance(body,bytes) else json.dumps(body,allow_nan=False).encode()
        self.send_response(status)
        headers={
            'Content-Type': content_type, 'Content-Length': str(len(data)), 'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        }
        for key,value in headers.items():self.send_header(key,value)
        self.end_headers()
        self.wfile.write(data)

    def handle_request(self,post):
        try:
            host=self.headers.get('Host')
            if host not in (f'localhost:{self.server.server_port}',f'127.0.0.1:{self.server.server_port}'):
                raise PermissionError('Use the local customer portal address')
            if post and (self.headers.get('Origin') not in (None,'http://'+host) or self.headers.get('Sec-Fetch-Site')=='cross-site'):
                raise PermissionError('Customer orders require a same-origin request')
            parsed=urlsplit(self.path)
            if not post and parsed.path in ('/','/trade.html'):
                html=(PUBLIC/'trade.html').read_text(encoding='utf-8')
                html=html.replace('<link rel="stylesheet" href="/nav.css">','').replace('<script defer src="/nav.js"></script>','')
                html=html.replace('<body><div data-omo-nav></div>', '<body data-customer-only>'+CHROME)
                return self.reply(200,html.encode(),'text/html; charset=utf-8')
            if not post and parsed.path=='/customer-wallet.zip' and not parsed.query:
                return self.reply(200, customer_kit(), 'application/zip')
            if not post and parsed.path in ASSETS and (not parsed.query or parsed.path=="/wallet-trade.html"):
                return self.reply(200,(PUBLIC/parsed.path[1:]).read_bytes(),ASSETS[parsed.path])
            if not post and parsed.path=='/api/trader-markets':
                if not parsed.query:
                    return self.reply(200,self.server.trading.markets())
                params=parse_qs(parsed.query,keep_blank_values=True,strict_parsing=True,max_num_fields=len(PAIR_FIELDS))
                if params.keys()!=PAIR_FIELDS or any(len(values)!=1 for values in params.values()):
                    raise ValueError('Provide one network, one input token and one output token')
                return self.reply(200,self.server.trading.pair_markets(**{key:values[0] for key,values in params.items()}))
            if not post and parsed.path=='/api/trader-market':
                params=parse_qs(parsed.query,strict_parsing=True,max_num_fields=1)
                if set(params)!={'id'} or len(params['id'])!=1:raise ValueError('Specify one market ID')
                return self.reply(200,self.server.trading.market(params['id'][0]))
            wallet_ops={'/api/customer-wallet/'+s:s for s in ('state','fund','prepare','submit')}
            if post and (parsed.path in ('/api/trader-quote','/api/trader-order','/api/service-check') or parsed.path in wallet_ops) and not parsed.query:
                size=int(self.headers.get('Content-Length','-1'))
                if self.headers.get_content_type()!='application/json' or not 1<=size<=12000:
                    raise ValueError('Send a bounded JSON order or quote request')
                body=json.loads(self.rfile.read(size))
                if parsed.path in wallet_ops:
                    return self.reply(200,self.server.trading.wallet(wallet_ops[parsed.path],body))
                if parsed.path == '/api/service-check':
                    return self.reply(200,self.server.trading.service_check(body))
                action=self.server.trading.quote if parsed.path=='/api/trader-quote' else self.server.trading.order
                return self.reply(200,action(body))
            raise KeyError('Unknown customer endpoint')
        except PermissionError as e:self.reply(403,{'error':str(e)})
        except KeyError as e:self.reply(404,{'error':str(e.args[0])})
        except Conflict as e:self.reply(409,{'error':str(e)})
        except (ValueError,TypeError,OverflowError) as e:self.reply(400,{'error':str(e)})
        except (BrokenPipeError,ConnectionResetError):pass
        except Exception:
            import traceback
            traceback.print_exc()
            self.reply(500,{'error':'Customer request failed. Check the local runtime.'})

    def do_GET(self):
        self.handle_request(False)

    def do_POST(self):
        self.handle_request(True)

    def log_message(self,fmt,*args):
        pass


@contextmanager
def trader_listener(desk,port=0):
    with ThreadingHTTPServer(('127.0.0.1',port),TraderHandler) as server:
        server.trading=desk.product('trading')
        server.port=server.server_port
        server.url=f'http://127.0.0.1:{server.port}/trade.html'
        desk.trader_gateway=server
        thread=threading.Thread(target=server.serve_forever,daemon=True)
        thread.start()
        try:yield server
        finally:
            server.shutdown()
            thread.join()
            desk.trader_gateway=None
