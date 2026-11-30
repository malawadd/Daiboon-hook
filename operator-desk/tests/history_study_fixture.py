"""Produce a small quiet/incident history through the real revision projector.

The study UI receives projection rows only. Keep the coordinates, raw logs and
scoring key in a separate file for review after the exercise.
"""
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from market_finance import CLAIM, TRANSFER, topic
from visual_history import project


def address(number):
    return f'0x{number:040x}'


def word(number):
    return f'0x{number:064x}'


def indexed(wallet):
    return word(int(wallet, 16))


def log(position, contract, signature, keys, amount):
    return {'address': contract, 'index': position, 'topics': [signature, *keys], 'data': word(amount)}


def build_market(number, title, dates):
    identifier = f'{913_100 + number:032x}'
    safe = address(80 + number)
    old_operator, new_operator = address(91), address(92 + number)
    escrow, vault = address(100 + 2 * number), address(101 + 2 * number)
    quote, same_symbol = address(200 + 2 * number), address(201 + 2 * number)
    pool, network = word(500 + number), word(557)
    request_hash = f'{identifier}:history-study'
    amount = (27_125_000, 3_875_000)[number]
    unpaid = amount
    events, points, source = [], [], []

    def append(date, action, outcome=None, logs=None, label=None, signer=None):
        revision = len(source) + 1
        block = 83_000 + number * 100 + revision
        block_hash = word(block)
        at = datetime.fromisoformat(date + 'T14:00:00+00:00').astimezone(timezone.utc).isoformat()
        receipt = None if logs is None else {'status': 1, 'ephemeral': False, 'mined': True,
            'transactionHash': word(block + 10_000), 'blockNumber': block, 'blockHash': block_hash,
            'signer': signer or safe, 'label': label, 'gasUsed': 83_151, 'logs': logs}
        snapshot = {'id': identifier, 'revision': revision, 'request': {'title': title, 'objective': 'Keep the issuer reserve available.'},
            'service': {'unpaid': str(unpaid)}, 'market': {'id': pool, 'networkIdentity': network, 'poolId': pool,
                'poolKey': [quote, same_symbol], 'symbol': 'dUSD', 'issuerRole': 'issuer', 'roles': {'issuer': safe},
                'contracts': {key: {'address': value} for key, value in {
                    'asset': same_symbol, 'quote': quote, 'escrow': escrow, 'vault': vault,
                    'manager': address(311), 'router': address(312), 'hook': address(313),
                }.items()}, 'inventory': {'totalAsset': '2750000000', 'totalQuote': '1830000000'},
                'policy': {'remainingAllowance': '601500000'}, 'blockNumber': block, 'blockHash': block_hash}}
        row = {'revision': revision, 'recorded_at': at, 'action': action, 'role': 'issuer', 'result': outcome or {},
            'requestId': request_hash, 'market_id': pool, 'network_identity': network, 'block': block,
            'block_hash': block_hash, 'receipts': [receipt] if receipt else []}
        projection = project(snapshot, row)
        for event in projection['streams']['desk']:
            event['status'] = 'synthetic receipt' if receipt else 'study journal'
            # The indexed proof describes retained fixture bytes without claiming chain verification.
            options = {'view': 'proof', 'market': identifier, 'event': event['key']}
            event['evidence'] = [dict(item, href='/api/market-history?' + urlencode(dict(options, **(
                {'log': item['logIndex']} if 'logIndex' in item else {})))) for item in event['evidence']] if receipt else []
            events.append(event)
        points.extend(projection['checkpoints'])
        source.append(row)
        return receipt

    append(dates[0], 'create')
    append(dates[1], 'review', {'decision': 'approved', 'rationale': 'Reserve authority and exposure confirmed'})
    append(dates[2], 'operate', {'message': 'No material change to reserve policy'})
    append(dates[3], 'refresh', {'message': 'Vault observation reconciled'})
    append(dates[4], 'outage', {'operator': old_operator, 'rationale': 'Primary desk missed its service window'})
    acceptance_signature = topic('OperatorAccepted(address,address,uint64)')
    authority = append(dates[5], 'replace', {'previousOperator': old_operator, 'currentOperator': new_operator},
        [log(0, vault, acceptance_signature, [indexed(old_operator), indexed(new_operator)], 2)], 'Accept operating authority')
    claim_sig = (CLAIM, [word(0), indexed(old_operator)])
    transfer_keys = [indexed(escrow), indexed(old_operator)]
    misleading = append(dates[6], 'claim', {}, [log(0, same_symbol, TRANSFER, transfer_keys, amount),
        log(1, escrow, *claim_sig, amount)], 'Retainer settlement submitted', old_operator)
    unpaid = 0
    payment = append(dates[7], 'claim', {}, [log(0, quote, TRANSFER, transfer_keys, amount),
        log(1, escrow, *claim_sig, amount)], 'Service payment execution', old_operator)
    append(dates[8], 'refresh', {'message': 'No further service compensation due'})

    selected = next(event for event in events if event.get('txHash') == payment['transactionHash'])
    raw_transfer, raw_claim = payment['logs']
    assert raw_transfer['address'] == quote != misleading['logs'][0]['address']
    assert raw_transfer['topics'][-1] == raw_claim['topics'][-1] == indexed(old_operator)
    assert int(raw_transfer['data'], 16) == int(raw_claim['data'], 16)
    assert len(selected['amounts']) == 1 and selected['amounts'][0]['raw'] == str(int(raw_transfer['data'], 16))
    assert set(ev['logIndex'] for ev in selected['evidence'] if 'logIndex' in ev) == {0, 1}
    assert not next(event for event in events if event.get('txHash') == misleading['transactionHash'])['amounts']
    answers = {'marketId': identifier, 'title': title, 'previous': old_operator, 'next': new_operator,
        'handover': authority['transactionHash'], 'validPayment': payment['transactionHash'],
        'distractor': misleading['transactionHash'], 'unitAddress': raw_transfer['address'], 'symbol': 'dUSD',
        'debitedRaw': str(int(raw_transfer['data'], 16)), 'remainingRaw': str(unpaid),
        'claimLogIndex': raw_claim['index'], 'transferLogIndex': raw_transfer['index'], 'source': source}
    receipts = []
    for row in source:
        for receipt in row['receipts']:
            receipts.append({'revision': row['revision'], 'transactionHash': receipt['transactionHash'],
                'blockHash': receipt['blockHash'], 'blockNumber': receipt['blockNumber'], 'verification': 'unverified',
                'receipt': {**receipt, 'syntheticBenchmark': True},
                'logs': [{'logIndex': item['index'], **{key: item[key] for key in ('address', 'topics', 'data')}} for item in receipt['logs']]})
    return {'marketId': identifier, 'label': title, 'status': 'active', 'source': 'Generated local workload',
        'latestRevision': len(source), 'indexedRevision': len(source), 'events': events, 'checkpoints': points,
        'issuer': safe, 'receipts': receipts}, answers


def main(folder):
    scenarios = [
        build_market(0, 'Tern reserve corridor', ['2026-03-11', '2026-03-12', '2026-04-17', '2026-07-14',
            '2026-07-18', '2026-07-21', '2026-08-01', '2026-08-14', '2026-09-01']),
        build_market(1, 'Wren merchant reserve', ['2026-02-10', '2026-02-11', '2026-04-01', '2026-05-24',
            '2026-06-07', '2026-06-09', '2026-08-16', '2026-08-25', '2026-11-02']),
    ]
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'challenge-projection.json').write_text(json.dumps([view for view, _ in scenarios]) + '\n', encoding='utf-8')
    (folder / 'challenge-answer-key.json').write_text(json.dumps([key for _, key in scenarios], indent=2) + '\n', encoding='utf-8')
    print('Prepared two independent quiet-period studies with contract-scoped transfer and claim proofs.')


if __name__ == '__main__':
    main(Path(sys.argv[1]))
