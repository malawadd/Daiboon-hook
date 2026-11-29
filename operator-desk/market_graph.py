"""Project exact saved commissioning revisions into the issuer's market graph."""
from collections import Counter, defaultdict
from datetime import datetime, timezone
from hashlib import sha256
import json
import re

from activity_feed import verify_retained_receipt
from commission_journal import open_journal
from commissioning import _project
from mandates import Conflict
from market_finance import customer_settlements, decoded_movements, revision, topic
from market_finance import addr
from pilot_trial import _stage_receipts


LENSES = ('authority', 'capital', 'settlement')
PAGE_SIZE = 8
ZERO = '0x' + '0' * 40
SYMBOLS = {'quote': 'dUSD', 'asset': 'Asset'}
ROLE_LABELS = {
    'issuer': 'Issuer A', 'issuer2': 'Issuer B', 'operator': 'Range operator',
    'operator3': 'Inventory operator', 'fallback': 'Standby operator', 'trader': 'Customer',
}
EVENTS = {
    'approval': ('registry', 'OperatorApproval(address,bool)', 'Registry approval updated'),
    'accepted': ('vault', 'OperatorAccepted(address,address,uint64)', 'Operator authority accepted'),
    'standby': ('vault', 'FallbackAccepted(address,bytes32)', 'Standby authority accepted'),
    'revoked': ('vault', 'OperatorRevoked(address,uint64)', 'Operator authority revoked'),
    'service': ('vault', 'ServiceConfigured(address,uint256)', 'Vault service agreement configured'),
    'cancelled': ('escrow', 'Cancelled(uint256,uint256,uint256)', 'Prior agreement cancelled'),
    'agreement_created': ('escrow', 'AgreementCreated(uint256,bytes32,address,uint256,uint64,uint64)', 'Escrow agreement created'),
    'agreement_accepted': ('escrow', 'Accepted(uint256)', 'Escrow agreement accepted'),
    'registered': ('hook', 'Registered(bytes32,address,address,uint256)', 'Pool policy registered'),
    'fee': ('hook', 'FeeChanged(bytes32,uint24)', 'LP fee set'),
    'position': ('vault', 'PositionChanged(bytes32,int24,int24,int256,int128,int128)', 'Vault position changed'),
    'pause': ('hook', 'PauseChanged(bytes32,bool)', 'Pool pause state changed'),
    'flow': ('hook', 'FlowAccounted(bytes32,int256,uint256,int256)', 'Hook recorded net quote outflow'),
}
EVENT_TOPICS = {topic(signature): (key, contract, label) for key, (contract, signature, label) in EVENTS.items()}
OPERATOR_TOPICS = {signature: record for signature, record in EVENT_TOPICS.items() if record[0] in ('accepted', 'revoked')}
EVM_WORD = re.compile(r'0x[0-9a-fA-F]{64}')
TIMELINE_TAGS = {
    'provision': ('funding', 'vault'), 'outage': ('outage', 'operator'),
    'replace': ('handover', 'operator'), 'renew': ('renewal', 'escrow'),
    'end': ('revocation', 'operator'), 'close': ('recovery', 'vault'),
    'trade': ('settlement', 'swaps'), 'quote': ('quote', 'customer'),
    'compare': ('simulation', None), 'claim': ('payment', 'payments'),
}


def payment_id(movement):
    return f"payment:{movement['tx_hash'].lower()}:{movement['log_index']}"


def role_label(role):
    if role in ROLE_LABELS:
        return ROLE_LABELS[role]
    if role and role.startswith('external_'):
        return 'External provider'
    return role.replace('_', ' ').capitalize() if role else None


def address(value):
    return value if value and value.lower() != ZERO else None


def same_address(first, second):
    return bool(first and second and first.lower() == second.lower())


def facts(*pairs):
    return [{'label': label, 'value': value} for label, value in pairs if value is not None]


def chain_time(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).strftime('%Y-%m-%d %H:%M:%S UTC')


def agreement_period(agreement, *, claim=False):
    if agreement is None:
        return None
    cancelled = agreement['cancelledAt'] if agreement['cancelled'] else None
    return {'kind': 'vested_claim' if claim else 'service_agreement', 'start': agreement['start'],
            'scheduledEnd': agreement['end'], 'cancelledAt': cancelled,
            'vestingCutoff': min(agreement['end'], cancelled) if cancelled is not None else agreement['end'],
            'accepted': agreement['accepted'], 'coversAtSelectedBlock': agreement['covers']}


def agreement_facts(period):
    if period is None:
        return []
    cancelled = period['cancelledAt']
    return facts(('Scheduled service start', chain_time(period['start'])),
                 ('Scheduled service end', chain_time(period['scheduledEnd'])),
                 ('Cancelled onchain', chain_time(cancelled) if cancelled is not None else None),
                 ('Vesting cutoff', chain_time(period['vestingCutoff']) if cancelled is not None else None),
                 ('Vested claim', 'Amounts earned before the cutoff can remain payable after cancellation'
                  if cancelled is not None and period['kind'] == 'vested_claim' else None))


def identity_key(identity):
    if not identity or not identity.get('networkIdentity'):
        return None
    components = (identity[key].lower() for key in sorted(identity) if key not in ('kind', 'networkIdentity'))
    return ':'.join((identity['kind'], identity['networkIdentity'].lower(), *components))


def amount(raw, unit, market=None):
    symbol = market['symbol'] if unit == 'asset' and market else SYMBOLS[unit]
    quantity = {'raw': str(raw), 'unit': unit, 'symbol': symbol, 'decimals': 6}
    if market:
        identity = {'kind': 'token', 'networkIdentity': market['networkIdentity'],
                    'address': market['contracts'][unit]['address'].lower()}
        quantity.update(identity=identity, identityKey=identity_key(identity))
    return quantity


def amount_text(raw, symbol='dUSD'):
    number = int(raw)
    whole, fractional = divmod(abs(number), 1_000_000)
    value = f'{whole:,}' + (f'.{fractional:06d}'.rstrip('0') if fractional else '')
    return f'{"-" if number < 0 else ""}{value} {symbol}'


def rate_text(pips):
    return f'{pips / 10_000:.4f}'.rstrip('0').rstrip('.') + '%'


def snapshot(journal, latest, selected):
    if selected == latest['revision']:
        return latest
    if selected == 1:
        raw = journal.initial_response(latest['id'])
    else:
        event = latest['history'][selected - 1]
        prefix = latest['id'] + ':'
        request = event.get('requestId', '')
        row = journal.command(request.removeprefix(prefix)) if request.startswith(prefix) else None
        raw = row['response'] if row and row['identifier'] == latest['id'] and row['status'] == 'done' else None
    saved = json.loads(raw) if raw else {}
    current_market = latest.get('market')
    observed = saved.get('market')
    keys = ('networkIdentity', 'id', 'poolId')
    if (saved.get('id') != latest['id'] or saved.get('revision') != selected
            or saved.get('request') != latest['request'] or saved.get('history') != latest['history'][:selected]
            or observed and (not current_market or any(observed.get(k) != current_market.get(k) for k in keys))):
        raise Conflict('The exact saved snapshot is unavailable for this market revision.')
    return saved


