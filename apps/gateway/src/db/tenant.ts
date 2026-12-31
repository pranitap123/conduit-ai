import { sql, type Kysely, type Transaction } from 'kysely';
import type { DB } from './types.js';

/**
 * Runs `fn` as one organization, with row-level security on. ADR-013.
 *
 * Both settings are transaction-local (the `true`), so Postgres itself restores
 * them on commit AND on rollback. Nothing has to remember to reset a pooled
 * connection, which is the failure that makes this pattern dangerous.
 */
export function withTenant<T>(
  db: Kysely<DB>, orgId: string, fn: (trx: Transaction<DB>) => Promise<T>,
): Promise<T> {
  return db.transaction().execute(async (trx) => {
    await sql`SELECT set_config('app.org_id', ${orgId}, true), set_config('role', 'conduit_tenant', true)`.execute(trx);
    return fn(trx);
  });
}
