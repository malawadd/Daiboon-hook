"""Durable read-only chain index for the contracts and optional accounts in one profile."""
from product_journal import connect as connect_product_journal

from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3

from chain_reader import (_HASH, _Rpc, _Snapshot, _addr, _block, _hexbytes,
                          _load_profile, _profile, _quantity, _require)
from receipts import _decode


def _json(value):
    return json.dumps(value, separators=(',', ':'), sort_keys=True, allow_nan=False)


def _height(n):
    _require(type(n) is int and 0 <= n < 2**53, 'Invalid block height.', 'invalid_request')
    return n


def _digest(value):
    _require(isinstance(value, str) and _HASH.fullmatch(value), 'Malformed RPC hash.', 'invalid_response')
    return value.lower()


def _scope(config, wallets):
    config = _load_profile() if config is None else config
    dep, pins, tag, local = _profile(config)
    _require(isinstance(wallets, (list, tuple, set)) and len(wallets) <= 64,
             'Expected at most 64 monitored accounts.', 'invalid_request')
    accounts = sorted({_addr(item, 'monitored wallet', 'invalid_request') for item in wallets})
    roles = {}
    for role, value in dep.items():
        if role not in ('kind','name','quote_mode','chain_id'):
            roles.setdefault(value, set()).add(role)
    ident = {'schema': 1, 'chain_id': dep['chain_id'], 'kind': dep['kind'],
             'quote_mode': dep['quote_mode'], 'addresses': {k: sorted(v) for k,v in roles.items()},
             'pins': pins, 'wallets': accounts}
    return (hashlib.sha256(_json(ident).encode()).hexdigest(), dep, pins, roles, accounts,
            config['rpc_url'], local, tag)


def _db(path):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    conn = connect_product_journal(path, tables=('ledger_scopes', 'ledger_blocks'), timeout=20)
    conn.row_factory = sqlite3.Row
    conn.executescript("""
      CREATE TABLE IF NOT EXISTS ledger_scopes (
        id TEXT PRIMARY KEY, inception INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ledger_blocks (
        scope TEXT NOT NULL, height INTEGER NOT NULL, hash TEXT NOT NULL,
        parent TEXT NOT NULL, stamp INTEGER NOT NULL, txs TEXT NOT NULL,
        PRIMARY KEY (scope,height)
      );
    """)
    return conn


def _log(row, number, block_hash):
    _require(isinstance(row, dict) and row.get('removed', False) is False
             and _quantity(row.get('blockNumber')) == number and _digest(row.get('blockHash')) == block_hash,
             'Log outside the selected canonical block.', 'invalid_receipt')
    topics = row.get('topics')
    _require(isinstance(topics, list) and len(topics) <= 4, 'Malformed topics.', 'invalid_receipt')
    return {'address': _addr(row.get('address'), 'log emitter', 'invalid_receipt'),
            'topics': [_digest(t) for t in topics], 'data': '0x'+_hexbytes(row.get('data'), 'log').hex(),
            'blockHash': block_hash, 'blockNumber': hex(number), 'removed': False,
            'transactionHash': _digest(row.get('transactionHash')),
            'transactionIndex': hex(_quantity(row.get('transactionIndex'))),
            'logIndex': hex(_quantity(row.get('logIndex')))}


