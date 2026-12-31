-- V2: provider failover, trace correlation, background jobs. ADR-010..012.

-- One row per upstream attempt, written ONLY when a request needed more than
-- one. A single-attempt request is already fully described by its requests row.
-- The requests table keeps its invariant: one row per logical request.
CREATE TABLE request_attempts (
  request_id  UUID NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  attempt     INTEGER NOT NULL,
  provider    TEXT NOT NULL,
  status      request_status NOT NULL,
  status_code INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  error_message TEXT,
  PRIMARY KEY (request_id, attempt)
);

-- Set only when the trace was sampled, so it never points at a missing trace.
ALTER TABLE requests ADD COLUMN trace_id TEXT;

-- Both jobs look for a small, shrinking set of rows in a large table.
CREATE INDEX requests_idempotency_expiry_idx ON requests (created_at)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX requests_unpriced_idx ON requests (created_at)
  WHERE NOT cost_known AND total_tokens IS NOT NULL;
