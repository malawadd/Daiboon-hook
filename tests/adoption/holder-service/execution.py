"""Rehearse the registered holder service through V14's trader HTTP listener."""

import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import secrets
import subprocess
import sys
from time import monotonic
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zipfile import ZipFile


HERE = Path(__file__).resolve().parent
INPUT = '25000000'
MINIMUM = '24800000'
HIGH_MINIMUM = '25500000'
CAP_INPUT = '5000000000'
UNKNOWN_HASH = '0x' + '00' * 30 + 'dead'
PRIVATE_FIELDS = {
    'invitation', 'invitations', 'supplierinvite', 'supplierinvitation', 'bearer', 'privatekey',
    'enrollment', 'issuerchallenge', 'issuersignature', 'scopekey', 'signaturesecret',
    'supplierplans', 'providerterms', 'agreements', 'claimable', 'compensationclaims',
}


def check_scope(data):
    if isinstance(data, dict):
        for key, value in data.items():
            normalized = ''.join(letter for letter in key.lower() if letter.isalnum())
            assert normalized not in PRIVATE_FIELDS, f'Role-restricted field on the trader listener: {key}'
            check_scope(value)
    elif isinstance(data, list):
        for value in data:
            check_scope(value)


def json_read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def json_write(path, value):
    path.write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8', newline='\n')
    return path


