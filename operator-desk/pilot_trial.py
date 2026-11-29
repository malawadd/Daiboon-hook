"""Pre-register and compare two issuer workflows with one named incumbent."""
from product_journal import connect as connect_product_journal

from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
import re
from uuid import uuid4

from commissioning import _number, _text, _token
from mandates import Conflict, canonical


STAGES = ('provision', 'launch', 'operate', 'trade', 'replace', 'renew', 'settle_predecessor', 'close')
TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
CLAIMED = '0x4ec90e965519d92681267467f775ada5bd214aa92c0dc93d90a5e880ce9ed026'
SCOPES = ('private_rehearsal', 'external_operation')
THRESHOLDS = ('min_minutes_saved', 'min_cost_saved_minor', 'max_waivers')
RECEIPT_HASH = re.compile(r'0x[0-9a-fA-F]{64}')
SOURCE_NOTE = (
    'Workload, effort, costs, waivers and external references are reported by the observer. '
    'OMO stage receipts come from the local commissioning journal. A paired rehearsal '
    'does not establish an external buyer, willingness to pay or a production result.'
)


def _hash(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def _now():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds')


def _time(value):
    if not isinstance(value, str) or len(value) > 60:
        raise ValueError('Supply a timestamp with a time zone')
    try:
        dt = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        raise ValueError('Supply an ISO 8601 timestamp with a time zone') from None
    if dt.utcoffset() is None:
        raise ValueError('A timestamp needs a time zone')
    return dt.astimezone(timezone.utc)


def _fields(value, required, label):
    if not isinstance(value, dict) or set(value) != set(required):
        raise ValueError('Invalid ' + label + ' fields')


def _amount(value, label):
    return _number(value, label, 0, 10**12)


def _matches_result(stage, result, request):
    if stage == 'launch':
        return result.get('launched') is True
    if stage == 'trade':
        side = 'asset' if request['direction'] == 'asset_to_quote' else 'quote'
        return (result.get('exactInput') is True and result.get('amountIn') == request['trade_size']
                and result.get('inputToken') == side and str(result.get('amountOut', '')).isdigit()
                and int(result['amountOut']) > 0)
    if stage == 'replace':
        return result.get('netOutflowPreserved') is True and result.get('currentOperator') != result.get('previousOperator')
    return True


def _stage_receipts(row, market, identifier):
    if (not str(row.get('requestId', '')).startswith(identifier + ':') or not market
            or row.get('network_identity') != market.get('networkIdentity')
            or row.get('market_id') != market.get('id') or type(row.get('block')) is not int
            or not RECEIPT_HASH.fullmatch(str(row.get('block_hash', '')))):
        return []
    result = []
    seen = set()
    for receipt in row.get('receipts', []):
        tx = receipt.get('transactionHash')
        block_hash = receipt.get('blockHash')
        number = receipt.get('blockNumber')
        if (receipt.get('mined') is not True or receipt.get('ephemeral') is not False
                or type(receipt.get('status')) is not int or receipt['status'] != 1
                or not RECEIPT_HASH.fullmatch(str(tx)) or tx in seen
                or not RECEIPT_HASH.fullmatch(str(block_hash)) or type(number) is not int
                or not 0 <= number <= row['block']
                or (number == row['block'] and block_hash != row['block_hash'])):
            return []
        seen.add(tx)
        result.append({k: receipt[k] for k in ('transactionHash', 'blockNumber', 'blockHash', 'gasUsed', 'role')
                       if k in receipt})
    return result


def _paid_predecessor(row, workspace, earlier):
    """Match vested legacy agreement, escrow Claimed event and token delivery."""
    replacements = [entry for entry in earlier if entry['action'] == 'replace']
    if not replacements:
        return None
    previous = replacements[-1]['result'].get('previousOperator', '').lower()
    prior_terms = [entry for entry in earlier if entry['action'] in ('provision', 'renew')
                   and entry['revision'] < replacements[-1]['revision']]
    if not prior_terms:
        return None
    agreement_id = str(prior_terms[-1]['result'].get('primaryAgreementId', ''))
    agreement = next((a for a in workspace.get('service', {}).get('agreements', [])
                      if str(a['id']) == agreement_id and a['provider'].lower() == previous), None)
    if (not agreement or not agreement.get('cancelled') or not agreement_id.isdigit()
            or int(agreement['paid']) <= 0 or agreement['paid'] != agreement['earned'] or int(agreement['claimable'])):
        return None
    contracts = workspace['market']['contracts']
    escrow = contracts['escrow']['address'].lower()
    token = contracts['quote']['address'].lower()
    payee = '0x' + previous[2:].rjust(64, '0')
    sender = '0x' + escrow[2:].rjust(64, '0')
    key = '0x' + format(int(agreement_id), '064x')
    total = 0
    seen = set()
    # Earlier partial claims count toward the final vested amount. Only the
    # transaction that completes payment can establish the settlement stage.
    for item in [*earlier, row]:
        if item['action'] not in ('claim', 'provider_submit') or not _stage_receipts(item, workspace['market'], workspace['id']):
            continue
        for receipt in item['receipts']:
            tx = receipt['transactionHash']
            if tx in seen:
                continue
            seen.add(tx)
            claims, transfers = [], []
            for log in receipt.get('logs', []):
                topics = [t.lower() for t in log.get('topics', [])]
                if not re.fullmatch(r'0x[0-9a-fA-F]{64}', str(log.get('data'))):
                    continue
                amount = int(log['data'], 16)
                if amount <= 0:
                    continue
                if log['address'].lower() == escrow and topics == [CLAIMED, key, payee]:
                    claims.append(amount)
                if log['address'].lower() == token and topics == [TRANSFER, sender, payee]:
                    transfers.append(amount)
            if len(claims) != 1 or transfers.count(claims[0]) != 1:
                continue
            total += claims[0]
            if item is row and total == int(agreement['paid']):
                return {'agreement_id': agreement_id, 'provider': previous, 'token': token,
                        'claim_transfer_raw': str(claims[0]), 'vested_paid_raw': agreement['paid'],
                        'outstanding_raw': agreement['claimable'], 'settlement_tx': tx}
    return None


def _project(protocol, slot, workspace, registered_at):
    selected = protocol['stages']
    stages = {key: {'complete': False, 'receipts': []} for key in selected}
    market = (workspace or {}).get('market') or {}
    evidence = {'scope': 'private_rehearsal', 'source': 'saved_commissioning_journal',
                'market_id': market.get('id'), 'network_identity': market.get('networkIdentity'),
                'pool_id': market.get('poolId'), 'stages': stages}
    if not workspace or _hash(workspace.get('request')) != slot['terms_sha256']:
        evidence['issue'] = 'Commissioning request missing or frozen terms do not match'
        return evidence
    history = workspace.get('history', [])
    for idx, row in enumerate(history):
        stage = row['action']
        if stage == 'provider_submit':
            stage = row['result'].get('step')
        if stage == 'claim':
            stage = 'settle_predecessor'
        if stage not in stages or stages[stage]['complete'] or row['revision'] <= slot['baseline_revision']:
            continue
        if _time(row['recorded_at']) < _time(registered_at):
            continue
        receipts = _stage_receipts(row, market, slot['request_id'])
        if not receipts or not _matches_result(stage, row.get('result', {}), slot['terms']):
            continue
        payment = None
        if stage == 'settle_predecessor':
            payment = _paid_predecessor(row, workspace, history[:idx])
            if not payment:
                continue
        stages[stage] = {'complete': True, 'revision': row['revision'], 'recorded_at': row['recorded_at'],
                         'request_action_id': row['requestId'], 'block': row['block'], 'block_hash': row['block_hash'],
                         'row_sha256': _hash(row), 'receipts': receipts}
        if payment:
            stages[stage]['settlement'] = payment
    return evidence


def _evaluate(record, evidence):
    protocol = record['protocol']
    thresholds = protocol['thresholds']
    cells = {(o['request_id'], o['side']): o for o in record['observations']}
    pairs, gaps = [], []
    for s in protocol['issuers']:
        identifier = s['request_id']
        prefix = s['title'] + ' (' + s['issuer'] + '): '
        omo, incumbent = (cells.get((identifier, side)) for side in ('omo', 'incumbent'))
        missing = [side for side in ('omo', 'incumbent') if (identifier, side) not in cells]
        if missing:
            gaps.append(prefix + 'missing ' + ' and '.join(missing) + ' observation')
            continue
        if omo['scope'] != incumbent['scope']:
            gaps.append(prefix + 'the two observation environments differ')
            continue
        if set(omo['waivers']) != set(incumbent['waivers']):
            gaps.append(prefix + 'the two sides waived different requirements')
            continue
        if any(w.lower() in protocol['stages'] for w in omo['waivers']):
            gaps.append(prefix + 'a registered stage was waived')
            continue
        if incumbent['outcome'] != 'completed':
            gaps.append(prefix + 'the incumbent did not finish the agreed workload')
            continue
        current = evidence[identifier]
        if current.get('issue') or omo['omo_evidence_sha256'] != _hash(omo['omo_evidence']):
            gaps.append(prefix + 'OMO request or saved evidence cannot be verified')
            continue
        if any(current['stages'][k] != stage for k, stage in omo['omo_evidence']['stages'].items() if stage['complete']):
            gaps.append(prefix + 'the original OMO stage evidence differs from the current journal')
            continue
        minutes = incumbent['minutes'] - omo['minutes']
        cost = incumbent['cost_minor'] - omo['cost_minor']
        waivers = len(omo['waivers'])
        passed = (omo['outcome'] == 'completed' and minutes >= thresholds['min_minutes_saved']
                  and cost >= thresholds['min_cost_saved_minor'] and waivers <= thresholds['max_waivers'])
        pairs.append({'request_id': identifier, 'minutes_saved': minutes, 'cost_saved_minor': cost,
                      'omo_waivers': waivers, 'incumbent_waivers': len(incumbent['waivers']),
                      'omo_outcome': omo['outcome'], 'thresholds_met': passed})
    if gaps:
        status, reason = 'inconclusive', 'Both issuers require comparable observations and intact evidence.'
    elif all(p['thresholds_met'] for p in pairs):
        status, reason = 'thresholds_met', 'Both private rehearsals met the registered thresholds using the reported costs and effort.'
    else:
        status, reason = 'thresholds_missed', 'At least one issuer workflow missed a registered threshold or failed to finish.'
    return {'status': status, 'reason': reason, 'pairs': pairs, 'gaps': gaps,
            'assessed_stages': protocol['stages'], 'full_service_coverage': list(STAGES) == protocol['stages'],
            'basis': 'buyer_reported_private_rehearsal', 'external_buyer_gate': 'unverified'}


class PilotTrials:
    def __init__(self, database, commission_get):
        self.database, self.commission_get = database, commission_get
        with closing(connect_product_journal(database, tables=('buyer_trials', 'buyer_trial_commands'))) as db, db:
            db.execute('CREATE TABLE IF NOT EXISTS buyer_trials(id TEXT PRIMARY KEY, state TEXT NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS buyer_trial_commands(token TEXT PRIMARY KEY, payload_sha TEXT, trial_id TEXT)')

    @staticmethod
    def _read(db, identifier):
        row = db.execute('SELECT state FROM buyer_trials WHERE id=?', (identifier,)).fetchone()
        if row is None:
            raise KeyError('Unknown buyer trial')
        return json.loads(row[0])

    def list(self):
        with closing(connect_product_journal(self.database, tables=('buyer_trials', 'buyer_trial_commands'))) as db:
            records = (json.loads(row[0]) for row in db.execute('SELECT state FROM buyer_trials ORDER BY rowid DESC'))
            trials = [{'id': r['id'], 'revision': r['revision'], 'buyer': r['protocol']['buyer'],
                       'incumbent': r['protocol']['incumbent'], 'registered_at': r['registered_at'],
                       'observation_count': len(r['observations'])} for r in records]
        return {'trials': trials, 'stages': list(STAGES), 'scope_options': list(SCOPES)}

    def _evidence(self, record):
        evidence = {}
        for slot in record['protocol']['issuers']:
            identifier = slot['request_id']
            try:
                workspace = self.commission_get(identifier)
            except KeyError:
                workspace = None
            evidence[identifier] = _project(record['protocol'], slot, workspace, record['registered_at'])
        return evidence

    def _export(self, record):
        if _hash(record['protocol']) != record['protocol_sha256']:
            raise Conflict('Frozen protocol checksum mismatch')
        for obs in record['observations']:
            payload = {k: v for k, v in obs.items() if k != 'observation_sha256'}
            if obs['protocol_sha256'] != record['protocol_sha256'] or _hash(payload) != obs['observation_sha256']:
                raise Conflict('Saved observation checksum mismatch')
        evidence = self._evidence(record)
        result = dict(record, omo_evidence=evidence, decision=_evaluate(record, evidence),
                      scope=SOURCE_NOTE, admitted_external_outcomes=[])
        result['export_sha256'] = _hash(result)
        return result

    def get(self, identifier):
        with closing(connect_product_journal(self.database, tables=('buyer_trials', 'buyer_trial_commands'))) as db:
            record = self._read(db, identifier)
        return self._export(record)

    def _mutate(self, command, body, apply):
        if not isinstance(body, dict):
            raise ValueError('Expected a buyer trial form')
        token, digest = _token(body), _hash([command, body])
        with closing(connect_product_journal(self.database, tables=('buyer_trials', 'buyer_trial_commands'), timeout=10)) as db, db:
            db.execute('BEGIN IMMEDIATE')
            prior = db.execute('SELECT payload_sha,trial_id FROM buyer_trial_commands WHERE token=?', (token,)).fetchone()
            if prior:
                if digest != prior[0]:
                    raise Conflict('This request token already identifies different inputs')
                record = self._read(db, prior[1])
            else:
                record = apply(db, body)
                db.execute('INSERT INTO buyer_trials VALUES (?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state',
                           (record['id'], canonical(record)))
                db.execute('INSERT INTO buyer_trial_commands VALUES (?,?,?)', (token, digest, record['id']))
        return self._export(record)

    def create(self, body):
        return self._mutate('create', body, self._register)

    def _register(self, db, b):
        _fields(b, ('token','buyer','incumbent','observer','currency','measurement_terms','stages','issuers','thresholds'), 'protocol')
        protocol = {k: _text(b[k], k, 2000 if k == 'measurement_terms' else 160)
                    for k in ('buyer','incumbent','observer','currency','measurement_terms')}
        if not re.fullmatch('[A-Z]{3}', protocol['currency']):
            raise ValueError('Supply a three-letter uppercase currency code')
        stages = b['stages']
        if (not isinstance(stages, list) or 'launch' not in stages
                or any(s not in STAGES for s in stages) or len(set(stages)) != len(stages)):
            raise ValueError('Select launch and any additional supported stages')
        protocol['stages'] = [stage for stage in STAGES if stage in stages]
        _fields(b['thresholds'], THRESHOLDS, 'threshold')
        protocol['thresholds'] = {k: _amount(b['thresholds'][k], k) for k in THRESHOLDS}
        if not isinstance(b['issuers'], list) or len(b['issuers']) != 2:
            raise ValueError('Select two issuer requests')
        issuers = []
        for entry in b['issuers']:
            _fields(entry, ('request_id','incumbent_reference'), 'issuer')
            identifier = _text(entry['request_id'], 'request ID', 128)
            w = self.commission_get(identifier)
            if (w['id'] != identifier or w.get('market') or w.get('pending_token')
                    or w['status'] not in ('requested','selected')
                    or any(row['action'] in STAGES for row in w['history'])):
                raise ValueError('Register both issuer requests before provisioning or starting any selected task')
            terms = w['request']
            issuers.append({'request_id': identifier, 'incumbent_reference': _text(entry['incumbent_reference'], 'incumbent case reference'),
                            'issuer': terms['issuer'], 'title': terms['title'], 'terms': terms, 'terms_sha256': _hash(terms),
                            'baseline_revision': w['revision']})
        if len({i['issuer'] for i in issuers}) != 2 or issuers[0]['request_id'] == issuers[1]['request_id']:
            raise ValueError('Select one request for each issuer role')
        protocol['issuers'] = issuers
        return {'id': uuid4().hex, 'revision': 1, 'registered_at': _now(), 'schema': 'omo.buyer-trial.v1',
                'protocol': protocol, 'protocol_sha256': _hash(protocol), 'observations': []}

    def observe(self, body):
        return self._mutate('observe', body, self._observe)

    def _observe(self, db, b):
        _fields(b, ('token','id','revision','request_id','side','observer','scope','outcome','minutes','cost_minor',
                    'waivers','evidence_reference','evidence_sha256','notes','started_at','finished_at'), 'observation')
        record = self._read(db, _text(b['id'], 'trial ID', 128))
        if type(b['revision']) is not int or record['revision'] != b['revision']:
            raise Conflict('The trial changed. Reopen it before submitting this observation')
        identifier = _text(b['request_id'], 'request ID', 128)
        if identifier not in [i['request_id'] for i in record['protocol']['issuers']]:
            raise ValueError('The issuer request was not registered in this trial')
        side = b['side']
        if side not in ('omo', 'incumbent') or b['scope'] not in SCOPES or b['outcome'] not in ('completed', 'failed'):
            raise ValueError('Invalid observation side, environment or outcome')
        if any(o['request_id'] == identifier and o['side'] == side for o in record['observations']):
            raise Conflict('An observation is already frozen for this issuer and side')
        if not isinstance(b['evidence_sha256'], str) or not re.fullmatch('[0-9a-f]{64}', b['evidence_sha256']):
            raise ValueError('Supply the lowercase SHA-256 digest of the observer evidence')
        if not isinstance(b['waivers'], list) or len(b['waivers']) > 100:
            raise ValueError('Supply a list of waived requirements')
        waivers = [_text(w, 'waived requirement', 240) for w in b['waivers']]
        if len(set(waivers)) != len(waivers):
            raise ValueError('List each waiver once')
        if not isinstance(b['notes'], str) or len(b['notes']) > 2000:
            raise ValueError('Notes must be at most 2000 characters')
        start, finish = _time(b['started_at']), _time(b['finished_at'])
        if not _time(record['registered_at']) <= start <= finish <= datetime.now(timezone.utc):
            raise ValueError('The measured interval must follow registration and finish by now')
        obs = {k: b[k] for k in ('request_id','side','scope','outcome','evidence_sha256','notes')}
        obs.update(observer=_text(b['observer'], 'observer', 160), minutes=_amount(b['minutes'], 'active person-minutes'),
                   cost_minor=_amount(b['cost_minor'], 'all-in cost in currency minor units'), waivers=waivers,
                   evidence_reference=_text(b['evidence_reference'], 'evidence reference', 1000),
                   started_at=start.isoformat(), finished_at=finish.isoformat(), recorded_at=_now(),
                   provenance='observer_reported', protocol_sha256=record['protocol_sha256'])
        if side == 'omo':
            if b['scope'] != 'private_rehearsal':
                raise ValueError('OMO execution evidence is from the private commissioning runtime')
            evidence = self._evidence(record)[identifier]
            if evidence.get('issue'):
                raise Conflict(evidence['issue'])
            stages = list(evidence['stages'].values())
            if obs['outcome'] == 'completed' and not all(s['complete'] for s in stages):
                raise ValueError('Complete every selected OMO stage with a matching receipt first')
            if any(s['complete'] and not start <= _time(s['recorded_at']) <= finish for s in stages):
                raise ValueError('The measurement interval must cover the linked OMO stage observations')
            obs['omo_evidence'] = evidence
            obs['omo_evidence_sha256'] = _hash(evidence)
        obs['observation_sha256'] = _hash(obs)
        record['observations'].append(obs)
        record['revision'] += 1
        return record
