import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Kysely, Transaction } from 'kysely';
import { generateApiKey } from '../auth/apiKeys.js';
import { hashPassword, verifyPassword } from '../auth/passwords.js';
import type { Redis } from 'ioredis';
import { RateLimiter } from '../limits/rateLimiter.js';
import { withTenant } from '../db/tenant.js';
import type { DB } from '../db/types.js';
import { apiError } from '../gateway/errors.js';
import { signSession, verifySession } from './sessions.js';
import {
  byModel, getRequest, isUuid, keyUsage, listRequests, overview, parseCursor, timeseries, trafficRoutes,
} from './queries.js';

export interface DashboardDeps {
  db: Kysely<DB>;
  redis: Redis;
  authSecret: string;
  secureCookies: boolean;
  /** The one other site allowed to make changes on a user's behalf. */
  dashboardOrigin: string;
  /** Offer the public demo organization. */
  demoAccount: boolean;
}

interface SessionUser { userId: string; orgId: string; role: string; demo: boolean }

declare module 'fastify' {
  interface FastifyRequest { session?: SessionUser }
}

const COOKIE = 'tg_session';

const requestQuery = z.object({
  status: z.enum(['SUCCESS', 'UPSTREAM_ERROR', 'CLIENT_ERROR', 'RATE_LIMITED', 'TIMEOUT', 'CANCELLED']).optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  projectId: z.uuid().optional(),
  cacheHit: z.enum(['true', 'false']).optional(),
  before: z.string().optional(),
  // Clamped rather than refused, whatever is asked for.
  limit: z.coerce.number().catch(50).transform((n) => Math.min(Math.max(Math.trunc(n) || 50, 1), 200)),
});

