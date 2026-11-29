"""Sign a live browser-displayed commission with a separately installed Foundry Cast wallet."""
import argparse
from contextlib import contextmanager
import json
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from commission_node import commissioning_node
from server import Desk, Handler, ThreadingHTTPServer


@contextmanager
def serve(folder):
    with commissioning_node(folder / 'chain') as node, ThreadingHTTPServer(('127.0.0.1', 0), Handler) as http:
        http.app = Desk(folder / 'app.db', commission_node=node)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{http.server_port}'
        finally:
            http.shutdown()
            thread.join()


def check(cast, chromium):
    from playwright.sync_api import expect, sync_playwright
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        password = folder / 'pass'
        password.write_text(secrets.token_urlsafe(40))
        password.chmod(0o600)
        keystore_dir = folder / 'test-keystore'
        keystore_dir.mkdir()
        import os
        subprocess.run([cast, 'wallet', 'new', str(keystore_dir), 'issuer'],
                       env=dict(os.environ, CAST_PASSWORD=password.read_text()), check=True, capture_output=True)
        keystore = next(keystore_dir.iterdir())
        signer = subprocess.check_output([cast, 'wallet', 'address', '--keystore', str(keystore), '--password-file', str(password)], text=True).strip()
        with serve(folder) as base, sync_playwright() as driver:
            def post(path, data):
                req = urllib.request.Request(base + path, data=json.dumps(data).encode(),
                                             headers={'Content-Type':'application/json'})
                with urllib.request.urlopen(req, timeout=180) as response:
                    return json.load(response)
            terms = dict(token=uuid4().hex, title='External wallet pilot',issuer='issuer', objective='Quote an exact sale',
                         asset_inventory='100000000000',quote_inventory='100000000000',flow_budget='20000000000',
                         service_budget='1000000000',term_seconds=86400,trade_size='1000000000',direction='asset_to_quote',
                         max_deploy_bps=9500,fee_rights='issuer',exit_right='issuer_recall',reference='One quote per share at setup',
                         issuer_wallet=signer)
            work = post('/api/commissions', terms)
            def action(act,role,**fields):
                return post('/api/commission-action',dict(id=work['id'],revision=work['revision'],token=uuid4().hex,
                                                        action=act,role=role,**fields))
            work = action('review','curator',offer_id='range',decision='approve',rationale='Eligible retainer and issuer-owned fee rights.')
            work = action('select','issuer',offer_id='range')
            try:
                action('provision','issuer')
            except urllib.error.HTTPError as err:
                assert err.code==400 and 'wallet' in err.read().decode().lower()
            else:
                raise AssertionError('Unsigned commission was accepted')
            browser = driver.chromium.launch(executable_path=chromium, args=['--no-sandbox'])
            page = browser.new_page()
            page.goto(f'{base}/issuer-wallet.html?commission={work["id"]}')
            page.get_by_role('button',name='Review exact terms').click()
            expect(page.locator('#message')).to_contain_text(signer.lower())
            message = page.locator('#message').inner_text()
            assert 'range' in message
            sig = subprocess.check_output([cast,'wallet','sign',message,'--keystore',str(keystore),'--password-file',str(password)],text=True).strip()
            page.locator('#manual summary').click()
            page.locator('#signature').fill(sig)
            page.locator('#verify').click()
            expect(page.locator('#status')).to_contain_text('Signature verified')
            with page.expect_response(lambda r:r.url.endswith('/api/commission-action'),timeout=240000) as result:
                page.locator('#send').click()
            response = result.value
            assert response.ok, response.text()
            out = response.json()
            assert out['status']=='awaiting_acceptance' and out['consents'][0]['evidence']['issuer_wallet']==signer.lower()
            approval = out['consents'][0]['evidence']['consent_id']
            try:
                post('/api/commission-action',dict(id=out['id'],revision=work['revision'],action='provision',
                    token=uuid4().hex,role='issuer',consent_id=approval))
            except urllib.error.HTTPError as err:
                assert err.code in (400,409)
            else:
                raise AssertionError('A stale consent was replayed')
            page.get_by_role('link',name='Inspect the latest issuer decision and receipt').click()
            expect(page.locator('#lookup')).to_contain_text('Matched the private node')
            page.locator('#lookup summary').click()
            expect(page.locator('#lookup')).to_contain_text(signer.lower())
            entry=json.loads(page.locator('#lookup pre').inner_text())['entry']
            assert entry['details']['issuer_consent']['wallet']==signer.lower()
            assert entry['details']['sender'].lower()!=signer.lower()
            browser.close()
            return {'signer':signer,'wallet':'Foundry Cast local encrypted keystore','wallet_signature_format':'EIP-191',
                    'exact_action':'provision','signed_revision':work['revision'],'native_receipts':len(out['history'][-1]['receipts']),
                    'displayed_terms_sha256':out['consents'][0]['evidence']['terms_sha256'],
                    'missing_signature_rejected':True,'old_revision_rejected':True,'commercial_consent_only':True,
                    'public_transactions':0,'issuer_decision_audit_tx':entry['tx_hash'],'actual_execution_signer':entry['details']['sender']}
if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--cast',required=True)
    parser.add_argument('--chromium',required=True)
    parser.add_argument('--out',type=Path)
    args=parser.parse_args()
    result=json.dumps(check(args.cast,args.chromium), indent=2)
    if args.out: args.out.write_text(result+'\n')
    print(result)
