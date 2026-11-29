"""Authenticated Python transport for the V14 execution journals."""
import json
import os
from pathlib import Path
import re
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class JournalError(RuntimeError):
    def __init__(self, code, message):
        self.code, self.message = code, message
        super().__init__(message)


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def journal_configured():
    settings = [os.environ.get(name) for name in (
        'DAIBOON_CONVEX_URL', 'DAIBOON_JOURNAL_KEY', 'DAIBOON_JOURNAL_NAMESPACE',
    )]
    legacy = os.environ.get('DAIBOON_LEGACY_JOURNAL') == '1'
    if legacy or not any(settings) and not os.environ.get('DAIBOON_MANAGED_RUNTIME'):
        return False
    if not all(settings) or len(settings[1]) < 32:
        raise JournalError('CONFIG', 'Configure the Convex URL, execution journal key and namespace.')
    url = urlsplit(settings[0])
    if (url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password
            or url.path not in ('', '/') or url.query or url.fragment):
        raise JournalError('CONFIG', 'The execution journal requires an HTTP or HTTPS Convex origin.')
    if not re.fullmatch(r'[A-Za-z0-9_.:-]{1,160}', settings[2]):
        raise JournalError('CONFIG', 'Invalid execution journal namespace.')
    return True


def journal_namespace(database):
    namespace = os.environ['DAIBOON_JOURNAL_NAMESPACE']
    root = os.environ.get('DAIBOON_JOURNAL_DATA_DIR')
    if root:
        try:
            relative = Path(database).resolve().parent.relative_to(Path(root).resolve())
        except ValueError:
            raise JournalError('CONFIG', 'The journal database is outside the V14 data directory.') from None
        if relative.parts:
            # The path is relative to the portable workspace, never to its current absolute location.
            parts = [re.sub(r'[^A-Za-z0-9_.-]', lambda char: '_' + char[0].encode().hex() + '_', part)
                     for part in relative.parts]
            namespace += ':' + ':'.join(parts)
    return namespace


class JournalClient:
    def __init__(self, namespace=None):
        if not journal_configured():
            raise JournalError('CONFIG', 'The Convex execution journal is disabled for this process.')
        self.url = os.environ['DAIBOON_CONVEX_URL'].rstrip('/')
        self.key = os.environ['DAIBOON_JOURNAL_KEY']
        self.namespace = namespace or os.environ['DAIBOON_JOURNAL_NAMESPACE']
        self.opener = build_opener(_NoRedirect())

    def call(self, module, operation, *, mutation=False, **args):
        endpoint = 'mutation' if mutation else 'query'
        request = Request(f'{self.url}/api/{endpoint}', method='POST', headers={'Content-Type': 'application/json'},
                          data=json.dumps(dict(path=f'{module}:{operation}', format='json',
                                               args=dict(args, key=self.key, namespace=self.namespace)),
                                          separators=(',', ':')).encode())
        try:
            try:
                with self.opener.open(request, timeout=30) as response:
                    payload = json.load(response)
            except HTTPError as error:
                with error:
                    payload = json.load(error)
        except (URLError, OSError, ValueError):
            raise JournalError('UNAVAILABLE', 'The Convex execution journal is unavailable.') from None
        if not isinstance(payload, dict):
            raise JournalError('UNAVAILABLE', 'The Convex execution journal returned an invalid response.')
        if payload.get('status') == 'success':
            return payload.get('value')
        error = payload.get('errorData')
        if isinstance(error, dict) and isinstance(error.get('message'), str):
            raise JournalError(error.get('code', 'UNAVAILABLE'), error['message'])
        raise JournalError('UNAVAILABLE', 'The Convex execution journal could not complete the operation.')
