#!/usr/bin/env python3
"""Create a test issuer request and preserve its complete observed commission record."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4


def local_url(value):
    url = urlsplit(value)
    if url.scheme != 'http' or url.hostname not in ('localhost', '127.0.0.1') or not url.port:
        raise ValueError('Supply an HTTP loopback address with the private desk port.')
    if url.username or url.password or url.path not in ('', '/') or url.query or url.fragment:
        raise ValueError('Supply the desk origin without a path or credentials.')
    return value.rstrip('/')


def call(base, endpoint, body=None):
    req = Request(local_url(base) + '/api/' + endpoint,
                  data=None if body is None else json.dumps(body).encode(),
                  headers={'Content-Type': 'application/json', 'Accept': 'application/json'})
    try:
        with urlopen(req, timeout=120) as response:
            return json.load(response)
    except HTTPError as error:
        try:
            explanation = json.load(error).get('error')
        except ValueError:
            explanation = None
        raise ValueError(f'HTTP {error.code}: {explanation or error.reason}') from None


def new_terms(issuer, title):
    return dict(token=uuid4().hex, title=title, issuer=issuer,
                objective='Settle sales of 1,000 synthetic asset units within the agreed outflow limit.',
                asset_inventory='100000000000', quote_inventory='100000000000',
                flow_budget='20000000000', service_budget='1000000000', term_seconds=86400,
                trade_size='1000000000', direction='asset_to_quote', max_deploy_bps=9500,
                fee_rights='issuer', exit_right='issuer_recall', reference='One test quote unit per test asset at opening.')


def summarize(record):
    market = record.get('market') or {}
    return dict(id=record['id'], revision=record['revision'], state=record['status'],
                title=record['request']['title'], pool_id=market.get('poolId'),
                offers=[dict(id=o['id'], eligible=o['eligible'], reasons=o['reasons'],
                             service_price_raw=o['total_price'], review=(o.get('review') or {}).get('decision'))
                        for o in record['offers']],
                service=record['service'], next_actions=record['allowed_actions'])


def write_new(path, value):
    data = (json.dumps(value, ensure_ascii=False, indent=2) + '\n').encode()
    with path.open('xb') as output:
        output.write(data)
    return dict(path=str(path), sha256=sha256(data).hexdigest())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--desk', default='http://127.0.0.1:8788', help='Trusted issuer desk origin')
    commands = parser.add_subparsers(dest='command', required=True)
    draft = commands.add_parser('draft', help='Write a new editable request and a stable submission token')
    draft.add_argument('path', type=Path)
    draft.add_argument('--issuer', default='issuer', help='Capital-owner role returned by the owners command')
    draft.add_argument('--title', default='Issuer integration rehearsal')
    issue = commands.add_parser('issue', help='Submit this exact saved request or retrieve its initial response on retry')
    issue.add_argument('path', type=Path)
    commands.add_parser('owners', help='List the registered capital-owner roles and wallet addresses')
    register = commands.add_parser('register-owner', help='Create a named capital owner on the private network')
    register.add_argument('name')
    register.add_argument('--token', required=True, help='Stable creation token, reused for the same named owner')
    commands.add_parser('portfolio', help='Read each issuer market and latest observed supplier payables')
    show = commands.add_parser('show', help='Read the current terms, decisions and available actions')
    show.add_argument('id')
    export = commands.add_parser('export', help='Write the full current request, terms, service ledger and native receipts')
    export.add_argument('id')
    export.add_argument('path', type=Path)
    args = parser.parse_args()
    try:
        if args.command == 'draft':
            result = write_new(args.path, new_terms(args.issuer, args.title))
        elif args.command == 'issue':
            result = summarize(call(args.desk, 'commissions', json.loads(args.path.read_bytes())))
        elif args.command == 'owners':
            result = call(args.desk, 'issuer-accounts')
        elif args.command == 'register-owner':
            result = call(args.desk, 'issuer-accounts', {'name':args.name,'token':args.token})
        elif args.command == 'portfolio':
            result = call(args.desk, 'commission-portfolio')
        else:
            record = call(args.desk, 'commission?' + urlencode({'id': args.id}))
            result = write_new(args.path, record) if args.command == 'export' else summarize(record)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except (ValueError, KeyError, OSError, URLError) as error:
        parser.exit(1, str(error) + '\n')


if __name__ == '__main__':
    main()
