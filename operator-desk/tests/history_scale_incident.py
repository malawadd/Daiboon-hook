"""Project the joined study's sparse agreement history using the production projector."""

from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import sys

from history_study_fixture import indexed, word
from market_finance import CLAIM, FUNDED, REFUND, TRANSFER, topic
from visual_history import project


def identity(seed, name, digits=40):
    return '0x' + sha256(f'{seed}/{name}'.encode()).hexdigest()[:digits]


def entry(index, contract, signature, topics, *values):
    return {'index': index, 'address': contract, 'topics': [signature, *topics],
            'data': '0x' + ''.join(word(value)[2:] for value in values)}


def build(specification):
    seed, market, slots = (specification[key] for key in ('seed', 'market', 'slots'))
    escrow, vault, former, standby, asset, manager, router, hook = (
        identity(seed, name) for name in ('escrow', 'vault', 'former', 'standby', 'asset', 'manager', 'router', 'hook'))
    network, pool, mandate = (identity(seed, name, 64) for name in ('network', 'pool', 'mandate'))
    issuer, quote = market['issuer'], market['quote']
    agreement = 1 + int(sha256(seed.encode()).hexdigest()[:4], 16) % 73
    total = 61_000_000 + int(sha256((seed + '/total').encode()).hexdigest()[:6], 16)
    deposit = total + 12_000_000
    start = slots[2]['at'] // 1000 + 3600
    end = start + 20 * 86_400
    cancelled = slots[5]['at'] // 1000
    assert start < slots[3]['at'] // 1000 < slots[4]['at'] // 1000 < cancelled < end

    def earned(at):
        return total * max(0, min(at, cancelled) - start) // (end - start)

    vested = earned(cancelled)
    refund = deposit - vested
    agreement_topic = word(agreement)
    actions = [
        ('provision', 'Fund the issuer’s service escrow', issuer, [
            entry(0, quote, TRANSFER, [indexed(issuer), indexed(escrow)], deposit),
            entry(1, escrow, FUNDED, [], deposit),
        ], {}),
        ('propose', 'Term service agreement recorded', issuer, [
            entry(0, escrow, topic('AgreementCreated(uint256,bytes32,address,uint256,uint64,uint64)'),
                  [agreement_topic, mandate, indexed(former)], total, start, end),
        ], {}),
        ('accept', 'Provider accepted the service agreement', former, [
            entry(0, escrow, topic('Accepted(uint256)'), [agreement_topic]),
        ], {}),
        ('operate', 'Operator recorded the pool’s LP fee', former, [
            entry(0, hook, topic('FeeChanged(bytes32,uint24)'), [pool], 650),
        ], {}),
        ('operate', 'Operator recorded a later LP fee', former, [
            entry(0, hook, topic('FeeChanged(bytes32,uint24)'), [pool], 800),
        ], {}),
        ('replace', 'Issuer activates the accepted standby', issuer, [
            entry(0, escrow, topic('Cancelled(uint256,uint256,uint256)'), [agreement_topic], vested, total - vested),
            entry(1, vault, topic('OperatorAccepted(address,address,uint64)'), [indexed(former), indexed(standby)], 2),
        ], {'previousOperator': former, 'currentOperator': standby, 'oldEpoch': 1, 'newEpoch': 2}),
        ('claim', 'Provider claims vested compensation', former, [
            entry(0, quote, TRANSFER, [indexed(escrow), indexed(former)], vested),
            entry(1, escrow, CLAIM, [agreement_topic, indexed(former)], vested),
        ], {}),
        ('end', 'Issuer withdraws unreserved service funds', issuer, [
            entry(0, quote, TRANSFER, [indexed(escrow), indexed(issuer)], refund),
            entry(1, escrow, REFUND, [], refund),
        ], {}),
    ]

    relationship = {'id': f'{network}:agreement:{escrow}:{agreement}',
                    'label': f'Agreement {agreement}', 'role': 'service agreement'}
    proofs, events, points = [], [], []
    for index, (slot, (action, label, signer, logs, result)) in enumerate(zip(slots, actions, strict=True)):
        at, revision = slot['at'], slot['revision']
        block, block_hash, transaction = (slot[key] for key in ('block', 'blockHash', 'txHash'))
        receipt = {'status': 1, 'ephemeral': False, 'mined': True, 'transactionHash': transaction,
                   'blockNumber': block, 'blockHash': block_hash, 'signer': signer, 'label': label,
                   'gasUsed': 83151, 'logs': logs, 'syntheticBenchmark': True}
        paid = vested if index >= 6 else 0
        due = earned(at // 1000) - paid if index >= 2 else 0
        assert due >= 0
        snapshot = {'id': market['marketId'], 'revision': revision, 'request': {'title': market['title']},
                    'service': {'unpaid': str(due), 'paid': str(paid)},
                    'market': {'id': pool, 'poolId': pool, 'networkIdentity': network, 'poolKey': [asset, quote],
                               'symbol': 'ALD', 'issuerRole': 'issuer', 'roles': {'issuer': issuer},
                               'contracts': {name: {'address': address} for name, address in
                                             {'asset': asset, 'quote': quote, 'escrow': escrow, 'vault': vault,
                                              'manager': manager, 'router': router, 'hook': hook}.items()},
                               'inventory': {'totalQuote': '7800000000'}, 'policy': {},
                               'blockNumber': block, 'blockHash': block_hash}}
        row = {'revision': revision, 'recorded_at': datetime.fromtimestamp(at / 1000, timezone.utc).isoformat(),
               'action': action, 'role': 'provider' if signer == former else 'issuer', 'result': result,
               'requestId': market['marketId'] + ':study', 'market_id': pool, 'network_identity': network,
               'block': block, 'block_hash': block_hash, 'receipts': [receipt]}
        projection = project(snapshot, row)
        [event] = projection['streams']['desk']
        assert (event['txHash'], event['at'], event['revision'], event['block']) == (transaction, at, revision, block)
        event.update(key=slot['key'], status='Synthetic receipt')
        # The agreement grouping comes from the same captured agreement terms. The
        # decoded claim/cancellation already carries the agreement when available.
        if relationship not in event['relationships']:
            event['relationships'].append(relationship)
        event['evidence'] = [{key: item[key] for key in ('label', 'logIndex') if key in item}
                             for item in event['evidence'] if 'logIndex' in item]
        if index in (1, 2):
            event['evidence'][0]['label'] = ('Agreement created' if index == 1 else 'Agreement accepted')
        events.append(event)
        for point in projection['checkpoints']:
            if point['metric'] == 'service.due':
                point['label'] = f'Agreement {agreement} obligations'
            elif point['metric'] == 'service.paid':
                point['label'] = f'Agreement {agreement} payments to date'
            points.append(point)
        proofs.append({'revision': revision, 'transactionHash': transaction, 'blockHash': block_hash,
                       'blockNumber': block, 'verification': 'unverified', 'receipt': receipt,
                       'logs': [{'logIndex': item['index'], **{key: item[key] for key in ('address', 'topics', 'data')}}
                                for item in logs]})

    checks = {'marketId': market['marketId'], 'from': slots[0]['at'], 'to': slots[-1]['at'],
              'keys': [slot['key'] for slot in slots], 'agreement': relationship, 'seed': seed,
              'contracts': {'quote': quote, 'vault': vault, 'escrow': escrow},
              'wallets': {'issuer': issuer, 'former': former, 'standby': standby},
              'observations': [{'key': event['key'], 'at': event['at'], 'revision': event['revision']}
                               for event in events]}
    return {'events': events, 'checkpoints': points, 'receipts': proofs, 'manifest': checks}


if __name__ == '__main__':
    print(json.dumps(build(json.loads(Path(sys.argv[1]).read_text(encoding='utf-8')))))
