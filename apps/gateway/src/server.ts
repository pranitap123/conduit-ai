import { buildApp } from './app.js';
import { env } from './config/env.js';
import { closeDb, db } from './db/client.js';
import { closeRedis, getRedis } from './lib/redis.js';
import { logger } from './lib/logger.js';
import { otlpProcessor } from './lib/otlp.js';
import { startTracing } from './lib/tracing.js';
import { migrate } from './db/migrate.js';
import { startJobs } from './jobs/worker.js';
import { resolve } from 'node:path';

// First, so nothing below runs before spans can be recorded.
const stopTracing = env.otlpEndpoint === null ? null : startTracing({
  processor: otlpProcessor(env.otlpEndpoint), sampleRatio: env.traceSampleRatio,
});

const redis = await getRedis();
await migrate();
// After migrate(): the jobs query the schema it creates.
const jobs = env.jobsEnabled ? await startJobs({
  db, redisUrl: env.redisUrl, idempotencyRetentionHours: env.idempotencyRetentionHours,
}) : null;
const app = await buildApp({
  db, redis,
  rateLimitPerMinute: env.rateLimitPerMinute,
  cacheTtlSeconds: env.cacheTtlSeconds,
  upstreamTimeoutMs: env.upstreamTimeoutMs,
  redactPii: env.redactPii,
  authSecret: env.authSecret,
  corsOrigin: env.corsOrigin,
  secureCookies: env.nodeEnv === 'production' && process.env.SECURE_COOKIES !== 'false',
  trustProxy: env.nodeEnv === 'production',
  ...(env.staticRoot === null ? {} : { staticRoot: resolve(env.staticRoot) }),
});

/**
 * Graceful shutdown: stop accepting connections, let in-flight requests finish,
 * then release the pools. A gateway that hard-exits mid-request leaves the
 * caller with a dropped connection AND an unwritten ledger row.
 */
async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'shutting down');
  try {
    await app.close();
    await jobs?.close();
    await closeRedis();
    await closeDb();
    // Last, to flush the spans of the requests just drained. An unreachable
    // collector must not turn a clean shutdown into a failed one.
    await stopTracing?.().catch((err: unknown) => logger.warn({ err }, 'trace flush failed'));
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'error during shutdown');
    process.exit(1);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

try {
  await app.listen({ port: env.port, host: '0.0.0.0' });
} catch (err) {
  logger.error({ err }, 'failed to start');
  process.exit(1);
}