def _read_block(rpc, number, parent, dep, pins, roles, accounts):
    raw = rpc('eth_getBlockByNumber', [hex(number), True])
    _require(isinstance(raw, dict) and _quantity(raw.get('number')) == number,
             'Requested block unavailable.', 'invalid_block')
    block = {'number': number, 'hash': _digest(raw.get('hash')),
             'parent_hash': _digest(raw.get('parentHash')), 'timestamp': _quantity(raw.get('timestamp'))}
    _require(parent is None or block['parent_hash'] == parent, 'Ledger ancestry changed.', 'reorg')
    reader = _Snapshot(rpc, block, pins)
    txs = raw.get('transactions')
    _require(isinstance(txs, list), 'Block transactions unavailable.', 'invalid_block')
    filtered = rpc('eth_getLogs', [{'blockHash': block['hash'], 'address': sorted(roles)}])
    _require(isinstance(filtered, list), 'Filtered logs unavailable.', 'invalid_response')
    reported = {}
    for item in filtered:
        log = _log(item, number, block['hash'])
        key = log['logIndex']
        _require(log['address'] in roles and (key not in reported or reported[key] == log),
                 'Inconsistent scoped log response.', 'invalid_receipt')
        reported[key] = log

    scoped, included = {}, []
    seen_txs = set()
    next_log_index = 0
    cumulative_gas = 0
    for index, tx in enumerate(txs):
        _require(isinstance(tx, dict) and _digest(tx.get('blockHash')) == block['hash']
                 and _quantity(tx.get('blockNumber')) == number and _quantity(tx.get('transactionIndex')) == index,
                 'Transaction is outside its canonical position.', 'invalid_block')
        tx_hash = _digest(tx.get('hash'))
        _require(tx_hash not in seen_txs, 'Duplicate transaction in block.', 'invalid_block')
        seen_txs.add(tx_hash)
        receipt = rpc('eth_getTransactionReceipt', [tx_hash])
        _require(isinstance(receipt, dict) and _digest(receipt.get('blockHash')) == block['hash']
                 and _quantity(receipt.get('blockNumber')) == number
                 and _digest(receipt.get('transactionHash')) == tx_hash
                 and _quantity(receipt.get('transactionIndex')) == index,
                 'Missing or inconsistent receipt. Retry the block.', 'invalid_receipt')
        status = _quantity(receipt.get('status'))
        logs = receipt.get('logs')
        _require(status in (0, 1) and isinstance(logs, list) and (status or not logs),
                 'Receipt status or logs invalid.', 'invalid_receipt')
        sender = _addr(tx.get('from'), 'sender', 'invalid_receipt')
        to = tx.get('to')
        if to is not None:
            to = _addr(to, 'destination', 'invalid_receipt')
        _require(sender == str(receipt.get('from')).lower()
                 and to == (str(receipt['to']).lower() if receipt.get('to') is not None else None),
                 'Receipt sender or destination differs from transaction.', 'invalid_receipt')
        gas = _quantity(receipt.get('gasUsed'))
        cumulative_gas += gas
        _require(_quantity(receipt.get('cumulativeGasUsed')) == cumulative_gas,
                 'Receipt gas does not match block order.', 'invalid_receipt')
        matched, raw_logs = [], []
        for item in logs:
            log = _log(item, number, block['hash'])
            key = log['logIndex']
            _require(log['transactionHash'] == tx_hash and int(log['transactionIndex'], 16) == index
                     and int(key,16) == next_log_index, 'Missing or misplaced receipt log.', 'invalid_receipt')
            next_log_index += 1
            if log['address'] not in roles:
                continue
            scoped[key] = log
            raw_logs.append(log)
            event = _decode(log, roles[log['address']], dep, reader)
            if event is not None:
                matched.append(event)
        if not (raw_logs or sender in accounts or to in accounts or to in roles or sender in roles):
            continue
        price = receipt.get('effectiveGasPrice')
        price = _quantity(price) if price is not None else None
        included.append({'transaction_hash': tx_hash, 'transaction_index': index, 'sender': sender, 'to': to,
                         'status': 'succeeded' if status else 'reverted', 'gas_used': str(gas),
                         'effective_gas_price_wei': str(price) if price is not None else None,
                         'execution_fee_wei': str(price * gas) if price is not None else None,
                         'input': '0x'+_hexbytes(tx.get('input'), 'calldata').hex(),
                         'value_wei': str(_quantity(tx.get('value'))),
                         'target_roles': sorted(roles.get(to, ())), 'matched_events': matched, 'logs': raw_logs})
    _require(cumulative_gas == _quantity(raw.get('gasUsed')),
             'Receipt gas does not reconcile with the block.', 'invalid_receipt')
    _require(scoped == reported, 'Filtered logs disagree with block receipts. Retry the range.', 'incomplete_logs')
    return block, included


def _header(row):
    return {'number': row['height'], 'hash': row['hash'], 'parent_hash': row['parent'], 'timestamp': row['stamp']}


def _ancestor(db, scope, rpc, start, top):
    """Block ancestry makes hashes equal on one contiguous prefix; avoid linear deep-fork rescans."""
    def agreed(n):
        row = db.execute('SELECT hash FROM ledger_blocks WHERE scope=? AND height=?', (scope, n)).fetchone()
        return row[0] if row and row[0] == _block(rpc, hex(n))['hash'] else None

    if top < start:
        return start-1, None
    digest = agreed(top)
    if digest:
        return top, digest
    low, high = start-1, top
    while high-low > 1:
        mid = (high+low)//2
        candidate = agreed(mid)
        if candidate:
            low, digest = mid, candidate
        else:
            high = mid
    return low, digest