def journal_proof(row, label, kind='decision'):
    return {'label': label, 'revision': row['revision'], 'status': 'journal',
            'timeKind': kind,
            **({'block': row['block']} if row.get('block') is not None else {})}


def receipt_proof(row, label, log_index):
    return {'label': label, 'revision': row['revision'], 'tx': row['tx_hash'].lower(),
            'block': row['block'], 'logIndex': log_index, 'status': 'stored', 'timeKind': 'event'}


class RetainedEvidence:
    def __init__(self, workspace):
        self.receipts = {}
        self.events = defaultdict(list)
        self.movements = []
        self.settlements = []
        market = workspace['market']
        if not market:
            return
        history = workspace['history']
        contracts = {key: entry['address'].lower() for key, entry in market['contracts'].items()}
        for entry in history:
            if entry.get('receipts') and not _stage_receipts(entry, market, workspace['id']):
                raise Conflict('A retained receipt does not match the selected market and block.')
            for receipt in entry['receipts']:
                tx = receipt['transactionHash'].lower()
                if tx in self.receipts:
                    if self.receipts[tx] != receipt:
                        raise Conflict('A retained transaction has conflicting receipts.')
                    continue
                self.receipts[tx] = receipt
                coordinates = {'tx_hash': tx, 'revision': entry['revision'], 'block': receipt['blockNumber']}
                for log in receipt['logs']:
                    signature = log['topics'][0].lower() if log['topics'] else ''
                    match = EVENT_TOPICS.get(signature)
                    if not match:
                        continue
                    key, contract, label = match
                    if log['address'].lower() != contracts[contract]:
                        continue
                    indexed = log['topics'][1:]
                    if contract == 'hook' and (not indexed or indexed[0].lower() != market['poolId'].lower()):
                        continue
                    self.events[key].append((indexed, receipt_proof(coordinates, label, log['index'])))
        try:
            self.movements = decoded_movements(market, history)
            self.settlements = customer_settlements(market, history)
        except ValueError as exc:
            raise Conflict(str(exc)) from exc

    def proof(self, key, *, index=None, value=None, through=None):
        for indexed, proof in reversed(self.events[key]):
            if through is not None and proof['revision'] > through:
                continue
            if index is None or (len(indexed) > index and int(indexed[index], 16) == int(value, 16)):
                return dict(proof)
        return None

    def proofs(self, *keys, revision_number):
        return [dict(p) for key in keys for _, p in self.events[key] if p['revision'] == revision_number]


class OperatorHistory:
    """Read appointment transitions from the selected market's vault, including retained later events."""

    def __init__(self, workspace):
        self.through = workspace['revision']
        self.transitions = []
        self.receipts = {}
        market = workspace['market']
        self.latest = market
        if not market:
            return
        vault = market['contracts']['vault']['address'].lower()
        for entry in workspace['history']:
            if not entry['receipts'] or not _stage_receipts(entry, market, workspace['id']):
                continue
            for receipt in entry['receipts']:
                tx = receipt['transactionHash'].lower()
                if tx in self.receipts:
                    continue
                coordinates = {'tx_hash': tx, 'revision': entry['revision'], 'block': receipt['blockNumber']}
                for log in receipt['logs']:
                    if log['address'].lower() != vault or not log['topics']:
                        continue
                    match = OPERATOR_TOPICS.get(log['topics'][0].lower())
                    if not match:
                        continue
                    event, _, label = match
                    if len(log['topics']) != (3 if event == 'accepted' else 2):
                        continue
                    if not all(EVM_WORD.fullmatch(value) for value in (*log['topics'][1:], log['data'])):
                        continue
                    epoch = str(int(log['data'], 16))
                    prior = address(addr(log['topics'][1]))
                    current = address(addr(log['topics'][2])) if event == 'accepted' else None
                    self.transitions.append({'previousOperator': prior, 'operator': current, 'epoch': epoch,
                                             'action': event, 'evidence': receipt_proof(coordinates, label, log['index'])})
                    self.receipts[tx] = receipt

    def interval(self, operator, epoch, observation):
        epoch = str(epoch)
        selected = observation['revision']
        start = next((e for e in reversed(self.transitions) if e['evidence']['revision'] <= selected
                      and e['operator'] == operator.lower() and e['epoch'] == epoch), None)
        end = None
        if start:
            next_epoch = str(int(epoch) + 1)
            end = next((e for e in self.transitions if e['epoch'] == next_epoch
                        and same_address(e['previousOperator'], operator)), None)
        period = {'kind': 'vault_appointment', 'start': self.moment(start, selected, 'accepted'),
                  'end': self.moment(end, selected, 'replaced' if end and end['operator'] else 'revoked'),
                  'selectedObservation': observation, 'historyThroughRevision': self.through}
        vault = self.latest['vault'] if self.latest and 'vault' in self.latest else {}
        if same_address(vault.get('operator'), operator) and str(vault['epoch']) == epoch:
            period['latestMatchingObservation'] = {'revision': self.through, 'block': self.latest['blockNumber']}
        return period

    @staticmethod
    def moment(record, selected, action):
        if record is None:
            return None
        proof = dict(record['evidence'])
        return {'revision': proof['revision'], 'block': proof['block'], 'action': action, 'epoch': record['epoch'],
                'afterSelectedRevision': proof['revision'] > selected, 'evidence': proof}


def appointment_facts(validity):
    start, end, observation = validity['start'], validity['end'], validity['selectedObservation']
    if end:
        suffix = ' (later than selected observation)' if end['afterSelectedRevision'] else ''
        ending = f"r{end['revision']} · {end['action'].capitalize()}{suffix}"
    else:
        ending = f"No end recorded through r{validity['historyThroughRevision']}"
    latest = validity.get('latestMatchingObservation')
    return facts(('Appointment accepted', f"r{start['revision']} · Block {start['block']}" if start else 'Acceptance receipt unavailable'),
                 ('Appointment end', ending), ('Observed appointment', f"r{observation['revision']} · Block {observation['block']}"),
                 ('Latest matching observation', f"r{latest['revision']} · Block {latest['block']}"
                  if latest and latest['revision'] > observation['revision'] else None))


