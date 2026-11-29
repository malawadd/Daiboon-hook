"""Build the V14 subset from the archived release inventory."""

import argparse
import fnmatch
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent


def digest(data):
    return hashlib.sha256(data).hexdigest()


def selected_files(inventory, selection):
    files = set(selection["files"])
    for tree in selection["trees"]:
        matches = {name for name in inventory if name.startswith(tree + "/")}
        if not matches:
            raise ValueError(f"No release entries for {tree}")
        files.update(matches)
    for directory, patterns in selection["directory_globs"].items():
        for name in inventory:
            path = Path(name)
            if path.parent.as_posix() == directory and any(fnmatch.fnmatchcase(path.name, pattern) for pattern in patterns):
                files.add(name)
    return sorted(files.difference(selection["exclude"]))


def build(archive):
    release = (archive / "operator-desk/release-content.json").read_bytes()
    inventory = json.loads(release)["files"]
    selection = json.loads((HERE / "selection.json").read_bytes())
    files = selected_files(inventory, selection)
    payloads = {}
    for name in files:
        payload = (archive / name).read_bytes()
        if digest(payload) != inventory.get(name):
            raise ValueError(f"Release digest differs for {name}")
        payloads[name] = payload
    bundle = HERE / "source.bundle"
    with ZipFile(bundle, "w") as output:
        for name, content in payloads.items():
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            output.writestr(info, content, compress_type=ZIP_DEFLATED, compresslevel=9)
    manifest = {
        "schema": "daiboon.runtime.v14.bundle.v1",
        "archive_inventory_sha256": digest(release),
        "bundle_sha256": digest(bundle.read_bytes()),
        "files": {name: inventory[name] for name in files},
    }
    (HERE / "source-manifest.json").write_bytes((json.dumps(manifest, indent=2) + "\n").encode())
    print(f"{len(files)} V14 files, {bundle.stat().st_size:,} bytes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="Path to the complete archived V14 release")
    build(parser.parse_args().archive.resolve())
