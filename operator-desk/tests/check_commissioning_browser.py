"""Exercise the real sponsor, curator, provider and customer controls on a private Anvil chain."""
import argparse
from contextlib import contextmanager
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

DESK=Path(__file__).resolve().parents[1]


@contextmanager
def server(database, anvil):
    command=[sys.executable,"-u",str(DESK/"server.py"),"--commissioning","--port","0","--data-dir",database]
    if anvil:command+=["--anvil",anvil]
    with subprocess.Popen(command,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True) as child:
        try:
            for line in child.stdout:
                if line.startswith("Operator desk ready at "):
                    yield line.split()[-1]
                    return
                print(line.rstrip(),file=sys.stderr)
            raise RuntimeError("Commissioning server did not start")
        finally:
            import signal
            if sys.platform=="win32":child.terminate()
            elif child.poll() is None:child.send_signal(signal.SIGINT)
            try:child.wait(timeout=15)
            except subprocess.TimeoutExpired:child.kill()


def verify(chromium,anvil):
    from playwright.sync_api import expect,sync_playwright
    errors=[]
    with TemporaryDirectory() as tmp,server(tmp,anvil) as url,sync_playwright() as driver:
        browser=driver.chromium.launch(executable_path=chromium,args=["--no-sandbox"])
        page=browser.new_page()
        page.on("pageerror",lambda error:errors.append(str(error)))
        page.set_default_timeout(20000)
        page.goto(url)
        if not page.locator("#environment").count():page.get_by_role("link",name="Commission a market",exact=True).click()
        expect(page.locator("#environment")).to_contain_text("Private local chain")
        def save(button,endpoint):
            with page.expect_response(lambda r:r.request.method=="POST" and r.url.endswith(endpoint),timeout=120000) as response:
                button.click()
            result=response.value
            assert result.ok,result.text()
            rec=result.json()
            expect(page.locator("#requestState")).to_contain_text("r"+str(rec["revision"]))
            expect(page.locator("#newRequest")).to_be_enabled()
            return rec

        def request(title,issuer):
            page.locator("#newRequest").click()
            form=page.locator("#requestForm")
            form.locator('[name="title"]').fill(title)
            form.locator('[name="issuer"]').select_option(issuer)
            form.locator('[name="objective"]').fill("Provide two-sided liquidity for a recurring 1,000 asset conversion.")
            form.locator('[name="reference"]').fill("Synthetic launch reference of 1 dUSD per asset")
            return save(form.locator('button[type="submit"],#submitRequest').first,"/api/commissions")

        def act(action,role=None,offer=None,values=None):
            selector=f'form[data-action="{action}"]'
            if role:selector+=f'[data-role="{role}"]'
            if offer:selector+=f'[data-offer="{offer}"]'
            form=page.locator(selector).first
            form.evaluate("n=>{for(let p=n.parentElement;p;p=p.parentElement){if(p.tagName==='DETAILS')p.open=true}}")
            for key,value in (values or {}).items():
                x=form.locator('[name="'+key+'"]')
                if x.evaluate("n=>n.tagName")== "SELECT":x.select_option(value)
                else:x.fill(value)
            return save(form.locator('button[type="submit"]'),"/api/commission-action")

        def review(offer,decision):
            return act("review",offer=offer,values={"decision":decision,"rationale":"Reviewed delegation, deployment and service terms."})

        first=request("Browser-operated asset market","issuer")
        assert all(x in [o["id"] for o in first["offers"]] for x in ("range","inventory","self"))
        proposed=act("propose",role="operator3",offer="inventory",values={"fee_claim":"lp_fees"})
        rejected=next(o for o in proposed["offers"] if o["id"]=="inventory")
        assert not rejected["eligible"] and any("LP fees" in reason for reason in rejected["reasons"])
        review("inventory","reject")
        review("range","approve")
        selected=act("select",offer="range")
        expect(page.get_by_role("link",name="Review and sign provider terms")).to_have_attribute("href","/issuer-wallet.html?commission="+first["id"])
        act("provision")
        act("accept","operator");act("accept","fallback");act("launch")
        # This quote reaches a launched pool with no position yet.
        quote_form=page.locator('form[data-action="quote"]').first
        with page.expect_response(lambda r:r.request.method=="POST" and r.url.endswith("/api/commission-action"),timeout=120000) as refused:
            quote_form.locator('button[type="submit"]').click()
        refusal=refused.value
        assert not refusal.ok
        expect(page.locator("#feedback .bad")).to_be_visible()
        refused_reason=refusal.json()["error"]
        expect(page.locator("#newRequest")).to_be_enabled()
        operated=act("operate")
        disabled=act("provider_approval",role="curator",values={"provider":"operator","approval":"false","rationale":"Private registry incident exercise"})
        assert not disabled["market"]["vault"]["managementReady"] and disabled["market"]["vault"]["positionCount"]>0
        expect(page.locator('form[data-action="operate"]')).to_have_count(0)
        quoted=act("quote")
        traded=act("trade",values={"minimum_out":"1"})
        assert traded["history"][-1]["receipts"],"Missing settlement receipt"
        permitted=act("provider_approval",role="curator",values={"provider":"operator","approval":"true","rationale":"Restore the still-current operator after the private exercise"})
        assert permitted["market"]["vault"]["managementReady"]
        page.reload();expect(page.locator("#requestTitle")).to_have_text(first["request"]["title"])
        if page.locator('form[data-action="outage"]').count():
            act("outage",values={"rationale":"Controlled standby handover rehearsal."})
        changed=act("replace")
        renewed=act("renew",values={"service_budget":"3000","term_seconds":"86400"})
        active=renewed
        for candidate in ("accept","launch","operate"):
            choices=list(active["allowed_actions"])
            for operation in [a for a in choices if a["action"]==candidate]:
                active=act(candidate,operation["role"])
        ended=act("end")
        if any(a["action"]=="claim" for a in ended["allowed_actions"]):
            act("claim")
        recovered=act("close")
        final=recovered
        for _ in list(recovered["service"]["agreements"]):
            if not any(a["action"]=="claim" for a in final["allowed_actions"]):break
            final=act("claim")
        assert final["status"]=="closed" and final["service"]["unpaid"]=="0"
        second=request("Browser second issuer","issuer2")
        custom={"id":"custom_browser","name":"External range submission","author":"Local test author",
                "policy":"Place a concentrated position under the requested limit.","daily_price":"50000000",
                "max_deploy_bps":9000,"fee_claim":"retainer",
                "parameters":{"lower":-2400,"upper":2400,"fee":3000,"deployBps":8000}}
        act("import_offer",role="operator3",values={"offer":json.dumps(custom)})
        review(custom["id"],"approve");act("select",offer=custom["id"])
        act("provision");act("accept","operator3");act("accept","fallback");act("launch")
        second=act("operate","operator3")
        comparison=act("compare",values={"offer_id":custom["id"]})["comparison"]
        assert len(comparison["branches"])==3 and comparison["restoredState"]["verified"]
        expect(page.locator("#comparisonReport")).to_contain_text("Unmanaged starting positions")
        page.locator("#orderReplay summary").click()
        expect(page.locator("#orderReplayRows")).to_contain_text("Request 5")
        with page.expect_download() as downloaded:page.locator("#downloadComparison").click()
        filepath=Path(tmp)/"captured-comparison.json";downloaded.value.save_as(str(filepath))
        report=json.loads(filepath.read_text())
        assert report["tapeHash"]==comparison["tapeHash"] and len(report["tape"])==5
        assert any(b["metrics"]["refusedTrades"]>0 for b in report["branches"])
        act("quote");second=act("trade",values={"minimum_out":"1"})
        assert second["market"]["poolId"]!=final["market"]["poolId"] and second["market"]["networkIdentity"]==final["market"]["networkIdentity"]
        custom_fill=second["history"][-1]["result"]
        act("assess",offer=custom["id"],values={"decision":"reject","rationale":"Do not renew this external policy under the demonstrated service terms."})
        qualified=act("assess",offer="range",values={"decision":"approve","rationale":"Choose the broad-range alternative after reviewing the common tape and modeled retainer."})
        assert qualified["qualifications"]["range"]["comparison_sha256"]==comparison["sha256"]
        renewed_to=act("renew",values={"service_budget":"3000","term_seconds":"86400","offer_id":"range"})
        assert renewed_to["selection"]["offer_id"]=="range" and renewed_to["status"]=="awaiting_acceptance"
        act("accept","operator");act("accept","fallback");act("launch");changed_provider=act("operate","operator")
        assert changed_provider["market"]["poolId"]==second["market"]["poolId"]
        passive=request("Browser self-managed case","issuer2")
        review("self","approve");passive=act("select",offer="self")
        assert passive["status"]=="self_managed" and passive["market"] is None
        page.locator("#requestPicker").select_option(first["id"])
        expect(page.locator("#requestTitle")).to_have_text("Browser-operated asset market")
        page.set_viewport_size({"width":390,"height":844})
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        assert not errors,errors
        result={"browser":browser.version,"entry":"server.py --commissioning","request_id":first["id"],
                "selected":selected["selection"],"deployed_positions":operated["market"]["vault"].get("positionCount"),
                "quote":quoted["history"][-1].get("result"),"trade":traded["history"][-1].get("result"),
                "replace_epoch":changed["epoch"],"renewed_term":renewed["term"],"initial_recovery_status":recovered["status"],"final_status":final["status"],
                "service":final["service"],"second_id":second["id"],"second_status":second["status"],
                "second_pool_id":second["market"]["poolId"],"first_pool_id":final["market"]["poolId"],"same_network":True,
                "external_offer":custom,"second_customer_fill":custom_fill,"second_measured_renewal_offer":changed_provider["selection"]["offer_id"],"self_managed_case":passive["status"],
                "pre_liquidity_refusal":refused_reason,"shared_registry":{"revoked_management_ready":disabled["market"]["vault"]["managementReady"],"reapproved_management_ready":permitted["market"]["vault"]["managementReady"],"customer_fill_while_revoked":traded["history"][-1]["result"]["amountOut"]},"comparison":{"sha256":comparison["sha256"],"tape":comparison["tape"],
                "metrics":[{"strategy":b["strategy"],**b["metrics"]} for b in comparison["branches"]],"restored":comparison["restoredState"]["verified"]},
                "page_errors":errors,"mobile_width":390}
        browser.close()
        return result


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium",help="Chromium executable, defaulting to Playwright Chromium")
    parser.add_argument("--anvil")
    parser.add_argument("--output",type=Path)
    args=parser.parse_args()
    result=json.dumps(verify(args.chromium,args.anvil),indent=2)
    if args.output:args.output.write_text(result+"\n")
    print(result)
