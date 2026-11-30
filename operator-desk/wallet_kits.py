"""Assemble signer downloads from an explicit list of checked-in files."""

from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


KITS = Path(__file__).resolve().parents[1] / "commissioning-acceptance"
SUPPLIER = KITS / "supplier-kit"
VENDOR_FILES = (
    "vendor/ethers-6.16.0.mjs",
    "vendor/ETHERS-LICENSE.md",
    "vendor/THIRD-PARTY-LICENSES.txt",
)
SUPPLIER_FILES = (
    "liquidity.mjs",
    "offer.json",
    "protocol.mjs",
    "supplier.mjs",
    "test-terms.mjs",
    "transport.mjs",
)


def supplier_kit():
    return _bundle({name: SUPPLIER / name for name in SUPPLIER_FILES + VENDOR_FILES})


def customer_kit():
    files = {name: KITS / "customer-wallet" / name for name in ("customer.mjs", "README.md")}
    files.update({name: SUPPLIER / name for name in ("transport.mjs",) + VENDOR_FILES})
    return _bundle(files)


def _bundle(files):
    output = BytesIO()
    with ZipFile(output, "w") as archive:
        for name, source in files.items():
            info = ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (0o100755 if name == "supplier.mjs" else 0o100644) << 16
            archive.writestr(info, source.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
    return output.getvalue()
