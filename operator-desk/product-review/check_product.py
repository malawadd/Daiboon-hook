"""Exercise linked role workflows through a disposable, normally launched commissioning platform."""
import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import shutil
import subprocess
import sys
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'operator-desk/tests'))
from check_platform_entry import run
from issuer_client import call

PAGES = ('welcome', 'platform', 'commissioning', 'operations', 'trade', 'evaluation', 'finance',
         'buyer-trial', 'providers', 'templates', 'activity')


def capture(tab, selector, url, method='POST'):
    target = '/api/' + url
    with tab.expect_response(lambda r: urlsplit(r.url).path == target and r.request.method == method,
                             timeout=180000) as pending:
        tab.locator(selector).click()
    response = pending.value
    data = response.json()
    if not response.ok:
        raise AssertionError((response.status, data))
    return data


def client(origin, directory, *args):
    result = subprocess.run([sys.executable, str(Path(__file__).with_name('issuer_client.py')), '--desk', origin, *args],
                            cwd=directory, capture_output=True,text=True)
    if result.returncode:
        raise RuntimeError(result.stderr.strip())
    return json.loads(result.stdout)


def verify(folder, chromium):
    from playwright.sync_api import sync_playwright, expect
    result = {'scope':'Private local fixture, synthetic funds and automated browser. No invited outside participant or commercial observation.'}
    with sync_playwright() as engine:
        browser = engine.chromium.launch(executable_path=chromium,args=['--no-sandbox'])
        tab = browser.new_page(viewport={'width':1280,'height':800})
        errors = []
        tab.on('pageerror',lambda exc:errors.append(str(exc)))
        with run(folder) as initial_url:
            origin = initial_url.rsplit('/',1)[0]
            cards = call(origin,'commission-portfolio')['commissions']
            active = next(x for x in cards if x['status']=='active')
            closed = next(x for x in cards if x['status']=='closed')
            aid = active['id']
            qid = '?id=' + aid
            tab.goto(origin + '/')
            first_title = tab.title()
            tab.locator('a[href="/platform.html"]:visible').first.click()
            expect(tab.locator('#markets')).to_contain_text(active['title'])
            tab.locator(f'a[href="/trade.html{qid}"]:visible').first.click()
            expect(tab.locator('#marketTitle')).to_have_text(active['title'])
            tab.locator('#amount').fill('100')
            quote = capture(tab,'#preview','trader-quote')
            assert quote['status']=='quoted' and quote['commission_id']==aid and quote['amount']=='100000000'
            order = capture(tab,'#execute','trader-order')
            assert order['status']=='filled' and order['verified_at_execution'] and order['input_debited']==quote['amount']
            assert int(order['output_credited'])>=int(order['minimum_out'])>0 and order['pool_id']==active['pool_id']
            expect(tab.locator('#execution')).to_contain_text(order['tx_hash'])
            tab.locator('#execution a[href^="/finance.html?"]').click()
            expect(tab.locator('#marketTitle')).to_have_text(active['title'])
            with tab.expect_download() as outgoing:
                tab.locator('#json').click()
            statement = json.loads(Path(outgoing.value.path()).read_bytes())
            assert statement['request_id']==aid and statement['pool_id']==order['pool_id']
            assert statement['closing']['block']>=order['block'] and statement['reconciliation']['market_escrow_residual_raw']=='0'
            tab.locator('#recall').click()
            expect(tab.locator('#requestTitle')).to_contain_text(active['title'])
            record = call(origin,'commission'+qid)
            last = next(r for r in record['history'] if r['action']=='trade' and r['revision']==order['revision'])
            assert any(r['transactionHash']==order['tx_hash'] for r in last['receipts'])
            tab.goto(origin+'/activity.html'+qid+'&tx='+order['tx_hash'])
            expect(tab.locator('#lookup')).to_contain_text(order['tx_hash'])
            expect(tab.locator('#lookup')).to_contain_text('Both transfers match the order.')
            native_check=call(origin,'activity-receipt'+qid+'&hash='+order['tx_hash'])
            assert native_check['verification']['status']=='canonical'
            result['activity_receipt_verified']=native_check['verification']['status']
            result['customer_to_issuer'] = dict(commission=aid, pool_id=order['pool_id'], quote_block=quote['block'],
                transaction=order['tx_hash'], input_raw=order['input_debited'], output_raw=order['output_credited'],
                statement_sha256=statement['sha256'], issuer_revision=order['revision'])

            tab.goto(origin + '/operations.html' + qid + '&view=cases')
            tab.locator('#newCase').click()
            form = tab.locator('#caseForm')
            form.locator('[name=title]').fill('Investigate recorded customer settlement')
            form.locator('[name=actor]').fill('Local reviewer')
            form.locator('[name=note]').fill('Customer receipt '+order['tx_hash'])
            case = capture(tab,'#caseForm button[type=submit],#caseForm button:not([type])','operations-case')
            assert case['commission_id']==aid and case['status']=='open' and order['tx_hash'] in case['events'][0]['note']
            tab.locator('#caseForm [name=action]').select_option('resolve')
            tab.locator('#caseForm [name=actor]').fill('Local reviewer')
            tab.locator('#caseForm [name=note]').fill('Issuer journal and customer receipt match.')
            resolved = capture(tab,'#caseForm button[type=submit],#caseForm button:not([type])','operations-case')
            assert resolved['id']==case['id'] and resolved['status']=='resolved'
            result['resolved_case'] = {'id':case['id'],'revision':resolved['revision'],'commission_id':aid}

            tab.goto(origin + '/finance.html?id='+closed['id'])
            expect(tab.locator('#marketTitle')).to_have_text(closed['title'])
            with tab.expect_download() as csv:
                tab.locator('#csv').click()
            file = Path(csv.value.path()).read_text()
            assert 'provider_payment' in file and closed['id'] in file
            result['closed_market_payment_export'] = closed['id']

            client(origin,folder,'draft','request.json','--title','Launch team integration request')
            issued = client(origin,folder,'issue','request.json')
            assert client(origin,folder,'issue','request.json')==issued
            exported = client(origin,folder,'export',aid,'record.json')
            raw_record = json.loads((folder/'record.json').read_bytes())
            assert raw_record['market']['poolId']==order['pool_id']
            assert any(r['transactionHash']==order['tx_hash'] for h in raw_record['history'] for r in h['receipts'])
            result['separate_issuer_client'] = {'new_request':issued['id'],'duplicate_retained_revision':issued['revision'],
                                               'export_sha256':exported['sha256']}
            visited, paths = {}, {}
            for page in PAGES:
                response = tab.goto(origin + '/' + page + '.html')
                assert response and response.ok, page
                expect(tab.locator('main h1').first).to_be_visible()
                visited[page] = tab.locator('main h1').first.inner_text()
                links = tab.locator('a[href]').evaluate_all('(links)=>links.map(a=>a.pathname)')
                paths[page] = {name for name in PAGES if '/'+name+'.html' in links}
            reachable = {'welcome'}
            while True:
                found = reachable.union(*(paths[n] for n in reachable))
                if found == reachable:break
                reachable = found
            assert set(PAGES)==reachable, sorted(set(PAGES)-reachable)
            result['linked_workspaces_from_welcome']=sorted(reachable)
            result['first_title']=first_title
            result['pages'] = visited
        with run(folder) as restored_url:
            base = restored_url.rsplit('/',1)[0]
            same = call(base,'trader-market?id='+aid)
            order_row = next(o for o in same['orders'] if o['tx_hash']==order['tx_hash'])
            assert order_row['verified_at_execution'] and order_row['output_credited']==order['output_credited']
            assert call(base,'operations-case?id='+case['id'])==resolved
            assert call(base,'commission?id='+issued['id'])['revision']==issued['revision']
            result['restart_verified']=['customer_order','resolved_incident','issuer_request']
        assert not errors, errors
        result['uncaught_browser_errors']=errors
        browser.close()
    return result


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--chromium',required=True)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--copy-seed',type=Path,help='Optional disposable guided-tour directory to copy before running. The source is never modified.')
    args=parser.parse_args()
    with TemporaryDirectory(prefix='omo-role-review-') as temp:
        folder=Path(temp)
        if args.copy_seed:
            shutil.copytree(args.copy_seed,folder,dirs_exist_ok=True)
        result=verify(folder,args.chromium)
    args.out.write_text(json.dumps(result,indent=2,ensure_ascii=False)+'\n')
    print(json.dumps(result,indent=2,ensure_ascii=False))
