import type { Kysely } from 'kysely';
import { sql } from 'kysely';
import type { DB } from '../db/types.js';

/**
 * Every function here takes `orgId` as its FIRST argument and applies it as a
 * WHERE clause. There is no query in this file that can be called without a
 * tenant: not a middleware someone can forget to register, but a parameter the
 * type system requires. The routes also run them inside `withTenant`, so the
 * database would refuse the rows even if a clause here were wrong. ADR-013.
 */

export interface Overview {
  requests: number;
  errors: number;
  cacheHits: number;
  totalTokens: number;
  costUsd: string;
  unpricedRequests: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
}

export async function overview(
  db: Kysely<DB>, orgId: string, sinceHours = 24,
): Promise<Overview> {
  const since = new Date(Date.now() - sinceHours * 3_600_000);

  const row = await db
    .selectFrom('requests')
    .where('org_id', '=', orgId)
    .where('created_at', '>=', since)
    .select([
      sql<string>`count(*)`.as('requests'),
      sql<string>`count(*) filter (where status <> 'SUCCESS')`.as('errors'),
      sql<string>`count(*) filter (where cache_hit)`.as('cache_hits'),
      // COALESCE only at the aggregate level: a NULL token count contributes
      // nothing to the sum rather than turning the whole sum into NULL.
      sql<string>`coalesce(sum(total_tokens), 0)`.as('total_tokens'),
      sql<string>`coalesce(sum(cost_usd) filter (where cost_known), 0)`.as('cost_usd'),
      // Surfaced separately so the UI can say "plus N unpriced" instead of
      // presenting an understated total as if it were complete.
      sql<string>`count(*) filter (where not cost_known)`.as('unpriced'),
      sql<string>`coalesce(percentile_disc(0.5) within group (order by latency_ms), 0)`.as('p50'),
      sql<string>`coalesce(percentile_disc(0.95) within group (order by latency_ms), 0)`.as('p95'),
    ])
    .executeTakeFirstOrThrow();

  return {
    requests: Number(row.requests),
    errors: Number(row.errors),
    cacheHits: Number(row.cache_hits),
    totalTokens: Number(row.total_tokens),
    costUsd: String(row.cost_usd),
    unpricedRequests: Number(row.unpriced),
    p50LatencyMs: Number(row.p50),
    p95LatencyMs: Number(row.p95),
  };
}

export interface TimeBucket {
  bucket: string;
  requests: number;
  errors: number;
  cacheHits: number;
  costUsd: string;
  p95LatencyMs: number;
}

export async function timeseries(
  db: Kysely<DB>, orgId: string, sinceHours = 24,
): Promise<TimeBucket[]> {
  const since = new Date(Date.now() - sinceHours * 3_600_000);
  const bucketMinutes = sinceHours <= 6 ? 5 : sinceHours <= 48 ? 60 : 360;

  // generate_series produces empty buckets too. Without it a quiet hour simply
  // vanishes from the chart, which makes an outage look like low traffic.
  const rows = await sql<{
    bucket: Date; requests: string; errors: string;
    cache_hits: string; cost_usd: string; p95: string;
  }>`
    with buckets as (
      select generate_series(
        date_bin(${`${bucketMinutes} minutes`}::interval, ${since}::timestamptz, 'epoch'),
        date_bin(${`${bucketMinutes} minutes`}::interval, now(), 'epoch'),
        ${`${bucketMinutes} minutes`}::interval
      ) as bucket
    )
    select
      b.bucket,
      count(r.id)                                              as requests,
      count(r.id) filter (where r.status <> 'SUCCESS')          as errors,
      count(r.id) filter (where r.cache_hit)                    as cache_hits,
      coalesce(sum(r.cost_usd) filter (where r.cost_known), 0)  as cost_usd,
      coalesce(
        percentile_disc(0.95) within group (order by r.latency_ms), 0
      )                                                         as p95
    from buckets b
    left join requests r
      on r.org_id = ${orgId}
     and r.created_at >= b.bucket
     and r.created_at <  b.bucket + ${`${bucketMinutes} minutes`}::interval
    group by b.bucket
    order by b.bucket
  `.execute(db);

  return rows.rows.map((r) => ({
    bucket: new Date(r.bucket).toISOString(),
    requests: Number(r.requests),
    errors: Number(r.errors),
    cacheHits: Number(r.cache_hits),
    costUsd: String(r.cost_usd),
    p95LatencyMs: Number(r.p95),
  }));
}

