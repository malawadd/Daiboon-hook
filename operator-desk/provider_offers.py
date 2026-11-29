"""Provider-controlled bid signatures bind the issuer's request and full commercial terms."""
import json
import re
import subprocess
import time
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

from mandates import canonical


def wallet_address(value):
    if not isinstance(value, str) or not re.fullmatch(r'0x[0-9a-fA-F]{40}', value) or not int(value, 16):
        raise ValueError('Supply a nonzero provider wallet address')
    return value.lower()


def build_challenge(w, body, offer, digest):
    address = wallet_address(body['provider_wallet'])
    mode = body['execution_mode']
    if mode not in ('desk_relay', 'provider_owned'):
        raise ValueError('Choose provider_owned or desk_relay execution')
    economics = {k: offer[k] for k in ('total_price', 'primary_price', 'standby_price',
                                        'fee_claim', 'max_deploy_bps', 'term_seconds', 'authority')}
    economics['authority'] = (
        'The signing wallet must accept the agreement and mandate and sign its vault operations. '
        'It receives the primary retainer.' if mode == 'provider_owned' else
        'The desk role signs vault operations and receives the primary retainer. '
        'The commercial author signs this bid only.')
    payload = dict(domain='Open Market Operators provider bid v1', challenge_id=uuid4().hex,
                   id=w['id'], revision=w['revision'], request=w['request'], request_sha256=digest(w['request']),
                   term=w['term'], provider_wallet=address, execution_mode=mode, role=body['role'],
                   offer=body['offer'], offer_sha256=digest(body['offer']), economics=economics,
                   execution_wallet=address if mode == 'provider_owned' else None,
                   expires_at=int(time.time()) + 900)
    payload['message'] = ('Open Market Operators provider offer\n'
                          'I submit the terms below for this issuer request. '
                          'Signing records a commercial bid. Any vault authority requires separate onchain acceptance.\n'
                          + canonical(payload))
    return payload


def recover(challenge, signature):
    if not isinstance(signature, str) or not re.fullmatch('0x[0-9a-fA-F]{130}', signature):
        raise ValueError('Supply a 65-byte provider EIP-191 signature')
    verification = subprocess.run(['node', str(Path(__file__).with_name('provider_recover.mjs'))],
                                 input=json.dumps(dict(message=challenge['message'], signature=signature)),
                                 capture_output=True, text=True, timeout=8)
    if verification.returncode or verification.stdout != challenge['provider_wallet']:
        raise ValueError('Offer signature does not recover the named commercial wallet')


def bind_identity(offer, identity, *, renewal=False):
    offer['provider_identity'] = identity
    offer['authority'] = ('Commercial wallet accepts its own mandate, signs vault operations and receives the primary retainer.'
                          if identity['execution_mode'] == 'provider_owned' else
                          'Commercial wallet signed the bid. The named desk role accepts the mandate, signs operations and receives the retainer.')
    offer['pricing_basis'] = ('Current term repriced using the signed daily price. Renewed service needs fresh onchain acceptance.'
                              if renewal else 'Fixed quote-token bid signed by the commercial wallet for this issuer request and term.')
    offer['sha256'] = sha256(canonical({k: v for k, v in offer.items() if k not in ('sha256', 'review')}).encode()).hexdigest()
    return offer