class Projection:
    def __init__(self, workspace, lens, focus=None, *, operators=None, preceding=None):
        self.workspace = workspace
        self.lens = lens
        self.market = workspace['market']
        self.request = workspace['request']
        self.selection = workspace['selection'] or {}
        self.selected = workspace['revision']
        self.entry = workspace['history'][-1]
        self.retained = RetainedEvidence(workspace)
        self.operators = operators
        self.preceding = preceding
        self.nodes = {}
        self.aliases = {}
        self.edges = []
        self.events = []
        self.summary = self.build_summary()
        self.add_common()
        if lens == 'authority':
            self.operators = operators or OperatorHistory(workspace)
            self.add_authority()
        if lens == 'capital':
            self.add_capital()
        if lens == 'settlement':
            if focus and (focus == 'payments' or focus.startswith(('payment:', 'claimable:', 'provider:'))):
                if self.market:
                    self.add_service_payments()
            else:
                self.add_settlement()

    def node(self, id_, label, kind, detail=None, account=None, fields=None):
        network = self.market['networkIdentity'] if self.market else None
        if kind == 'pool':
            identity = {'kind': 'pool', 'networkIdentity': network, 'manager': self.contract('manager').lower(),
                        'poolId': self.market['poolId'].lower()}
        elif account:
            identity_kind = 'wallet' if kind in ('issuer', 'customer', 'provider') else 'account' if kind == 'account' else 'contract'
            identity = {'kind': identity_kind, 'networkIdentity': network, 'address': account.lower()}
        else:
            identity = None
        self.nodes[id_] = {'id': id_, 'label': label, 'kind': kind,
                           **({'detail': detail} if detail else {}),
                           **({'address': account} if account else {}),
                           **({'identity': identity} if identity else {}),
                           **({'identityKey': identity_key(identity)} if identity and identity.get('networkIdentity') else {}),
                           'evidence': [self.observation()],
                           **({'facts': fields} if fields else {})}

    def edge(self, id_, source, target, verb, kind, *, detail=None, quantity=None, evidence=(), fields=None,
             event=False, revision_number=None, identity=None, transfer=None, association=None,
             validity=None, term_period=None, earlier_observation=None):
        proofs = [item for item in evidence if item] or [self.observation()]
        point = next((p for p in proofs if p['timeKind'] in ('event', 'decision')), None) if revision_number else None
        moment = point or self.observation()
        time = {'kind': moment['timeKind'], 'revision': moment['revision'],
                **({'block': moment['block']} if 'block' in moment else {})}
        if earlier_observation is not None:
            time = {'kind': 'historical', 'revision': earlier_observation['revision'], 'block': earlier_observation['block']}
        entry = {'id': id_, 'source': source, 'target': target, 'verb': verb, 'kind': kind,
                 'evidence': proofs, 'time': time,
                 **({'timeKind': 'historical'} if earlier_observation else {}),
                 **({'detail': detail} if detail else {}),
                 **({'amount': quantity} if quantity else {}),
                 **({'facts': fields} if fields else {}),
                 **({'identity': identity} if identity else {}),
                 **({'identityKey': identity_key(identity)} if identity else {}),
                 **({'transfer': transfer} if transfer else {}),
                 **({'association': association} if association else {}),
                 **({'associationKey': identity_key(association)} if association else {}),
                 **({'validity': validity} if validity else {}),
                 **({'agreementPeriod': term_period} if term_period else {}),
                 **({'revision': revision_number} if revision_number else {})}
        (self.events if event else self.edges).append(entry)

    def observation(self):
        return journal_proof(self.entry, 'Saved market observation' if self.market else 'Saved commissioning revision',
                             'observation')

    def contract(self, name):
        return self.market['contracts'][name]['address']

    def agreement_identity(self, agreement):
        return {'kind': 'agreement', 'networkIdentity': self.market['networkIdentity'],
                'escrow': self.contract('escrow').lower(), 'agreementId': str(agreement)}

    def agreement(self, id_):
        return next((a for a in self.market['service']['agreements'] if a['id'] == id_), None)

    def appointment(self, workspace):
        market, vault = workspace['market'], workspace['market']['vault']
        observed = {'revision': workspace['revision'], 'block': market['blockNumber'],
                    'operator': vault['operator'], 'epoch': vault['epoch'], 'coverageActive': vault['managementReady'],
                    'registryEligible': vault['operatorEligible']}
        return self.operators.interval(vault['operator'], vault['epoch'], observed)

    def rule_evidence(self, label='Recorded issuer terms'):
        return [journal_proof(self.workspace['history'][0], label)]

    def build_summary(self):
        m, w = self.market, self.workspace
        terms = {
            'outflowCap': self.request['flow_budget'], 'serviceBudget': w['term']['service_budget'],
            'maxDeployBps': self.request['max_deploy_bps'], 'reference': self.request['reference'],
            'feeRights': self.request['fee_rights'], 'exitRight': self.request['exit_right'],
            'assetInventory': self.request['asset_inventory'], 'quoteInventory': self.request['quote_inventory'],
            'serviceSeconds': w['term']['term_seconds'], 'direction': self.request['direction'],
        }
        selected_offer = next((offer for offer in w['offers'] if offer['id'] == self.selection.get('offer_id')), None)
        summary = {'status': w['status'], 'operator': None, 'pool': None, 'escrow': None, 'outflow': None,
                   'issuerFees': None, 'inventory': None, 'terms': terms, 'outage': w.get('outage'),
                   'selection': {'offer': selected_offer['name'], 'provider': self.selection['provider'],
                                 'standby': self.selection['standby'], 'price': selected_offer['total_price']}
                   if selected_offer else None}
        if not m:
            return summary
        seen, operator, policy = _project(m), m['vault'], m['policy']
        name = next((role for role, wallet in m['roles'].items() if same_address(wallet, operator['operator'])), None)
        active = address(operator['operator'])
        standby_role = m['standbyRole']
        standby_wallet = m['roles'].get(standby_role)
        standby_agreement = next((a for a in reversed(seen['agreements']) if
                                  same_address(a['provider'], standby_wallet) and not a['cancelled']), None)
        standby_acceptance = bool(standby_agreement and standby_agreement['accepted'] and m['flags']['standbyAccepted']
                                  and same_address(operator['fallback'], standby_wallet))
        standby_is_operator = same_address(active, standby_wallet)
        standby_state = ('operating' if standby_is_operator else 'accepted' if standby_acceptance else
                         'proposed' if standby_agreement else 'inactive')
        summary.update(
            operator={'label': role_label(name) or 'Operator', 'role': name, 'address': active,
                      'epoch': operator['epoch'], 'ready': operator['managementReady'],
                      'eligible': operator['operatorEligible']} if active else None,
            authorityEpoch=operator['epoch'],
            standby={'label': role_label(standby_role) or 'Standby operator', 'role': standby_role,
                     'address': standby_wallet, 'accepted': standby_acceptance, 'state': standby_state,
                     'available': standby_acceptance and standby_agreement['covers'] and not standby_is_operator,
                     'agreementId': standby_agreement['id'] if standby_agreement else None},
            pool={'id': m['poolId'], 'address': self.contract('manager'), 'manager': self.contract('manager'),
                  'hook': self.contract('hook'), 'positions': operator['positions'], 'positionCount': operator['positionCount'],
                  'lpFee': m['pool']['lpFee'], 'protocolFee': m['pool']['protocolFee'], 'tick': m['pool']['tick'],
                  'symbol': m['symbol'], 'paused': policy['paused']},
            escrow={'balance': seen['escrow_balance'], 'reserved': seen['reserved'], 'refundable': seen['refundable'],
                    'earned': seen['earned'], 'paid': seen['paid'], 'claimable': seen['unpaid'],
                    'unit': 'quote', 'decimals': 6, 'symbol': 'dUSD', 'agreements': seen['agreements']},
            outflow={'used': policy['netOutflow'], 'cap': policy['budget'], 'remaining': policy['remainingAllowance'],
                     'unit': 'quote', 'decimals': 6, 'symbol': 'dUSD'},
            issuerFees={'asset': seen['lp_fees_asset'], 'quote': seen['lp_fees_quote']},
            inventory={**m['inventory'], 'recovery': seen['recovery']},
        )
        return summary

    def add_common(self):
        m, w, r = self.market, self.workspace, self.request
        owner = w.get('capital_owner') or {}
        self.node('issuer', owner.get('name') or role_label(r['issuer']), 'issuer', 'Capital owner',
                  m['roles'][m['issuerRole']] if m else owner.get('address'),
                  facts(('Issuer role', r['issuer']), ('Declared reference', r['reference']),
                        ('Issuer consent wallet', r.get('issuer_wallet'))))
        if not m:
            return
        self.node('pool', 'Uniswap v4 pool', 'pool', 'Pool-specific policy', fields=facts(
            ('Pool ID', m['poolId']), ('PoolManager', self.contract('manager')), ('Tick', m['pool']['tick']),
            ('Active liquidity', m['pool']['activeLiquidity'])))
        self.node('vault', 'Issuer vault', 'vault', self.summary['inventory']['recovery'], self.contract('vault'),
                  facts(('Position count', m['vault']['positionCount']),
                        ('Idle asset', amount_text(m['inventory']['idleAsset'], m['symbol'])),
                        ('Idle quote', amount_text(m['inventory']['idleQuote'])),
                        ('Plan nonce', m['vault']['planNonce'])))
        self.node('hook', 'Mandate hook', 'hook', 'Enforces pool fee and outflow limits', self.contract('hook'))
        self.node('escrow', 'Service escrow', 'escrow', 'Separately funded quote-token budget', self.contract('escrow'),
                  facts(('Balance', amount_text(self.summary['escrow']['balance'])),
                        ('Reserved', amount_text(self.summary['escrow']['reserved'])),
                        ('Vested and unpaid', amount_text(self.summary['escrow']['claimable'])),
                        ('Refundable', amount_text(self.summary['escrow']['refundable']))))

    def add_authority(self):
        m, r, w = self.market, self.request, self.workspace
        operator = self.summary['operator']
        for slot, role in (('primary', self.selection.get('provider')), ('standby', self.selection.get('standby'))):
            if not role or slot == 'primary' and self.selection.get('offer_id') == 'self':
                continue
            wallet = m['roles'].get(role) if m else self.selection.get('execution_wallet') if slot == 'primary' else None
            state = (self.summary.get('standby') or {}).get('state')
            detail = {'inactive': 'Former standby', 'operating': 'Promoted to operator'}.get(state, 'Selected standby')
            target = slot
            if operator and same_address(operator['address'], wallet):
                self.aliases[slot] = target = 'operator'
            else:
                self.node(slot, role_label(role), 'provider', 'Selected primary' if slot == 'primary' else detail,
                          wallet, facts(('Service role', role)))
            selection = next(e for e in reversed(w['history']) if e['action'] in ('select', 'renew'))
            self.edge('selected:' + slot, 'issuer', target, 'Selects' if slot == 'primary' else 'Designates standby',
                      'authority', evidence=[journal_proof(selection, 'Saved provider selection')],
                      revision_number=selection['revision'])
        self.node('rule:recovery', 'Recall right', 'rule', 'Issuer request', fields=facts(
            ('Exit right', 'Issuer recall' if r['exit_right'] == 'issuer_recall' else 'Locked'),
            ('Maximum desk deployment', f"{r['max_deploy_bps'] / 100:g}%")))
        self.edge('terms:recovery', 'issuer', 'rule:recovery', 'Sets recall terms', 'rule', evidence=self.rule_evidence())
        if not m:
            return
        self.node('registry', 'Operator registry', 'registry', 'Shared provider eligibility', self.contract('registry'))
        self.edge('authority:owns', 'issuer', 'vault', 'Owns and can recall', 'authority',
                  evidence=self.rule_evidence() + [self.retained.proof('registered')])
        self.edge('authority:policy', 'hook', 'pool', 'Enforces policy', 'rule', evidence=[self.retained.proof('registered')])
        if m['vault']['positions']:
            self.add_position('authority:pool')
        agreement = m['service']['currentAgreementId']
        service_period = agreement_period(self.agreement(agreement))
        self.edge('authority:service', 'escrow', 'vault', 'Binds service agreement', 'authority',
                  detail='The vault checks coverage through its service agreement.',
                  evidence=[self.observation(), self.retained.proof('service', index=1, value=hex(int(agreement)))],
                  identity=self.agreement_identity(agreement), term_period=service_period,
                  fields=facts(('Current agreement', agreement), ('Coverage active', m['vault']['managementReady']))
                  + agreement_facts(service_period))
        if operator:
            validity = self.appointment(w)
            self.node('operator', operator['label'], 'provider',
                      'Coverage active' if operator['ready'] else 'Coverage inactive', operator['address'],
                      facts(('Operator epoch', operator['epoch']), ('Registry eligible', operator['eligible']),
                            ('Issuer outage report', (w.get('outage') or {}).get('rationale'))) + appointment_facts(validity))
            if self.aliases:
                self.nodes['operator']['aliases'] = list(self.aliases)
            approved = self.retained.proof('approval', index=0, value=operator['address'])
            self.edge('authority:eligibility', 'registry', 'operator',
                      'Authorizes' if operator['eligible'] else 'Provider ineligible', 'authority', evidence=[approved])
            transition = validity['start']['evidence'] if validity['start'] else None
            transition_proofs = self.retained.proofs('cancelled', 'accepted', revision_number=self.selected)
            self.edge('authority:operator', 'operator', 'vault',
                      'Manages' if operator['ready'] else 'Holds appointment', 'authority',
                      evidence=transition_proofs if self.entry['action'] == 'replace' else [transition],
                      validity=validity, detail='The appointment period and coverage at the selected block describe separate contract conditions.',
                      fields=facts(('Operator epoch', operator['epoch']), ('Coverage active', operator['ready']))
                      + appointment_facts(validity))
        elif revoked := self.retained.proof('revoked'):
            self.edge('authority:revoked', 'issuer', 'vault', 'Revoked operator authority', 'authority',
                      evidence=[revoked], revision_number=revoked['revision'])
        if 'standby' in self.nodes:
            self.add_standby_agreement()
        if w.get('outage'):
            incident = next(e for e in reversed(w['history']) if e['action'] == 'outage')
            target = 'operator' if operator else 'vault'
            self.edge('authority:outage', 'issuer', target, 'Reports an outage', 'decision', detail=w['outage']['rationale'],
                      evidence=[journal_proof(incident, 'Issuer incident report')],
                      revision_number=incident['revision'],
                      fields=facts(('Onchain authority', 'Continues until a separate authority change')))
        if self.entry['action'] == 'replace':
            prior = self.entry['result']['previousOperator']
            cancelled = self.retained.proofs('cancelled', revision_number=self.selected)
            cancelled_agreements = {str(int(indexed[0], 16)) for indexed, proof in self.retained.events['cancelled']
                                    if proof['revision'] == self.selected and indexed}
            former = [a for a in m['service']['agreements'] if same_address(a['provider'], prior)
                      and a['cancelled'] and a['id'] in cancelled_agreements]
            owed = sum(int(a['claimable']) for a in former)
            node = self.provider_node(prior, former[0]['role'] if former else None)
            prior_market = self.preceding['market'] if self.preceding else None
            handover_receipt = self.retained.proof('accepted', index=0, value=prior)
            if prior_market and same_address(prior_market['vault']['operator'], prior):
                validity = self.appointment(self.preceding)
                observed = validity['selectedObservation']
                prior_proof = journal_proof(self.preceding['history'][-1], 'Saved prior operator observation', 'observation')
                verb = 'Operated' if observed['coverageActive'] else 'Held appointment'
                self.edge('authority:former-operator', node, 'vault', f"{verb} at r{observed['revision']}",
                          'historical_authority', evidence=[prior_proof, handover_receipt],
                          validity=validity, earlier_observation=observed,
                          fields=facts(('Previous operator', prior)) + appointment_facts(validity))
            if former:
                former_period = agreement_period(former[0], claim=True)
                self.edge('authority:former-claim', 'escrow', node, 'Preserves former provider claim', 'obligation',
                          quantity=amount(owed, 'quote', m), evidence=[self.observation(), *cancelled],
                          identity=self.agreement_identity(former[0]['id']), term_period=former_period,
                          fields=facts(('Vested and unpaid', amount_text(owed)), ('Operator authority', 'Transferred'))
                          + agreement_facts(former_period))

    def add_standby_agreement(self):
        summary = self.summary['standby']
        agreement = self.agreement(summary['agreementId'])
        if agreement is None:
            agreement = next((a for a in reversed(self.market['service']['agreements'])
                              if same_address(a['provider'], summary['address']) and a['accepted']), None)
        if agreement is None:
            return
        id_ = agreement['id']
        period = agreement_period(agreement)
        id_word = hex(int(id_))
        creation = self.retained.proof('agreement_created', index=0, value=id_word)
        standby_acceptance = self.retained.proof('standby', index=0, value=summary['address']) if summary['address'] else None
        evidence = [self.observation(), creation,
                    self.retained.proof('agreement_accepted', index=0, value=id_word),
                    self.retained.proof('cancelled', index=0, value=id_word)]
        if agreement['accepted'] and creation and standby_acceptance and standby_acceptance['revision'] >= creation['revision']:
            evidence.append(standby_acceptance)
        label = {'accepted': 'Holds accepted standby terms', 'proposed': 'Awaits standby acceptance'}.get(
            summary['state'], 'Previously accepted standby terms')
        self.edge('authority:standby', 'standby', 'vault', label, 'authority', evidence=evidence,
                  identity=self.agreement_identity(id_), term_period=period,
                  fields=facts(('Standby state', summary['state'].capitalize()),
                               ('Agreed coverage at saved block', summary['available'])) + agreement_facts(period))

    def provider_node(self, wallet, role):
        if 'primary' in self.nodes and same_address(self.nodes['primary'].get('address'), wallet):
            return 'primary'
        if 'standby' in self.nodes and same_address(self.nodes['standby'].get('address'), wallet):
            return 'standby'
        id_ = 'provider:' + wallet.lower()
        if id_ not in self.nodes:
            self.node(id_, role_label(role) or 'Provider', 'provider', 'Service agreement payee', wallet)
        return id_

    def add_capital(self):
        m, terms = self.market, self.summary['terms']
        if not m:
            self.node('rule:capital', 'Requested inventory', 'rule', 'Commissioning terms',
                      fields=facts(('Asset inventory', amount_text(terms['assetInventory'], 'asset units')),
                                   ('Quote inventory', amount_text(terms['quoteInventory'])),
                                   ('Maximum service budget', amount_text(terms['serviceBudget']))))
            self.edge('terms:capital', 'issuer', 'rule:capital', 'Sets inventory and service terms', 'rule',
                      evidence=self.rule_evidence())
            return
        edge_types = {
            'service_funding': ('issuer', 'escrow', 'Funds service escrow', 'funding'),
            'service_refund': ('escrow', 'issuer', 'Refunds unreserved budget', 'refund'),
            'capital_deposit': ('issuer', 'vault', 'Deposits inventory', 'funding'),
            'capital_recovery': ('vault', 'issuer', 'Returns issuer inventory', 'recovery'),
            'collected_lp_fees': ('pool', 'vault', 'Collects issuer LP fees', 'fee'),
        }
        labels = {'capital_deposit': 'Vault funding token transfer', 'service_funding': 'Escrow funding token transfer',
                  'service_refund': 'Escrow refund token transfer', 'capital_recovery': 'Vault withdrawal token transfer',
                  'collected_lp_fees': 'Vault FeesCollected event'}
        for entry in self.retained.movements:
            key = entry['kind']
            if key in edge_types:
                self.edge(f"{key}:{entry['tx_hash'].lower()}:{entry['log_index']}:{entry['unit']}", *edge_types[key],
                          quantity=amount(entry['amount_raw'], entry['unit'], m),
                          evidence=[receipt_proof(entry, labels[key], entry['log_index'])], event=True,
                          revision_number=entry['revision'])
        self.add_position('capital:position')
        self.edge('capital:fee-rights', 'vault', 'issuer', 'Assigns LP fees to issuer', 'fee',
                  evidence=self.rule_evidence(), detail='Collected issuer LP fees remain separate from provider payments.')
        self.add_service_payments()

    def add_position(self, id_):
        m = self.market
        inventory, fees = self.summary['inventory'], self.summary['issuerFees']
        positions = m['vault']['positions']
        association = self.nodes['pool']['identity']
        evidence = [self.observation(), *(self.retained.proof('position', index=0, value=p['id']) for p in positions)]
        if not positions:
            evidence.append(self.retained.proof('position'))
        details = [('Position ' + str(i + 1), p['id']) for i, p in enumerate(positions)]
        self.edge(id_, 'vault', 'pool', 'Holds LP position' if positions else 'Position empty', 'position',
                  evidence=evidence, association=association,
                  fields=facts(*details, ('Position asset principal', amount_text(inventory['positionAsset'], m['symbol'])),
                                ('Position quote principal', amount_text(inventory['positionQuote'])),
                                ('Collected issuer fees', amount_text(fees['asset'], m['symbol']) + ' / ' + amount_text(fees['quote']))))
        self.edges[-1]['positions'] = []
        for position in positions:
            identity = {**association, 'kind': 'position', 'vault': self.contract('vault').lower(), 'positionId': position['id']}
            self.edges[-1]['positions'].append({**position, 'identity': identity, 'identityKey': identity_key(identity)})

    def add_service_payments(self):
        agreements = {a['id']: a for a in self.market['service']['agreements']}
        for entry in self.retained.movements:
            if entry['kind'] != 'provider_payment':
                continue
            agreement = agreements.get(entry['agreement_id'])
            if not agreement or not same_address(agreement['provider'], entry['to']):
                raise Conflict('A retained payout does not identify an agreement payee.')
            target = self.provider_node(entry['to'], agreement['role'])
            proofs = [receipt_proof(entry, 'Escrow Claimed event', entry['claim_log_index']),
                      receipt_proof(entry, 'Quote-token Transfer to provider', entry['log_index'])]
            period = agreement_period(agreement, claim=True)
            self.edge(payment_id(entry), 'escrow', target,
                      'Pays provider', 'payment', quantity=amount(entry['amount_raw'], 'quote', self.market), evidence=proofs,
                      identity=self.agreement_identity(entry['agreement_id']), term_period=period,
                      fields=facts(('Agreement', entry['agreement_id']), ('Payee', entry['to']),
                                    ('Asset', self.contract('quote'))) + agreement_facts(period),
                      event=True, revision_number=entry['revision'])
        for agreement in agreements.values():
            if int(agreement['claimable']) <= 0:
                continue
            payee = self.provider_node(agreement['provider'], agreement['role'])
            proof = self.retained.proof('cancelled', index=0, value=hex(int(agreement['id'])))
            period = agreement_period(agreement, claim=True)
            self.edge('claimable:' + agreement['id'], 'escrow', payee, 'Owes vested service payment', 'obligation',
                      quantity=amount(agreement['claimable'], 'quote', self.market), evidence=[self.observation(), proof],
                      identity=self.agreement_identity(agreement['id']), term_period=period,
                      fields=facts(('Agreement', agreement['id']), ('Agreement cancelled', agreement['cancelled']),
                                    ('Earned', amount_text(agreement['earned'])), ('Paid', amount_text(agreement['paid'])))
                      + agreement_facts(period))

    def add_settlement(self):
        m, terms = self.market, self.summary['terms']
        policy = m['policy'] if m else None
        cap = policy['budget'] if policy else terms['outflowCap']
        rule_fields = facts(('Net quote outflow cap', amount_text(cap)),
                            ('Net quote outflow used', amount_text(policy['netOutflow']) if policy else None),
                            ('Remaining allowance', amount_text(policy['remainingAllowance']) if policy else None),
                            ('Rule source', 'Pool-specific hook policy' if policy else 'Issuer commissioning terms'))
        self.node('rule:outflow', 'Quote outflow cap', 'rule', amount_text(cap), fields=rule_fields)
        self.edge('terms:outflow', 'issuer', 'rule:outflow', 'Sets outflow cap', 'rule',
                  quantity=amount(terms['outflowCap'], 'quote'),
                  evidence=self.rule_evidence() + [self.retained.proof('registered')])
        if not m:
            return
        pool = self.summary['pool']
        self.node('rule:fee', 'LP fee bounds', 'rule',
                  rate_text(policy['minFee']) + ' to ' + rate_text(policy['maxFee']),
                  fields=facts(('Current LP fee', rate_text(pool['lpFee'])), ('Protocol fee field', pool['protocolFee'])))
        self.edge('settlement:hook', 'pool', 'hook', 'Calls mandate hook', 'rule', evidence=[self.retained.proof('registered')])
        self.edge('settlement:flow', 'hook', 'rule:outflow', 'Enforces cap', 'rule',
                  quantity=amount(policy['netOutflow'], 'quote'),
                  evidence=[self.retained.proof('flow'), self.retained.proof('registered')])
        self.edge('settlement:fee', 'hook', 'rule:fee', 'Enforces fee bounds', 'rule', evidence=[self.retained.proof('fee')])
        if self.retained.settlements:
            self.add_swaps()

    def add_swaps(self):
        m = self.market
        wallets = sorted({settlement['wallet'] for settlement in self.retained.settlements})
        customers = {wallet: 'customer' if len(wallets) == 1 else 'customer:' + wallet for wallet in wallets}
        for wallet, id_ in customers.items():
            self.node(id_, 'Customer', 'customer', 'Wallet debits and credits', wallet)
        self.node('manager', 'PoolManager', 'manager', 'Uniswap v4 settlement contract', self.contract('manager'))
        self.node('router', 'Swap router', 'router', 'Calls PoolManager', self.contract('router'))
        association = self.nodes['pool']['identity']
        latest = self.retained.settlements[-1]
        proof = receipt_proof(latest, 'PoolManager Swap event identifies its router and pool', latest['swap_log_index'])
        self.edge('settlement:router', 'router', 'manager', 'Invoked PoolManager', 'settlement',
                  evidence=[proof], association=association, revision_number=latest['revision'])
        self.edge('settlement:pool', 'manager', 'pool', 'Settled this pool swap', 'settlement',
                  evidence=[proof], association=association, revision_number=latest['revision'])
        for wallet, customer in customers.items():
            latest_order = next(entry for entry in reversed(self.retained.settlements) if entry['wallet'] == wallet)
            order_proof = receipt_proof(latest_order, 'Retained customer-signed swap', latest_order['swap_log_index'])
            edge_id = 'settlement:order' if len(customers) == 1 else 'settlement:order:' + wallet
            self.edge(edge_id, customer, 'router', 'Submitted swap', 'settlement', evidence=[order_proof],
                      association=association, revision_number=latest_order['revision'])

        def endpoint(account):
            if account in customers:
                return customers[account]
            if same_address(account, self.contract('manager')):
                return 'manager'
            if same_address(account, self.contract('router')):
                return 'router'
            id_ = 'account:' + account
            if id_ not in self.nodes:
                self.node(id_, 'Transfer counterparty', 'account', 'Address from the ERC-20 Transfer log', account)
            return id_

        seen = set()
        for entry in self.retained.settlements:
            tx = entry['tx_hash'].lower()
            if tx in seen:
                continue
            seen.add(tx)
            debit = amount(entry['input_debited_raw'], entry['input_unit'], m)
            credit = amount(entry['output_credited_raw'], entry['output_unit'], m)
            proof = receipt_proof(entry, 'PoolManager Swap event', entry['swap_log_index'])
            for direction, delta, sending in (('in', debit, True), ('out', credit, False)):
                token = entry['input_token' if sending else 'output_token']
                matching = [t for t in entry['transfers'] if t['token'] == token
                            and t['from' if sending else 'to'] == entry['wallet']]
                for transfer in matching:
                    log = transfer['log_index']
                    label = 'Customer token debit' if sending else 'Customer token credit'
                    self.edge(f"swap:{tx}:{direction}:{log}", endpoint(transfer['from']), endpoint(transfer['to']),
                              'Pays into swap' if sending else 'Pays swap output to', 'swap',
                              quantity=amount(transfer['amount_raw'], delta['unit'], m),
                              evidence=[dict(proof), receipt_proof(entry, label, log)], event=True,
                              revision_number=entry['revision'], transfer=transfer, association=association,
                              fields=facts(('Customer wallet', entry['wallet']), ('Pool ID', entry['pool_id']),
                                            ('Transfer from', transfer['from']), ('Transfer to', transfer['to']),
                                            ('Total debited', amount_text(debit['raw'], debit['symbol'])),
                                            ('Total credited', amount_text(credit['raw'], credit['symbol'])),
                                            ('Minimum output', amount_text(entry['minimum_out_raw'], credit['symbol']))))

    def resolve_focus(self, focus):
        if focus in self.aliases:
            return self.aliases[focus]
        if not focus or not re.fullmatch(r'0x[0-9a-fA-F]{40}', focus):
            return focus
        if same_address(self.nodes.get('operator', {}).get('address'), focus):
            return 'operator'
        for id_, node in self.nodes.items():
            if same_address(node.get('address'), focus):
                return id_
        return focus.lower()

    def page(self, focus, cursor):
        scope = sha256(json.dumps([self.workspace['id'], self.selected, self.lens, focus]).encode()).hexdigest()[:16]
        offset = 0
        if cursor:
            if not re.fullmatch(r'[0-9a-f]{16}\.[1-9][0-9]{0,7}', cursor) or not cursor.startswith(scope + '.'):
                raise ValueError('The graph cursor belongs to a different revision, lens or focus.')
            offset = int(cursor.split('.')[1])
        if focus == 'payments':
            matches = [e for e in self.events if e['kind'] == 'payment']
        elif focus == 'swaps':
            matches = [e for e in self.events if e['kind'] == 'swap']
        elif focus and focus not in ('hook', 'rule:outflow', 'rule:fee', 'router', 'pool', 'manager'):
            if focus.startswith('swap:'):
                matches = [e for e in self.events if e['id'].split(':')[1:2] == focus.split(':')[1:2]]
            else:
                matches = [e for e in self.events if focus in (e['id'], e['source'], e['target'])]
        else:
            matches = self.events
        groups = {}
        for edge in sorted(matches, key=lambda e: -e['revision']):
            # A debit and a credit are a single swap for paging.
            key = edge['id'].split(':')[1] if edge['kind'] == 'swap' else edge['id']
            groups.setdefault(key, []).append(edge)
        total = len(groups)
        if cursor and (offset >= total or offset % PAGE_SIZE):
            raise ValueError('The graph cursor is no longer available.')
        chosen = [edge for group in list(groups.values())[offset:offset + PAGE_SIZE] for edge in group]
        endpoints = {endpoint for edge in chosen for endpoint in (edge['source'], edge['target'])}
        structural = [edge for edge in self.edges if not edge['id'].startswith('settlement:order')
                      or edge['source'] in endpoints or focus in (edge['id'], edge['source'])]
        next_cursor = f'{scope}.{offset + PAGE_SIZE}' if offset + PAGE_SIZE < total else None
        return structural + chosen, {'total': total, 'shown': min(PAGE_SIZE, total - offset), 'nextCursor': next_cursor}

    def graph(self, focus=None, cursor=None):
        resolved = self.resolve_focus(focus)
        edges, pagination = self.page(resolved, cursor)
        shown = {'issuer', resolved}
        shown.update(endpoint for edge in edges for endpoint in (edge['source'], edge['target']))
        return {'revision': self.selected, 'summary': self.summary, 'edges': edges,
                'nodes': [node for node in self.nodes.values() if node['id'] in shown],
                'focus': resolved, 'pagination': pagination}


