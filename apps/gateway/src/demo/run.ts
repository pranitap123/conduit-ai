import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/types.js';
import { logger } from '../lib/logger.js';
import type { DemoAccount } from './account.js';
import { generateTraffic } from './traffic.js';

const EVERY_MS = 10 * 60_000;
const PER_TICK = 12;
const FILL = 300;
/** Fewer than this in the last day and a visitor would see a bare page. */
const ENOUGH = 50;
/** The longest range the dashboard offers is 30 days. */
const KEEP_DAYS = 31;

/**
 * Keeps the demo account looking lived in for as long as the server runs: a few
 * requests every ten minutes, and a larger batch when the last day is bare,
 * which it is on the first boot and after a long stop. ADR-015.
 */
export function startDemoTraffic(opts: {
  db: Kysely<DB>; account: DemoAccount; baseUrl: string;
}): { close(): void } {
  const { db, account, baseUrl } = opts;
  const stop = new AbortController();

  const tick = async (): Promise<void> => {
    const { n } = await db.selectFrom('requests').select(sql<string>`count(*)`.as('n'))
      .where('org_id', '=', account.orgId).where('created_at', '>', sql<Date>`now() - interval '1 day'`)
      .executeTakeFirstOrThrow();
    const bare = Number(n) < ENOUGH;
    const { now: before } = (await sql<{ now: Date }>`SELECT now()`.execute(db)).rows[0]!;
    await generateTraffic({
      baseUrl, keys: account.keys, signal: stop.signal,
      ...(bare ? { count: FILL, concurrency: 8, delayMs: 0 } : { count: PER_TICK, concurrency: 2, delayMs: 200 }),
    });
    if (stop.signal.aborted) return;
    if (bare) await spreadOverLastDay(db, account.orgId, before);
    await sql`DELETE FROM requests WHERE org_id = ${account.orgId}
      AND created_at < now() - make_interval(days => ${KEEP_DAYS})`.execute(db);
  };

  const run = (): void => {
    tick().catch((err: unknown) => logger.warn({ err }, 'demo traffic failed; trying again later'));
  };
  run();
  const timer = setInterval(run, EVERY_MS);
  timer.unref();
  return { close: () => { clearInterval(timer); stop.abort(); } };
}

/**
 * Three hundred requests sent in half a minute would draw one tall bar. The
 * requests, their durations and their costs are real; only WHEN they ran is
 * moved, and only in the demo organization.
 */
export async function spreadOverLastDay(db: Kysely<DB>, orgId: string, since: Date): Promise<void> {
  await sql`
    UPDATE requests SET created_at = now() - power(random(), 1.4) * interval '23 hours'
    WHERE org_id = ${orgId} AND created_at >= ${since}
      AND org_id IN (SELECT id FROM organizations WHERE is_demo)`.execute(db);
}
