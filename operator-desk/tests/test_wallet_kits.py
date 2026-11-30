"""Verify both wallet downloads work without a prebuilt archive."""

from io import BytesIO
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from urllib.request import urlopen
from zipfile import ZipFile


DESK = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(DESK))

from server import Desk
from supplier_gateway import supplier_listener
from trader_gateway import trader_listener


class WalletKitTests(unittest.TestCase):
    def test_gateways_package_the_signer_sources_and_licenses(self):
        supplier_files = {"liquidity.mjs", "offer.json", "protocol.mjs", "supplier.mjs", "test-terms.mjs"}
        vendor_files = {
            "vendor/ethers-6.16.0.mjs",
            "vendor/ETHERS-LICENSE.md",
            "vendor/THIRD-PARTY-LICENSES.txt",
        }
        with TemporaryDirectory() as folder:
            desk = Desk(Path(folder) / "desk.sqlite3")
            with supplier_listener(desk) as supplier, trader_listener(desk) as trader:
                cases = (
                    (supplier.port, "supplier-kit.zip", supplier_files | vendor_files | {"transport.mjs"}),
                    (trader.port, "customer-wallet.zip", vendor_files | {"customer.mjs", "transport.mjs", "README.md"}),
                )
                for port, filename, expected in cases:
                    with self.subTest(filename=filename):
                        with urlopen(f"http://127.0.0.1:{port}/{filename}", timeout=5) as response:
                            self.assertEqual(response.headers.get_content_type(), "application/zip")
                            payload = response.read()
                        with ZipFile(BytesIO(payload)) as archive:
                            self.assertCountEqual(archive.namelist(), expected)
                            self.assertIsNone(archive.testzip())