export interface ModelBreakdown {
  provider: string;
  model: string;
  requests: number;
  totalTokens: number;
  costUsd: string;
  costKnown: boolean;
  errorRate: number;
}

export async function byModel(
  db: Kysely<DB>, orgId: string, sinceHours = 24,
): Promise<ModelBreakdown[]> {
  const since = new Date(Date.now() - sinceHours * 3_600_000);
  const rows = await db
    .selectFrom('requests')
    .where('org_id', '=', orgId)
    .where('created_at', '>=', since)
    .groupBy(['provider', 'model'])
    .select([
      'provider', 'model',
      sql<string>`count(*)`.as('requests'),
      sql<string>`coalesce(sum(total_tokens), 0)`.as('total_tokens'),
      sql<string>`coalesce(sum(cost_usd) filter (where cost_known), 0)`.as('cost_usd'),
      sql<boolean>`bool_and(cost_known)`.as('all_priced'),
      sql<string>`count(*) filter (where status <> 'SUCCESS')`.as('errors'),
    ])
    .orderBy(sql`count(*)`, 'desc')
    .execute();

  return rows.map((r) => ({
    provider: r.provider,
    model: r.model,
    requests: Number(r.requests),
    totalTokens: Number(r.total_tokens),
    costUsd: String(r.cost_usd),
    costKnown: r.all_priced === true,
    errorRate: Number(r.requests) === 0 ? 0 : Number(r.errors) / Number(r.requests),
  }));
}

export interface KeyUsage { requests: number; costUsd: string; unpriced: number }

/** What each key sent and spent in the last 30 days. Keys that sent nothing are absent. */
export async function keyUsage(db: Kysely<DB>, orgId: string): Promise<Map<string, KeyUsage>> {
  const rows = await db
    .selectFrom('requests')
    .where('org_id', '=', orgId)
    .where('created_at', '>=', new Date(Date.now() - 30 * 86_400_000))
    .where('api_key_id', 'is not', null)
    .groupBy('api_key_id')
    .select([
      'api_key_id',
      sql<string>`count(*)`.as('requests'),
      sql<string>`coalesce(sum(cost_usd) filter (where cost_known), 0)`.as('cost_usd'),
      sql<string>`count(*) filter (where not cost_known)`.as('unpriced'),
    ])
    .execute();
  return new Map(rows.map((r) => [r.api_key_id!, {
    requests: Number(r.requests), costUsd: String(r.cost_usd), unpriced: Number(r.unpriced),
  }]));
}

export interface TrafficRoutes {
  cached: number;
  /** Answered upstream, by the provider that answered. */
  providers: Array<{ provider: string; served: number; failedOver: number }>;
  /** Everything that did not succeed, by why. */
  stopped: Array<{ status: string; requests: number }>;
}

/** Where each request ended up. The three groups always sum to the total. */
export async function trafficRoutes(
  db: Kysely<DB>, orgId: string, sinceHours = 24,
): Promise<TrafficRoutes> {
  const since = new Date(Date.now() - sinceHours * 3_600_000);
  const rows = await db
    .selectFrom('requests')
    .where('org_id', '=', orgId)
    .where('created_at', '>=', since)
    .groupBy(['provider', 'status', 'cache_hit'])
    .select([
      'provider', 'status', 'cache_hit',
      sql<string>`count(*)`.as('requests'),
      sql<string>`count(*) filter (where retry_count > 0)`.as('failed_over'),
    ])
    .execute();

  const routes: TrafficRoutes = { cached: 0, providers: [], stopped: [] };
  const stopped = new Map<string, number>();
  for (const r of rows) {
    const n = Number(r.requests);
    if (r.status !== 'SUCCESS') stopped.set(r.status, (stopped.get(r.status) ?? 0) + n);
    else if (r.cache_hit) routes.cached += n;
    else routes.providers.push({ provider: r.provider, served: n, failedOver: Number(r.failed_over) });
  }
  routes.providers.sort((a, b) => b.served - a.served);
  routes.stopped = [...stopped].map(([status, requests]) => ({ status, requests }))
    .sort((a, b) => b.requests - a.requests);
  return routes;
}