def brief(value, fn, default='Unavailable'):
    return fn(value) if value is not None else default


def comparison_rows(graph):
    s = graph['summary']
    operator, pool, escrow, outflow, inventory = (s[key] for key in ('operator', 'pool', 'escrow', 'outflow', 'inventory'))
    return {
        'status': ('Market status', s['status'].replace('_', ' ').capitalize()),
        'operator': ('Active operator', brief(operator, lambda x: f"{x['label']} ({x['address']})", 'Unassigned')),
        'epoch': ('Operator epoch', s.get('authorityEpoch', 'Unavailable')),
        'coverage': ('Management coverage', 'Active' if operator and operator['ready'] else 'Inactive'),
        'pool': ('Pool ID', brief(pool, lambda x: x['id'])),
        'positions': ('Position IDs and liquidity', brief(pool, lambda x: ', '.join(
            f"{p['id']} ({p['liquidity']})" for p in x['positions']) or 'Empty')),
        'cap': ('Outflow cap', brief(outflow, lambda x: amount_text(x['cap']))),
        'outflow': ('Net quote outflow', brief(outflow, lambda x: amount_text(x['used']))),
        'headroom': ('Remaining outflow allowance', brief(outflow, lambda x: amount_text(x['remaining']))),
        'escrow': ('Service escrow balance', brief(escrow, lambda x: amount_text(x['balance']))),
        'reserved': ('Reserved service budget', brief(escrow, lambda x: amount_text(x['reserved']))),
        'claimable': ('Vested, unpaid service', brief(escrow, lambda x: amount_text(x['claimable']))),
        'paid': ('Settled service payments', brief(escrow, lambda x: amount_text(x['paid']))),
        'refundable': ('Refundable escrow', brief(escrow, lambda x: amount_text(x['refundable']))),
        'inventory': ('Vault inventory', brief(inventory, lambda x: amount_text(x['totalAsset'], pool['symbol'])
                                              + ' / ' + amount_text(x['totalQuote']))),
        'fees': ('Collected issuer LP fees', brief(s['issuerFees'], lambda x: amount_text(x['asset'], pool['symbol'])
                                                   + ' / ' + amount_text(x['quote']))),
    }


