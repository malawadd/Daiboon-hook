"""Install the platform's pinned Anvil executable from the project's verified npm tarball."""
import argparse
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import platform
import sys
import tarfile
import tempfile
import urllib.request


VERSION = "1.7.1"
PROJECT = Path(__file__).resolve().parents[2]
LOCK = PROJECT / "contracts/package-lock.json"
SIZES = 128 * 1024 * 1024
CHUNK = 1024 * 1024


def target(system=None, machine=None):
    system = {"Darwin": "darwin", "Linux": "linux", "Windows": "win32"}.get(system or platform.system())
    arch = {"amd64": "amd64", "x86_64": "amd64", "arm64": "arm64", "aarch64": "arm64"}.get(
        (machine or platform.machine()).lower())
    if not system or not arch or (system == "win32" and arch != "amd64"):
        raise ValueError("The Anvil lockfile supports Linux/macOS x64 and ARM64, and Windows x64")
    return system, arch


def resolve(system, arch, lock=LOCK):
    package = f"anvil-{system}-{arch}"
    row = json.loads(lock.read_text(encoding="utf-8"))["packages"]["node_modules/@foundry-rs/" + package]
    filename = "anvil.exe" if system == "win32" else "anvil"
    expected_url = f"https://registry.npmjs.org/@foundry-rs/{package}/-/{package}-{VERSION}.tgz"
    if (row.get("version") != VERSION or row.get("resolved") != expected_url or
            row.get("bin", {}).get("anvil") != "bin/" + filename):
        raise ValueError("Unexpected pinned package metadata")
    algo, encoded = row["integrity"].split("-", 1)
    digest = base64.b64decode(encoded, validate=True)
    if algo != "sha512" or len(digest) != 64:
        raise ValueError("Expected a SHA-512 integrity pin in the project lockfile")
    return expected_url, digest, filename


def cache_root():
    if os.environ.get("HOOK_ANVIL_CACHE"):
        return Path(os.environ["HOOK_ANVIL_CACHE"]).expanduser().resolve()
    if os.name == "nt":
        parent = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData/Local"))
    elif sys.platform == "darwin":
        parent = Path.home() / "Library/Caches"
    else:
        parent = Path(os.environ.get("XDG_CACHE_HOME") or (Path.home() / ".cache"))
    return parent / "open-market-operators/anvil"


def transfer(source, dest=None, algorithm="sha512"):
    checksum = hashlib.new(algorithm)
    count = 0
    while True:
        block = source.read(CHUNK)
        if not block:
            return checksum.digest()
        count += len(block)
        if count > SIZES:
            raise ValueError("Archive or binary exceeds the expected size limit")
        checksum.update(block)
        if dest is not None:
            dest.write(block)


def verified_tar(path, digest):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > SIZES:
        return False
    with path.open("rb") as source:
        return hmac.compare_digest(transfer(source), digest)


def binary_digest(archive, filename, output=None):
    # No member path is ever used as a filesystem destination.
    match = None
    with tarfile.open(archive, "r|gz") as contents:
        for item in contents:
            if item.name != "package/bin/" + filename:
                continue
            if match is not None or not item.isfile() or not 0 < item.size <= SIZES:
                raise ValueError("Expected one regular Anvil binary in the authenticated archive")
            with contents.extractfile(item) as member:
                match = transfer(member, output, "sha256")
    if match is None:
        raise ValueError("The authenticated package did not contain its declared executable")
    return match


def verified_binary(directory, spec):
    _, expected_tar, filename = spec
    archive = directory / "package.tgz"
    binary = directory / filename
    if binary.is_symlink() or not binary.is_file() or not verified_tar(archive, expected_tar):
        return None
    if os.name != "nt" and not os.access(binary, os.X_OK):
        return None
    expected = binary_digest(archive, filename)
    with binary.open("rb") as stream:
        return binary if hmac.compare_digest(transfer(stream, algorithm="sha256"), expected) else None


def cached():
    system, arch = target()
    directory = cache_root() / VERSION / f"{system}-{arch}"
    if not directory.exists():
        return None
    return verified_binary(directory, resolve(system, arch))


class NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def acquire(directory, spec, archive_source=None):
    url, expected, filename = spec
    directory.mkdir(parents=True, mode=0o700, exist_ok=True)
    archive = directory / "package.tgz"
    if archive_source is None:
        existing = verified_binary(directory, spec)
        if existing:
            return existing
    with tempfile.TemporaryDirectory(prefix=".install-", dir=directory) as staging:
        staging = Path(staging)
        incoming = staging / "download.tgz"
        if archive_source is not None:
            stream = Path(archive_source).open("rb")
        elif verified_tar(archive, expected):
            stream = archive.open("rb")
        else:
            request = urllib.request.Request(url, headers={"User-Agent": "open-market-operators-anvil/1"})
            stream = urllib.request.build_opener(NoRedirects).open(request, timeout=30)
        with stream, incoming.open("xb") as out:
            digest = transfer(stream, out)
        if not hmac.compare_digest(digest, expected):
            raise ValueError("Anvil download failed the SHA-512 check from contracts/package-lock.json")
        if archive_source is not None:
            existing = verified_binary(directory, spec)
            if existing:
                return existing
        candidate = staging / filename
        with candidate.open("xb") as out:
            binary_digest(incoming, filename, out)
        candidate.chmod(0o700)
        # Ordered, same-filesystem replacement is safe to retry after a crash.
        # Authentication covers both bytes on every cache lookup.
        try:
            os.replace(incoming, archive)
            os.replace(candidate, directory / filename)
        except PermissionError:
            # Windows can lock an identical executable installed by a concurrent process.
            existing = verified_binary(directory, spec)
            if existing is None:
                raise
            return existing
    return directory / filename


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, help="Use the original npm .tgz instead of downloading")
    options = parser.parse_args()
    system, arch = target()
    binary = acquire(cache_root() / VERSION / f"{system}-{arch}", resolve(system, arch), options.archive)
    print(f"Anvil {VERSION} ready: {binary}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, tarfile.TarError) as error:
        sys.exit(f"Anvil installation failed: {error}")