export async function dashboardRoutes(app: FastifyInstance, deps: DashboardDeps): Promise<void> {
  const limiter = new RateLimiter(deps.redis);

  /** Runs a query as the signed-in user's org, under row-level security. */
  const asTenant = <T>(req: FastifyRequest, fn: (trx: Transaction<DB>, orgId: string) => Promise<T>): Promise<T> =>
    withTenant(deps.db, req.session!.orgId, (trx) => fn(trx, req.session!.orgId));

  /**
   * CSRF defence. In production the session cookie is SameSite=None, so that a
   * dashboard hosted on another site can use it, which means the browser would
   * also attach it to a request some other website makes. Browsers state where a
   * request came from in Sec-Fetch-Site, and a page cannot forge that header.
   * Clients that are not browsers do not send it, and carry no cookie to abuse.
   */
  app.addHook('onRequest', async (req, reply) => {
    const site = req.headers['sec-fetch-site'];
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    if (site !== 'cross-site' && site !== 'same-site') return;
    if (req.headers.origin === deps.dashboardOrigin) return;
    await reply.code(403).send(apiError('permission_error', 'Cross-site request refused', req.id));
  });

  /**
   * Credential-stuffing defence for the auth routes.
   *
   * Keyed on client IP, not email: an attacker rotating through a leaked
   * credential list changes the email every attempt, so an email-keyed limit
   * would never fire. IP is coarse — it penalises everyone behind one NAT — but
   * it is the only identifier the attacker cannot freely vary.
   *
   * Fails OPEN, deliberately, and differently from the gateway limiter: a Redis
   * outage must not lock every user out of the console they would use to
   * diagnose the outage. The gateway path fails closed because there the
   * downside is an unmetered request, not a locked door.
   */
  const limitAuth = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    try {
      const result = await limiter.check(`auth:${req.ip}`, 10, 60_000);
      if (!result.allowed) {
        reply.header('retry-after', String(result.retryAfterSeconds));
        await reply.code(429).send(
          apiError('rate_limit_error', 'Too many attempts. Try again shortly.', req.id));
        return false;
      }
    } catch (err) {
      req.log.error({ err }, 'auth rate limiter unavailable; failing open');
    }
    return true;
  };
  /**
   * Resolves the session cookie to a user AND their org membership on every
   * request. The org is never taken from the URL or the request body — if it
   * were, changing an id in a query string would be a tenant escape.
   */
  const requireSession = async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    const raw = parseCookie(req.headers.cookie ?? '', COOKIE);
    const session = raw === null ? null : verifySession(raw, deps.authSecret);
    if (session === null) {
      await reply.code(401).send(apiError('authentication_error', 'Not signed in', req.id));
      return false;
    }
    const membership = await deps.db
      .selectFrom('memberships')
      .innerJoin('users', 'users.id', 'memberships.user_id')
      .innerJoin('organizations', 'organizations.id', 'memberships.org_id')
      .select(['org_id', 'role', 'users.sessions_revoked_at', 'organizations.is_demo'])
      .where('user_id', '=', session.userId)
      .executeTakeFirst();

    if (membership === undefined) {
      await reply.code(403).send(apiError('permission_error', 'No organization', req.id));
      return false;
    }
    if (membership.sessions_revoked_at !== null && session.issuedAt <= membership.sessions_revoked_at) {
      await reply.code(401).send(apiError('authentication_error', 'Not signed in', req.id));
      return false;
    }
    // Refused here rather than in each route, so that a route added later cannot
    // forget. Everyone in the demo shares one account: one visitor's change, even
    // signing out everywhere, would happen to all of them.
    if (membership.is_demo && req.method !== 'GET' && req.method !== 'HEAD') {
      await reply.code(403).send(apiError('permission_error', 'The demo is view-only', req.id));
      return false;
    }
    req.session = {
      userId: session.userId, orgId: membership.org_id, role: membership.role, demo: membership.is_demo,
    };
    return true;
  };

  // ------------------------------------------------------------------ auth

  app.post('/api/auth/signup', async (req, reply) => {
    if (!await limitAuth(req, reply)) return reply;
    const parsed = z.object({
      email: z.string().email(),
      password: z.string().min(10).max(200),
      orgName: z.string().min(1).max(100),
    }).safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send(apiError('invalid_request_error', 'Invalid signup', req.id));
    }
    const { email, password, orgName } = parsed.data;

    const existing = await deps.db.selectFrom('users').select('id')
      .where('email', '=', email).executeTakeFirst();
    if (existing !== undefined) {
      // Same message as success would be better for enumeration resistance, but
      // signup genuinely cannot proceed. Accepted, and noted in docs/security.md.
      return reply.code(409).send(apiError('invalid_request_error', 'Email already registered', req.id));
    }

    const slug = `${orgName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}-${Date.now().toString(36)}`;

    // One transaction: a user without an org, or an org with no owner, is a
    // broken state that no later request can repair.
    const userId = await deps.db.transaction().execute(async (trx) => {
      const user = await trx.insertInto('users')
        .values({ email, password_hash: await hashPassword(password) })
        .returning('id').executeTakeFirstOrThrow();
      const org = await trx.insertInto('organizations')
        .values({ name: orgName, slug }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('memberships')
        .values({ user_id: user.id, org_id: org.id, role: 'OWNER' }).execute();
      await trx.insertInto('projects')
        .values({ org_id: org.id, name: 'Default', slug: 'default' }).execute();
      return user.id;
    });

    setSessionCookie(reply, signSession(userId, deps.authSecret), deps.secureCookies);
    return reply.code(201).send({ ok: true });
  });

  app.post('/api/auth/login', async (req, reply) => {
    if (!await limitAuth(req, reply)) return reply;
    const parsed = z.object({ email: z.string().email(), password: z.string() })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send(apiError('invalid_request_error', 'Invalid login', req.id));
    }
    const user = await deps.db.selectFrom('users').select(['id', 'password_hash'])
      .where('email', '=', parsed.data.email).executeTakeFirst();

    // Hash even when the user does not exist, so response time does not reveal
    // whether an email is registered.
    const stored = user?.password_hash ?? 'scrypt$00$00';
    const ok = await verifyPassword(parsed.data.password, stored);
    if (user === undefined || !ok) {
      return reply.code(401).send(apiError('authentication_error', 'Invalid credentials', req.id));
    }
    setSessionCookie(reply, signSession(user.id, deps.authSecret), deps.secureCookies);
    return reply.send({ ok: true });
  });

  /** Signs a visitor in to the demo organization, where nothing can be changed. */
  app.post('/api/auth/demo', async (req, reply) => {
    if (!await limitAuth(req, reply)) return reply;
    const visitor = !deps.demoAccount ? undefined : await deps.db.selectFrom('memberships')
      .innerJoin('organizations', 'organizations.id', 'memberships.org_id')
      .select('memberships.user_id')
      .where('organizations.is_demo', '=', true).executeTakeFirst();
    if (visitor === undefined) {
      return reply.code(404).send(apiError('not_found', 'The demo isn’t running here', req.id));
    }
    setSessionCookie(reply, signSession(visitor.user_id, deps.authSecret), deps.secureCookies);
    return reply.send({ ok: true });
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    clearSessionCookie(reply, deps.secureCookies);
    return reply.send({ ok: true });
  });

  /** Ends every session for this user: the answer to a stolen or forgotten one. */
  app.post('/api/auth/logout-everywhere', async (req, reply) => {
    if (!await requireSession(req, reply)) return reply;
    await deps.db.updateTable('users').set({ sessions_revoked_at: new Date() })
      .where('id', '=', req.session!.userId).execute();
    clearSessionCookie(reply, deps.secureCookies);
    return reply.send({ ok: true });
  });

  app.get('/api/me', async (req, reply) => {
    if (!await requireSession(req, reply)) return reply;
    const s = req.session!;
    const org = await asTenant(req, (trx, orgId) => trx.selectFrom('organizations').select(['id', 'name'])
      .where('id', '=', orgId).executeTakeFirstOrThrow());
    const user = await deps.db.selectFrom('users').select('email')
      .where('id', '=', s.userId).executeTakeFirstOrThrow();
    return reply.send({ email: user.email, org, role: s.role, demo: s.demo });
  });

  // ------------------------------------------------------------- analytics

  const hoursOf = (req: FastifyRequest): number => {
    const raw = Number((req.query as { hours?: string }).hours ?? '24');
    return Number.isFinite(raw) ? Math.min(Math.max(raw, 1), 720) : 24;
  };

  app.get('/api/overview', async (req, reply) => {
    if (!await requireSession(req, reply)) return reply;
    return reply.send(await asTenant(req, (trx, orgId) => overview(trx, orgId, hoursOf(req))));
  });

  app.get('/api/timeseries', async (req, reply) => {
    if (!await requireSession(req, reply)) return reply;
    return reply.send(await asTenant(req, (trx, orgId) => timeseries(trx, orgId, hoursOf(req))));
  });

  app.get('/api/models', async (req, reply) => {
    if (!await requireSession(req, reply)) return reply;
    return reply.send(await asTenant(req, (trx, orgId) => byModel(trx, orgId, hoursOf(req))));
  });

  app.get('/api/routes', async (req, reply) => {
    if (!await requireSession(req, reply)) return reply;
    return reply.send(await asTenant(req, (trx, orgId) => trafficRoutes(trx, orgId, hoursOf(req))));
  });

  app.get('/api/requests', async (req, reply) => {
    if (!await requireSession(req, reply)) return reply;
    const parsed = requestQuery.safeParse(req.query);
    const before = parsed.data?.before === undefined ? undefined : parseCursor(parsed.data.before);
    if (!parsed.success || before === null) {
      return reply.code(400).send(apiError('invalid_request_error', 'Invalid filter', req.id));
    }
    const { status, model, provider, projectId, cacheHit, limit } = parsed.data;
    return reply.send(await asTenant(req, (trx, orgId) => listRequests(trx, orgId, {
      limit,
      ...(status === undefined ? {} : { status }),
      ...(model === undefined ? {} : { model }),
      ...(provider === undefined ? {} : { provider }),
      ...(before === undefined ? {} : { before }),
      ...(cacheHit === undefined ? {} : { cacheHit: cacheHit === 'true' }),
      ...(projectId === undefined ? {} : { projectId }),
    })));
  });

  app.get('/api/requests/:id', async (req, reply) => {
    if (!await requireSession(req, reply)) return reply;
    const { id } = req.params as { id: string };
    const row = isUuid(id) ? await asTenant(req, (trx, orgId) => getRequest(trx, orgId, id)) : undefined;
    // 404, not 403: confirming that an id exists in someone else's org is
    // itself an information leak.
    if (row === undefined) {
      return reply.code(404).send(apiError('not_found', 'Request not found', req.id));
    }
    return reply.send(row);
  });

  // ------------------------------------------------------------- api keys

  app.get('/api/keys', async (req, reply) => {
    if (!await requireSession(req, reply)) return reply;
    const [rows, usage] = await asTenant(req, async (trx, orgId) => [await trx.selectFrom('api_keys')
      .innerJoin('projects', 'projects.id', 'api_keys.project_id')
      .where('projects.org_id', '=', orgId)  // tenant predicate
      .select([
        'api_keys.id', 'api_keys.name', 'api_keys.prefix', 'api_keys.last4',
        'api_keys.created_at', 'api_keys.revoked_at', 'api_keys.expires_at',
        'api_keys.last_used_at', 'projects.name as project_name',
      ])
      .orderBy('api_keys.created_at', 'desc')
      .execute(), await keyUsage(trx, orgId)] as const);
    // key_hash is never selected, and the tenant role has no right to read it.
    return reply.send(rows.map((k) => ({ ...k, usage: usage.get(k.id) ?? { requests: 0, costUsd: '0', unpriced: 0 } })));
  });

  app.post('/api/keys', async (req, reply) => {
    if (!await requireSession(req, reply)) return reply;
    if (req.session!.role === 'MEMBER') {
      return reply.code(403).send(apiError('permission_error', 'Requires ADMIN or OWNER', req.id));
    }
    const parsed = z.object({
      name: z.string().min(1).max(100),
      expiresInDays: z.number().int().min(1).max(3650).optional(),
    }).safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send(apiError('invalid_request_error', 'Invalid key', req.id));
    }
    const { name, expiresInDays } = parsed.data;
    const key = generateApiKey();
    const row = await asTenant(req, async (trx, orgId) => {
      const project = await trx.selectFrom('projects').select('id')
        .where('org_id', '=', orgId).orderBy('created_at').executeTakeFirstOrThrow();
      return trx.insertInto('api_keys').values({
        project_id: project.id, name,
        prefix: key.prefix, key_hash: key.keyHash, last4: key.last4,
        expires_at: expiresInDays === undefined ? null : new Date(Date.now() + expiresInDays * 86_400_000),
      }).returning(['id', 'name', 'prefix', 'last4', 'created_at', 'expires_at']).executeTakeFirstOrThrow();
    });

    // The ONLY moment the plaintext exists outside the caller's memory.
    return reply.code(201).send({ ...row, plaintext: key.plaintext });
  });

  app.post('/api/keys/:id/revoke', async (req, reply) => {
    if (!await requireSession(req, reply)) return reply;
    if (req.session!.role === 'MEMBER') {
      return reply.code(403).send(apiError('permission_error', 'Requires ADMIN or OWNER', req.id));
    }
    const { id } = req.params as { id: string };
    // The tenant check is in the UPDATE's WHERE clause, not a prior SELECT.
    // A read-then-write would leave a window where the key moves orgs between
    // the two statements; here the database enforces it atomically.
    // COALESCE keeps the first revocation time if it is revoked again.
    const result = isUuid(id) ? await asTenant(req, (trx, orgId) => trx.updateTable('api_keys')
      .set((eb) => ({ revoked_at: eb.fn.coalesce('revoked_at', eb.val(new Date())) }))
      .where('id', '=', id)
      .where('project_id', 'in', trx.selectFrom('projects').select('id').where('org_id', '=', orgId))
      .executeTakeFirst()) : { numUpdatedRows: 0n };

    if (Number(result.numUpdatedRows) === 0) {
      return reply.code(404).send(apiError('not_found', 'Key not found', req.id));
    }
    return reply.send({ ok: true });
  });

  app.get('/api/projects', async (req, reply) => {
    if (!await requireSession(req, reply)) return reply;
    return reply.send(await asTenant(req, (trx, orgId) => trx.selectFrom('projects')
      .select(['id', 'name', 'slug', 'created_at'])
      .where('org_id', '=', orgId).orderBy('created_at').execute()));
  });
}

function parseCookie(header: string, name: string): string | null {
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return null;
}

function setSessionCookie(reply: FastifyReply, token: string, secure: boolean): void {
  reply.header('set-cookie',
    `tg_session=${token}; HttpOnly; Path=/; Max-Age=43200; SameSite=${secure ? 'None' : 'Lax'}${secure ? '; Secure' : ''}`);
}

function clearSessionCookie(reply: FastifyReply, secure: boolean): void {
  reply.header('set-cookie',
    `tg_session=; HttpOnly; Path=/; Max-Age=0; SameSite=${secure ? 'None' : 'Lax'}${secure ? '; Secure' : ''}`);
}