def timeline(workspace, retained=None):
    history = workspace['history']
    if retained is None:
        market = workspace['market']
        payment_history = [e for e in history if (e['action'] in ('replace', 'claim') or
                           e['action'] == 'provider_submit' and (e.get('result') or {}).get('step') == 'claim')
                           and _stage_receipts(e, market, workspace['id'])]
        retained = RetainedEvidence({**workspace, 'history': payment_history})
    paid = defaultdict(list)
    for entry in retained.movements:
        if entry['kind'] == 'provider_payment':
            paid[entry['agreement_id']].append(entry)
    cancelled = defaultdict(set)
    for indexed, proof in retained.events['cancelled']:
        cancelled[proof['revision']].add(str(int(indexed[0], 16)))

    rows = []
    for entry in history:
        action = entry['action']
        result = entry.get('result') or {}
        tag, focus = TIMELINE_TAGS.get(action, (None, None))
        if action == 'provider_submit' and result.get('step') == 'claim':
            tag, focus = 'payment', 'payments'
        row = {'revision': entry['revision'], 'action': action, 'role': entry['role'],
               'recordedAt': entry['recorded_at'], 'tags': [tag] if tag else [],
               'timeKind': ('simulation' if action == 'compare' else 'observation'
                            if action in ('quote', 'refresh', 'provider_prepare') else 'event'
                            if entry['receipts'] else 'decision')}
        if 'block' in entry:
            row['block'] = entry['block']
        if focus:
            row['focus'] = focus
        if action == 'replace':
            row['handover'] = {key: result[key] for key in ('previousOperator', 'currentOperator', 'oldEpoch', 'newEpoch') if key in result}
            candidates = [payment for agreement in cancelled[entry['revision']] for payment in paid[agreement]
                          if payment['revision'] > entry['revision'] and same_address(payment['to'], result.get('previousOperator'))]
            if candidates:
                payout = min(candidates, key=lambda x: (x['revision'], x['log_index']))
                row['payout'] = {'revision': payout['revision'], 'focus': payment_id(payout),
                                 'provider': payout['to'], 'tx': payout['tx_hash'], 'logIndex': payout['log_index'],
                                 'claimLogIndex': payout['claim_log_index'], 'agreementId': payout['agreement_id']}
        rows.append(row)
    return rows