def sync(path, start_block, *, end_block=None, config=None, transport=None, wallets=()):
    """Advance a fixed inception. Checkpoint complete batches and reconcile canonical ancestors on retry."""
    start = _height(start_block)
    if end_block is not None:
        _require(_height(end_block) >= start, 'End precedes inception.', 'invalid_request')
    scope, dep, pins, roles, accounts, endpoint, local, tag = _scope(config, wallets)
    removed = scanned = imported_txs = 0
    # Each transaction repairs a branch and installs a verified prefix atomically.
    # A crash, missing log, or RPC timeout leaves the previous complete prefix intact.
    with closing(_db(path)) as db:
        target = end_block
        while True:
            rpc = transport or _Rpc(endpoint, local)
            with db:
                db.execute('BEGIN IMMEDIATE')
                _require(_quantity(rpc('eth_chainId', [])) == dep['chain_id'],
                         'RPC chain differs from selected profile.', 'chain_mismatch')
                head = _block(rpc, 'latest')['number']
                if target is None:
                    target = _block(rpc, tag)['number'] if tag != 'latest' else head
                available = min(target, head)
                saved = db.execute('SELECT inception FROM ledger_scopes WHERE id=?', (scope,)).fetchone()
                if saved is None:
                    _require(available >= start, 'Requested inception has not been mined.', 'invalid_block')
                else:
                    _require(saved[0] == start,
                             f'This scope already has a different inception block. Resume at {saved[0]}.',
                             'invalid_request')
                db.execute('INSERT OR IGNORE INTO ledger_scopes VALUES (?,?)', (scope, start))
                tip = db.execute('SELECT MAX(height) FROM ledger_blocks WHERE scope=?', (scope,)).fetchone()[0]
                height, parent = _ancestor(db, scope, rpc, start, min(tip, head) if tip is not None else start-1)
                if tip is not None and height < tip:
                    removed += db.execute('DELETE FROM ledger_blocks WHERE scope=? AND height>?', (scope,height)).rowcount
                last = min(available, height+8)
                for n in range(height+1, last+1):
                    block, txs = _read_block(rpc, n, parent, dep, pins, roles, accounts)
                    db.execute('INSERT INTO ledger_blocks VALUES (?,?,?,?,?,?)',
                               (scope, n, block['hash'], block['parent_hash'], block['timestamp'], _json(txs)))
                    parent = block['hash']
                    scanned += 1
                    imported_txs += len(txs)
                if parent is not None:
                    _require(_block(rpc, hex(max(height, last)))['hash'] == parent,
                             'Chain changed before the ledger checkpoint.', 'reorg')
            if last >= available:
                # Repair a shortened branch before reporting an explicit future end.
                _require(available >= start and (end_block is None or end_block <= head),
                         'Requested interval has not been mined.', 'invalid_block')
                break
        row = db.execute('SELECT * FROM ledger_blocks WHERE scope=? ORDER BY height DESC LIMIT 1', (scope,)).fetchone()
    return {'scope_id': scope, 'start_block': start, 'cursor': _header(row) if row else None,
            'scanned_blocks': scanned, 'removed_blocks': removed, 'transactions': imported_txs}


def status(path, *, config=None, wallets=()):
    """Return the inception and last committed cursor of the selected scope without RPC."""
    scope = _scope(config, wallets)[0]
    with closing(_db(path)) as db:
        row = db.execute("""
            SELECT s.inception, b.height, b.hash, b.parent, b.stamp
            FROM ledger_scopes s LEFT JOIN ledger_blocks b ON b.scope=s.id
            WHERE s.id=? ORDER BY b.height DESC LIMIT 1
        """, (scope,)).fetchone()
    return {'scope_id': scope, 'start_block': row['inception'] if row else None,
            'cursor': _header(row) if row and row['height'] is not None else None}


def window(path, start_block, end_block, *, config=None, wallets=()):
    """Read a contiguous interval from one committed SQLite snapshot (no RPC or chain writes)."""
    start, end = _height(start_block), _height(end_block)
    _require(start <= end, 'End precedes interval start.', 'invalid_request')
    scope, dep, pins, roles, accounts, _, _, _ = _scope(config, wallets)
    with closing(_db(path)) as db:
        rows = db.execute('SELECT * FROM ledger_blocks WHERE scope=? AND height BETWEEN ? AND ? ORDER BY height',
                          (scope, start, end)).fetchall()
    _require(len(rows) == end-start+1, 'Interval is outside the indexed canonical prefix.', 'incomplete_window')
    blocks = [dict(_header(row), transactions=json.loads(row['txs'])) for row in rows]
    return {'scope_id': scope, 'deployment': dep, 'wallets': accounts, 'start_block': start, 'end_block': end,
            'blocks': blocks}