class Trial:
    def __init__(self, root, node, commissions, request, conflict, *, cap=False):
        self.root = root
        self.node = node
        self.commissions = commissions
        self.conflict = conflict
        self.token_prefix = 'execution-cap-sale' if cap else 'execution'
        self.workflow = commissions.create(request(
            token='execution-cap-sale-create' if cap else 'execution-holder-v1-create',
            title='Cap sale trial' if cap else 'Registered holder service trial', issuer='issuer',
            trade_size=INPUT, flow_budget='10000000' if cap else '2000000000',
        ))
        self.id = self.workflow['id']
        self.actions = []
        self.operations = {}
        self.checks = {}
        self.settlements = {}
        self.refusals = {}

    def act(self, action, role, **extra):
        current = self.commissions.get(self.id, history=False)
        body = dict(token=f'{self.token_prefix}-{current["revision"]}-{action}-{role}', revision=current['revision'],
                    role=role, action=action, **extra)
        result = self.commissions.act(self.id, body)
        market = result['market']
        if market:
            event = result['history'][-1]
            name = action if action not in ('accept', 'operate', 'claim') else f'{action}-{role}'
            self.operations[name] = {
                'action': action, 'role': role, 'status': result['status'], 'revision': result['revision'],
                'block': market['blockNumber'], 'blockHash': market['blockHash'], 'pool': market['poolId'],
                'operator': market['vault']['operator'], 'standby': market['vault']['fallback'],
                'epoch': result['epoch'], 'liquidityRaw': market['pool']['activeLiquidity'],
                'netOutflowRaw': market['policy']['netOutflow'], 'paused': market['policy']['paused'],
                'inventory': market['inventory'],
                'service': {key: result['service'][key] for key in ('escrow_balance', 'reserved', 'paid', 'unpaid')},
                'receipts': [self.node.rpc('eth_getTransactionReceipt', row['transactionHash']) for row in event['receipts']],
            }
        return result

    def provision(self):
        self.act('review', 'curator', offer_id='range', decision='approve', rationale='Registered holder service rehearsal')
        self.act('select', 'issuer', offer_id='range')
        self.act('provision', 'issuer')
        self.act('accept', 'operator')
        self.act('accept', 'fallback')
        market = self.act('launch', 'issuer')['market']
        self.pool = market['poolId']
        self.network = market['networkIdentity']
        self.addresses = {key: market['contracts'][key]['address'] for key in ('asset', 'quote', 'router', 'manager', 'hook', 'vault', 'escrow')}
        self.issuer = market['roles']['issuer']

    def http(self, label, path, body=None, status=200, origin=None):
        headers = {} if body is None else {'Content-Type': 'application/json'}
        if origin:
            headers['Origin'] = origin
        request = Request(self.origin + path, data=None if body is None else json.dumps(body).encode(), headers=headers)
        start = monotonic()
        try:
            with urlopen(request, timeout=100) as response:
                actual, payload = response.status, json.load(response)
        except HTTPError as error:
            actual, payload = error.code, json.load(error)
        assert actual in (status if isinstance(status, tuple) else (status,)), (label, path, actual, payload)
        self.actions.append({'label': label, 'method': request.get_method(), 'path': path, 'status': actual,
                             'elapsedMs': round((monotonic() - start) * 1000, 1)})
        check_scope(payload)
        return payload

    def state(self, address):
        tokens = {key: str(int(self.node.rpc('eth_call', {
            'to': self.addresses[key], 'data': '0x70a08231' + address[2:].lower().rjust(64, '0')}, 'latest'), 16))
            for key in ('asset', 'quote')}
        return {'balancesRaw': tokens, 'nonce': int(self.node.rpc('eth_getTransactionCount', address, 'latest'), 16)}

    def head(self):
        block = self.node.rpc('eth_getBlockByNumber', 'latest', False)
        return {key: block[key] for key in ('hash', 'number', 'timestamp')}

    def observe(self, label, minimum=MINIMUM, *, amount=INPUT, wallet=None, block_hash=None):
        before = self.head()
        request = dict(id=self.id, direction='asset_to_quote', amount=amount, minimum_out=minimum)
        if wallet:
            request['wallet'] = wallet
        if block_hash:
            request['block_hash'] = block_hash
        result = self.http(label, '/api/service-check', request)
        after = self.head()
        assert before == after, ('Service check mined or rewound a block', label, before, after)
        block = self.node.rpc('eth_getBlockByHash', result['block_hash'], False) if result.get('block_hash') else None
        if block:
            block = {key: block[key] for key in ('hash', 'number', 'timestamp')}
        self.checks[label] = {'request': request, 'observation': result, 'headBefore': before,
                              'headAfter': after, 'observedBlock': block}
        return result

    def quote(self, label, amount=INPUT):
        body = dict(network=self.network, token_in=self.addresses['asset'], token_out=self.addresses['quote'], amount=amount)
        return self.http(label, '/api/trader-quote', body)

    def protected_submit(self, label, signer, signed, *, address=None):
        wallet = address or signer.address
        before, head = self.state(signer.address), self.head()
        refusal = signer.call(label, 'submit', {**signed['body'], 'wallet': wallet}, status=(400, 403, 409))
        after = self.state(signer.address)
        assert 'error' in refusal and before == after and head == self.head(), (label, refusal, before, after)
        assert self.node.rpc('eth_getTransactionByHash', signed['hash']) is None
        self.refusals[label] = {'attemptedWallet': wallet, 'signer': signer.address, 'sourceBlock': signed['sourceBlock'],
                                'transaction': signed['hash'], 'result': refusal, 'getTransactionByHash': None,
                                'priorState': before, 'laterState': after, 'head': head}

    def run(self, origin):
        self.origin = origin
        seed_quote = self.quote('unseeded-legacy')
        self.observe('unseeded')
        self.act('operate', 'operator')

        with urlopen(self.origin + '/customer-wallet.zip', timeout=100) as response:
            kit_bytes = response.read()
        kit = self.root / 'kit'
        with ZipFile(BytesIO(kit_bytes)) as archive:
            assert all(not Path(name).is_absolute() and '..' not in Path(name).parts for name in archive.namelist())
            archive.extractall(kit)
        holder = Customer(self, 'holder')
        rival = Customer(self, 'rival')
        assert holder.address.lower() != rival.address.lower()
        self.settlements['holder-entry'] = holder.trade('holder-entry', 'buy', '125000000', '120000000')

        approval = holder.approve('primary', 'sell', INPUT, MINIMUM)
        before_legacy = self.quote('primary-legacy')
        self.observe('primary', wallet=holder.address)
        self.observe('high-floor', HIGH_MINIMUM, wallet=holder.address)
        cap_quote = self.quote('hook-limit-legacy', CAP_INPUT)
        self.observe('hook-limit', '1', amount=CAP_INPUT)
        self.observe('unknown-block', wallet=holder.address, block_hash=UNKNOWN_HASH)
        before, head = self.state(holder.address), self.head()
        floor = holder.prepare('high-floor-prepare', 'sell', INPUT, HIGH_MINIMUM, status=400)
        assert 'error' in floor and before == self.state(holder.address) and head == self.head()
        self.refusals['high-floor-prepare'] = {'result': floor, 'priorState': before, 'laterState': self.state(holder.address), 'head': head}
        signed = holder.sign('primary', holder.prepare('primary-prepare', 'sell', INPUT, MINIMUM), 'swap', 'sell', INPUT, MINIMUM)
        self.protected_submit('wrong-wallet', holder, signed, address=rival.address)
        self.settlements['primary'] = holder.settle('primary', 'sell', INPUT, MINIMUM, signed, approval)

        approval = holder.approve('stale', 'sell', INPUT, MINIMUM)
        old = self.observe('before-race', wallet=holder.address)
        stale = holder.sign('stale', holder.prepare('stale-prepare', 'sell', INPUT, MINIMUM), 'swap', 'sell', INPUT, MINIMUM)
        assert stale['sourceBlock'] == old['block_hash']
        self.settlements['rival-move'] = rival.trade('rival-move', 'buy', '250000000', '240000000')
        self.protected_submit('stale', holder, stale)
        self.observe('historical-replay', wallet=holder.address, block_hash=old['block_hash'])
        self.observe('after-race', wallet=holder.address)

        self.act('outage', 'issuer', rationale='The primary operator in the registered local exercise is unavailable.')
        self.observe('outage', wallet=holder.address)
        self.act('replace', 'issuer')
        before_denial = self.head()
        try:
            self.act('operate', 'operator')
        except (self.conflict, PermissionError, ValueError) as error:
            assert before_denial == self.head()
            self.refusals['former-operator'] = {'reason': str(error), 'head': before_denial}
        else:
            raise AssertionError('Former operator retained management authority after the standby took over')
        self.act('operate', 'fallback')
        standby_legacy = self.quote('standby-legacy')
        self.observe('standby', wallet=holder.address)
        signed = holder.sign('standby', holder.prepare('standby-prepare', 'sell', INPUT, MINIMUM), 'swap', 'sell', INPUT, MINIMUM)
        self.settlements['standby'] = holder.settle('standby', 'sell', INPUT, MINIMUM, signed, approval)

        before_recall = self.state(self.issuer)['balancesRaw']
        self.act('end', 'issuer')
        recovered = self.act('close', 'issuer')
        after_recall = self.state(self.issuer)['balancesRaw']
        self.observe('recovery')
        closed_legacy = self.quote('recovery-legacy')
        first, last = self.operations['launch']['block'], self.operations['close']['block']
        before_window = self.head()
        window = self.http('sampled-coverage', '/api/service-check', {
            **self.checks['primary']['request'], 'window': {'first': first, 'last': last, 'count': min(12, last - first + 1)}
        })
        assert self.head() == before_window
        for sample in window['samples']:
            header = self.node.rpc('eth_getBlockByNumber', hex(sample['block']), False)
            assert sample['block_hash'] == header['hash'] and sample['timestamp'] == int(header['timestamp'], 16)
            observation = self.http('recheck-sampled-block', '/api/service-check', {
                **self.checks['primary']['request'], 'block_hash': header['hash']
            })
            assert all(observation[key] == value for key, value in sample.items())
        stopped = holder.prepare('recovery-prepare', 'sell', INPUT, MINIMUM, status=(400, 409))
        assert 'error' in stopped
        self.refusals['recovery-prepare'] = stopped
        for agreement in recovered['service']['agreements']:
            if int(agreement['claimable']):
                self.act('claim', agreement['role'], agreement_id=str(agreement['id']))
        final = self.commissions.get(self.id, history=False)
        assert final['status'] == 'closed'

        private_path = f'/api/finance-statement?id={self.id}'
        private = self.http('private-finance', private_path, status=(401, 403, 404))
        cross_site = self.http('cross-site-check', '/api/service-check', self.checks['primary']['request'],
                               status=403, origin='http://other.local')
        self.refusals.update({'private-finance': private, 'cross-site-check': cross_site})
        return {'version': 1, 'chainId': int(self.node.rpc('eth_chainId'), 16), 'synthetic': True,
                'commission': self.id, 'pool': self.pool, 'network': self.network, 'contracts': self.addresses,
                'issuer': self.issuer, 'wallets': {'holder': holder.address, 'rival': rival.address},
                'signerDigest': sha256(kit_bytes).hexdigest(), 'operations': self.operations, 'checks': self.checks,
                'legacyQuotes': {'unseeded': seed_quote, 'primary': before_legacy, 'hook-limit': cap_quote,
                                 'standby': standby_legacy, 'recovery': closed_legacy},
                'settlements': self.settlements, 'refusals': self.refusals, 'coverageWindow': window,
                'recall': {'beforeRaw': before_recall, 'afterRaw': after_recall, 'result': recovered['history'][-1]['result'],
                           'finalStatus': final['status'], 'finalEscrowRaw': final['service']['escrow_balance'],
                           'finalUnpaidRaw': final['service']['unpaid']},
                'http': self.actions}

    def cap_sale(self, origin):
        self.origin = origin
        self.act('operate', 'operator')
        holder = Customer(self, 'cap-holder')
        holder.trade('cap-entry', 'buy', '125000000', '120000000')
        quote_body = dict(id=self.id, direction='asset_to_quote', amount='250000000')

        def preview(label, body):
            before = self.head()
            result = self.http(label, '/api/trader-quote', body)
            assert self.head() == before
            assert result['status'] == 'refused' and result['code'] == 'OUTFLOW_LIMIT', result
            option = result['cap_option']
            assert option['block_hash'] == before['hash']
            assert int(option['amount']) + int(option['unfilled_amount']) == int(body['amount'])
            assert 0 < int(option['amount_out']) <= int(option['remaining_outflow'])
            return option

        def terms(body, option, amount, minimum):
            return {**body, 'amount': amount, 'requested_amount': body['amount'],
                    'source_block_hash': option['block_hash'], 'minimum_out': minimum}

        desk = preview('desk-cap-preview', quote_body)
        assert not desk['requires_approval']
        original_minimum = '249500000'
        priced_body = {**quote_body, 'original_minimum_out': original_minimum}
        priced = preview('desk-cap-rate-preview', priced_body)
        assert 0 < int(priced['amount']) < int(desk['amount']), (desk, priced)
        proportional = (int(original_minimum) * int(priced['amount']) + int(quote_body['amount']) - 1) // int(quote_body['amount'])
        assert priced['minimum_out'] == str(proportional) and int(priced['amount_out']) >= proportional
        invalid = terms(priced_body, priced, priced['amount'], str(proportional - 1))
        assert self.http('desk-cap-original-floor-immutable', '/api/trader-quote', invalid)['code'] == 'BELOW_ORIGINAL_RATE'
        authorized = self.http('desk-cap-rate-ticket', '/api/trader-quote', terms(priced_body, priced, priced['amount'], str(proportional)))
        assert authorized['status'] == 'quoted' and authorized['cap_authorization']['original_minimum_out'] == original_minimum
        too_large = terms(quote_body, desk, str(int(desk['amount']) + 1), '1')
        assert self.http('desk-cap-probe-next-unit', '/api/trader-quote', too_large)['code'] == 'OUTFLOW_LIMIT'
        reduced = terms(quote_body, desk, str(int(desk['amount']) // 2), '60000000')
        ticket = self.http('desk-cap-ticket', '/api/trader-quote', reduced)
        assert ticket['status'] == 'quoted', ticket
        assert ticket['cap_authorization']['requested_amount'] == quote_body['amount']
        order = dict(quote_id=ticket['id'], minimum_out=reduced['minimum_out'])
        before = self.head()
        self.http('desk-cap-floor-change', '/api/trader-order', {**order, 'minimum_out': '1'}, status=409)
        assert self.head() == before
        settled = self.http('desk-cap-settle', '/api/trader-order', order)
        assert settled['status'] == 'filled' and settled['input_debited'] == reduced['amount']
        assert settled['cap_authorization'] == ticket['cap_authorization']
        after = self.head()
        assert self.http('desk-cap-retry', '/api/trader-order', order) == settled
        assert self.head() == after

        wallet_sale = {**quote_body, 'amount': '100000000', 'original_minimum_out': '95000000'}
        personal = {**wallet_sale, 'wallet': holder.address}
        before = self.state(holder.address)
        option = preview('wallet-cap-preview', personal)
        assert option['requires_approval'] and self.state(holder.address) == before
        order = terms(wallet_sale, option, option['amount'], str(int(option['amount_out']) - 10))
        excessive = {**order, 'minimum_out': str(int(option['amount_out']) + 1)}
        holder.call('wallet-cap-high-floor', 'prepare', excessive, status=400)
        assert self.state(holder.address) == before
        approval = holder.call('wallet-cap-approve', 'prepare', order)
        assert approval['step'] == 'approve' and approval['amount'] == option['amount']
        assert approval['cap_authorization']['minimum_out'] == order['minimum_out']
        assert approval['cap_authorization']['original_minimum_out'] == wallet_sale['original_minimum_out']
        holder.mine('wallet-cap-approved', holder.sign('wallet-cap', approval, 'approve', 'sell', order['amount'], order['minimum_out']))
        holder.call('wallet-cap-stale', 'prepare', order, status=409)
        fresh = preview('wallet-cap-refresh', personal)
        assert not fresh['requires_approval'] and fresh['amount'] == option['amount']
        order['source_block_hash'] = fresh['block_hash']
        prepared = holder.call('wallet-cap-prepare', 'prepare', order)
        signed = holder.sign('wallet-cap', prepared, 'swap', 'sell', order['amount'], order['minimum_out'])
        receipt = holder.mine('wallet-cap-settle', signed)['submitted']
        assert receipt['input_debited'] == order['amount'] and receipt['output_credited'] == fresh['amount_out']
        assert receipt['cap_authorization'] == prepared['cap_authorization']
        assert int(before['balancesRaw']['asset']) - int(self.state(holder.address)['balancesRaw']['asset']) == int(order['amount'])
        market = self.commissions.get(self.id, history=False)['market']
        assert int(market['policy']['netOutflow']) <= 10000000
        return {'desk': settled['cap_authorization'], 'wallet': receipt['cap_authorization']}


class Customer:
    def __init__(self, trial, name):
        self.trial = trial
        self.root = trial.root / name
        self.root.mkdir()
        self.password = self.root / 'password'
        self.password.write_text(secrets.token_urlsafe(32), encoding='utf-8')
        self.password.chmod(0o600)
        self.address = self.signer('keygen')['address']
        descriptor = self.descriptor(f'{name}-descriptor')
        faucet = self.root / 'faucet.json'
        self.signer('sign-faucet', '--market', descriptor, '--out', faucet)
        funded = self.call(f'{name}-fund', 'fund', json_read(faucet))
        assert funded['balances']['quote'] == '1000000000'

    def signer(self, action, *args):
        command = ['node', self.trial.root / 'kit' / 'customer.mjs', action,
                   '--wallet', self.root / 'wallet.json', '--password-file', self.password, *args]
        result = subprocess.run(list(map(str, command)), check=False, timeout=100, text=True, capture_output=True)
        if result.returncode:
            raise RuntimeError(f'Downloaded customer signer rejected {action}: {result.stderr.strip()}')
        return json.loads(result.stdout)

    def call(self, label, method, body, status=200):
        return self.trial.http(label, '/api/customer-wallet/' + method,
                               {'id': self.trial.id, 'wallet': self.address, **body}, status=status)

    def descriptor(self, label):
        result = self.call(label, 'state', {})
        assert result['poolId'] == self.trial.pool and result['network'] == self.trial.network
        assert result['customer'].lower() == self.address.lower() and result['chainId'] == 31337
        return json_write(self.root / 'descriptor.json', result)

    def prepare(self, label, side, amount, minimum, status=200):
        direction = 'quote_to_asset' if side == 'buy' else 'asset_to_quote'
        return self.call(label, 'prepare', dict(direction=direction, amount=amount, minimum_out=minimum), status=status)

    def sign(self, label, intent, step, side, amount, minimum):
        assert intent['step'] == step
        descriptor = self.descriptor(f'{label}-{step}-descriptor')
        ticket = json_write(self.root / f'{label}-{step}-ticket.json', intent)
        path = self.root / f'{label}-{step}-signed.json'
        result = self.signer('sign', '--market', descriptor, '--ticket', ticket, '--out', path, '--step', step,
                             '--side', side, '--amount', amount, *(['--minimum', minimum] if step == 'swap' else []))
        return {'body': json_read(path), 'hash': result['transactionHash'], 'sourceBlock': intent['sourceBlock'],
                'minimum': intent['minimum'], 'deadline': intent['deadline'], 'previewRaw': intent['output']}

    def mine(self, label, signed):
        submitted = self.call(label, 'submit', signed['body'])
        assert signed['hash'] == submitted['tx_hash']
        rpc = self.trial.node.rpc
        receipt = rpc('eth_getTransactionReceipt', signed['hash'])
        tx = rpc('eth_getTransactionByHash', signed['hash'])
        block = rpc('eth_getBlockByHash', receipt['blockHash'], False)
        return {'receipt': receipt, 'transaction': tx,
                'block': {key: block[key] for key in ('hash', 'number', 'timestamp', 'transactions')},
                'sourceBlock': signed['sourceBlock'], 'minimum': signed['minimum'],
                'deadline': signed['deadline'], 'previewRaw': signed['previewRaw'], 'submitted': submitted}

    def approve(self, label, side, amount, minimum):
        ticket = self.prepare(f'{label}-approve-prepare', side, amount, minimum)
        return self.mine(f'{label}-approve-submit', self.sign(label, ticket, 'approve', side, amount, minimum))

    def settle(self, label, side, amount, minimum, signed, approval):
        before = self.trial.state(self.address)
        mined = self.mine(f'{label}-swap-submit', signed)
        after = self.trial.state(self.address)
        return {'wallet': self.address, 'side': side, 'exactInputRaw': amount, 'minimumRaw': minimum,
                'before': before, 'after': after, 'approval': approval, 'swap': mined}

    def trade(self, label, side, amount, minimum):
        approval = self.approve(label, side, amount, minimum)
        ticket = self.prepare(f'{label}-swap-prepare', side, amount, minimum)
        return self.settle(label, side, amount, minimum, self.sign(label, ticket, 'swap', side, amount, minimum), approval)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('release', type=Path)
    parser.add_argument('scratch', type=Path)
    parser.add_argument('anvil')
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    sys.path[:0] = [str(args.release / 'operator-desk'), str(args.release / 'operator-desk' / 'tests')]
    from commission_node import commissioning_node
    from mandates import Conflict
    from server import Desk
    from test_commissioning import request
    from trader_gateway import trader_listener

    with commissioning_node(args.scratch / 'chain', args.anvil) as node:
        desk = Desk(args.scratch / 'desk.sqlite', commission_node=node)
        trial = Trial(args.scratch, node, desk.commission_service(), request, Conflict)
        trial.provision()
        with trader_listener(desk) as customer:
            origin = customer.url.rsplit('/', 1)[0]
            result = trial.run(origin)
            cap_trial = Trial(args.scratch, node, desk.commission_service(), request, Conflict, cap=True)
            cap_trial.provision()
            result['capExecution'] = cap_trial.cap_sale(origin)
    result['releaseDigest'] = args.release.name
    result['registrationSha256'] = sha256((HERE / 'execution-registration.md').read_bytes()).hexdigest()
    json_write(args.output, result)


if __name__ == '__main__':
    main()
