import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/types.js';

/**
 * The work the background jobs do, as plain functions over the database. The
 * queue decides when they run; nothing here knows a queue exists.
 *
 * Both are idempotent and find their own work with a query, so a lost, repeated
 * or late job is harmless. ADR-012.
 */

const BATCH = 1_000;

/** Short statements, so no batch holds its row locks for long. */
async function inBatches(runBatch: () => Promise<number>): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await runBatch();
    total += n;
    if (n < BATCH) return total;
  }
}

/**
 * Forgets idempotency keys, and the response bodies stored for them, once they
 * are older than the retention window.
 *
 * Key and body go together. Clearing only the body would leave a key that can
 * neither be replayed nor reused, because the unique index would still hold it.
 * The ledger row itself, and its cost, are untouched.
 */
export async function expireIdempotency(db: Kysely<DB>, retentionHours: number): Promise<number> {
  return inBatches(async () => {
    const result = await sql`
      UPDATE requests SET idempotency_key = NULL, response_body = NULL
      WHERE id IN (
        SELECT id FROM requests
        WHERE idempotency_key IS NOT NULL
          AND created_at < now() - make_interval(secs => ${retentionHours * 3600}::float8)
        ORDER BY created_at LIMIT ${BATCH}
        FOR UPDATE SKIP LOCKED
      )`.execute(db);
    return Number(result.numAffectedRows ?? 0);
  });
}

/**
 * Prices requests that ran before their model had a price.
 *
 * Only ever turns an UNKNOWN cost into a known one, using the price in force
 * when the request ran; a cost already recorded is never rewritten. To price
 * past traffic, an operator inserts the pricing row with a past effective_from.
 *
 * NUMERIC throughout, multiplied by 0.000001 rather than divided by a million
 * so no precision is lost before the single final rounding. Matches
 * computeCost(), which a test asserts.
 */
export async function priceUnpricedRequests(db: Kysely<DB>): Promise<number> {
  return inBatches(async () => {
    const result = await sql`
      WITH batch AS (
        SELECT r.id, p.input_price_per_mtok AS input, p.output_price_per_mtok AS output
        FROM requests r
        CROSS JOIN LATERAL (
          SELECT input_price_per_mtok, output_price_per_mtok
          FROM model_pricing
          WHERE provider = r.provider AND model = r.model AND effective_from <= r.created_at
          ORDER BY effective_from DESC LIMIT 1
        ) p
        WHERE NOT r.cost_known AND r.total_tokens IS NOT NULL
          AND r.prompt_tokens IS NOT NULL AND r.completion_tokens IS NOT NULL
        ORDER BY r.created_at LIMIT ${BATCH}
        FOR UPDATE OF r SKIP LOCKED
      )
      UPDATE requests SET
        cost_known = TRUE,
        cost_usd = round(
          (prompt_tokens * batch.input + completion_tokens * batch.output) * 0.000001, 10)
      FROM batch WHERE requests.id = batch.id`.execute(db);
    return Number(result.numAffectedRows ?? 0);
  });
}