def verification(projection, graph, node, receipt_states, blocks):
    market = projection.market
    evidence = [item for edge in graph['edges'] for item in edge['evidence'] if 'tx' in item]
    appointment_proofs = [moment['evidence'] for edge in graph['edges'] if (interval := edge.get('validity'))
                          for moment in (interval['start'], interval['end']) if moment]
    selected = getattr(projection, 'selected', None)
    evidence += [item for item in appointment_proofs if selected is None or item['revision'] <= selected]
    later = [item for item in appointment_proofs if selected is not None and item['revision'] > selected]
    hashes = {item['tx'] for item in evidence}
    state = 'not_applicable'
    if market and not node:
        state = 'stored'
    if market and node:
        def block(number):
            if number not in blocks:
                blocks[number] = node.rpc('eth_getBlockByNumber', hex(number), False)
            return blocks[number]

        def check(tx, saved_receipts):
            stored = saved_receipts[tx]
            key = (tx, stored['blockHash'])
            if key not in receipt_states:
                agrees = verify_retained_receipt(stored, node.rpc('eth_getTransactionReceipt', tx),
                                                  block(stored['blockNumber']))
                receipt_states[key] = 'canonical' if agrees else 'mismatch'

        try:
            with node.lock.read():
                selected_block = block(market['blockNumber'])
                state = 'canonical' if selected_block and selected_block['hash'] == market['blockHash'] else 'mismatch'
                for tx in sorted(hashes):
                    check(tx, projection.retained.receipts)
        except (OSError, RuntimeError):
            state = 'unavailable'
        if later:
            try:
                with node.lock.read():
                    for tx in sorted({item['tx'] for item in later}):
                        check(tx, projection.operators.receipts)
            except (OSError, RuntimeError):
                pass
            for item in later:
                saved = projection.operators.receipts[item['tx']]
                item['status'] = receipt_states.get((item['tx'], saved['blockHash']), 'unavailable')
        for item in evidence:
            saved = projection.retained.receipts[item['tx']]
            item['status'] = receipt_states.get((item['tx'], saved['blockHash']), 'unavailable')
    statuses = Counter({status: 0 for status in ('canonical', 'stored', 'mismatch', 'unavailable')})
    statuses.update({status: len({e['tx'] for e in evidence if e['status'] == status}) for status in statuses})
    if statuses['mismatch']:
        state = 'mismatch'
    later_statuses = {status: len({item['tx'] for item in later if item['status'] == status}) for status in statuses}
    return {'state': state, **statuses, **({'laterTransitions': later_statuses} if later else {})}