/**
 * Time alone is not a cursor: rows can share a timestamp, and a JavaScript Date
 * drops the microseconds Postgres keeps. Either would skip rows between pages.
 */
export interface Cursor { at: string; id: string }

export function parseCursor(raw: string): Cursor | null {
  const [at, id, ...rest] = raw.split('_');
  const valid = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(at ?? '')
    && !Number.isNaN(Date.parse(at!)) && isUuid(id ?? '') && rest.length === 0;
  return valid ? { at: at!, id: id! } : null;
}

export const isUuid = (s: string): boolean =>
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s);

export interface RequestFilters {
  status?: string;
  model?: string;
  provider?: string;
  cacheHit?: boolean;
  projectId?: string;
  limit: number;
  /** Keyset cursor: the last row of the previous page. */
  before?: Cursor;
}

export async function listRequests(
  db: Kysely<DB>, orgId: string, f: RequestFilters,
) {
  let q = db
    .selectFrom('requests')
    .leftJoin('projects', 'projects.id', 'requests.project_id')
    .where('requests.org_id', '=', orgId)
    .select([
      'requests.id', 'requests.created_at', 'requests.provider', 'requests.model',
      'requests.status', 'requests.status_code', 'requests.latency_ms',
      'requests.upstream_ms', 'requests.prompt_tokens', 'requests.completion_tokens',
      'requests.total_tokens', 'requests.cost_usd', 'requests.cost_known',
      'requests.cache_hit', 'requests.streamed', 'requests.retry_count',
      'requests.error_code', 'requests.project_id', 'projects.name as project_name',
      sql<string>`to_char(requests.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('at'),
    ])
    // Keyset pagination, not OFFSET: OFFSET makes the database walk and discard
    // every skipped row, so page 500 costs 500 pages of work. This uses the
    // (org_id, created_at DESC) index directly and is O(page size) at any depth.
    .orderBy('requests.created_at', 'desc')
    .orderBy('requests.id', 'desc')
    .limit(f.limit);

  if (f.before !== undefined) {
    q = q.where(sql<boolean>`(requests.created_at, requests.id) < (${f.before.at}::timestamptz, ${f.before.id}::uuid)`);
  }
  if (f.status !== undefined) q = q.where('requests.status', '=', f.status as never);
  if (f.model !== undefined) q = q.where('requests.model', '=', f.model);
  if (f.provider !== undefined) q = q.where('requests.provider', '=', f.provider);
  if (f.cacheHit !== undefined) q = q.where('requests.cache_hit', '=', f.cacheHit);
  if (f.projectId !== undefined) q = q.where('requests.project_id', '=', f.projectId);

  const rows = await q.execute();
  const last = rows.at(-1);
  return {
    data: rows.map(({ at: _, ...row }) => row),
    nextCursor: last === undefined || rows.length < f.limit ? null : `${last.at}_${last.id}`,
  };
}

export async function getRequest(db: Kysely<DB>, orgId: string, id: string) {
  const row = await db
    .selectFrom('requests')
    .leftJoin('projects', 'projects.id', 'requests.project_id')
    .leftJoin('api_keys', 'api_keys.id', 'requests.api_key_id')
    .where('requests.org_id', '=', orgId)   // tenant predicate, always
    .where('requests.id', '=', id)
    .select([
      'requests.id', 'requests.created_at', 'requests.provider', 'requests.model',
      'requests.status', 'requests.status_code', 'requests.latency_ms',
      'requests.upstream_ms', 'requests.prompt_tokens', 'requests.completion_tokens',
      'requests.total_tokens', 'requests.cost_usd', 'requests.cost_known',
      'requests.cache_hit', 'requests.streamed', 'requests.retry_count',
      'requests.error_code', 'requests.error_message', 'requests.idempotency_key',
      'requests.trace_id', 'requests.redacted_count',
      'projects.name as project_name',
      'api_keys.name as api_key_name', 'api_keys.prefix as api_key_prefix',
    ])
    .executeTakeFirst();
  if (row === undefined) return undefined;

  // Reached only with an id the tenant predicate above has already matched.
  const attempts = await db
    .selectFrom('request_attempts')
    .where('request_id', '=', row.id)
    .select(['attempt', 'provider', 'status', 'status_code', 'duration_ms', 'error_message'])
    .orderBy('attempt')
    .execute();
  return { ...row, attempts };
}
