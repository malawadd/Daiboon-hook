"""Relational definitions used only by the in-memory V14 product projections."""

# Keep these definitions aligned with the archived constructor schema and legacy imports.
PRODUCT_DDL = {
    'issuer_accounts': (
        """CREATE TABLE IF NOT EXISTS issuer_accounts (
            role TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            name_key TEXT UNIQUE NOT NULL,
            token TEXT UNIQUE NOT NULL,
            address TEXT NOT NULL UNIQUE
        );""",
    ),
    'issuer_template_versions': (
        """CREATE TABLE IF NOT EXISTS issuer_template_versions (
            template_id TEXT NOT NULL,
            version INTEGER NOT NULL,
            label TEXT NOT NULL,
            terms TEXT NOT NULL,
            digest TEXT NOT NULL,
            origin TEXT NOT NULL,
            created_at TEXT NOT NULL,
            PRIMARY KEY(template_id, version)
        );""",
    ),
    'issuer_template_commands': (
        """CREATE TABLE IF NOT EXISTS issuer_template_commands (
            token TEXT PRIMARY KEY,
            digest TEXT NOT NULL,
            response TEXT
        );""",
    ),
    'issuer_template_requests': (
        """CREATE TABLE IF NOT EXISTS issuer_template_requests (
            request_id TEXT PRIMARY KEY,
            template_id TEXT NOT NULL,
            version INTEGER NOT NULL,
            actual_digest TEXT NOT NULL,
            created_at TEXT NOT NULL
        );""",
    ),
    'issuer_approvals': (
        """CREATE TABLE IF NOT EXISTS issuer_approvals (
            id TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            signature TEXT
        );""",
    ),
    'operator_cases': (
        """CREATE TABLE IF NOT EXISTS operator_cases (
            id TEXT PRIMARY KEY,
            commission_id TEXT NOT NULL,
            state TEXT NOT NULL
        );""",
        'CREATE INDEX IF NOT EXISTS cases_by_commission ON operator_cases(commission_id);',
    ),
    'operator_case_commands': (
        """CREATE TABLE IF NOT EXISTS operator_case_commands (
            token TEXT PRIMARY KEY,
            digest TEXT NOT NULL,
            response TEXT NOT NULL
        );""",
    ),
    'buyer_trials': (
        """CREATE TABLE IF NOT EXISTS buyer_trials (
            id TEXT PRIMARY KEY,
            state TEXT NOT NULL
        );""",
    ),
    'buyer_trial_commands': (
        """CREATE TABLE IF NOT EXISTS buyer_trial_commands (
            token TEXT PRIMARY KEY,
            payload_sha TEXT,
            trial_id TEXT
        );""",
    ),
    'evaluation_reports': (
        """CREATE TABLE IF NOT EXISTS evaluation_reports (
            id TEXT PRIMARY KEY,
            token TEXT UNIQUE NOT NULL,
            command_hash TEXT NOT NULL,
            summary TEXT NOT NULL,
            content BLOB NOT NULL
        );""",
    ),
    'evaluation_tokens': (
        """CREATE TABLE IF NOT EXISTS evaluation_tokens (
            token TEXT PRIMARY KEY,
            command_hash TEXT NOT NULL,
            report_id TEXT NOT NULL
        );""",
    ),
    'supplier_invitations': (
        """CREATE TABLE IF NOT EXISTS supplier_invitations (
            id TEXT PRIMARY KEY,
            commission_id TEXT NOT NULL,
            wallet TEXT NOT NULL,
            label TEXT NOT NULL,
            token_digest TEXT NOT NULL UNIQUE,
            created INTEGER NOT NULL,
            expires INTEGER NOT NULL,
            revoked INTEGER
        );""",
        'CREATE INDEX IF NOT EXISTS supplier_workspace ON supplier_invitations(commission_id);',
    ),
    'supplier_challenge_handles': (
        """CREATE TABLE IF NOT EXISTS supplier_challenge_handles (
            invitation_id TEXT NOT NULL,
            challenge_id TEXT NOT NULL,
            PRIMARY KEY(invitation_id,challenge_id)
        );""",
    ),
    'supplier_latest_transaction': (
        """CREATE TABLE IF NOT EXISTS supplier_latest_transaction (
            commission_id TEXT NOT NULL,
            wallet TEXT NOT NULL,
            revision INTEGER NOT NULL,
            data TEXT NOT NULL,
            PRIMARY KEY(commission_id,wallet)
        );""",
    ),
    'trader_quotes': (
        """CREATE TABLE IF NOT EXISTS trader_quotes (
            id TEXT PRIMARY KEY,
            commission_id TEXT NOT NULL,
            payload TEXT NOT NULL,
            order_floor TEXT,
            outcome TEXT
        );""",
        'CREATE INDEX IF NOT EXISTS trader_quotes_commission ON trader_quotes(commission_id);',
    ),
    'trader_quote_refusals': (
        """CREATE TABLE IF NOT EXISTS trader_quote_refusals (
            id TEXT PRIMARY KEY,
            commission_id TEXT NOT NULL,
            record TEXT NOT NULL
        );""",
        'CREATE INDEX IF NOT EXISTS trader_refusals_market ON trader_quote_refusals(commission_id);',
    ),
    'customer_wallet_intents': (
        """CREATE TABLE IF NOT EXISTS customer_wallet_intents (
            id TEXT PRIMARY KEY,
            commission_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            intent TEXT NOT NULL
        );""",
    ),
    'revisions': (
        """CREATE TABLE IF NOT EXISTS revisions (
            id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            saved TEXT NOT NULL,
            draft TEXT NOT NULL,
            PRIMARY KEY(id,revision)
        );""",
    ),
    'operations': (
        """CREATE TABLE IF NOT EXISTS operations (
            token TEXT PRIMARY KEY,
            digest TEXT NOT NULL,
            result TEXT NOT NULL
        );""",
    ),
    'observations': (
        """CREATE TABLE IF NOT EXISTS observations (
            id TEXT PRIMARY KEY,
            saved TEXT NOT NULL,
            kind TEXT NOT NULL,
            payload TEXT NOT NULL,
            sha256 TEXT NOT NULL
        );""",
    ),
    'journey_records': (
        """CREATE TABLE IF NOT EXISTS journey_records (
            observation_id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            mandate_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            digest TEXT NOT NULL,
            UNIQUE(kind,mandate_id,revision,digest)
        );""",
        'CREATE INDEX IF NOT EXISTS journey_mandate ON journey_records(mandate_id, kind, revision);',
    ),
    'operating_statements': (
        """CREATE TABLE IF NOT EXISTS operating_statements (
            sha256 TEXT PRIMARY KEY,
            mandate_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            saved TEXT NOT NULL,
            envelope TEXT NOT NULL
        );""",
        'CREATE INDEX IF NOT EXISTS statement_mandate ON operating_statements(mandate_id, revision);',
    ),
    'sponsor_reviews': (
        """CREATE TABLE IF NOT EXISTS sponsor_reviews (
            request_id TEXT PRIMARY KEY,
            mandate_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            expiry INTEGER NOT NULL,
            session TEXT,
            request TEXT NOT NULL,
            dossier TEXT NOT NULL,
            verified TEXT,
            signature TEXT,
            UNIQUE(mandate_id,revision,request_id)
        );""",
        'CREATE INDEX IF NOT EXISTS review_mandate ON sponsor_reviews(mandate_id,revision);',
    ),
    'ledger_scopes': (
        """CREATE TABLE IF NOT EXISTS ledger_scopes (
            id TEXT PRIMARY KEY,
            inception INTEGER NOT NULL
        );""",
    ),
    'ledger_blocks': (
        """CREATE TABLE IF NOT EXISTS ledger_blocks (
            scope TEXT NOT NULL,
            height INTEGER NOT NULL,
            hash TEXT NOT NULL,
            parent TEXT NOT NULL,
            stamp INTEGER NOT NULL,
            txs TEXT NOT NULL,
            PRIMARY KEY (scope,height)
        );""",
    ),
    'jobs': (
        """CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY,
            request_id TEXT UNIQUE NOT NULL,
            fingerprint TEXT NOT NULL,
            action TEXT NOT NULL,
            market_id TEXT,
            status TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            payload TEXT NOT NULL,
            result TEXT,
            error TEXT,
            progress TEXT
        );""",
    ),
    'records': (
        """CREATE TABLE IF NOT EXISTS records (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT NOT NULL,
            job_id TEXT,
            market_id TEXT,
            created_at TEXT NOT NULL,
            payload TEXT NOT NULL
        );""",
    ),
    'meta': (
        """CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );""",
    ),
    'proposals': (
        """CREATE TABLE IF NOT EXISTS proposals (
            id TEXT PRIMARY KEY,
            market_id TEXT,
            updated_at TEXT NOT NULL,
            payload TEXT NOT NULL
        );""",
    ),
}

JOURNAL_COLLECTIONS = {
    'commission': (
        'issuer_accounts',
        'issuer_template_versions',
        'issuer_template_commands',
        'issuer_template_requests',
        'issuer_approvals',
        'operator_cases',
        'operator_case_commands',
        'buyer_trials',
        'buyer_trial_commands',
        'evaluation_reports',
        'evaluation_tokens',
        'supplier_invitations',
        'supplier_challenge_handles',
        'supplier_latest_transaction',
        'trader_quotes',
        'trader_quote_refusals',
        'customer_wallet_intents',
    ),
    'desk': (
        'revisions',
        'operations',
        'observations',
        'journey_records',
        'operating_statements',
        'sponsor_reviews',
    ),
    'ledger': (
        'ledger_scopes',
        'ledger_blocks',
    ),
    'base': (
        'jobs',
        'records',
        'meta',
        'proposals',
    ),
}
