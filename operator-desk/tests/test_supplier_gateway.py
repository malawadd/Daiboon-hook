import http.client
import json
from pathlib import Path
import sys
import tempfile
import unittest
from contextlib import closing

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import Desk
from supplier_gateway import supplier_listener
from test_commissioning import request
from trader_gateway import trader_listener


class SupplierListenerTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.desk = Desk(Path(folder.name) / "desk.db")
        service = self.desk.commission_service()
        self.first = service.create(request())
        self.second = service.create(request(token="other",title="Another buyer"))
        context = supplier_listener(self.desk)
        self.gateway = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        self.wallet = "0x" + "ab" * 20
        self.invite = self.issue(self.first)

    def issue(self, workspace):
        return self.gateway.issue(dict(id=workspace["id"],provider_wallet=self.wallet,label="Operating partner"))

    def fetch(self, path, invite=None, body=None, **headers):
        client = http.client.HTTPConnection("127.0.0.1",self.gateway.port,timeout=5)
        if invite:
            headers["Authorization"] = "Bearer " + invite["token"]
        if body is not None:
            headers["Content-Type"] = "application/json"
        try:
            client.request("POST" if body is not None else "GET",path,
                           body=json.dumps(body) if body is not None else None, headers=headers)
            response=client.getresponse()
            return response.status, json.loads(response.read())
        finally:
            client.close()

    def test_read_bound_to_one_commission_and_wallet(self):
        path = "/api/supplier-request"
        self.assertEqual(self.fetch(path)[0],403)
        code, own = self.fetch(path,self.invite)
        self.assertEqual(code,200)
        self.assertEqual((own["id"],own["provider_wallet"],own["own_offers"]),(self.first["id"],self.wallet,[]))
        self.assertEqual(own["allowed_provider_steps"],[])
        self.assertNotIn("offers",own)
        self.assertNotIn(self.invite["token"],json.dumps(self.gateway.list(self.first["id"])))
        for endpoint in ("/api/buyer-trials","/api/commissions",path+"?id="+self.second["id"]):
            self.assertEqual(self.fetch(endpoint,self.invite)[0],404)
        self.assertEqual(self.fetch(path,self.invite,Host="unrelated.test")[0],403)
        self.assertEqual(self.fetch("/api/commission/provider-prepare",self.invite,
                                   {"id":self.second["id"],"provider_wallet":self.wallet})[0],403)
        self.assertEqual(self.fetch("/api/provider-offer-submit",self.invite,{"challenge_id":"unrelated"})[0],403)

    def test_revocation_and_expiry_are_independent(self):
        another = self.issue(self.second)
        self.gateway.revoke(dict(id=self.first["id"],invitation_id=self.invite["invitation_id"]))
        self.assertEqual(self.fetch("/api/supplier-request",self.invite)[0],403)
        self.assertEqual(self.fetch("/api/supplier-request",another)[1]["id"],self.second["id"])
        with closing(self.gateway.db()) as conn,conn:
            conn.execute("UPDATE supplier_invitations SET expires=0 WHERE id=?",(another["invitation_id"],))
        self.assertEqual(self.fetch("/api/supplier-request",another)[0],403)

    def test_buyer_adoption_reports_stay_in_the_issuer_desk(self):
        paths = (('/api/buyer-trials', None), ('/api/buyer-trial?id=guess', None),
                 ('/api/buyer-trial-observation', {'milestone': 'first_purchase'}))
        with trader_listener(self.desk) as trader:
            for path, body in paths:
                with self.subTest(path=path):
                    self.assertEqual(self.fetch(path, self.invite, body)[0], 404)
                    with closing(http.client.HTTPConnection('127.0.0.1', trader.port, timeout=5)) as client:
                        client.request('GET' if body is None else 'POST', path,
                                       body=None if body is None else json.dumps(body),
                                       headers={'Content-Type': 'application/json'})
                        self.assertEqual(client.getresponse().status, 404)

if __name__ == "__main__":
    unittest.main()
