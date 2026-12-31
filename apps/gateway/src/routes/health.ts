import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/types.js';

/** Below the 3s the container and Fly health checks allow. */
const CHECK_TIMEOUT_MS = 2_000;

export async function healthRoutes(
  app: FastifyInstance, deps: { db: Kysely<DB>; redis: Redis },
): Promise<void> {
  // Liveness: is the process up? Never touches dependencies, so a slow database
  // does not cause the orchestrator to kill an otherwise healthy process.
  app.get('/health', async () => ({ status: 'ok' }));

  // Readiness: should this instance receive traffic? Without either dependency
  // it can only refuse requests, so it should not. The response names which one
  // failed and nothing more; the reason goes to the log.
  app.get('/ready', async (req, reply) => {
    const check = async (name: string, probe: () => Promise<unknown>): Promise<'ok' | 'failed'> => {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([probe(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('timed out')), CHECK_TIMEOUT_MS);
        })]);
        return 'ok';
      } catch (err) {
        req.log.error({ err, dependency: name }, 'readiness check failed');
        return 'failed';
      } finally {
        clearTimeout(timer);
      }
    };
    const [postgres, redis] = await Promise.all([
      check('postgres', () => sql`SELECT 1`.execute(deps.db)),
      check('redis', () => deps.redis.ping()),
    ]);
    const ok = postgres === 'ok' && redis === 'ok';
    return reply.code(ok ? 200 : 503).send({ status: ok ? 'ok' : 'unavailable', checks: { postgres, redis } });
  });
}
