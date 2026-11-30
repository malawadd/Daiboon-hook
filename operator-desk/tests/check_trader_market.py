"""Exercise two exact-input routes on the commissioned pool using the customer product."""
import argparse
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import urlencode
from urllib.request import Request, urlopen

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from commissioning import Commissioning
from commission_node import commissioning_node
from mandates import Conflict
from trader_gateway import trader_listener
from trader_market import TraderMarket
from test_commissioning import request


def check(folder,anvil,chromium=None):
    with commissioning_node(folder/'chain',anvil) as node:
        service=Commissioning(folder/'desk.sqlite',node.run)
        w=service.create(request(title='Customer execution market'))
        for i,(action,actor,extra) in enumerate([
                ('review','curator',{'offer_id':'range','decision':'approve','rationale':'Funded supplier'}),
                ('select','issuer2',{'offer_id':'range'}),('provision','issuer2',{}),('accept','operator',{}),
                ('accept','fallback',{}),('launch','issuer2',{}),('operate','operator',{})]):
            w=service.act(w['id'],dict(token='set-'+str(i),revision=w['revision'],action=action,role=actor,**extra))
        trader=TraderMarket(service,node)
        assert trader.markets()['markets'][0]['id']==w['id']
        def quote(amount,direction):
            return trader.quote(dict(id=w['id'],amount=amount,direction=direction))
        def order(q,minimum=None):
            return trader.order(dict(quote_id=q['id'],minimum_out=minimum or q['amount_out']))
        expired=quote('38000000','asset_to_quote')
        with patch('trader_market.time.time',return_value=expired['expires_at']+1):
            try: order(expired)
            except Conflict as e: assert 'expired' in str(e)
            else:raise AssertionError('Expired quote accepted')
        prior=quote('300000000','asset_to_quote')
        market=trader.markets()['markets'][0]
        pair=dict(network=market['network'],token_in=market['asset'],token_out=market['quote_token'])
        with trader_listener(SimpleNamespace(product=lambda _:trader)) as gateway:
            url=f'http://127.0.0.1:{gateway.port}'
            def http(path,body=None):
                req=Request(url+path,data=json.dumps(body).encode(),headers={'Content-Type':'application/json'}) if body is not None else url+path
                with urlopen(req,timeout=40) as response:
                    return json.load(response)
            matches=http('/api/trader-markets?'+urlencode(pair))['markets']
            assert [match['id'] for match in matches]==[w['id']]
            assert matches[0]['customer_direction']=='asset_to_quote'
            first=http('/api/trader-quote',dict(pair,amount='123456780'))
            assert first['status']=='quoted' and first['commission_id']==w['id'] and first['customer_direction']=='asset_to_quote'
            try: order(first,str(int(first['amount_out'])+1))
            except ValueError as e: assert 'exceeds' in str(e)
            else:raise AssertionError('Above-quote floor accepted')
            fill1=http('/api/trader-order',dict(quote_id=first['id'],minimum_out=first['amount_out']))
        assert fill1['verified_at_execution'] and fill1['amount_in']=='123456780' and int(fill1['amount_out'])>0
        assert order(first)==fill1
        stale=order(prior)
        assert stale['status']=='refused'
        second=quote('63750000','quote_to_asset')
        fill2=order(second)
        assert fill2['verified_at_execution'] and fill2['input_token']=='quote'
        assert len(trader.market(w['id'])['orders'])==2
        assert [r['result']['amountIn'] for r in service.get(w['id'])['history'] if r['action']=='trade']==['123456780','63750000']
        refused=quote('99999999999999999','asset_to_quote')
        assert refused['status']=='refused'
        report=dict(scope='Private Anvil test assets and trader signer',market=w['id'],pool=w['market']['poolId'],
                    canonical_fills=[fill1,fill2],duplicate_same_receipt=True,refused_stale=stale['reason'],
                    expired_refused=True,above_floor_refused=True,unavailable_depth=refused,
                    trader_and_issuer_journals_agree=True,pair_entry_http_fill=True)
        if chromium:
            import threading
            from http.server import ThreadingHTTPServer
            from server import Handler, Desk
            from playwright.sync_api import sync_playwright,expect
            with ThreadingHTTPServer(('127.0.0.1',0),Handler) as http:
                desk=Desk(folder/'app.sqlite',commission_node=node)
                desk._commissions=service
                http.app=desk
                thread=threading.Thread(target=http.serve_forever,daemon=True);thread.start()
                try:
                    with trader_listener(desk) as customer,sync_playwright() as p:
                        b=p.chromium.launch(executable_path=chromium,args=['--no-sandbox'])
                        page=b.new_page(viewport={'width':390,'height':844})
                        errors=[];page.on('pageerror',lambda err:errors.append(str(err)))
                        owner_url=f'http://127.0.0.1:{http.server_port}/trade.html?id='+w['id']
                        page.goto(owner_url)
                        expect(page.locator('#financeLink')).to_have_attribute('href','/finance.html?id='+w['id'])
                        expect(page.locator('#customerURL')).to_have_attribute('href',customer.url+'?id='+w['id'])
                        page.goto(customer.url+'?id='+'0'*32)
                        expect(page.locator('#loading')).to_contain_text('unavailable')
                        expect(page.locator('#quoteForm')).not_to_be_visible()
                        page.get_by_role('link',name='Open the market catalog').click()
                        assert customer.port!=http.server_port
                        for endpoint in ('/api/commissions','/api/supplier-request','/platform.html','/finance.html'):
                            assert page.request.get(f'http://127.0.0.1:{customer.port}'+endpoint).status==404
                        assert page.request.post(f'http://127.0.0.1:{customer.port}/api/commission-action',data={}).status==404
                        assert page.request.post(f'http://127.0.0.1:{customer.port}/api/trader-order',data={},headers={'Origin':'http://unrelated.invalid'}).status==403
                        expect(page.locator('#directory')).to_contain_text('Customer execution market')
                        page.locator('#marketFilter').select_option('closed')
                        expect(page.locator('#directory')).to_contain_text('No markets match')
                        page.locator('#marketFilter').select_option('open')
                        page.get_by_role('link',name='Open ticket').click()
                        page.locator('#amount').fill('57.56')
                        page.locator('#checkDepth').click()
                        expect(page.locator('#depthResults button')).to_have_count(3,timeout=45000)
                        page.locator('#depthResults button').nth(1).click()
                        page.locator('#preview').click()
                        expect(page.locator('#execute')).to_be_visible(timeout=35000)
                        page.locator('#execute').click()
                        expect(page.locator('#execution')).to_contain_text('Verified transfer',timeout=35000)
                        expect(page.locator('#financeLink')).not_to_be_visible()
                        expect(page.locator('#execution a')).to_have_count(0)
                        with page.expect_download() as download:
                            page.get_by_role('button',name='Save receipt').click()
                        exported=json.loads(Path(download.value.path()).read_text())
                        assert exported['input_debited']=='57560000' and exported['verified_at_execution']
                        report['browser_order']=exported
                        report['three_size_depth_ladder']=True
                        report['separate_customer_listener']=True
                        report['unknown_market_has_no_order_ticket']=True
                        report['issuer_and_supplier_routes_unavailable']=True
                        report['cross_origin_orders_rejected']=True
                        page.reload()
                        expect(page.locator('#history')).to_contain_text('57.56')
                        page.locator('#history details summary').first.click()
                        expect(page.locator('#history details').first.get_by_role('button',name='Save receipt')).to_be_visible()
                        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
                        assert not errors,errors
                        page.goto(owner_url)
                        expect(page.locator('#history')).to_contain_text('57.56')
                        audit=page.locator('#history .order').first.locator('a')
                        expect(audit).to_have_attribute('href','/activity.html?id='+w['id']+'&tx='+exported['tx_hash'])
                        report['owner_audit_link_matches_tx']=True
                        report['mobile_browser_fill']=True;b.close()
                finally:
                    http.shutdown();thread.join()
        return report


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--anvil');parser.add_argument('--chromium');parser.add_argument('--output',type=Path)
    args=parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        report=check(Path(temp),args.anvil,args.chromium)
    if args.output:args.output.write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps(report,indent=2))
