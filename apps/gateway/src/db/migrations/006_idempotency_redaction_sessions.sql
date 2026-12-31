-- A key belongs only to a row that can be replayed. Rows for failures and
-- streams used to hold theirs, which blocked the retry that later succeeded
-- from being recorded or billed at all.
UPDATE requests SET idempotency_key = NULL
  WHERE idempotency_key IS NOT NULL AND response_body IS NULL;

-- How many personal details were removed from the prompt. ADR-014.
ALTER TABLE requests ADD COLUMN redacted_count INTEGER NOT NULL DEFAULT 0;

-- Sessions issued at or before this moment are refused. ADR-007.
ALTER TABLE users ADD COLUMN sessions_revoked_at TIMESTAMPTZ;
