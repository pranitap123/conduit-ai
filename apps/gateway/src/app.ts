import Fastify, { type FastifyInstance } from 'fastify';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Kysely } from 'kysely';
import { loggerOptions } from './lib/logger.js';
import { healthRoutes } from './routes/health.js';
import { gatewayRoutes } from './gateway/routes.js';
import { dashboardRoutes } from './dashboard/routes.js';
import { staticRoutes } from './routes/static.js';
import { ProviderRegistry } from './providers/registry.js';
import type { DB } from './db/types.js';

export interface AppDeps {
  db: Kysely<DB>;
  redis: Redis;
  registry?: ProviderRegistry;
  rateLimitPerMinute?: number;
  cacheTtlSeconds?: number;
  upstreamTimeoutMs?: number;
  redactPii?: boolean;
  authSecret?: string;
  corsOrigin?: string;
  secureCookies?: boolean;
  /** Absolute path to the built dashboard. Omit to run API-only. */
  staticRoot?: string;
  /** Let visitors into the demo organization without signing up. */
  demoAccount?: boolean;
  /** Trust X-Forwarded-For. Only safe behind a proxy that sets it. */
  trustProxy?: boolean;
}

/**
 * App factory, separate from server startup, with dependencies injected.
 *
 * WHY injected rather than imported: tests build an app with their own Redis
 * and their own limits (a limit of 3 is testable, a limit of 600 is not)
 * without mutating global state or monkey-patching modules.
 */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: loggerOptions,
    // Every request gets an ID that appears in every log line it produces and
    // is returned to the client, so a user report is actionable.
    genReqId: () => randomUUID(),
    // A gateway forwards bodies it did not author. Without an explicit ceiling
    // one caller can exhaust memory with a single large POST.
    bodyLimit: 1024 * 1024,
    // Behind Fly/nginx the socket address is the proxy, so IP-keyed limits would
    // treat all traffic as one client. Only enable where a trusted proxy sets it.
    trustProxy: deps.trustProxy ?? false,
  });

  // The dashboard loads nothing from anywhere else, fonts included, so the
  // policy can be as strict as "only this origin". Script injected through a
  // user-supplied string would have nowhere to load from and nothing to run it.
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'self'"],
        'img-src': ["'self'", 'data:'],
        'object-src': ["'none'"],
        'base-uri': ["'none'"],
        'form-action': ["'self'"],
        'frame-ancestors': ["'none'"],
      },
    },
  });

  const corsOrigin = deps.corsOrigin ?? 'http://localhost:5173';
  // credentials: true is required for the session cookie to be sent from the
  // dashboard origin. That makes the origin allowlist load-bearing — a wildcard
  // here would let any site make authenticated requests on a user's behalf.
  await app.register(cors, {
    origin: [corsOrigin],
    credentials: true,
  });

  await app.register(healthRoutes, { db: deps.db, redis: deps.redis });
  await app.register(dashboardRoutes, {
    db: deps.db,
    redis: deps.redis,
    authSecret: deps.authSecret ?? 'dev-only-insecure-secret',
    secureCookies: deps.secureCookies ?? false,
    dashboardOrigin: corsOrigin,
    demoAccount: deps.demoAccount ?? false,
  });
  await app.register(gatewayRoutes, {
    db: deps.db,
    redis: deps.redis,
    registry: deps.registry ?? new ProviderRegistry(),
    rateLimitPerMinute: deps.rateLimitPerMinute ?? 600,
    cacheTtlSeconds: deps.cacheTtlSeconds ?? 300,
    upstreamTimeoutMs: deps.upstreamTimeoutMs ?? 30_000,
    redactPii: deps.redactPii ?? false,
  });

  if (deps.staticRoot !== undefined) {
    await app.register(staticRoutes, { root: deps.staticRoot });
  }

  return app;
}
