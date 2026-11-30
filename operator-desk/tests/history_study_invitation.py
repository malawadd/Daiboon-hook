"""Issue an ordinary expiring supplier grant for the isolated history fixture."""
import os
from pathlib import Path
import re
import sys
from tempfile import NamedTemporaryFile


def issue(study, market, wallet, port):
    study = Path(study).resolve()
    runtime = study / 'v14'
    if (study.name != 'browser' or not study.parent.name.startswith('history-benchmark-')
            or runtime != Path(os.environ['DAIBOON_V14_DATA_DIR']).resolve()
            or not re.fullmatch(r'[0-9a-f]{32}', market) or not 1024 <= int(port) <= 65535):
        raise ValueError('An isolated benchmark browser directory and fixture market are required.')
    from urllib.parse import urlsplit
    if urlsplit(os.environ['DAIBOON_CONVEX_URL']).hostname != '127.0.0.1':
        raise ValueError('The study invitation requires a loopback journal.')

    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'runtime-v14'))
    from launch import materialize
    cache = materialize(runtime / 'sources', apply_overlays=True)
    sys.path.insert(0, str(cache / 'operator-desk'))
    os.environ['DAIBOON_MANAGED_RUNTIME'] = '1'
    os.environ['DAIBOON_JOURNAL_NAMESPACE'] = 'desk'
    os.environ['DAIBOON_JOURNAL_DATA_DIR'] = str(runtime)
    from supplier_gateway import Gateway

    class RetainedMarket:
        # This fixture lookup is used for invitation issuance only. The real gateway has no live commission.
        _commission_db = runtime / 'desk-commissions.sqlite3'

        def commission_service(self):
            return self

        def get(self, identifier):
            if identifier != market:
                raise KeyError('Unknown generated market')
            return {'id': market}

    gate = Gateway(RetainedMarket(), int(port))
    label = 'Generated market history study'
    grant = gate.issue({'id': market, 'provider_wallet': wallet, 'label': label, 'valid_hours': 4})
    row = gate.authenticate('Bearer ' + grant['token'])
    if (row['commission_id'], row['wallet'], row['expires']) != (market, wallet, grant['expires']):
        raise RuntimeError('The study invitation scope did not round-trip.')
    for prior in gate.list(market)['invitations']:
        if prior['label'] == label and prior['invitation_id'] != grant['invitation_id'] and prior['revoked'] is None:
            gate.revoke({'id': market, 'invitation_id': prior['invitation_id']})

    destination = study / 'role-supplier-invitation.txt'
    with NamedTemporaryFile(mode='w', encoding='utf-8', dir=study, delete=False) as result:
        result.write(grant['url'] + '\n')
    try:
        Path(result.name).replace(destination)
    finally:
        Path(result.name).unlink(missing_ok=True)


if __name__ == '__main__':
    issue(*sys.argv[1:])
