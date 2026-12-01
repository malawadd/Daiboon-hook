"""Run the archived incumbent scorers against the sources committed to their trial."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
TRIAL = Path('adoption/trials/incumbent-v1')


def score(script, args):
    if script not in ('evaluate-incumbent.mjs', 'incumbent-replay.mjs'):
        raise ValueError('Unknown incumbent scorer')
    frozen = json.loads((ROOT / TRIAL / 'executable.json').read_bytes())['files']
    with tempfile.TemporaryDirectory() as work, ZipFile(ROOT / 'runtime-v14/source.bundle') as release:
        target = Path(work)
        shutil.copytree(ROOT / TRIAL, target / TRIAL)
        runner = Path('adoption/runner') / script
        (target / runner.parent).mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / runner, target / runner)
        for name, expected in frozen.items():
            relative = Path(name)
            if relative.is_absolute() or '..' in relative.parts:
                raise ValueError('Invalid source path')
            data = release.read(name) if name in release.namelist() else (ROOT / relative).read_bytes()
            if hashlib.sha256(data).hexdigest() != expected:
                raise ValueError(f'Archive differs from the registered source for {name}')
            dest = target / relative
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
        subprocess.run(['node', str(target / runner), *args], check=True)


if __name__ == '__main__':
    score(sys.argv[1], sys.argv[2:])