def market_graph(database, node, params):
    def optional(name):
        values = params.get(name, [])
        if len(values) > 1:
            raise ValueError('Provide one ' + name)
        return values[0] if values else None

    if params.keys() - {'id', 'revision', 'compare', 'lens', 'focus', 'cursor'}:
        raise ValueError('Unknown market graph parameter')
    identifier = optional('id')
    if not identifier or not re.fullmatch(r'[0-9a-f]{32}', identifier):
        raise ValueError('Choose a commission ID')
    lens = optional('lens') or 'authority'
    if lens not in LENSES:
        raise ValueError('Choose authority, capital or settlement')
    focus, cursor = optional('focus'), optional('cursor')
    if focus and not re.fullmatch(r'[a-zA-Z0-9:_-]{1,140}', focus):
        raise ValueError('Invalid graph focus')
    journal = open_journal(database)
    raw, _ = journal.read_state(identifier)
    if raw is None:
        raise KeyError('Unknown commission')
    latest = json.loads(raw)
    latest_number = latest['revision']
    if [entry['revision'] for entry in latest['history']] != list(range(1, latest_number + 1)):
        raise Conflict('The commissioning revision journal is incomplete.')
    selected = revision(optional('revision'), latest_number, latest_number)
    other = revision(optional('compare'), None, latest_number)
    saved = {}

    def saved_at(number):
        if number not in saved:
            saved[number] = snapshot(journal, latest, number)
        return saved[number]

    def preceding_handover(workspace):
        if workspace['history'][-1]['action'] != 'replace' or workspace['revision'] < 2:
            return None
        try:
            return saved_at(workspace['revision'] - 1)
        except Conflict:
            return None

    operators = OperatorHistory(latest) if lens == 'authority' else None
    selected_workspace = saved_at(selected)
    previous = preceding_handover(selected_workspace)
    projection = Projection(selected_workspace, lens, focus, operators=operators, preceding=previous)
    graph = projection.graph(focus, cursor)
    receipts, blocks = {}, {}
    checked = verification(projection, graph, node, receipts, blocks)
    movements = projection.retained.movements
    paid = sum(int(e['amount_raw']) for e in movements if e['kind'] == 'provider_payment')
    escrow = graph['summary']['escrow']
    pagination = graph.pop('pagination')
    revisions = timeline(latest, projection.retained if selected == latest_number else None)
    if previous and (before := previous['market']):
        after = projection.market
        revisions[selected - 1]['handover'].update(
            escrowBalanceBefore=before['balances']['escrow']['quote'],
            escrowBalanceAfter=after['balances']['escrow']['quote'],
            poolPreserved=before['poolId'] == after['poolId'],
            positionsPreserved=before['vault']['positions'] == after['vault']['positions'],
            outflowPreserved=before['policy']['netOutflow'] == after['policy']['netOutflow'],
        )
    graph.update(marketId=identifier, title=latest['request']['title'], latestRevision=latest_number,
                 lens=lens, timeline=revisions, nextCursor=pagination['nextCursor'],
                 coverage={
                     'source': 'commission_journal', 'chain': 'private', 'chainId': 31337,
                     'firstRevision': 1, 'lastRevision': latest_number, 'selectedState': 'saved',
                     'block': projection.market['blockNumber'] if projection.market else None,
                     'blockHash': projection.market['blockHash'] if projection.market else None,
                     'networkIdentity': projection.market['networkIdentity'] if projection.market else None,
                     'verification': checked, 'transactions': len(projection.retained.receipts),
                     'settlements': len({e['tx_hash'].lower() for e in projection.retained.settlements}),
                     'policy': 'hook' if projection.market else 'issuer_terms',
                     'paymentsReconciled': paid == int(escrow['paid']) if escrow else None,
                     'pagination': pagination,
                 })
    if other is not None:
        other_workspace = saved_at(other)
        reference = projection if other == selected else Projection(other_workspace, lens, focus, operators=operators,
                                                                    preceding=preceding_handover(other_workspace))
        compared = reference.graph(focus)
        compared['verification'] = verification(reference, compared, node, receipts, blocks)
        before, after = comparison_rows(compared), comparison_rows(graph)
        changes, unchanged = [], []
        for key, (label, value) in after.items():
            previous = before[key][1]
            (changes if previous != value else unchanged).append(
                {'key': key, 'label': label, 'before': previous, 'after': value})
        graph['comparison'] = {**compared, 'changes': changes, 'unchanged': unchanged}
    return graph
